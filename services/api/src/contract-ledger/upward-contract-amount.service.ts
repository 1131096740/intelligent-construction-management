import { UpwardAmountNotificationService } from "./upward-amount-notification.service";
import { upwardAmountRoles } from "./upward-amount-access";
import { recordIndependentApproval } from "../approval/independent-approval-evidence";
import { ledgerApprovalFacts } from "../approval/ledger-approval-facts";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { AuthService } from "../auth/auth.service";
import { AuditService } from "../audit/audit.service";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { acquireFileBusinessBindingTransactionLock,hasNonReceiptBusinessFileBinding } from "../file/file-business-binding";
import { lockEconomicProject,money } from "./contract-economic-coverage";
export async function upwardAmountRevisions(tx:Pick<Prisma.TransactionClient,"upwardContractAmountRevision">,ids:string[],asOf:Date){
 return tx.upwardContractAmountRevision.findMany({where:{contractId:{in:ids},status:"confirmed",effectiveAt:{lte:asOf}},orderBy:[{effectiveAt:"desc"},{confirmedAt:"desc"},{id:"desc"}]});
}
export interface PrepareUpwardAmount {projectId:string;contractId:string;supersedesId?:string;amountNature:"fixed"|"uncapped";amountCents?:string;effectiveAt:string;reason:string;evidenceFileId:string;confirmationPassword:string;idempotencyKey:string}
@Injectable()
export class UpwardContractAmountService {
 constructor(private readonly prisma:PrismaService,private readonly visibility:ProjectVisibilityService,private readonly auth:AuthService,private readonly audit:AuditService,
  @Optional() private readonly notifications?:UpwardAmountNotificationService){}
 private async authorize(tx:Prisma.TransactionClient,actor:string,projectId:string,action:"read"|"prepare"|"confirm"){
  const roles=await upwardAmountRoles(tx,this.visibility,actor,projectId);
  const allowed=action==="confirm"?["contract_director"]:action==="prepare"?["contract_staff","contract_director"]:["contract_staff","contract_director","budget_staff","budget_director","finance_staff","finance_accountant","finance_director","project_manager","chairman","general_manager","deputy_general_manager"];
  if(!roles.some(r=>allowed.includes(r)))throw new ForbiddenException("当前岗位无权办理该动作");
  return roles;
 }
 async list(actor:string,projectId:string){return this.prisma.$transaction(async tx=>{
  const roles=await this.authorize(tx,actor,projectId,"read");
  const contracts=await tx.projectAffiliateCompanyContract.findMany({where:{projectId,status:"confirmed"}});
  const revisions=await tx.upwardContractAmountRevision.findMany({where:{projectId},orderBy:{createdAt:"desc"}});
  return {canReview:roles.includes("contract_director"),canPrepare:roles.some(r=>["contract_staff","contract_director"].includes(r)),contracts:contracts.map(c=>({id:c.id,label:`${c.contractReference} · ${c.companyEntityNameSnapshot}`,amountNature:c.amountNature,amountCents:c.amountCents?.toString()??null})),revisions:revisions.map(r=>({...r,amountCents:r.amountCents?.toString()??null,canConfirm:r.status==="pending_confirm"&&r.recordedByUserId!==actor&&roles.includes("contract_director"),canWithdraw:r.status==="pending_confirm"&&r.recordedByUserId===actor,canEditDraft:r.status==="draft"&&r.recordedByUserId===actor,canResubmit:r.status==="draft"&&r.recordedByUserId===actor,canAbandon:r.status==="draft"&&r.recordedByUserId===actor}))};
 });}
 async prepare(actor:string,input:PrepareUpwardAmount){
  if(!input||typeof input.projectId!=="string"||typeof input.contractId!=="string"||typeof input.reason!=="string"||!input.reason.trim()||input.reason.length>2000||typeof input.evidenceFileId!=="string"||typeof input.idempotencyKey!=="string"||!input.idempotencyKey.trim()||!["fixed","uncapped"].includes(input.amountNature))throw new BadRequestException("请完整填写对上合同金额修订依据");
  const amount=input.amountNature==="fixed"?money(input.amountCents,"修订后完整合同额"):null;
  if(input.amountNature==="uncapped"&&input.amountCents!==undefined)throw new BadRequestException("未约定总额不能同时填写固定金额");
  const date=new Date(input.effectiveAt);if(Number.isNaN(date.getTime())||date>new Date())throw new BadRequestException("请填写已发生的修订生效日期");
  const fingerprint=createHash("sha256").update(JSON.stringify({...input,confirmationPassword:undefined,actor})).digest("hex");
  const hasPreCheckPrisma = typeof (this.prisma as unknown as { upwardContractAmountRevision?: { findUnique?: unknown } })?.upwardContractAmountRevision?.findUnique === "function"
    && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
  if (hasPreCheckPrisma) {
    await this.authorize(this.prisma, actor, input.projectId, "prepare");
    const replay = await this.prisma.upwardContractAmountRevision.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== fingerprint) throw new ConflictException("操作凭据已用于其他修订");
      return { id: replay.id, status: replay.status };
    }
    const contract = await this.prisma.projectAffiliateCompanyContract.findFirst({ where: { id: input.contractId, projectId: input.projectId, status: "confirmed" } });
    if (!contract) throw new BadRequestException("只能追加修订已确认的对上合同");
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
   await this.authorize(tx,actor,input.projectId,"prepare");await lockEconomicProject(tx,input.projectId);
   const replay=await tx.upwardContractAmountRevision.findUnique({where:{idempotencyKey:input.idempotencyKey}});
   if(replay){if(replay.requestFingerprint!==fingerprint)throw new ConflictException("操作凭据已用于其他修订");return {id:replay.id,status:replay.status};}
   const contract=await tx.projectAffiliateCompanyContract.findFirst({where:{id:input.contractId,projectId:input.projectId,status:"confirmed"}});
   if(!contract)throw new BadRequestException("只能追加修订已确认的对上合同");
   const previous=await tx.upwardContractAmountRevision.findFirst({where:{contractId:contract.id,status:"confirmed"},orderBy:[{effectiveAt:"desc"},{confirmedAt:"desc"},{id:"desc"}]});
   if((previous?.id??null)!==(input.supersedesId??null)||date<(previous?.effectiveAt??contract.signedAt))throw new ConflictException("修订依据已变化或日期早于现行版本，请刷新后追加更正");
   if(await tx.upwardContractAmountRevision.count({where:{contractId:contract.id,status:"pending_confirm"}}))throw new ConflictException("该合同已有待确认金额修订，请先处理");
   await acquireFileBusinessBindingTransactionLock(tx);
   const file=await tx.fileObject.findUnique({where:{id:input.evidenceFileId}});
   if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||!file.contentSha256||await hasNonReceiptBusinessFileBinding(tx,[file.id]))throw new BadRequestException("请上传本人持有且未重复绑定的金额修订依据");
   const row=await tx.upwardContractAmountRevision.create({data:{projectId:input.projectId,contractId:contract.id,supersedesId:previous?.id??null,amountNature:input.amountNature,amountCents:amount,effectiveAt:date,reason:input.reason.trim(),evidenceFileId:file.id,evidenceSha256:file.contentSha256,recordedByUserId:actor,idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.upward_amount.prepare",businessType:"upward_contract_amount_revision",businessId:row.id,metadata:{projectId:input.projectId,contractId:contract.id}});
   await this.notifications?.queue(tx,row);
   return {id:row.id,status:row.status};
  });
  void this.notifications?.afterCommit();
  return result;
 }
 async decide(actor:string,id:string,input:{decision:"confirm"|"return";confirmationPassword:string}){
  if(!input||!["confirm","return"].includes(input.decision))throw new BadRequestException("处理动作不正确");
  const hasPreCheckPrisma = typeof (this.prisma as unknown as { upwardContractAmountRevision?: { findUnique?: unknown } })?.upwardContractAmountRevision?.findUnique === "function"
    && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
  if (hasPreCheckPrisma) {
    const initial = await this.prisma.upwardContractAmountRevision.findUnique({ where: { id } });
    if (!initial) throw new NotFoundException("修订不存在");
    await this.authorize(this.prisma, actor, initial.projectId, "confirm");
    if (initial.status === "confirmed" && initial.confirmedByUserId === actor && input.decision === "confirm") return { id, status: initial.status };
    if (initial.status !== "pending_confirm") throw new ConflictException("修订已处理，请刷新");
    if (initial.recordedByUserId === actor) throw new ForbiddenException("修订经办人与确认人须分离");
  }
  const authLike = this.auth as unknown as {
    preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
    assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
  };
  const preparedPassword = typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
    ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword)
    : (await this.auth.confirmPassword(actor, input.confirmationPassword), null);
  return this.prisma.$transaction(async tx=>{
   if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
   const initial=await tx.upwardContractAmountRevision.findUnique({where:{id}});if(!initial)throw new NotFoundException("修订不存在");
   await this.authorize(tx,actor,initial.projectId,"confirm");await lockEconomicProject(tx,initial.projectId);
   const row=await tx.upwardContractAmountRevision.findUniqueOrThrow({where:{id}});
   if(row.status==="confirmed"&&row.confirmedByUserId===actor&&input.decision==="confirm")return {id,status:row.status};
   if(row.status!=="pending_confirm")throw new ConflictException("修订已处理，请刷新");
   if(row.recordedByUserId===actor)throw new ForbiddenException("修订经办人与确认人须分离");
   const file=await tx.fileObject.findUnique({where:{id:row.evidenceFileId}});
   if(input.decision==="confirm"&&(file?.storageStatus!=="active"||file.contentSha256!==row.evidenceSha256))throw new ConflictException("依据文件已变化，请退回核对");
   if(input.decision==="confirm"){const latest=await tx.upwardContractAmountRevision.findFirst({where:{contractId:row.contractId,status:"confirmed"},orderBy:[{effectiveAt:"desc"},{confirmedAt:"desc"},{id:"desc"}]});if((latest?.id??null)!==row.supersedesId)throw new ConflictException("修订前序已经变化，请退回重新核对");}
   const confirmedAt = new Date();
   const signature=input.decision==="confirm"?await snapshotApprovalSignature(tx,actor,{required:true}):null;
   const status=input.decision==="confirm"?"confirmed":"returned";
   await tx.upwardContractAmountRevision.update({where:{id},data:{status,...(signature?{confirmedAt,confirmedByUserId:actor,confirmationSignatureVersionId:signature.versionId}:{})}});
   if (signature) await recordIndependentApproval(tx, { businessType: "upward_contract_amount_revision", businessId: id, applicantUserId: row.recordedByUserId, actorUserId: actor,
     roleKey: "contract_director", nodeName: "合同部主管", signedAt: confirmedAt, form: await ledgerApprovalFacts(tx, "upward_contract_amount_revision", id) });
   await this.audit.record(tx,{actorUserId:actor,action:`contract.upward_amount.${input.decision}`,businessType:"upward_contract_amount_revision",businessId:id,metadata:{projectId:row.projectId,contractId:row.contractId,amountCents:row.amountCents?.toString()??null,amountNature:row.amountNature}});
   return {id,status};
  });
 }
 async withdraw(actor:string,id:string,input?:{reason?:string}){
  const reason=input?.reason?.trim()||null;
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.upwardContractAmountRevision.findUnique({where:{id}});if(!initial)throw new NotFoundException("修订不存在");
   await lockEconomicProject(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "UpwardContractAmountRevision" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.upwardContractAmountRevision.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以撤回待确认的对上合同金额修订");
   if(row.status!=="pending_confirm")throw new ConflictException("该对上合同金额修订已处理或状态已变化，无法撤回");
   await tx.upwardContractAmountRevision.update({where:{id},data:{status:"draft"}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.upward_amount.withdraw",businessType:"upward_contract_amount_revision",businessId:id,metadata:{projectId:row.projectId,contractId:row.contractId,reason}});
   return {id,status:"draft" as const};
  });
 }
 async updateDraft(actor:string,id:string,input:{contractId?:string;supersedesId?:string|null;amountNature?:"fixed"|"uncapped";amountCents?:string|null;effectiveAt?:string;reason?:string;evidenceFileId?:string}){
  return this.saveDraftOrResubmit(actor,id,input,false);
 }
 async resubmitDraft(actor:string,id:string,input?:{contractId?:string;supersedesId?:string|null;amountNature?:"fixed"|"uncapped";amountCents?:string|null;effectiveAt?:string;reason?:string;evidenceFileId?:string}){
  const result=await this.saveDraftOrResubmit(actor,id,input??{},true);
  void this.notifications?.afterCommit();
  return result;
 }
 private async saveDraftOrResubmit(actor:string,id:string,input:{contractId?:string;supersedesId?:string|null;amountNature?:"fixed"|"uncapped";amountCents?:string|null;effectiveAt?:string;reason?:string;evidenceFileId?:string},resubmit:boolean){
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.upwardContractAmountRevision.findUnique({where:{id}});if(!initial)throw new NotFoundException("修订不存在");
   await this.authorize(tx,actor,initial.projectId,"prepare");
   await lockEconomicProject(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "UpwardContractAmountRevision" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.upwardContractAmountRevision.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以编辑或重提该对上合同金额修订草稿");
   if(row.status!=="draft")throw new ConflictException("仅草稿状态的对上合同金额修订可编辑或重提");
   const contractId=input.contractId!==undefined?input.contractId.trim():row.contractId;
   const amountNature=(input.amountNature??row.amountNature) as "fixed"|"uncapped";
   if(!["fixed","uncapped"].includes(amountNature))throw new BadRequestException("合同金额性质不正确");
   const rawAmount=input.amountCents!==undefined?(input.amountCents===null?undefined:input.amountCents):(amountNature==="fixed"?row.amountCents?.toString():undefined);
   const amount=amountNature==="fixed"?money(rawAmount,"修订后完整合同额"):null;
   if(amountNature==="uncapped"&&input.amountCents!==undefined&&input.amountCents!==null&&input.amountCents!=="")throw new BadRequestException("未约定总额不能同时填写固定金额");
   const date=input.effectiveAt!==undefined?new Date(input.effectiveAt):row.effectiveAt;
   if(Number.isNaN(date.getTime())||date>new Date())throw new BadRequestException("请填写已发生的修订生效日期");
   const reason=input.reason!==undefined?input.reason.trim():row.reason;
   if(!reason||reason.length>2000)throw new BadRequestException("请填写修订原因");
   const contract=await tx.projectAffiliateCompanyContract.findFirst({where:{id:contractId,projectId:row.projectId,status:"confirmed"}});
   if(!contract)throw new BadRequestException("只能追加修订已确认的对上合同");
   const previous=await tx.upwardContractAmountRevision.findFirst({where:{contractId:contract.id,status:"confirmed"},orderBy:[{effectiveAt:"desc"},{confirmedAt:"desc"},{id:"desc"}]});
   const expectedSupersedes=input.supersedesId!==undefined?(input.supersedesId||null):(resubmit?(previous?.id??null):row.supersedesId);
   if(resubmit&&(previous?.id??null)!==expectedSupersedes)throw new ConflictException("修订依据已变化，请刷新后核对");
   if(date<(previous?.effectiveAt??contract.signedAt))throw new ConflictException("修订生效日期不能早于现行版本或合同签订日期");
   if(resubmit&&await tx.upwardContractAmountRevision.count({where:{contractId:contract.id,status:"pending_confirm"}}))throw new ConflictException("该合同已有待确认金额修订，请先处理");
   const nextEvidenceFileId=input.evidenceFileId!==undefined?input.evidenceFileId.trim():row.evidenceFileId;
   let evidenceSha256=row.evidenceSha256;
   if(nextEvidenceFileId!==row.evidenceFileId){
    await acquireFileBusinessBindingTransactionLock(tx);
    const file=await tx.fileObject.findUnique({where:{id:nextEvidenceFileId}});
    if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||!file.contentSha256||await hasNonReceiptBusinessFileBinding(tx,[file.id]))throw new BadRequestException("请上传本人持有且未重复绑定的金额修订依据");
    evidenceSha256=file.contentSha256;
   }else{
    const file=await tx.fileObject.findUnique({where:{id:row.evidenceFileId}});
    if(!file||file.uploadedByUserId!==actor||file.storageStatus!=="active"||file.contentSha256!==row.evidenceSha256)throw new ConflictException("原金额修订依据文件已变化，请重新上传");
   }
   const nextStatus=resubmit?"pending_confirm":"draft";
   const fingerprint=createHash("sha256").update(JSON.stringify({projectId:row.projectId,contractId:contract.id,supersedesId:expectedSupersedes,amountNature,amountCents:amount?.toString()??null,effectiveAt:date.toISOString(),reason,evidenceFileId:nextEvidenceFileId,actor})).digest("hex");
   const updated=await tx.upwardContractAmountRevision.update({where:{id},data:{contractId:contract.id,supersedesId:expectedSupersedes,amountNature,amountCents:amount,effectiveAt:date,reason,evidenceFileId:nextEvidenceFileId,evidenceSha256,requestFingerprint:fingerprint,status:nextStatus}});
   await this.audit.record(tx,{actorUserId:actor,action:resubmit?"contract.upward_amount.resubmit":"contract.upward_amount.update_draft",businessType:"upward_contract_amount_revision",businessId:id,metadata:{projectId:row.projectId,contractId:contract.id}});
   if(resubmit)await this.notifications?.queue(tx,updated);
   return {id:updated.id,status:updated.status};
  });
 }
 async abandonDraft(actor:string,id:string,input?:{reason?:string}){
  const reason=input?.reason?.trim()||null;
  return this.prisma.$transaction(async tx=>{
   const initial=await tx.upwardContractAmountRevision.findUnique({where:{id}});if(!initial)throw new NotFoundException("修订不存在");
   await lockEconomicProject(tx,initial.projectId);
   await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "UpwardContractAmountRevision" WHERE "id" = ${id} FOR UPDATE`);
   const row=await tx.upwardContractAmountRevision.findUniqueOrThrow({where:{id}});
   if(row.recordedByUserId!==actor)throw new ForbiddenException("仅原提交人可以放弃该对上合同金额修订草稿");
   if(row.status!=="draft")throw new ConflictException("仅草稿状态的对上合同金额修订可放弃");
   await tx.upwardContractAmountRevision.update({where:{id},data:{status:"abandoned"}});
   await this.audit.record(tx,{actorUserId:actor,action:"contract.upward_amount.abandon_draft",businessType:"upward_contract_amount_revision",businessId:id,metadata:{projectId:row.projectId,contractId:row.contractId,reason}});
   return {id,status:"abandoned" as const};
  });
 }
}
