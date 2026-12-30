import { apiFetch } from "./api-fetch";
import type { CreatePrivateFileDownloadTicketPayload, PrivateFileDownloadTicketReadModel } from "./core-flow-read.api";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type SignedContractKind = "downstream" | "outside_fact" | "upward";
export type SignedSettlementCategory = "progress" | "final";
export interface SignedContractOption {
  kind: SignedContractKind;
  id: string;
  label: string;
  relationship: "inside" | "outside" | "upward";
}
export interface SignedSettlementFile { fileId: string; originalName: string; mimeType: string }
export interface SignedSettlementRow {
  id: string;
  contractId: string;
  contractKind: SignedContractKind;
  number: string | null;
  amountYuan: string | null;
  settlementCategory?: SignedSettlementCategory | null;
  grossAmountYuan?: string | null;
  deductionAmountYuan?: string | null;
  retentionWithheldYuan?: string | null;
  retentionReleasedYuan?: string | null;
  payableAmountYuan?: string | null;
  accountingNote?: string | null;
  state: "draft" | "pending_review" | "returned" | "confirmed";
  revision: number;
  reviewReason: string | null;
  attachments: SignedSettlementFile[];
  canUpdate: boolean;
  canReview: boolean;
  canReadAttachments: boolean;
  selfReview: boolean;
  duplicateNumber?: boolean;
}

export interface SignedSettlementDraft {
  contractId: string;
  contractKind: SignedContractKind;
  number: string;
  amountYuan: string;
  fileIds: string[];
  settlementCategory?: SignedSettlementCategory | null;
  grossAmountYuan?: string | null;
  deductionAmountYuan?: string | null;
  retentionWithheldYuan?: string | null;
  accountingNote?: string | null;
  targetProjectId?: string;
}

const endpoint = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/signed-contract-settlements`;

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  const payload = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, payload);
  throw new Error(extractApiErrorMessage(payload, response.status, fallback, requestId));
}

async function readSettlementJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  await ensureOk(response, "办理结算失败");
  return response.json() as Promise<T>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const requestId = extractResponseRequestId(response.headers, payload);
    throw new Error(extractApiErrorMessage(payload, response.status, "办理结算失败", requestId));
  }
  return payload as T;
}

export const fetchSignedSettlements = (projectId: string) => readSettlementJson<SignedSettlementRow[]>(endpoint(projectId));
export const fetchSignedSettlementContracts = (projectId: string) => readSettlementJson<SignedContractOption[]>(`${endpoint(projectId)}/contracts`);
export const fetchSignedSettlementOverview = (projectId: string, option: SignedContractOption) => {
  const query = new URLSearchParams({ contractKind: option.kind, contractId: option.id });
  return readSettlementJson<{
    name: string;
    party: string;
    counterparty: string;
    confirmedYuan: string;
    retentionWithheldYuan?: string;
    payableYuan?: string;
    canRegister: boolean;
  }>(`${endpoint(projectId)}/contract-overview?${query}`);
};

export function uploadSignedSettlementFile(projectId: string, file: File) {
  const body = new FormData();
  body.append("file", file, file.name);
  return request<{ id: string; originalName: string; mimeType: string }>(`${endpoint(projectId)}/files`, { method: "POST", body });
}

export function saveSignedSettlement(projectId: string, draft: SignedSettlementDraft, existing?: SignedSettlementRow) {
  return existing
    ? request<SignedSettlementRow>(`${endpoint(projectId)}/${encodeURIComponent(existing.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...draft, revision: existing.revision })
    })
    : request<SignedSettlementRow>(endpoint(projectId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft)
    });
}

export const submitSignedSettlement = (projectId: string, row: SignedSettlementRow) =>
  request<SignedSettlementRow>(`${endpoint(projectId)}/${encodeURIComponent(row.id)}/submission`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: row.revision })
  });

export const withdrawSignedSettlement = (projectId: string, row: SignedSettlementRow) =>
  request<SignedSettlementRow>(`${endpoint(projectId)}/${encodeURIComponent(row.id)}/withdrawal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: row.revision })
  });

export const deleteSignedSettlement = (projectId: string, row: SignedSettlementRow) =>
  request<{ id: string; deleted: boolean; state: SignedSettlementRow["state"] }>(
    `${endpoint(projectId)}/${encodeURIComponent(row.id)}?revision=${encodeURIComponent(String(row.revision))}`,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: row.revision })
    }
  );

export const reviewSignedSettlement = (projectId: string, row: SignedSettlementRow, decision: "confirm" | "return", reason: string, confirmationPassword: string) =>
  request<SignedSettlementRow>(`${endpoint(projectId)}/${encodeURIComponent(row.id)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: row.revision, decision, reason, ...(row.selfReview ? { confirmationPassword } : {}) })
  });


export async function readSignedSettlementAttachment(
  projectId: string,
  settlementId: string,
  fileId: string,
  input: CreatePrivateFileDownloadTicketPayload = {}
) {
  const path = `${endpoint(projectId)}/${encodeURIComponent(settlementId)}/attachments/${encodeURIComponent(fileId)}`;
  const file = await request<SignedSettlementFile>(path);
  const ticket = await request<PrivateFileDownloadTicketReadModel>(`${path}/download-ticket`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  if (!ticket.downloadUrl.startsWith(`${path}/download?`) || ticket.downloadUrl.includes("\\")) {
    throw new Error("结算附件访问链接无效，请重新申请");
  }
  const response = await apiFetch(ticket.downloadUrl);
  await ensureOk(response, "读取已签结算附件失败");
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim();
  if (mimeType !== file.mimeType || !["application/pdf", "image/png", "image/jpeg"].includes(mimeType)) {
    throw new Error("结算附件内容格式不符，请核对");
  }
  return { blob: await response.blob(), fileName: ticket.fileName, mimeType: file.mimeType };
}

export interface ConfirmedPaymentSettlement {
  id: string;
  number: string;
  amountYuan: string;
  settlementCategory?: SignedSettlementCategory | null;
  grossAmountYuan?: string | null;
  deductionAmountYuan?: string | null;
  retentionWithheldYuan?: string | null;
  retentionReleasedYuan?: string | null;
  payableAmountYuan?: string | null;
  accountingNote?: string | null;
  confirmedAt: string;
  source: "legacy" | "signed_registration";
  attachmentFileIds: string[];
}

export function fetchSignedSettlementPaymentBasis(projectId: string, contractId: string) {
  const query = new URLSearchParams({ contractKind: "downstream", contractId });
  return readSettlementJson<{
    latestConfirmed: ConfirmedPaymentSettlement | null;
    confirmedHistory: ConfirmedPaymentSettlement[];
    contractAttachmentIds: string[];
    canReadSignedAttachments: boolean;
    canReadContractAttachments?: boolean;
    confirmedYuan: string;
    retentionWithheldYuan?: string;
    payableYuan?: string;
    paymentAgreementText: string | null;
    downstreamCapacity: {
      retentionWithheldYuan?: string;
      payableYuan?: string;
      recordedPaidYuan: string;
      outstandingYuan: string;
      unoccupiedYuan: string;
      wholeCentLimit: string;
      advancePaidYuan: string;
      unsettledAdvanceYuan: string;
      overpayYuan: string;
      abnormalOverpayYuan: string;
      capacityShortfallYuan: string;
      suspended: boolean;
    } | null;
  }>(`${endpoint(projectId)}/payment-basis?${query}`);
}
