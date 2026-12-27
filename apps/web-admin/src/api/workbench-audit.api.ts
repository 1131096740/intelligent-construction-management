import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  ArchiveListReadModel,
  AuditLogListReadModel,
  FileDownloadAuditListReadModel,
  WorkItemReadModel,
  WorkItemsReadModel,
  WorkbenchSummaryReadModel
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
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
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(
  path: string,
  headers?: Record<string, string>,
  options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent" | "cache">
): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

export function fetchWorkbenchSummary() {
  return readJson<WorkbenchSummaryReadModel>("/me/workbench-summary");
}

export interface FetchWorkItemsOptions {
  noticeOffset?: number;
  fresh?: boolean;
}

export function fetchWorkItems(noticeOffsetOrOptions?: number | FetchWorkItemsOptions) {
  const options: FetchWorkItemsOptions =
    typeof noticeOffsetOrOptions === "number"
      ? { noticeOffset: noticeOffsetOrOptions }
      : (noticeOffsetOrOptions ?? {});
  const path = options.fresh ? "/me/work-items?fresh=1" : "/me/work-items";
  const headers =
    options.noticeOffset === undefined
      ? undefined
      : { "x-work-item-notices": String(options.noticeOffset) };
  return readJson<WorkItemsReadModel>(
    path,
    headers,
    options.fresh ? { cache: "no-store" } : undefined
  );
}

export function fetchWorkItemNoticeKeys(version: string, after?: string) {
  const query = new URLSearchParams({ version, ...(after ? { after } : {}) });
  return readJson<{ version: string; keys: string[]; nextCursor: string | null }>(`/me/work-item-notice-keys?${query}`);
}

export function fetchWorkItemNoticeDetails(version: string, keys: string[]) {
  const query = new URLSearchParams({ version, keys: keys.join(",") });
  return readJson<{ version: string; items: WorkItemReadModel[] }>(`/me/work-item-notice-details?${query}`);
}

export interface DraftRetentionPreviewReadModel {
  generatedAt: string;
  mode: "preview_only";
  executionAllowed: false;
  policyVersion: string;
  totalCandidateCount: number;
  categories: Array<{
    key: string;
    label: string;
    retentionDays: number;
    candidateCount: number;
    oldestCandidateAt: string | null;
    rule: string;
  }>;
  fileScanTruncated: boolean;
  notice: string;
}

export function fetchDraftRetentionPreview() {
  return readJson<DraftRetentionPreviewReadModel>("/draft-retention/preview");
}

export interface AuditLogQueryParams {
  limit?: number;
  page?: number;
  pageSize?: number;
  projectId?: string;
  keyword?: string;
  actionCategory?: "all" | "login" | "approval" | "file" | "security";
  actor?: string;
  action?: string;
  businessType?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export interface FileDownloadAuditQueryParams {
  limit?: number;
  page?: number;
  pageSize?: number;
  projectId?: string;
  keyword?: string;
  actor?: string;
  fileName?: string;
  downloadReason?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export interface AuditLogProjectContext {
  id: string;
  code: string;
  name: string;
}

export type AuditLogPageResponse = AuditLogListReadModel & {
  total?: number;
  page?: number;
  pageSize?: number;
  project?: AuditLogProjectContext;
};

export type FileDownloadAuditPageResponse = FileDownloadAuditListReadModel & {
  total?: number;
  page?: number;
  pageSize?: number;
  project?: AuditLogProjectContext;
};

function appendAuditQueryParams(params: URLSearchParams, query?: object) {
  if (!query) return;
  for (const [key, rawValue] of Object.entries(query)) {
    if (rawValue === undefined || rawValue === null) continue;
    const text = String(rawValue).trim();
    if (!text) continue;
    if (key === "actionCategory" && text === "all") continue;
    params.set(key, text);
  }
}

export function fetchAuditLogs(query?: AuditLogQueryParams) {
  const params = new URLSearchParams();
  appendAuditQueryParams(params, query);
  const suffix = params.size ? `?${params.toString()}` : "";
  return readJson<AuditLogPageResponse>(`/audit-logs${suffix}`);
}

export function fetchFileDownloadAudits(query?: FileDownloadAuditQueryParams) {
  const params = new URLSearchParams();
  appendAuditQueryParams(params, query);
  const suffix = params.size ? `?${params.toString()}` : "";
  return readJson<FileDownloadAuditPageResponse>(`/audit-logs/file-downloads${suffix}`);
}

export interface ArchiveSearchFilters {
  project?: string;
  contract?: string;
  counterparty?: string;
  documentType?: string;
  archiveStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  keyword?: string;
  limit?: number;
}

export function fetchArchives(filters: ArchiveSearchFilters = {}) {
  const params = new URLSearchParams();
  const project = filters.project?.trim();
  const contract = filters.contract?.trim();
  const counterparty = filters.counterparty?.trim();
  const documentType = filters.documentType?.trim();
  const archiveStatus = filters.archiveStatus?.trim();
  const dateFrom = filters.dateFrom?.trim();
  const dateTo = filters.dateTo?.trim();
  const keyword = filters.keyword?.trim();
  if (project) params.set("project", project);
  if (contract) params.set("contract", contract);
  if (counterparty) params.set("counterparty", counterparty);
  if (documentType) params.set("documentType", documentType);
  if (archiveStatus) params.set("archiveStatus", archiveStatus);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  if (keyword) params.set("keyword", keyword);
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));
  const suffix = params.size ? `?${params.toString()}` : "";
  return readJson<ArchiveListReadModel>(`/archives${suffix}`);
}
