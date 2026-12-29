import type {
  ContractLedgerSection,
  ContractRelationship,
  ContractRelationshipLedger,
  ContractRelationshipLedgerRow,
  ContractRelationshipLedgerSourceMode
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
export type PaymentLedgerSourceMode =
  | "company_execution"
  | "legacy_takeover"
  | "affiliate_payment"
  | "proxy_execution"
  | "temp_advance_conversion";

export type RelationshipLedgerSourceMode =
  | ContractRelationshipLedgerSourceMode
  | PaymentLedgerSourceMode;

export type PaymentLedgerVoucherStatus =
  | "uploaded"
  | "pending"
  | "exempt"
  | "not_applicable";

export type ContractRelationshipLedgerRowWithContractId = Omit<ContractRelationshipLedgerRow, "sourceMode"> & {
  contractId?: string | null;
  paymentRequestId?: string | null;
  sourceMode?: RelationshipLedgerSourceMode;
  voucherStatus?: PaymentLedgerVoucherStatus;
  voucherStatusLabel?: string;
};

export interface RelationshipLedgerQuery {
  section: ContractLedgerSection;
  asOf?: string;
  projectId?: string;
  relationship?: ContractRelationship;
  sourceMode?: RelationshipLedgerSourceMode;
  companyEntityId?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
}
export async function fetchContractRelationshipLedger(query: RelationshipLedgerQuery): Promise<ContractRelationshipLedger> {
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => Boolean(v)) as [string, string][]);
  const response = await apiFetch(`/contract-relationship-ledger?${params}`);
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw new Error(extractApiErrorMessage(payload, response.status, "分类台账读取失败，请重试", extractResponseRequestId(response.headers, payload)));
  }
  return response.json() as Promise<ContractRelationshipLedger>;
}

export async function exportContractRelationshipLedger(query: RelationshipLedgerQuery): Promise<Blob> {
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => Boolean(v)) as [string, string][]);
  const response = await apiFetch(`/contract-relationship-ledger/export?${params}`);
  if (!response.ok) throw new Error("分类台账导出失败，请刷新权限和筛选条件后重试");
  return response.blob();
}

export async function fetchContractClassificationPreflight(projectId:string):Promise<{readOnly:true;unprojectedFormalSources:number;checkedFacts:number;unclassifiedExternalDocuments:number;pendingEconomicReviews:number;notice:string;differences:Array<{reference:string;status:string;relationship:string;beforeAmountCents:string|null;beforeAmountYuan?:string|null;afterAmountCents:string|null;afterAmountYuan?:string|null;reason:string}>}>{
 const response=await apiFetch(`/contract-relationship-ledger/preflight?${new URLSearchParams({projectId})}`);const payload=await response.json().catch(()=>null);if(!response.ok)throw new Error(extractApiErrorMessage(payload,response.status,"历史口径预检失败",extractResponseRequestId(response.headers,payload)));return payload;
}
