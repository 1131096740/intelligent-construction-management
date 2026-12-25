import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type GlobalInvoiceCapabilities = { read?: boolean; create: boolean; correct: boolean };

export type GlobalInvoiceOption = {
  id: string;
  invoiceType: string;
  identityKind: string;
  invoiceCode: string | null;
  invoiceNumber: string | null;
  externalIdentifier: string | null;
  issueDate: string;
  sellerName: string;
  totalAmountCents: string;
  taxRateSnapshot: string | null;
  direction: string | null;
  owningCompanyEntityId: string | null;
  sourceBusinessType: string;
  status: string;
  fileId: string;
  revision: number;
  allocations: Array<{ id: string; invoiceRecordId: string; amountCents: string; reversesAllocationId: string | null; createdAt: string }>;
};

export type GlobalInvoiceEvidenceRepairImpact = {
  id: string;
  lifecycleEventId: string;
  invoiceRecordId: string;
  allocationId: string;
  projectId: string;
  clearingCaseId: string;
  clearingEventVersionId: string;
  invalidatedAmountCents: string;
  reasonCode: string;
  createdAt: string;
  invalidatedInvoice: Pick<
    GlobalInvoiceOption,
    "id" | "revision" | "invoiceCode" | "invoiceNumber" | "externalIdentifier" | "sellerName" | "totalAmountCents" | "fileId"
  > | null;
  resolution: {
    id: string;
    replacementInvoiceRecordId: string;
    replacementFileId: string;
    reasonCode: string;
    createdAt: string;
  } | null;
};

async function readGlobalInvoiceError(response: Response, fallback: string): Promise<string> {
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  return extractApiErrorMessage(body, response.status, fallback, extractResponseRequestId(response.headers, body));
}

export async function fetchGlobalInvoices() {
  const response = await apiFetch("/global-invoices");
  if (!response.ok) throw new Error(await readGlobalInvoiceError(response, "加载历史全局发票记录失败"));
  return response.json() as Promise<GlobalInvoiceOption[]>;
}

export async function fetchGlobalInvoiceCapabilities() {
  const response = await apiFetch("/global-invoices/capabilities");
  if (!response.ok) throw new Error(await readGlobalInvoiceError(response, "加载历史全局发票权限失败"));
  return response.json() as Promise<GlobalInvoiceCapabilities>;
}

export async function fetchGlobalInvoiceEvidenceRepairImpacts() {
  const response = await apiFetch("/invoice-evidence-repair-impacts");
  if (!response.ok) {
    throw new Error(await readGlobalInvoiceError(response, "加载历史发票证据修复状态失败"));
  }
  return response.json() as Promise<GlobalInvoiceEvidenceRepairImpact[]>;
}
