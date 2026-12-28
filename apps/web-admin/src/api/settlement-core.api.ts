import type {
  ContractBusinessOptionReadModel,
  DraftLedgerView,
  LifecycleLedgerPage,
  SettlementDetailReadModel,
  SettlementWorkbenchLedgerPage,
  SettlementWorkbenchView
} from "@jiangkong/shared-domain";
import type { SettlementSignedDocumentRecordReadModel } from "./settlement-drafts.api";
import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  ConfirmSettlementArchivePayload,
  CreatePrivateFileDownloadTicketPayload,
  GeneratePaymentPdfArchivePayload,
  PrivateFileReadModel,
  SettlementLedgerListReadModel,
  UploadSettlementArchiveFilePayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(path: string, headers?: Record<string, string>, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function downloadWorkbook(
  path: string,
  fallbackFileName: string,
  fallbackError: string,
  headers?: Record<string, string>
): Promise<void> {
  const response = await apiFetch(path, headers ? { headers } : undefined);
  await ensureOk(response, fallbackError);
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : fallbackFileName;
  triggerBlobDownload(blob, fileName);
}

export function fetchSettlementDetail(settlementId: string) {
  return readJson<SettlementDetailReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}`
  );
}

export interface SettlementActionCapabilityReadModel {
  settlementId: string;
  availableActions: string[];
}

export function fetchSettlementActionCapability(settlementId: string) {
  return readJson<SettlementActionCapabilityReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}/capability`
  );
}


export function fetchSettlementContractOptions(projectId: string) {
  return readJson<ContractBusinessOptionReadModel[]>(
    `/contracts/settlement-create-options?projectId=${encodeURIComponent(projectId)}`
  );
}


export function fetchSettlementLedger() {
  return readJson<SettlementLedgerListReadModel>("/settlements");
}

export type SettlementLifecycleLedgerRow = SettlementLedgerListReadModel["rows"][number] & {
  projectId: string;
  settlementId?: string;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  revision?: number;
  lifecycleUpdatedAt?: string;
  abandonedAt?: string | null;
  abandonReason?: string | null;
  copyAvailable?: boolean;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
};

export type SettlementWorkbenchLedgerRow = SettlementLifecycleLedgerRow & {
  status?: string;
};

export type SettlementWorkbenchStatusFilter =
  | "draft"
  | "in_approval"
  | "approval_pending"
  | "approval_rejected"
  | "rejected"
  | "withdrawn"
  | "pending_generation"
  | "approved_pending_archive"
  | "archive_pending"
  | "pending_archive_confirm"
  | "effective"
  | "partially_paid"
  | "paid"
  | "voided"
  | "abandoned";

export type SettlementWorkbenchArchiveStatusFilter =
  | "not_started"
  | "pending_archive"
  | "archived";

export interface SettlementWorkbenchQueryParams {
  keyword?: string;
  projectId?: string;
  status?: SettlementWorkbenchStatusFilter | "";
  archiveStatus?: SettlementWorkbenchArchiveStatusFilter | "";
  sort?: string;
}

export function fetchSettlementLifecycleLedger(
  view: DraftLedgerView,
  page: number,
  pageSize: number
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  return readJson<LifecycleLedgerPage<SettlementLifecycleLedgerRow>>(
    `/settlements/lifecycle-ledger?${query.toString()}`
  );
}

export function fetchSettlementWorkbenchLedger(
  view: SettlementWorkbenchView,
  page: number,
  pageSize: number,
  filters?: SettlementWorkbenchQueryParams
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  if (filters) {
    const keyword = filters.keyword?.trim();
    const projectId = filters.projectId?.trim();
    const status = filters.status?.trim();
    const archiveStatus = filters.archiveStatus?.trim();
    const sort = filters.sort?.trim();
    if (keyword) query.set("keyword", keyword);
    if (projectId) query.set("projectId", projectId);
    if (status) query.set("status", status);
    if (archiveStatus) query.set("archiveStatus", archiveStatus);
    if (sort) query.set("sort", sort);
  }
  return readJson<SettlementWorkbenchLedgerPage<SettlementWorkbenchLedgerRow>>(
    `/settlements/workbench?${query.toString()}`
  );
}

/**
 * 结算工作台台账导出。
 */
export function downloadSettlementLedgerExport(
  filters?: SettlementWorkbenchQueryParams & { view?: SettlementWorkbenchView }
) {
  const query = new URLSearchParams();
  if (filters) {
    const view = filters.view?.trim();
    const keyword = filters.keyword?.trim();
    const projectId = filters.projectId?.trim();
    const status = filters.status?.trim();
    const archiveStatus = filters.archiveStatus?.trim();
    const sort = filters.sort?.trim();
    if (view) query.set("view", view);
    if (keyword) query.set("keyword", keyword);
    if (projectId) query.set("projectId", projectId);
    if (status) query.set("status", status);
    if (archiveStatus) query.set("archiveStatus", archiveStatus);
    if (sort) query.set("sort", sort);
  }
  const search = query.toString();
  return downloadWorkbook(
    search ? `/settlements/ledger-export?${search}` : "/settlements/ledger-export",
    "结算台账.xlsx",
    "导出结算台账失败"
  );
}


function uploadSettlementPrivateFile(
  path: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return postForm<PrivateFileReadModel>(path, form);
}

export function uploadSettlementArchivePrivateFile(
  settlementId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadSettlementPrivateFile(
    `/settlements/${encodeURIComponent(settlementId)}/archive-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}

export function uploadSettlementRecoveryPrivateFile(
  settlementId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadSettlementPrivateFile(
    `/settlements/${encodeURIComponent(settlementId)}/recovery-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}


export function uploadSettlementArchiveFile(
  settlementId: string,
  body: UploadSettlementArchiveFilePayload
) {
  return postJson<unknown>(`/settlements/${settlementId}/archive-files`, body);
}

export function confirmSettlementArchive(
  settlementId: string,
  body: ConfirmSettlementArchivePayload
) {
  return postJson<unknown>(`/settlements/${settlementId}/archive-confirmation`, body);
}

export interface RegenerateSettlementSignedDocumentPayload {
  confirmPureRenderingIssue: true;
  reason: string;
  confirmationPassword: string;
}

export function retrySettlementSignedDocumentGeneration(settlementId: string) {
  return postJson<SettlementSignedDocumentRecordReadModel | null>(
    `/settlements/${encodeURIComponent(settlementId)}/signed-document-generation-retry`
  );
}

export function regenerateSettlementSignedDocument(
  settlementId: string,
  body: RegenerateSettlementSignedDocumentPayload
) {
  return postJson<SettlementSignedDocumentRecordReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}/signed-document-regeneration`,
    body
  );
}


export async function downloadSettlementDraftExcel(settlementId: string): Promise<void> {
  const response = await apiFetch(`/settlements/${settlementId}/draft-excel`);
  await ensureOk(response, "下载结算草稿表格失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${settlementId}-结算单-草稿.xlsx`;
  triggerBlobDownload(blob, fileName);
}

export async function downloadSettlementAttachmentTemplate(
  settlementId: string,
  templateKey: string
): Promise<void> {
  const response = await apiFetch(
    `/settlements/${settlementId}/attachment-templates/${templateKey}/download`
  );
  await ensureOk(response, "下载结算附件模板失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${templateKey}-结算附件模板.xlsx`;
  triggerBlobDownload(blob, fileName);
}

export type DownloadSettlementApprovalPdfPayload = Pick<
  CreatePrivateFileDownloadTicketPayload,
  "confirmationPassword" | "downloadReason"
>;

export async function downloadSettlementLatestApprovalPdf(
  settlementId: string,
  body: DownloadSettlementApprovalPdfPayload = {}
): Promise<void> {
  const response = await apiFetch(`/settlements/${settlementId}/approval-pdf/latest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, "下载结算审批PDF失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${settlementId}-结算单最新.pdf`;
  triggerBlobDownload(blob, fileName);
}


export function generateSettlementPdfArchive(
  settlementId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/settlements/${settlementId}/pdf-generation`, body);
}

