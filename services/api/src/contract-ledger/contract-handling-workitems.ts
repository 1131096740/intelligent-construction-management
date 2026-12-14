import { workItemNoticeAt } from "../me/work-item-notice-order";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import type {Prisma} from "@prisma/client";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import type { PrismaService } from "../database/prisma.service";
import { canReviewPendingBankVerification } from "./contract-bank-verification-access";
import type {WorkItem} from "../me/me.service";
async function loadUserNames(tx: Prisma.TransactionClient, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (!unique.length || typeof tx.user?.findMany !== "function") return new Map();
  const users = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map(user => [user.id, user.name]));
}

export async function contractHandlingWorkItems(tx:Prisma.TransactionClient,actor:string,scopes:Array<{projectId:string;roleKeys:readonly string[]}>,names:Map<string,string>):Promise<WorkItem[]>{
 const finance=scopes.filter(s=>s.roleKeys.includes("finance_director")).map(s=>s.projectId),contracts=scopes.filter(s=>s.roleKeys.includes("contract_director")).map(s=>s.projectId);
 const pending:Array<{row:{id:string;projectId:string|null;createdAt:Date;updatedAt?:Date};applicantUserId?:string|null;type:string;title:string;label:string;section:string}>=[];
 if(contracts.length||finance.length){
  const reviews=await tx.contractEconomicReview.findMany({where:{preparedByUserId:{not:actor},OR:[{projectId:{in:contracts},status:"pending_review"},{projectId:{in:finance},status:"pending_finance",contractReviewedById:{not:actor}}]}});
  for(const row of reviews)pending.push({row,applicantUserId:row.preparedByUserId,type:"contract_economic_review",title:row.status==="pending_finance"?"履约重复财务复核":"履约范围合同复核",label:"关联文书履约复核",section:"contracts"});
 }
 if(contracts.length)for(const row of await tx.upwardContractAmountRevision.findMany({where:{projectId:{in:contracts},status:"pending_confirm",recordedByUserId:{not:actor}}}))pending.push({row,applicantUserId:row.recordedByUserId,type:"upward_contract_amount_revision",title:"确认对上合同金额修订",label:"对上（施工企业—我方）",section:"contracts"});
 if(finance.length){
  const visibility=new ProjectVisibilityService(tx as PrismaService);
  for(const row of await tx.contractBankVerificationRequest.findMany({where:{projectId:{in:finance},status:"pending_confirm",
    recordedByUserId:{not:actor}},select:{id:true,projectId:true,status:true,recordedByUserId:true,createdAt:true}})){
    if(await canReviewPendingBankVerification(tx,visibility,actor,row))pending.push({row,applicantUserId:row.recordedByUserId,type:"contract_bank_verification",title:"独立核验账户及银行流水",label:"实际资金核验",section:"payments"});
  }
  for(const row of await tx.contractProxyExecution.findMany({where:{projectId:{in:finance},status:"pending_confirm",recordedByUserId:{not:actor}}})){const snapshot=row.frozenSource as {contractRelationship?:string};pending.push({row,applicantUserId:row.recordedByUserId,type:"contract_proxy_execution",title:"确认代付、退款或归还",label:snapshot.contractRelationship==="inside"?"表内（我方签约）":"表外（施工企业签约）",section:"payments"});}
  for(const row of await tx.upwardReceiptMatch.findMany({where:{projectId:{in:finance},status:"pending_confirm",recordedByUserId:{not:actor}}}))pending.push({row,applicantUserId:row.recordedByUserId,type:"upward_receipt_match",title:"确认对上到账核销",label:"对上（施工企业—我方）",section:"receipts"});
 }
 const userNames=await loadUserNames(tx,pending.map(entry=>entry.applicantUserId));
 return pending.map(({row,applicantUserId,type,title,label,section})=>({[workItemNoticeAt]:row.updatedAt??row.createdAt,id:`${type}:${row.id}`,type:"approval",actionGroup:"review",businessType:type,businessId:row.id,projectId:row.projectId??undefined,projectName:names.get(row.projectId??"")??"所属项目",businessCode:title,title,amountText:"详见复核依据",currentNode:title,stayedText:`登记于 ${chinaDateOnly(row.createdAt)}`,nextAction:"查看依据并独立复核",targetPath:`/合同工作台?projectId=${encodeURIComponent(row.projectId??"")}&ledgerSection=${section}`,tone:"warning",contractRelationshipLabel:label,accountingEffect:"确认后按原业务依据入账，不能重复确认成本或资金",applicantName:(applicantUserId?userNames.get(applicantUserId):undefined)??"经办人",canHandle:true}));
}
