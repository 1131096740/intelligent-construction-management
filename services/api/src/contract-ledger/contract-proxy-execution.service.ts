import { ContractProxyNotificationService } from "./contract-proxy-notification.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { requireProxyFinance } from "./contract-proxy-access";
import { recordIndependentApproval } from "../approval/independent-approval-evidence";
import { ledgerApprovalFacts } from "../approval/ledger-approval-facts";
import {companyTransferReservedProxy} from "../company-transfer/company-transfer.balance";
import {contractBankProjectWhere} from "./contract-bank-project";
import {validateProxyBank,validateProxyReceivingBank,businessDay} from "./contract-proxy-bank";
import { allocatedProxyAmount } from "./contract-proxy-capacity";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { findUnclaimedBankObservationsForProject } from "../database/unclaimed-bank-observations";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { AuditService } from "../audit/audit.service";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { acquireFileBusinessBindingTransactionLock, hasNonReceiptBusinessFileBinding } from "../file/file-business-binding";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { ProjectFundingAvailabilityService } from "../project-funding/project-funding-availability.service";
import { lockEconomicProject, money } from "./contract-economic-coverage";
import { loadProxyDebt, payerKey, proxyPayers, type ProxySource } from "./contract-proxy-source";
export interface PrepareProxyExecution { receivingBankObservationId?:string; bankObservationId?:string; allocations?:Array<{sourceRef:string;amountCents:string}>; projectId:string;sourceRef:string;entryKind:"payment"|"refund"|"repayment";originalId?:string;amountCents:string;occurredAt:string;actualPayerKey:string;bankReference:string;evidenceFileId:string;reason:string;paymentRequestId?:string;idempotencyKey:string;confirmationPassword:string }
@Injectable()
export class ContractProxyExecutionService {
 constructor(private readonly prisma:PrismaService,private readonly visibility:ProjectVisibilityService,private readonly auth:AuthService,private readonly audit:AuditService,private readonly sources:OperatingSourceReplayService,private readonly funding:ProjectFundingAvailabilityService,
  @Optional() private readonly notifications?:ContractProxyNotificationService,
  @Optional() private readonly rejectionNotifications?:IndependentRejectionNotificationService){}
 private async authorize(tx:Prisma.TransactionClient,actor:string,projectId:string,confirm=false,readOnly=false){
  return requireProxyFinance(tx,this.visibility,actor,projectId,confirm,readOnly);
 }
 async bankOptions(actor:string,projectId:string){return this.prisma.$transaction(async tx=>{
  await this.authorize(tx,actor,projectId);
  const contracts=await tx.contract.findMany({where:{projectId},select:{id:true}});
  const versions=await tx.contractVersion.findMany({where:{contractId:{in:contracts.map(c=>c.id)},effectiveAt:{not:null}},select:{companyEntityIdSnapshot:true}});
  const companies=[...new Set([...(await proxyPayers(tx,projectId,new Date())).filter(p=>p.kind==="participating_company").map(p=>p.id),...versions.flatMap(v=>v.companyEntityIdSnapshot?[v.companyEntityIdSnapshot]:[])])];
  const observations = await findUnclaimedBankObservationsForProject(tx, {
   projectId,
   holderCompanyEntityIds: companies,
   take: 1000,
   fallbackProjectWhere: () => contractBankProjectWhere(tx, projectId)
  });
  return observations.map(o=>({value:o.reference,label:`${o.holderNameSnapshot} · ${o.direction==="inflow"?"到账":"出款"} · ${o.amountCents/100n}.${(o.amountCents%100n).toString().padStart(2,"0")} 元 · ${o.occurredAt.toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}`}));
 });}
 async list(actor:string,projectId:string){return this.prisma.$transaction(async tx=>{
  const roles=await this.authorize(tx,actor,projectId,false,true);
  const canPrepare=roles.some(role=>role==="finance_director"||role==="finance_accountant");
  const payers = await proxyPayers(tx, projectId, new Date());
  const holderCompanyEntityIds = payers.filter(p=>p.kind==="participating_company").map(p=>p.id);
  const [normal,external,entries,requests,observations]=await Promise.all([
   tx.settlement.findMany({where:{projectId,status:{in:["effective","partially_paid","paid"]}},select:{id:true,code:true},take:1001}),
   tx.projectAffiliateSettlementFact.findMany({where:{projectId,status:"confirmed",entryKind:"original",affiliateCompanyContractId:null},select:{ledgerId:true,periodLabel:true},take:1001}),
   tx.contractProxyExecution.findMany({where:{projectId},orderBy:{createdAt:"desc"},take:1001}),
   tx.paymentRequest.findMany({where:{projectId,status:{in:["approved_pending_payment","partially_paid"]},settlementId:{not:null}},select:{id:true,code:true,settlementId:true,approvedAmountCents:true,requestedAmountCents:true,paidAmountCents:true}}),
   findUnclaimedBankObservationsForProject(tx, {
    projectId,
    holderCompanyEntityIds,
    take: 1000,
    fallbackProjectWhere: () => contractBankProjectWhere(tx, projectId)
   })
  ]);
  if([normal,external,entries].some(r=>r.length>1000))throw new BadRequestException("项目代付范围过大，请按原业务台账核对后缩小范围");
  return {canPrepare,canReview:roles.includes("finance_director"),observations:observations.map(o=>({value:o.id,label:`${o.holderNameSnapshot} · ${o.direction==="inflow"?"入账":"出账"} · ${o.amountCents/100n}.${(o.amountCents%100n).toString().padStart(2,"0")} 元 · ${o.occurredAt.toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}`})),requests:requests.map(r=>({id:r.id,label:r.code,sourceRef:`settlement:${r.settlementId}`,remainingCents:((r.approvedAmountCents??r.requestedAmountCents)-r.paidAmountCents).toString()})),sources:[...normal.map(s=>({value:`settlement:${s.id}`,label:`表内/原结算 · ${s.code}`})),...external.map(s=>({value:`affiliate_settlement:${s.ledgerId}`,label:`表外结算 · ${s.periodLabel}`}))],payers:payers.map(p=>({value:payerKey(p),label:p.name})),entries:entries.map(r=>({...r,amountCents:r.amountCents.toString(),canConfirm:r.status==="pending_confirm"&&r.recordedByUserId!==actor&&roles.includes("finance_director"),canWithdraw:r.status==="pending_confirm"&&r.recordedByUserId===actor,canEditDraft:r.status==="draft"&&r.recordedByUserId===actor,canResubmit:r.status==="draft"&&r.recordedByUserId===actor,canAbandon:r.status==="draft"&&r.recordedByUserId===actor}))};
 });}
 async prepare(actor:string,input:PrepareProxyExecution){
  if(!input||typeof input.projectId!=="string"||typeof input.sourceRef!=="string"||typeof input.evidenceFileId!=="string"||typeof input.actualPayerKey!=="string"||typeof input.reason!=="string"||!input.reason.trim()||input.reason.length>2000||typeof input.bankReference!=="string"||!input.bankReference.trim()||input.bankReference.length>160||typeof input.idempotencyKey!=="string"||!input.idempotencyKey.trim()||!["payment","refund","repayment"].includes(input.entryKind))throw new BadRequestException("请完整填写代付、退款或归还依据与银行流水");
  const amount=money(input.amountCents,"实际金额");if(amount<=0n)throw new BadRequestException("实际金额须大于零");
  const occurredAt=new Date(input.occurredAt);if(Number.isNaN(occurredAt.getTime())||occurredAt>new Date())throw new BadRequestException("实际收付日期无效或晚于当前时间");
  const trimmedOriginalId=typeof input.originalId==="string"?input.originalId.trim():"";
  if(input.entryKind==="payment"&&trimmedOriginalId)throw new BadRequestException("新的代付不能伪装成原款更正");
  if(input.entryKind!=="payment"&&!trimmedOriginalId)throw new BadRequestException("退款或归还须关联原已确认代付款");
  const fingerprint=createHash("sha256").update(JSON.stringify({...input,confirmationPassword:undefined,actor})).digest("hex");
  const hasPreCheckPrisma = typeof (this.prisma as unknown as { contractProxyExecution?: { findUnique?: unknown } })?.contractProxyExecution?.findUnique === "function"
    && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
  if (hasPreCheckPrisma) {
    await this.authorize(this.prisma, actor, input.projectId);
    const replay = await this.prisma.contractProxyExecution.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== fingerprint || replay.recordedByUserId !== actor) throw new ConflictException("操作凭据已用于其他付款事实");
      return { id: replay.id, status: replay.status };
    }
    if (input.entryKind !== "payment") {
      const original = await this.prisma.contractProxyExecution.findFirst({ where: { id: trimmedOriginalId, projectId: input.projectId, status: "confirmed", entryKind: "payment" } });
      if (!original) throw new BadRequestException("退款或归还须关联原已确认代付款");
    }
  }
  const authLike = this.auth as unknown as {
    preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
    assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
  };
  const preparedPassword = typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
    ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword)
    : (await this.auth.confirmPassword(actor, input.confirmationPassword), null);
  const result=await this.prisma.$transaction(async tx=>{
   if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
   await this.authorize(tx,actor,input.projectId);await lockEconomicProject(tx,input.projectId);
   const replay=await tx.contractProxyExecution.findUnique({where:{idempotencyKey:input.idempotencyKey}});
   if(replay){if(replay.requestFingerprint!==fingerprint||replay.recordedByUserId!==actor)throw new ConflictException("操作凭据已用于其他付款事实");return {id:replay.id,status:replay.status};}
   let source:ProxySource;
   let sourceRef=input.sourceRef;
   let requestId=input.paymentRequestId?.trim()||null;
   if(input.entryKind==="payment"){
    if(trimmedOriginalId)throw new BadRequestException("新的代付不能伪装成原款更正");
    if(requestId){
     await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${requestId} FOR UPDATE`);
    }
    const debt=await loadProxyDebt(tx,input.projectId,sourceRef);
    const payer=(await proxyPayers(tx,input.projectId,occurredAt)).find(p=>payerKey(p)===input.actualPayerKey);
    if(!payer||payerKey(payer)===payerKey(debt.source.debtor))throw new BadRequestException("请选择与原债务人不同且在付款日期有效的实际出款主体；自付使用原付款入口");
    if(!input.allocations&&amount>debt.amountCents-debt.paidCents)throw new ConflictException("代付超过原结算未清余额");
    source={...debt.source,actualPayer:payer};
    if(input.allocations){
     const parts=normalizeProxyAllocations(input.allocations,amount);
     if(!parts.some(p=>p.sourceRef===sourceRef))throw new BadRequestException("首笔结算必须包含在本次核销分配中");
     const allocations=[];
     for(const part of parts){
      const item=await loadProxyDebt(tx,input.projectId,part.sourceRef);
      if(payerKey(item.source.debtor)!==payerKey(source.debtor)||payerKey(item.source.payee)!==payerKey(source.payee)||item.source.contractRelationship!==source.contractRelationship)throw new BadRequestException("一笔银行代付的多笔核销须属于同一债务主体及真实收款方；不同出款不得合并");
      if(BigInt(part.amountCents)>item.amountCents-item.paidCents)throw new ConflictException("分配金额超过该笔结算未清余额");
      allocations.push({...part,reference:item.source.reference});
     }
     source={...source,allocations,sourceRefs:allocations.map(a=>a.sourceRef),reference:allocations.map(a=>a.reference).join("、")};
    }
    if(requestId){
     if(source.allocations&&source.allocations.length>1)throw new BadRequestException("单笔付款审批只能执行其批准结算，多笔已发生代付须逐项说明依据");
     const request=await tx.paymentRequest.findFirst({where:{id:requestId,projectId:input.projectId,status:{in:["approved_pending_payment","partially_paid"]}}});
     if(!request||request.remainingWithdrawnCents!=null||sourceRef!==`settlement:${request.settlementId}`||amount>(request.approvedAmountCents??request.requestedAmountCents)-request.paidAmountCents)throw new ConflictException("付款申请未批准、与原结算不符或超过尚未实付额度");
     if(request.paymentSubjectType==="affiliate")source.approvedPayer={kind:"construction_enterprise",id:source.affiliate.businessPartyVersionId,name:source.affiliate.name};
     else {if(!request.contractVersionId)throw new ConflictException("批准付款公司缺少关联合同版本");const version=await tx.contractVersion.findUniqueOrThrow({where:{id:request.contractVersionId}});if(!version.companyEntityIdSnapshot||!version.companyEntityNameSnapshot)throw new ConflictException("批准付款公司缺少冻结身份");source.approvedPayer={kind:"participating_company",id:version.companyEntityIdSnapshot,name:version.companyEntityNameSnapshot};}
    }
   }else{
    if(!trimmedOriginalId)throw new BadRequestException("退款或归还须关联原已确认代付款");
    const original=await tx.contractProxyExecution.findFirst({where:{id:trimmedOriginalId,projectId:input.projectId,status:"confirmed",entryKind:"payment"}});
    if(!original)throw new BadRequestException("退款或归还须关联原已确认代付款");
    if(sourceRef.trim()!==original.sourceRef)throw new BadRequestException("退款或归还关联的结算与原代付记录不一致");
    if(requestId&&requestId!==(original.paymentRequestId??null))throw new BadRequestException("退款或归还关联的付款申请与原代付记录不一致");
    if(businessDay(occurredAt)<businessDay(original.occurredAt))throw new BadRequestException("退款或归还日期不能早于原代付日期");
    source=original.frozenSource as unknown as ProxySource;sourceRef=original.sourceRef;requestId=original.paymentRequestId??null;
    if(input.entryKind==="refund"&&requestId){
     await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${requestId} FOR UPDATE`);
     const request=await tx.paymentRequest.findFirst({where:{id:requestId,projectId:input.projectId}});
     if(!request||sourceRef!==`settlement:${request.settlementId}`||!["approved_pending_payment","partially_paid","paid"].includes(request.status)||amount>request.paidAmountCents)throw new ConflictException("付款申请额度或状态已变化");
    }
    if(input.entryKind==="repayment"){if(source.debtor.kind==="participating_company"&&source.actualPayer.kind==="participating_company")throw new BadRequestException("公司间归还请通过公司互转申请，由董事长或总经理终审后执行");}
    await this.assertReturnCapacity(tx,original.id,original.amountCents,amount);
    if(source.allocations){
     const parts=normalizeProxyAllocations(input.allocations,amount);
     const returns=await tx.contractProxyExecution.findMany({where:{originalId:original.id,status:"confirmed"}});
     const allocations=parts.map(part=>{
      const originalPart=source.allocations!.find(a=>a.sourceRef===part.sourceRef);
      const used=returns.reduce((sum,r)=>sum+allocatedProxyAmount(r,part.sourceRef),0n);
      if(!originalPart||BigInt(part.amountCents)+used>BigInt(originalPart.amountCents))throw new ConflictException("退款或归还分项超过原款该笔核销的未清金额");
      return {...part,reference:originalPart.reference};
     });
     source={...source,allocations,sourceRefs:allocations.map(a=>a.sourceRef)};
    }
   }
   await acquireFileBusinessBindingTransactionLock(tx);
   const observation=await validateProxyBank(tx,source,input.entryKind,amount,occurredAt,input.bankObservationId,input.projectId);
   const receivingObservation=await validateProxyReceivingBank(tx,source,input.entryKind,amount,occurredAt,input.receivingBankObservationId,input.projectId);
   const file=await tx.fileObject.findUnique({where:{id:input.evidenceFileId}});
   if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||!file.contentSha256||await hasNonReceiptBusinessFileBinding(tx,[file.id]))throw new BadRequestException("请使用本人上传、有效且未重复绑定的付款凭证");
   const actualKey=input.entryKind==="repayment"?payerKey(source.debtor):input.entryKind==="refund"?payerKey(source.payee):payerKey(source.actualPayer);
   const row=await tx.contractProxyExecution.create({data:{projectId:input.projectId,sourceRef,entryKind:input.entryKind,originalId:input.entryKind==="payment"?null:trimmedOriginalId,amountCents:amount,occurredAt:observation?.occurredAt??occurredAt,bankObservationId:observation?.id??null,receivingBankObservationId:receivingObservation?.id??null,actualPayerKey:actualKey,bankReference:input.bankReference.trim(),evidenceFileId:file.id,evidenceSha256:file.contentSha256,reason:input.reason.trim(),paymentRequestId:requestId,frozenSource:JSON.parse(JSON.stringify(source)),recordedByUserId:actor,idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.proxy_execution.prepare",businessType:"contract_proxy_execution",businessId:row.id,metadata:{projectId:input.projectId,entryKind:input.entryKind,postFactException:!requestId}});
   await this.notifications?.queue(tx,row);
   return {id:row.id,status:row.status};
  });
  void this.notifications?.afterCommit();
  return result;
 }
 private async assertReturnCapacity(tx:Prisma.TransactionClient,id:string,original:bigint,amount:bigint){
  const used=await tx.contractProxyExecution.aggregate({where:{originalId:id,status:"confirmed"},_sum:{amountCents:true}});
  if((used._sum.amountCents??0n)+amount+await companyTransferReservedProxy(tx,id)>original)throw new ConflictException("退款或归还超过原代付尚未结清余额，须先核对已归还款项");
 }
 async decide(actor:string,id:string,input:{decision:"confirm"|"return";confirmationPassword:string}){
  if(!input||!["confirm","return"].includes(input.decision))throw new BadRequestException("处理动作不正确");
  const hasPreCheckPrisma = typeof (this.prisma as unknown as { contractProxyExecution?: { findUnique?: unknown } })?.contractProxyExecution?.findUnique === "function"
    && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
  if (hasPreCheckPrisma) {
    const initial = await this.prisma.contractProxyExecution.findUnique({ where: { id } });
    if (!initial) throw new NotFoundException("代付记录不存在");
    await this.authorize(this.prisma, actor, initial.projectId, true);
    if (initial.status === "confirmed" && input.decision === "confirm" && initial.confirmedByUserId === actor) return { id: initial.id, status: initial.status };
    if (initial.status !== "pending_confirm") throw new ConflictException("该记录已处理，请刷新核对");
    if (initial.recordedByUserId === actor) throw new ForbiddenException("代付经办人与财务确认人必须分离");
  }
  const authLike = this.auth as unknown as {
    preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
    assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
  };
  const preparedPassword = typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
    ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword)
    : (await this.auth.confirmPassword(actor, input.confirmationPassword), null);
  const result = await this.prisma.$transaction(async tx=>{
   if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
   const initial=await tx.contractProxyExecution.findUnique({where:{id}});if(!initial)throw new NotFoundException("代付记录不存在");
   await this.authorize(tx,actor,initial.projectId,true);await this.funding.lockFundingContext(tx,initial.projectId);
   const proxyLockIds=Array.from(new Set([id,...(typeof initial.originalId==="string"&&initial.originalId.trim()?[initial.originalId.trim()]:[])])).sort();
   for(const lockId of proxyLockIds)await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractProxyExecution" WHERE "id" = ${lockId} FOR UPDATE`);
   const row=await tx.contractProxyExecution.findUniqueOrThrow({where:{id}});
   if(row.status==="confirmed"&&input.decision==="confirm"&&row.confirmedByUserId===actor)return {id:row.id,status:row.status};
   if(row.status!=="pending_confirm")throw new ConflictException("该记录已处理，请刷新核对");
   if(row.recordedByUserId===actor)throw new ForbiddenException("代付经办人与财务确认人必须分离");
   if(input.decision==="return"){
    await tx.contractProxyExecution.update({where:{id},data:{status:"returned"}});
    await this.audit.record(tx,{actorUserId:actor,action:"contract.proxy_execution.return",businessType:"contract_proxy_execution",businessId:id,metadata:{projectId:row.projectId}});
    await this.rejectionNotifications?.queueRejection(tx,{domain:"fund_ledger",reviewKind:"contract_proxy_execution",businessId:id,recipientUserId:row.recordedByUserId,actorUserId:actor,eventKey:"return"});
    return {id,status:"returned"};
   }
   const source=row.frozenSource as unknown as ProxySource;
   const rowOriginalId=typeof row.originalId==="string"?row.originalId.trim():"";
   let originalRecord:{id:string;projectId:string;status:string;entryKind:string;sourceRef:string;paymentRequestId:string|null;amountCents:bigint;occurredAt:Date;frozenSource:Prisma.JsonValue}|null=null;
   if(row.entryKind!=="payment"){
    if(!rowOriginalId)throw new ConflictException("退款或归还缺少有效的原代付记录");
    originalRecord=await tx.contractProxyExecution.findUnique({where:{id:rowOriginalId}});
    if(!originalRecord||originalRecord.projectId!==row.projectId||originalRecord.status!=="confirmed"||originalRecord.entryKind!=="payment")throw new ConflictException("关联的原代付记录不存在、非已确认代付或不属于本项目");
    if(row.sourceRef!==originalRecord.sourceRef||(row.paymentRequestId??null)!==(originalRecord.paymentRequestId??null))throw new ConflictException("退款或归还记录与原代付关联的结算或付款申请不一致");
   }
   let lockedRequest:{id:string}|null=null;
   let nextPaymentPaid:bigint|null=null;
   let nextPaymentStatus:"paid"|"partially_paid"|"approved_pending_payment"|null=null;
   if(row.paymentRequestId&&row.entryKind!=="repayment"){
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${row.paymentRequestId} FOR UPDATE`);
    const request=await tx.paymentRequest.findUnique({where:{id:row.paymentRequestId}});
    if(!request||request.projectId!==row.projectId)throw new ConflictException("关联付款申请不存在或不属于本项目");
    if(row.sourceRef!==`settlement:${request.settlementId}`)throw new ConflictException("付款申请与原结算不符");
    const validStatus=row.entryKind==="payment"?["approved_pending_payment","partially_paid"].includes(request.status):["approved_pending_payment","partially_paid","paid"].includes(request.status);
    if(!validStatus||(row.entryKind==="payment"&&request.remainingWithdrawnCents!=null))throw new ConflictException("付款申请额度或状态已变化");
    const approved=request.approvedAmountCents??request.requestedAmountCents;
    const paid=request.paidAmountCents+(row.entryKind==="refund"?-row.amountCents:row.amountCents);
    if(paid<0n||paid>approved)throw new ConflictException("付款申请额度或状态已变化");
    lockedRequest=request;nextPaymentPaid=paid;nextPaymentStatus=paid>=approved?"paid":paid>0n?"partially_paid":"approved_pending_payment";
   }
   if(row.entryKind==="repayment"){if(source.debtor.kind==="participating_company"&&source.actualPayer.kind==="participating_company")throw new BadRequestException("公司间归还请通过公司互转申请，由董事长或总经理终审后执行");}
   if(row.entryKind==="payment"){
    for(const part of source.allocations??[{sourceRef:row.sourceRef,amountCents:row.amountCents.toString()}]){
     const debt=await loadProxyDebt(tx,row.projectId,part.sourceRef);
     if(payerKey(debt.source.debtor)!==payerKey(source.debtor)||payerKey(debt.source.payee)!==payerKey(source.payee)||debt.source.contractRelationship!==source.contractRelationship||BigInt(part.amountCents)>debt.amountCents-debt.paidCents)throw new ConflictException("原结算余额或债务主体已变化，不能重复核销");
    }
   }else{
    const original=originalRecord!;
    if(row.occurredAt<original.occurredAt)throw new ConflictException("退款或归还日期不能早于原代付日期");
    await this.assertReturnCapacity(tx,original.id,original.amountCents,row.amountCents);
    if(source.allocations){
     const returns=await tx.contractProxyExecution.findMany({where:{originalId:original.id,status:"confirmed"}});
     for(const part of source.allocations)if(BigInt(part.amountCents)+returns.reduce((sum,r)=>sum+allocatedProxyAmount(r,part.sourceRef),0n)>allocatedProxyAmount(original,part.sourceRef))throw new ConflictException("该结算对应代付款已退回或归还，不能重复清偿");
    }
   }
   await acquireFileBusinessBindingTransactionLock(tx);
   const file=await tx.fileObject.findUnique({where:{id:row.evidenceFileId}});
   if(file?.storageStatus!=="active"||file.contentSha256!==row.evidenceSha256)throw new ConflictException("付款凭证已变化，不能确认");
   const observation=await validateProxyBank(tx,source,row.entryKind,row.amountCents,row.occurredAt,row.bankObservationId,row.projectId);
   const receivingObservation=await validateProxyReceivingBank(tx,source,row.entryKind,row.amountCents,row.occurredAt,row.receivingBankObservationId,row.projectId);
   if(receivingObservation)await tx.contractProxyBankClaim.create({data:{observationId:receivingObservation.id,proxyExecutionId:row.id}});
   if(observation)await tx.contractProxyBankClaim.create({data:{observationId:observation.id,proxyExecutionId:row.id}});
   const confirmedAt = new Date();
   const signature=await snapshotApprovalSignature(tx,actor,{required:true});
   if(lockedRequest){
    await tx.paymentRequest.update({where:{id:lockedRequest.id},data:{paidAmountCents:nextPaymentPaid!,status:nextPaymentStatus!}});
   }
   if(row.entryKind==="payment"&&source.actualPayer.kind==="participating_company")await this.funding.allocateExecution(tx,{projectId:row.projectId,executionType:"contract_proxy_execution",executionId:row.id,businessType:"contract_proxy_execution",businessId:row.id,amountCents:row.amountCents,occurredAt:row.occurredAt,actorUserId:actor});
   if(row.entryKind==="repayment"&&source.debtor.kind==="participating_company"&&source.actualPayer.kind==="construction_enterprise")await this.funding.allocateExecution(tx,{projectId:row.projectId,executionType:"contract_proxy_execution",executionId:row.id,businessType:"contract_proxy_execution",businessId:row.id,amountCents:row.amountCents,occurredAt:row.occurredAt,actorUserId:actor});
   if(row.entryKind==="refund"&&source.actualPayer.kind==="participating_company")await this.funding.reverseExecution(tx,{projectId:row.projectId,executionType:"contract_proxy_execution",executionId:originalRecord!.id,amountCents:row.amountCents,occurredAt:row.occurredAt,reversalKey:row.id,reason:row.reason,actorUserId:actor});
   const confirmed=await tx.contractProxyExecution.update({where:{id},data:{status:"confirmed",confirmedByUserId:actor,confirmedAt,confirmationSignatureVersionId:signature.versionId}});
   await this.sources.appendConfirmedSourceIfEnabledInTransaction(tx,{projectId:row.projectId,sourceType:"contract_proxy_execution",sourceBusinessId:row.id},actor);
   if (signature) await recordIndependentApproval(tx, { businessType: "contract_proxy_execution", businessId: id, applicantUserId: row.recordedByUserId, actorUserId: actor,
     roleKey: "finance_director", nodeName: "财务主管", signedAt: confirmedAt, form: await ledgerApprovalFacts(tx, "contract_proxy_execution", id) });
   await this.audit.record(tx,{actorUserId:actor,action:"contract.proxy_execution.confirm",businessType:"contract_proxy_execution",businessId:id,metadata:{projectId:row.projectId,entryKind:row.entryKind,amountCents:row.amountCents.toString()}});
   return {id,status:confirmed.status};
  },{timeout:30000});
  if(result.status==="returned")void this.rejectionNotifications?.afterCommit();
  return result;
 }
 async withdraw(actor:string,id:string,input?:{reason?:string}){
  const reason=input?.reason?.trim()||null;
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.contractProxyExecution.findUnique({where:{id}});if(!initial)throw new NotFoundException("代付记录不存在");
   await this.funding.lockFundingContext(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractProxyExecution" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.contractProxyExecution.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以撤回待确认的代付及往来记录");
   if(row.status!=="pending_confirm")throw new ConflictException("该代付及往来记录已处理或状态已变化，无法撤回");
   await tx.contractProxyExecution.update({where:{id},data:{status:"draft"}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.proxy_execution.withdraw",businessType:"contract_proxy_execution",businessId:id,metadata:{projectId:row.projectId,entryKind:row.entryKind,reason}});
   return {id,status:"draft" as const};
  });
 }
 async updateDraft(actor:string,id:string,input:{receivingBankObservationId?:string|null;bankObservationId?:string|null;allocations?:Array<{sourceRef:string;amountCents:string}>;sourceRef?:string;entryKind?:"payment"|"refund"|"repayment";originalId?:string|null;amountCents?:string;occurredAt?:string;actualPayerKey?:string;bankReference?:string;evidenceFileId?:string;reason?:string;paymentRequestId?:string|null}){
  return this.saveDraftOrResubmit(actor,id,input,false);
 }
 async resubmitDraft(actor:string,id:string,input?:{receivingBankObservationId?:string|null;bankObservationId?:string|null;allocations?:Array<{sourceRef:string;amountCents:string}>;sourceRef?:string;entryKind?:"payment"|"refund"|"repayment";originalId?:string|null;amountCents?:string;occurredAt?:string;actualPayerKey?:string;bankReference?:string;evidenceFileId?:string;reason?:string;paymentRequestId?:string|null}){
  const result=await this.saveDraftOrResubmit(actor,id,input??{},true);
  void this.notifications?.afterCommit();
  return result;
 }
 private async saveDraftOrResubmit(actor:string,id:string,input:{receivingBankObservationId?:string|null;bankObservationId?:string|null;allocations?:Array<{sourceRef:string;amountCents:string}>;sourceRef?:string;entryKind?:"payment"|"refund"|"repayment";originalId?:string|null;amountCents?:string;occurredAt?:string;actualPayerKey?:string;bankReference?:string;evidenceFileId?:string;reason?:string;paymentRequestId?:string|null},resubmit:boolean){
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.contractProxyExecution.findUnique({where:{id}});if(!initial)throw new NotFoundException("代付记录不存在");
   await this.authorize(tx,actor,initial.projectId);
   await lockEconomicProject(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractProxyExecution" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.contractProxyExecution.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以编辑或重提该代付及往来草稿");
   if(row.status!=="draft")throw new ConflictException("仅草稿状态的代付及往来记录可编辑或重提");
   const entryKind=(input.entryKind??row.entryKind) as "payment"|"refund"|"repayment";
   let sourceRef=input.sourceRef!==undefined?input.sourceRef.trim():row.sourceRef;
   const reason=input.reason!==undefined?input.reason.trim():row.reason;
   const bankReference=input.bankReference!==undefined?input.bankReference.trim():row.bankReference;
   const amount=input.amountCents!==undefined?money(input.amountCents,"实际金额"):row.amountCents;
   const occurredAt=input.occurredAt!==undefined?new Date(input.occurredAt):row.occurredAt;
   const actualPayerKeyInput=input.actualPayerKey!==undefined?input.actualPayerKey.trim():row.actualPayerKey;
   const trimmedOriginalId=input.originalId!==undefined?(input.originalId?.trim()||""):(row.originalId??"");
   let requestId=input.paymentRequestId!==undefined?(input.paymentRequestId?.trim()||null):row.paymentRequestId;
   const bankObservationId=input.bankObservationId!==undefined?(input.bankObservationId?.trim()||undefined):(row.bankObservationId??undefined);
   const receivingBankObservationId=input.receivingBankObservationId!==undefined?(input.receivingBankObservationId?.trim()||undefined):(row.receivingBankObservationId??undefined);
   const existingSource=row.frozenSource as unknown as ProxySource;
   const allocationsInput=input.allocations!==undefined?input.allocations:existingSource?.allocations?.map(a=>({sourceRef:a.sourceRef,amountCents:a.amountCents}));
   if(!sourceRef||!reason||reason.length>2000||!bankReference||bankReference.length>160||!["payment","refund","repayment"].includes(entryKind))throw new BadRequestException("请完整填写代付、退款或归还依据与银行流水");
   if(amount<=0n||Number.isNaN(occurredAt.getTime())||occurredAt>new Date())throw new BadRequestException("实际金额或收付日期无效");
   if(entryKind==="payment"&&trimmedOriginalId)throw new BadRequestException("新的代付不能伪装成原款更正");
   if(entryKind!=="payment"&&!trimmedOriginalId)throw new BadRequestException("退款或归还须关联原已确认代付款");
   let source:ProxySource;
   if(entryKind==="payment"){
    if(requestId)await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${requestId} FOR UPDATE`);
    const debt=await loadProxyDebt(tx,row.projectId,sourceRef);
    const payer=(await proxyPayers(tx,row.projectId,occurredAt)).find(p=>payerKey(p)===actualPayerKeyInput);
    if(!payer||payerKey(payer)===payerKey(debt.source.debtor))throw new BadRequestException("请选择与原债务人不同且在付款日期有效的实际出款主体；自付使用原付款入口");
    if(!allocationsInput?.length&&amount>debt.amountCents-debt.paidCents)throw new ConflictException("代付超过原结算未清余额");
    source={...debt.source,actualPayer:payer};
    if(allocationsInput?.length){
     const parts=normalizeProxyAllocations(allocationsInput,amount);
     if(!parts.some(p=>p.sourceRef===sourceRef))throw new BadRequestException("首笔结算必须包含在本次核销分配中");
     const allocations=[];
     for(const part of parts){
      const item=await loadProxyDebt(tx,row.projectId,part.sourceRef);
      if(payerKey(item.source.debtor)!==payerKey(source.debtor)||payerKey(item.source.payee)!==payerKey(source.payee)||item.source.contractRelationship!==source.contractRelationship)throw new BadRequestException("一笔银行代付的多笔核销须属于同一债务主体及真实收款方；不同出款不得合并");
      if(BigInt(part.amountCents)>item.amountCents-item.paidCents)throw new ConflictException("分配金额超过该笔结算未清余额");
      allocations.push({...part,reference:item.source.reference});
     }
     source={...source,allocations,sourceRefs:allocations.map(a=>a.sourceRef),reference:allocations.map(a=>a.reference).join("、")};
    }
    if(requestId){
     if(source.allocations&&source.allocations.length>1)throw new BadRequestException("单笔付款审批只能执行其批准结算，多笔已发生代付须逐项说明依据");
     const request=await tx.paymentRequest.findFirst({where:{id:requestId,projectId:row.projectId,status:{in:["approved_pending_payment","partially_paid"]}}});
     if(!request||request.remainingWithdrawnCents!=null||sourceRef!==`settlement:${request.settlementId}`||amount>(request.approvedAmountCents??request.requestedAmountCents)-request.paidAmountCents)throw new ConflictException("付款申请未批准、与原结算不符或超过尚未实付额度");
     if(request.paymentSubjectType==="affiliate")source.approvedPayer={kind:"construction_enterprise",id:source.affiliate.businessPartyVersionId,name:source.affiliate.name};
     else {if(!request.contractVersionId)throw new ConflictException("批准付款公司缺少关联合同版本");const version=await tx.contractVersion.findUniqueOrThrow({where:{id:request.contractVersionId}});if(!version.companyEntityIdSnapshot||!version.companyEntityNameSnapshot)throw new ConflictException("批准付款公司缺少冻结身份");source.approvedPayer={kind:"participating_company",id:version.companyEntityIdSnapshot,name:version.companyEntityNameSnapshot};}
    }
   }else{
    const original=await tx.contractProxyExecution.findFirst({where:{id:trimmedOriginalId,projectId:row.projectId,status:"confirmed",entryKind:"payment"}});
    if(!original)throw new BadRequestException("退款或归还须关联原已确认代付款");
    if(sourceRef!==original.sourceRef)throw new BadRequestException("退款或归还关联的结算与原代付记录不一致");
    if(requestId&&requestId!==(original.paymentRequestId??null))throw new BadRequestException("退款或归还关联的付款申请与原代付记录不一致");
    if(businessDay(occurredAt)<businessDay(original.occurredAt))throw new BadRequestException("退款或归还日期不能早于原代付日期");
    source=original.frozenSource as unknown as ProxySource;sourceRef=original.sourceRef;requestId=original.paymentRequestId??null;
    if(entryKind==="refund"&&requestId){
     await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${requestId} FOR UPDATE`);
     const request=await tx.paymentRequest.findFirst({where:{id:requestId,projectId:row.projectId}});
     if(!request||sourceRef!==`settlement:${request.settlementId}`||!["approved_pending_payment","partially_paid","paid"].includes(request.status)||amount>request.paidAmountCents)throw new ConflictException("付款申请额度或状态已变化");
    }
    if(entryKind==="repayment"){if(source.debtor.kind==="participating_company"&&source.actualPayer.kind==="participating_company")throw new BadRequestException("公司间归还请通过公司互转申请，由董事长或总经理终审后执行");}
    await this.assertReturnCapacity(tx,original.id,original.amountCents,amount);
    if(source.allocations){
     const parts=normalizeProxyAllocations(allocationsInput,amount);
     const returns=await tx.contractProxyExecution.findMany({where:{originalId:original.id,status:"confirmed"}});
     const allocations=parts.map(part=>{
      const originalPart=source.allocations!.find(a=>a.sourceRef===part.sourceRef);
      const used=returns.reduce((sum,r)=>sum+allocatedProxyAmount(r,part.sourceRef),0n);
      if(!originalPart||BigInt(part.amountCents)+used>BigInt(originalPart.amountCents))throw new ConflictException("退款或归还分项超过原款该笔核销的未清金额");
      return {...part,reference:originalPart.reference};
     });
     source={...source,allocations,sourceRefs:allocations.map(a=>a.sourceRef)};
    }
   }
   const observation=await validateProxyBank(tx,source,entryKind,amount,occurredAt,bankObservationId,row.projectId);
   const receivingObservation=await validateProxyReceivingBank(tx,source,entryKind,amount,occurredAt,receivingBankObservationId,row.projectId);
   const nextEvidenceFileId=input.evidenceFileId!==undefined?input.evidenceFileId.trim():row.evidenceFileId;
   let evidenceSha256=row.evidenceSha256;
   if(nextEvidenceFileId!==row.evidenceFileId){
    await acquireFileBusinessBindingTransactionLock(tx);
    const file=await tx.fileObject.findUnique({where:{id:nextEvidenceFileId}});
    if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||!file.contentSha256||await hasNonReceiptBusinessFileBinding(tx,[file.id]))throw new BadRequestException("请使用本人上传、有效且未重复绑定的付款凭证");
    evidenceSha256=file.contentSha256;
   }else{
    const file=await tx.fileObject.findUnique({where:{id:row.evidenceFileId}});
    if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||file.contentSha256!==row.evidenceSha256)throw new ConflictException("原付款凭证已变化，请重新上传");
   }
   const actualKey=entryKind==="repayment"?payerKey(source.debtor):entryKind==="refund"?payerKey(source.payee):payerKey(source.actualPayer);
   const nextStatus=resubmit?"pending_confirm":"draft";
   const fingerprint=createHash("sha256").update(JSON.stringify({projectId:row.projectId,sourceRef,entryKind,originalId:entryKind==="payment"?null:trimmedOriginalId,amountCents:amount.toString(),occurredAt:(observation?.occurredAt??occurredAt).toISOString(),actualPayerKey:actualKey,bankReference,evidenceFileId:nextEvidenceFileId,reason,paymentRequestId:requestId,actor})).digest("hex");
   const updated=await tx.contractProxyExecution.update({where:{id},data:{sourceRef,entryKind,originalId:entryKind==="payment"?null:trimmedOriginalId,amountCents:amount,occurredAt:observation?.occurredAt??occurredAt,bankObservationId:observation?.id??null,receivingBankObservationId:receivingObservation?.id??null,actualPayerKey:actualKey,bankReference,evidenceFileId:nextEvidenceFileId,evidenceSha256,reason,paymentRequestId:requestId,frozenSource:JSON.parse(JSON.stringify(source)),requestFingerprint:fingerprint,status:nextStatus}});
   await this.audit.record(tx,{actorUserId:actor,action:resubmit?"contract.proxy_execution.resubmit":"contract.proxy_execution.update_draft",businessType:"contract_proxy_execution",businessId:id,metadata:{projectId:row.projectId,entryKind}});
   if(resubmit)await this.notifications?.queue(tx,updated);
   return {id:updated.id,status:updated.status};
  });
 }
 async abandonDraft(actor:string,id:string,input?:{reason?:string}){
  const reason=input?.reason?.trim()||null;
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.contractProxyExecution.findUnique({where:{id}});if(!initial)throw new NotFoundException("代付记录不存在");
   await this.funding.lockFundingContext(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractProxyExecution" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.contractProxyExecution.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以放弃该代付及往来草稿");
   if(row.status!=="draft")throw new ConflictException("仅草稿状态的代付及往来记录可放弃");
   await tx.contractProxyExecution.update({where:{id},data:{status:"abandoned"}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.proxy_execution.abandon_draft",businessType:"contract_proxy_execution",businessId:id,metadata:{projectId:row.projectId,entryKind:row.entryKind,reason}});
   return {id,status:"abandoned" as const};
  });
 }
}

export function normalizeProxyAllocations(value:unknown,total:bigint){
 if(!Array.isArray(value)||!value.length||value.length>50)throw new BadRequestException("请明确本次真实款项核销的结算及金额，最多50笔");
 const seen=new Set<string>();
 const rows=value.map(raw=>{
  if(!raw||typeof raw!=="object"||typeof raw.sourceRef!=="string"||! /^(settlement|affiliate_settlement):[^:]+$/u.test(raw.sourceRef)||seen.has(raw.sourceRef))throw new BadRequestException("核销结算不能缺失或重复");
  seen.add(raw.sourceRef);
  const amount=money(raw.amountCents,"核销金额");if(amount<=0n)throw new BadRequestException("核销分配金额必须大于零");
  return {sourceRef:raw.sourceRef as string,amountCents:amount.toString()};
 }).sort((a,b)=>a.sourceRef.localeCompare(b.sourceRef));
 if(rows.reduce((sum,r)=>sum+BigInt(r.amountCents),0n)!==total)throw new BadRequestException("核销分配合计必须等于本次真实收付金额");
 return rows;
}
