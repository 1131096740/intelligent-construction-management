import type { Prisma } from "@prisma/client";
import { CONTRACT_RELATIONSHIP_LABELS, downstreamContractRelationship } from "@jiangkong/shared-domain";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";

function readHistoricalUpwardAffiliateName(draftData: unknown): string | null {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) return null;
  const authority = (draftData as Record<string, unknown>).historicalUpwardAuthority;
  if (!authority || typeof authority !== "object" || Array.isArray(authority)) return null;
  const affiliate = (authority as Record<string, unknown>).affiliate;
  if (!affiliate || typeof affiliate !== "object" || Array.isArray(affiliate)) return null;
  const name = (affiliate as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}
/** 仅补充已授权结果的说明，不独立扩大可见范围。所有主体来自业务绑定版本。 */
export async function addContractRelationshipSummaries<T extends {businessType?:string;businessId?:string;contractRelationshipLabel?:string;signingParty?:string;accountingEffect?:string}>(tx:Pick<Prisma.TransactionClient,"contract"|"contractVersion"|"settlement"|"paymentRequest"|"contractTakeover">,items:T[]) {
 const ids=(types:string[])=>[...new Set(items.filter(i=>i.businessId&&types.includes(i.businessType??"")).map(i=>i.businessId!))];
 const [settlements,payments,takeovers]=await Promise.all([
  ids(["settlement"]).length?tx.settlement.findMany({where:{id:{in:ids(["settlement"])}},select:{id:true,contractVersionId:true}}):[],
  ids(["payment_request"]).length?tx.paymentRequest.findMany({where:{id:{in:ids(["payment_request"])}},select:{id:true,contractVersionId:true,paymentSubjectType:true}}):[],
  ids(["contract_takeover"]).length?tx.contractTakeover.findMany({where:{id:{in:ids(["contract_takeover"])}},select:{id:true,contractVersionId:true}}):[]
 ]);
 const linked=new Map<string,string>([
  ...settlements.map(r=>[`settlement:${r.id}`,r.contractVersionId] as [string, string]),
  ...payments.filter((r): r is { id: string; contractVersionId: string; paymentSubjectType: string } => typeof r.contractVersionId === "string").map(r=>[`payment_request:${r.id}`,r.contractVersionId] as [string, string]),
  ...takeovers.map(r=>[`contract_takeover:${r.id}`,r.contractVersionId] as [string, string])
 ]);
 const affiliatePaymentIds = new Set(payments.filter((r) => !r.contractVersionId && r.paymentSubjectType === "affiliate").map((r) => r.id));
 const versionIds=[...ids(["contract_version"]),...linked.values()];
 const contractIds=ids(["contract"]);
 const versions=versionIds.length||contractIds.length?await tx.contractVersion.findMany({where:{OR:[{id:{in:versionIds}},{contractId:{in:contractIds}}]},orderBy:{versionNo:"desc"}}):[];
 for(const item of items){
  if (item.businessType === "payment_request" && item.businessId && affiliatePaymentIds.has(item.businessId)) {
   item.contractRelationshipLabel = CONTRACT_RELATIONSHIP_LABELS.outside;
   item.signingParty = "施工企业";
   item.accountingEffect = "施工企业直接付款需求（非我方出纳出款）；审批额度不等于实付";
   continue;
  }
  const version=versions.find(v=>item.businessType==="contract"?v.contractId===item.businessId:v.id===(item.businessType==="contract_version"?item.businessId:linked.get(`${item.businessType}:${item.businessId}`)));
  const isContract=["contract","contract_version","contract_takeover","settlement","payment_request"].includes(item.businessType??"");
  if(!isContract){if(item.contractRelationshipLabel)continue;item.contractRelationshipLabel="无合同业务";continue;}
  const relationship = downstreamContractRelationship(version??{});
  const isUpward =
    relationship === "upward" ||
    version?.signingSubjectType === "upward" ||
    isHistoricalUpwardDraft((version?.draftData ?? null) as Prisma.JsonValue);
  item.contractRelationshipLabel=CONTRACT_RELATIONSHIP_LABELS[relationship];
  item.signingParty=isUpward
    ? version?.affiliateNameSnapshot ?? readHistoricalUpwardAffiliateName(version?.draftData) ?? "待核对施工企业"
    : version?.signingSubjectType==="affiliate"
      ? version.affiliateNameSnapshot??"待核对施工企业"
      : version?.companyEntityNameSnapshot??"待核对签约主体";
  item.accountingEffect=item.businessType==="payment_request"?"审批额度不等于实付；按原债务核销，付款不新增成本":item.businessType==="settlement"?"确认履约成本及应付；不按合同总额重复计入":"合同承诺；待生效不计入有效金额";
 }
 return items;
}
