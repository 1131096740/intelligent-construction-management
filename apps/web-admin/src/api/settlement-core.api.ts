import type {
  ContractRelationship,
  SettlementDetailReadModel,
  SettlementWorkbenchLedgerPage,
  SettlementWorkbenchView
} from "@jiangkong/shared-domain";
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

export type SettlementWorkbenchUnifiedView =
  | "in_progress"
  | "my_drafts"
  | "returned_for_revision"
  | "ended";

export type SettlementWorkbenchUnifiedStage =
  | "pending_review"
  | "pending_confirm"
  | "legacy_in_progress"
  | "draft"
  | "returned"
  | "ended";

export type SettlementWorkbenchUnifiedStageFilter =
  | "pending_review"
  | "pending_confirm"
  | "legacy_in_progress"
  | "returned_for_revision";

export type SettlementWorkbenchUnifiedRelationship = ContractRelationship;

export type SettlementWorkbenchUnifiedDirection = "positive" | "negative" | "unknown";

export type SettlementWorkbenchUnifiedDirectionFilter = "positive" | "negative";

export type SettlementWorkbenchUnifiedRecordKind =
  | "signed_contract_settlement"
  | "affiliate_settlement_fact"
  | "upstream_owner_settlement"
  | "legacy_settlement";

export type SettlementWorkbenchUnifiedSourceMode =
  | "signed_settlement"
  | "affiliate_settlement_record"
  | "owner_settlement_record"
  | "legacy_system_settlement";

export interface SettlementWorkbenchUnifiedQuery {
  view?: SettlementWorkbenchUnifiedView;
  relationship?: "" | "inside" | "outside" | "upward" | "owner" | "unclassified";
  stage?: "" | SettlementWorkbenchUnifiedStageFilter;
  direction?: "" | SettlementWorkbenchUnifiedDirectionFilter;
  projectId?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface SettlementWorkbenchUnifiedExportQuery
  extends Omit<SettlementWorkbenchUnifiedQuery, "page" | "pageSize"> {
  columns?: string[];
}

export interface SettlementWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: SettlementWorkbenchUnifiedRecordKind | string;
  entityId: string;
  settlementId: string | null;
  sourceMode: SettlementWorkbenchUnifiedSourceMode | string;
  sourceModeLabel: string;
  relationship: SettlementWorkbenchUnifiedRelationship;
  relationshipLabel: string;
  direction: SettlementWorkbenchUnifiedDirection;
  code: string;
  title: string;
  period: string;
  projectId: string;
  projectName: string;
  projectContractingMode: string | null;
  contractKind: string | null;
  contractId: string | null;
  contractNo: string | null;
  contractName: string | null;
  signingParty: string;
  counterparty: string;
  settlementCategory: string | null;
  settlementCategoryLabel: string | null;
  amountCents: string | null;
  amountYuan: string | null;
  amountDisplay: string;
  payableAmountYuan: string | null;
  retentionWithheldYuan: string | null;
  deductionAmountYuan: string | null;
  status: string;
  statusLabel: string;
  bucket: SettlementWorkbenchUnifiedView;
  stage: SettlementWorkbenchUnifiedStage;
  stageLabel: string;
  currentHandlerLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  isMyTurn: boolean;
  returnReason: string | null;
  ownerUserId: string | null;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
  targetPath: string;
  primaryActionLabel: string;
  canDeleteDraft: boolean;
  draftRevision?: number | null;
}

export interface SettlementWorkbenchViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface SettlementWorkbenchStageCounts {
  pending_review: number;
  pending_confirm: number;
  legacy_in_progress: number;
  returned_for_revision: number;
}

export interface SettlementCategoryCounts {
  inside: number;
  outside: number;
  upward: number;
  owner: number;
}

export interface SettlementEffectiveLedgerCrossCount {
  canReadLedger: boolean;
  effectiveTotal: number;
  effectiveByCategory: SettlementCategoryCounts;
  unclassifiedCount: number;
}

export interface SettlementWorkbenchUnifiedResponse {
  items: SettlementWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: SettlementWorkbenchViewCounts;
  stageCounts: SettlementWorkbenchStageCounts;
  effectiveCrossCount: SettlementEffectiveLedgerCrossCount;
}

export interface SettlementLedgerCrossCountsResponse {
  effectiveTotal: number;
  effectiveByCategory: SettlementCategoryCounts;
  unclassifiedCount: number;
  inProgressTotal: number;
  inProgressByStage: {
    pending_review: number;
    pending_confirm: number;
    legacy_in_progress: number;
  };
}

function buildSettlementWorkbenchUnifiedParams(
  query?: SettlementWorkbenchUnifiedQuery & { columns?: string[] }
): URLSearchParams {
  const params = new URLSearchParams();
  if (!query) return params;
  if (query.view) params.set("view", query.view);
  if (query.relationship) params.set("relationship", query.relationship);
  if (query.stage) params.set("stage", query.stage);
  if (query.direction) params.set("direction", query.direction);
  const projectId = query.projectId?.trim();
  const keyword = query.keyword?.trim();
  const dateFrom = query.dateFrom?.trim();
  const dateTo = query.dateTo?.trim();
  const sort = query.sort?.trim();
  if (projectId) params.set("projectId", projectId);
  if (keyword) params.set("keyword", keyword);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  if (sort) params.set("sort", sort);
  if (typeof query.page === "number" && Number.isFinite(query.page) && query.page > 0) {
    params.set("page", String(Math.floor(query.page)));
  }
  if (typeof query.pageSize === "number" && Number.isFinite(query.pageSize) && query.pageSize > 0) {
    params.set("pageSize", String(Math.floor(query.pageSize)));
  }
  if (query.columns?.length) {
    params.set("columns", query.columns.join(","));
  }
  return params;
}

export async function fetchSettlementWorkbenchUnified(
  query?: SettlementWorkbenchUnifiedQuery
): Promise<SettlementWorkbenchUnifiedResponse> {
  const params = buildSettlementWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  const data = await readJson<Partial<SettlementWorkbenchUnifiedResponse> | null>(
    suffix ? `/settlements/workbench-unified?${suffix}` : "/settlements/workbench-unified"
  );
  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    items,
    meta: {
      page: typeof data?.meta?.page === "number" ? data.meta.page : (query?.page ?? 1),
      pageSize: typeof data?.meta?.pageSize === "number" ? data.meta.pageSize : (query?.pageSize ?? 20),
      total: typeof data?.meta?.total === "number" ? data.meta.total : items.length,
      totalPages: typeof data?.meta?.totalPages === "number" ? data.meta.totalPages : (items.length ? 1 : 0)
    },
    viewCounts: {
      in_progress: data?.viewCounts?.in_progress ?? 0,
      my_drafts: data?.viewCounts?.my_drafts ?? 0,
      returned_for_revision: data?.viewCounts?.returned_for_revision ?? 0,
      ended: data?.viewCounts?.ended ?? 0
    },
    stageCounts: {
      pending_review: data?.stageCounts?.pending_review ?? 0,
      pending_confirm: data?.stageCounts?.pending_confirm ?? 0,
      legacy_in_progress: data?.stageCounts?.legacy_in_progress ?? 0,
      returned_for_revision: data?.stageCounts?.returned_for_revision ?? 0
    },
    effectiveCrossCount: {
      canReadLedger: data?.effectiveCrossCount?.canReadLedger === true,
      effectiveTotal: data?.effectiveCrossCount?.effectiveTotal ?? 0,
      effectiveByCategory: {
        inside: data?.effectiveCrossCount?.effectiveByCategory?.inside ?? 0,
        outside: data?.effectiveCrossCount?.effectiveByCategory?.outside ?? 0,
        upward: data?.effectiveCrossCount?.effectiveByCategory?.upward ?? 0,
        owner: data?.effectiveCrossCount?.effectiveByCategory?.owner ?? 0
      },
      unclassifiedCount: data?.effectiveCrossCount?.unclassifiedCount ?? 0
    }
  };
}

export async function fetchSettlementLedgerCrossCounts(
  query?: { projectId?: string }
): Promise<SettlementLedgerCrossCountsResponse> {
  const params = new URLSearchParams();
  const projectId = query?.projectId?.trim();
  if (projectId) params.set("projectId", projectId);
  const suffix = params.toString();
  const data = await readJson<Partial<SettlementLedgerCrossCountsResponse> | null>(
    suffix ? `/settlements/ledger-cross-counts?${suffix}` : "/settlements/ledger-cross-counts"
  );
  return {
    effectiveTotal: data?.effectiveTotal ?? 0,
    effectiveByCategory: {
      inside: data?.effectiveByCategory?.inside ?? 0,
      outside: data?.effectiveByCategory?.outside ?? 0,
      upward: data?.effectiveByCategory?.upward ?? 0,
      owner: data?.effectiveByCategory?.owner ?? 0
    },
    unclassifiedCount: data?.unclassifiedCount ?? 0,
    inProgressTotal: data?.inProgressTotal ?? 0,
    inProgressByStage: {
      pending_review: data?.inProgressByStage?.pending_review ?? 0,
      pending_confirm: data?.inProgressByStage?.pending_confirm ?? 0,
      legacy_in_progress: data?.inProgressByStage?.legacy_in_progress ?? 0
    }
  };
}

export function exportSettlementWorkbenchUnified(
  query?: SettlementWorkbenchUnifiedExportQuery
): Promise<void> {
  const params = buildSettlementWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  return downloadWorkbook(
    suffix ? `/settlements/workbench-unified/export?${suffix}` : "/settlements/workbench-unified/export",
    "结算工作台办理清单.xlsx",
    "导出结算工作台失败"
  );
}

