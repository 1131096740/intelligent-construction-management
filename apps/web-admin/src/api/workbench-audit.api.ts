import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import { formatApiErrorMessage } from "./error-message";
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

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
    };
    if (typeof data.code === "string") {
      code = data.code;
    }
    if (typeof data.message === "string") {
      message = formatApiErrorMessage(data.message, response.status, fallback);
    } else if (Array.isArray(data.message)) {
      message = formatApiErrorMessage(data.message.join("；"), response.status, fallback);
    }
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(message, response.status, fallback);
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

export function fetchWorkbenchSummary() {
  return readJson<WorkbenchSummaryReadModel>("/me/workbench-summary");
}

const inFlightWorkItems = new Map<string, Promise<WorkItemsReadModel>>();

export function fetchWorkItems(noticeOffset?: number) {
  const key = noticeOffset === undefined ? "full" : `notice:${noticeOffset}`;
  const existing = inFlightWorkItems.get(key);
  if (existing) return existing;
  const request = readJson<WorkItemsReadModel>(
    "/me/work-items",
    noticeOffset === undefined ? undefined : { "x-work-item-notices": String(noticeOffset) }
  ).finally(() => {
    if (inFlightWorkItems.get(key) === request) inFlightWorkItems.delete(key);
  });
  inFlightWorkItems.set(key, request);
  return request;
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

export function fetchAuditLogs() {
  return readJson<AuditLogListReadModel>("/audit-logs");
}

export function fetchFileDownloadAudits() {
  return readJson<FileDownloadAuditListReadModel>("/audit-logs/file-downloads");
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
