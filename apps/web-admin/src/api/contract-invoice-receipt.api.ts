import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type ContractInvoiceReceiptEntryKind = "receipt" | "red_offset";
export type ContractInvoiceReceiptInvoiceType =
  | "vat_special"
  | "vat_general"
  | "other_receipt";

export interface ContractInvoiceReceiptWarning {
  code: "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT" | "DUPLICATE_INVOICE_NUMBER";
  message: string;
}

export interface ContractInvoiceReceiptAttachmentView {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ContractInvoiceReceiptReversalRefView {
  id: string;
  invoiceNumber: string | null;
  invoiceDate: string;
  amountCents: string;
}

export interface ContractInvoiceReceiptItemView {
  id: string;
  projectId: string;
  contractId: string;
  companyEntityId: string | null;
  entryKind: ContractInvoiceReceiptEntryKind;
  invoiceType: ContractInvoiceReceiptInvoiceType;
  invoiceNumber: string | null;
  invoiceDate: string;
  amountCents: string;
  taxRateBps: number | null;
  taxAmountCents: string | null;
  sellerName: string | null;
  note: string | null;
  attachmentFileId: string | null;
  attachment: ContractInvoiceReceiptAttachmentView | null;
  reversesReceiptId: string | null;
  reversesReceipt: ContractInvoiceReceiptReversalRefView | null;
  reversedAmountCents: string;
  remainingReversibleCents: string;
  activeRedOffsetCount: number;
  status: "active" | "voided";
  canVoid: boolean;
  voidBlockedReason: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface ContractLegacyInvoiceItemView {
  id: string;
  issueDate: string;
  invoiceNumber: string | null;
  invoiceType: string;
  isRedInvoice: boolean;
  amountCents: string;
}

export interface ContractInvoiceReceiptLedgerView {
  contractId: string;
  projectId: string;
  isUpwardContract: boolean;
  isEligibleForReceipt: boolean;
  ineligibleReason: string | null;
  confirmedTakeoverId: string | null;
  effectiveContractAmountCents: string | null;
  historicalInvoicedCents: string;
  activeReceiptsNetCents: string;
  legacyInvoiceRecordCents: string;
  totalInvoicedCents: string;
  canCreate: boolean;
  canVoid: boolean;
  canEditHistoricalInvoiced: boolean;
  items: ContractInvoiceReceiptItemView[];
  legacyInvoices: ContractLegacyInvoiceItemView[];
}

export interface CreateContractInvoiceReceiptPayload {
  entryKind?: ContractInvoiceReceiptEntryKind;
  invoiceType?: ContractInvoiceReceiptInvoiceType;
  invoiceNumber?: string | null;
  invoiceDate: string;
  amountCents: string;
  taxRateBps?: number | null;
  taxAmountCents?: string | null;
  sellerName?: string | null;
  note?: string | null;
  attachmentFileId?: string | null;
  reversesReceiptId?: string | null;
}

export interface ContractInvoiceReceiptSummaryCents {
  historicalInvoicedCents: string;
  activeReceiptsNetCents: string;
  legacyInvoiceRecordCents: string;
  totalInvoicedCents: string;
}

export interface CreateContractInvoiceReceiptResult {
  receipt: ContractInvoiceReceiptItemView;
  warnings: ContractInvoiceReceiptWarning[];
  summary: ContractInvoiceReceiptSummaryCents;
}

export interface VoidContractInvoiceReceiptPayload {
  voidReason: string;
}

export interface VoidContractInvoiceReceiptResult {
  receipt: ContractInvoiceReceiptItemView;
  summary: ContractInvoiceReceiptSummaryCents;
}

export interface UploadedContractInvoiceReceiptFile {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

const enc = encodeURIComponent;

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers);
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers, data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    message = formatApiErrorMessage(message, response.status, fallback, requestId);
  }
  throw new CoreFlowApiError(message, response.status, code);
}

export async function fetchContractInvoiceReceipts(
  contractId: string
): Promise<ContractInvoiceReceiptLedgerView> {
  const response = await apiFetch(`/contracts/${enc(contractId)}/invoice-receipts`);
  await ensureOk(response, "读取合同收票台账失败");
  return response.json() as Promise<ContractInvoiceReceiptLedgerView>;
}

export async function createContractInvoiceReceipt(
  contractId: string,
  payload: CreateContractInvoiceReceiptPayload
): Promise<CreateContractInvoiceReceiptResult> {
  const response = await apiFetch(`/contracts/${enc(contractId)}/invoice-receipts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensureOk(response, payload.entryKind === "red_offset" ? "红冲收票登记失败" : "收票登记失败");
  return response.json() as Promise<CreateContractInvoiceReceiptResult>;
}

export async function voidContractInvoiceReceipt(
  contractId: string,
  receiptId: string,
  payload: VoidContractInvoiceReceiptPayload
): Promise<VoidContractInvoiceReceiptResult> {
  const response = await apiFetch(
    `/contracts/${enc(contractId)}/invoice-receipts/${enc(receiptId)}/void`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "作废收票记录失败");
  return response.json() as Promise<VoidContractInvoiceReceiptResult>;
}

export async function uploadContractInvoiceReceiptFile(
  contractId: string,
  file: File
): Promise<UploadedContractInvoiceReceiptFile> {
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch(`/contracts/${enc(contractId)}/invoice-receipts/files`, {
    method: "POST",
    body: form
  });
  await ensureOk(response, "上传发票附件失败");
  return response.json() as Promise<UploadedContractInvoiceReceiptFile>;
}

export async function fetchContractInvoiceReceiptAttachmentBlob(
  contractId: string,
  receiptId: string,
  download = false
): Promise<Blob> {
  const response = await apiFetch(
    `/contracts/${enc(contractId)}/invoice-receipts/${enc(receiptId)}/attachment${download ? "?download=1" : ""}`
  );
  await ensureOk(response, "读取发票附件失败");
  return response.blob();
}
