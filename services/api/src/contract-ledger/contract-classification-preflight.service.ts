import { normalizeOperatingSourceSnapshot, requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import { CONTRACT_RELATIONSHIP_LABELS,operatingContractRelationship } from "@jiangkong/shared-domain";
const TYPES=["fund_execution_counterparty","contract_economic_review","contract_version","project_affiliate_contract_fact","project_affiliate_settlement_fact","project_upstream_fund_fact","settlement","payment_execution","project_proxy_payment","project_affiliate_payment_fact","contract_proxy_execution","upward_receipt_match"];
function canonical(value:unknown):string{
 if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`;
 if(value&&typeof value==="object")return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>`${JSON.stringify(key)}:${canonical(v)}`).join(",")}}`;
 return JSON.stringify(value);
}

function preflightMoney(value: { numericProtocolVersion?: number; amountCents: bigint | null; amountYuan?: Prisma.Decimal | string | null }) {
 if(value.numericProtocolVersion===2){
  if(value.amountCents!==null||value.amountYuan===undefined)throw new BadRequestException("新版经营事实金额协议不完整，请核对原资料");
  const amountYuan=normalizeBusinessAmount(value.amountYuan===null?null:value.amountYuan.toString());
  return {numericProtocolVersion:2 as const,amountCents:null,amountYuan,amountState:amountYuan===null?"unknown" as const:"known" as const};
 }
 return {numericProtocolVersion:1 as const,amountCents:requireLegacyOperatingCents(value).toString()};
}
function preflightAmountFields(value: Parameters<typeof preflightMoney>[0],side:"before"|"after"){
 const amount=preflightMoney(value);
 return {[`${side}AmountCents`]:amount.amountCents,...(amount.numericProtocolVersion===2?{[`${side}NumericProtocolVersion`]:2,[`${side}AmountYuan`]:amount.amountYuan,[`${side}AmountState`]:amount.amountState}:{})};
}
function preflightFinancial(impacts:Array<Parameters<typeof preflightMoney>[0]&{impactKind:string;direction:string}>){
 return impacts.map(i=>{const amount=preflightMoney(i);return {kind:i.impactKind,direction:i.direction,...(amount.numericProtocolVersion===2?amount:{amount:amount.amountCents})};}).sort((a,b)=>canonical(a).localeCompare(canonical(b)));
}
@Injectable()
export class ContractClassificationPreflightService {
 constructor(private readonly prisma:PrismaService,private readonly visibility:ProjectVisibilityService,private readonly registry:OperatingSourceAdapterRegistry){}
 async inspect(actor:string,projectId:string){
  if(!projectId)throw new BadRequestException("请选择预检项目");
  return this.prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;
   if(!(await this.visibility.visibleProjectIdsInTransaction(tx,actor)).includes(projectId))throw new ForbiddenException("无权预检该项目");
   const roles=(await this.visibility.effectiveRoleKeysByProjectInTransaction(tx,actor,[projectId])).get(projectId)??[];
   if(!roles.some(r=>["contract_director","budget_director","finance_director","project_manager","chairman","general_manager","deputy_general_manager"].includes(r)))throw new ForbiddenException("仅项目负责人及专业主管可查看历史口径预检");
   const facts=await tx.operatingFact.findMany({where:{projectId,status:"confirmed",sourceType:{in:TYPES}},include:{impacts:true},take:10001});
   if(facts.length>10000)throw new BadRequestException("历史范围超过预检上限，请分批核对，不能按部分结果认定完整");
   const differences=[];
   let hasV2=facts.some(f=>f.numericProtocolVersion===2);
   const factCountBySourceType = new Map<string, number>();
   for (const fact of facts) {
    factCountBySourceType.set(fact.sourceType, (factCountBySourceType.get(fact.sourceType) ?? 0) + 1);
   }
   const batchedSnapshotsBySourceType = new Map<string, Map<string, Awaited<ReturnType<ReturnType<OperatingSourceAdapterRegistry["require"]>["readProjectSnapshots"]>>[number]>>();
   for (const [sourceType, count] of factCountBySourceType.entries()) {
    if (count < 2) continue;
    const adapter = this.registry.require(sourceType);
    if (typeof adapter.readProjectSnapshots !== "function") continue;
    try {
     const snapshots = await adapter.readProjectSnapshots(tx, projectId);
     batchedSnapshotsBySourceType.set(
      sourceType,
      new Map(snapshots.map((snapshot) => [snapshot.sourceBusinessId, snapshot]))
     );
    } catch {
     // Fallback to per-fact readSourceSnapshot for this sourceType so individual row diagnostics stay intact.
    }
   }
   for(const fact of facts){
    const adapter=this.registry.require(fact.sourceType);
    try {
     const batched = batchedSnapshotsBySourceType.get(fact.sourceType);
     const source = batched?.has(fact.sourceBusinessId)
      ? batched.get(fact.sourceBusinessId)!
      : await adapter.readSourceSnapshot(tx,{projectId,sourceType:fact.sourceType,sourceBusinessId:fact.sourceBusinessId});
     if(!source){differences.push({reference:fact.sourceBusinessCode,status:"原业务依据缺失",relationship:CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType,fact.sourceSnapshot)],...preflightAmountFields(fact,"before"),afterAmountCents:null,reason:"需要专业核对原单据与已冻结事实，不自动删除或覆盖"});continue;}
     const next=adapter.toOperatingFactInput(source).input;
     if(next.numericProtocolVersion===2)hasV2=true;
     if(canonical(preflightMoney(next))!==canonical(preflightMoney(fact))||canonical(preflightFinancial([...next.impacts]))!==canonical(preflightFinancial(fact.impacts))||canonical(normalizeOperatingSourceSnapshot(next))!==canonical(fact.sourceSnapshot))differences.push({reference:fact.sourceBusinessCode,status:"口径或冻结依据有差异",relationship:CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType,source.sourceSnapshot)],...preflightAmountFields(fact,"before"),...preflightAmountFields(next,"after"),reason:"保留原经营事实；须另行确认映射、更正或接管，不直接重放新口径"});
    }catch{
     differences.push({reference:fact.sourceBusinessCode,status:"资料不足，暂不能推导",relationship:CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType,fact.sourceSnapshot)],...preflightAmountFields(fact,"before"),afterAmountCents:null,reason:"原金额保留；核对签约身份、原版本、归档与接管依据后再处理"});
    }
   }
   const [
    contracts,
    affiliateContracts,
    affiliateSettlements,
    settlements,
    paymentRequests,
    proxyPayments,
    upstreamFunds,
    affiliatePayments,
    contractProxyExecutions,
    upwardReceiptMatches,
    originalCash,
    unclassified,
    unsettledReviews
   ] = await Promise.all([
    tx.contract.findMany({where:{projectId},select:{id:true}}),
    tx.projectAffiliateContractFact.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.projectAffiliateSettlementFact.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.settlement.findMany({where:{projectId,status:{in:["effective","partially_paid","paid"]}},select:{id:true}}),
    tx.paymentRequest.findMany({where:{projectId},select:{id:true}}),
    tx.projectProxyPayment.findMany({where:{projectId,voidedAt:null},select:{id:true}}),
    tx.projectUpstreamFundFact.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.projectAffiliatePaymentFact.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.contractProxyExecution.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.upwardReceiptMatch.findMany({where:{projectId,status:"confirmed"},select:{id:true}}),
    tx.operatingFact.findMany({where:{projectId,status:"confirmed",sourceType:"fund_execution",actualPayerSubjectKind:"construction_enterprise",impacts:{some:{impactKind:"company_project_funds_increase",subjectKind:"participating_company"}}},select:{id:true}}),
    tx.projectAffiliateContractFact.count({where:{projectId,counterpartyVersionId:null}}),
    tx.contractEconomicReview.count({where:{projectId,status:{in:["pending_review","pending_finance"]}}})
   ]);
   const contractIds = contracts.map(r=>r.id);
   const requestIds = paymentRequests.map(r=>r.id);
   const [contractVersions, paymentExecutions] = await Promise.all([
    tx.contractVersion.findMany({where:{contractId:{in:contractIds},effectiveAt:{not:null}},select:{id:true}}),
    tx.paymentExecution.findMany({where:{paymentRequestId:{in:requestIds}},select:{id:true}})
   ]);
   const formalSources=[
    ...contractVersions.map(r=>({type:"contract_version",id:r.id})),
    ...affiliateContracts.map(r=>({type:"project_affiliate_contract_fact",id:r.id})),
    ...affiliateSettlements.map(r=>({type:"project_affiliate_settlement_fact",id:r.id})),
    ...settlements.map(r=>({type:"settlement",id:r.id})),
    ...paymentExecutions.map(r=>({type:"payment_execution",id:r.id})),
    ...proxyPayments.map(r=>({type:"project_proxy_payment",id:r.id})),
    ...upstreamFunds.map(r=>({type:"project_upstream_fund_fact",id:r.id})),
    ...affiliatePayments.map(r=>({type:"project_affiliate_payment_fact",id:r.id})),
    ...contractProxyExecutions.map(r=>({type:"contract_proxy_execution",id:r.id})),
    ...upwardReceiptMatches.map(r=>({type:"upward_receipt_match",id:r.id})),
    ...originalCash.map(r=>({type:"fund_execution_counterparty",id:r.id}))
   ];
   const present=new Set(facts.map(f=>`${f.sourceType}:${f.sourceBusinessId}`));
   const unprojectedFormalSources=formalSources.filter(f=>!present.has(`${f.type}:${f.id}`)).length;
   return {...(hasV2?{numericProtocolVersion:2 as const}:{}),projectId,readAt:new Date().toISOString(),readOnly:true,unprojectedFormalSources,checkedFacts:facts.length,unclassifiedExternalDocuments:unclassified,pendingEconomicReviews:unsettledReviews,differences,notice:"当前为只读预检，不改历史数据、不生成经营记录。相同来源重新汇总也不等同于完成历史更正，正式确认入账前须单独确认。"};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:60000});
 }
}
