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
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  ConfirmSettlementArchivePayload,
  CreatePrivateFileDownloadTicketPayload,
  GeneratePaymentPdfArchivePayload,
  LedgerExportQueryParams,
  PrivateFileReadModel,
  SettlementLedgerListReadModel,
  UploadSettlementArchiveFilePayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    if (typeof data.message === "string") {
      message = formatApiErrorMessage(data.message, response.status, fallback, requestId);
    } else if (Array.isArray(data.message)) {
      message = formatApiErrorMessage(data.message.join("；"), response.status, fallback, requestId);
    } else {
      message = formatApiErrorMessage("", response.status, fallback, requestId);
    }
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(message, response.status, fallback, requestId);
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
 * @deprecated 旧 `Settlement` 台账导出，仅用于历史数据兼容。
 * 正式结算台账请使用 {@link downloadSignedSettlementLedgerExport}。
 */
export function downloadSettlementLedgerExport() {
  return downloadWorkbook(
    "/settlements/ledger-export",
    "结算台账.xlsx",
    "导出结算台账失败"
  );
}

export type SignedSettlementLedgerRow = {
  id: string;
  settlementId: string;
  settlementNo: string;
  confirmationNo: string | null;
  contractKind: string;
  contractKindLabel: string;
  relationship: string;
  relationshipLabel: string;
  contractName: string;
  projectId: string;
  project: string;
  signingParty: string;
  counterparty: string;
  amountYuan: string | null;
  amount: string;
  amountKnown: boolean;
  confirmedAt: string | null;
  confirmedDate: string | null;
  confirmedAtText: string;
  ownerName?: string;
  reviewerName: string;
  status: string;
  statusLabel: string;
  updatedAt: string;
};

export interface SignedSettlementLedgerPage {
  rows: SignedSettlementLedgerRow[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  summary: {
    total: number;
    knownAmountRows: number;
    unknownAmountRows: number;
    totalAmountYuan: string | null;
    projectCount: number;
    latestConfirmedAt: string | null;
  };
  filters: {
    projectId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    status: string | null;
    keyword: string | null;
  };
  columns: Array<{ key: string; header: string; required: boolean }>;
}

/** 正式结算台账：只读已复核 `SignedContractSettlement`（跨项目入账）。 */
export function fetchSignedSettlementLedger(
  query: LedgerExportQueryParams & { page?: number; pageSize?: number } = {}
) {
  const params = new URLSearchParams();
  if (query.projectId) params.set("projectId", query.projectId);
  if (query.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query.dateTo) params.set("dateTo", query.dateTo);
  if (query.status) params.set("status", query.status);
  if (query.keyword) params.set("keyword", query.keyword);
  if (query.sort) params.set("sort", query.sort);
  if (query.columns?.length) params.set("columns", query.columns.join(","));
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
  const suffix = params.toString();
  return readJson<SignedSettlementLedgerPage>(
    suffix ? `/settlements/signed-ledger?${suffix}` : "/settlements/signed-ledger"
  );
}

export function downloadSignedSettlementLedgerExport(query?: LedgerExportQueryParams) {
  const params = new URLSearchParams();
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query?.dateTo) params.set("dateTo", query.dateTo);
  if (query?.status) params.set("status", query.status);
  if (query?.keyword) params.set("keyword", query.keyword);
  if (query?.sort) params.set("sort", query.sort);
  if (query?.columns?.length) params.set("columns", query.columns.join(","));
  const suffix = params.toString();
  return suffix
    ? downloadWorkbook(
        `/settlements/signed-ledger-export?${suffix}`,
        "已签结算台账.xlsx",
        "导出已签结算台账失败"
      )
    : downloadWorkbook(
        "/settlements/signed-ledger-export",
        "已签结算台账.xlsx",
        "导出已签结算台账失败"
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

export async function downloadSettlementLatestApprovalPdf(
  settlementId: string,
  body: CreatePrivateFileDownloadTicketPayload = {}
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

