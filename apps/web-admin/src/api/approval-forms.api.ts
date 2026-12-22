import { apiFetch } from "./api-fetch";
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";

export interface ApprovalDocumentItem {
  id: string;
  businessType: string;
  businessId: string;
  projectId?: string | null;
  title: string;
  code: string;
  applicantName?: string | null;
  handlerName?: string | null;
  submittedAt?: string | null;
  targetPath?: string | null;
  approvedAt: string;
  available: boolean;
  unavailableReason: string | null;
  summary?: {
    subject?: string;
    projectName?: string;
    contractTypeKey?: string;
    handlerName?: string;
    amount?: { label: string; value: string };
    details?: Array<{ label: string; value: string }>;
  };
}

export interface ApprovalDocumentBatchItem {
  businessType: string;
  businessId: string;
  expectedApprovalInstanceId: string;
}

function parsePdfFileName(response: Response, fallback: string): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const fileName = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  return fileName ? decodeURIComponent(fileName) : fallback;
}

async function readApprovalFormErrorMessage(response: Response, fallback: string): Promise<string> {
  const payload = await response.json().catch(() => null) as { message?: unknown; requestId?: unknown } | null;
  const rawMessage = Array.isArray(payload?.message)
    ? payload.message.filter((item): item is string => typeof item === "string" && item.trim().length > 0).join("；")
    : typeof payload?.message === "string"
      ? payload.message
      : "";
  const requestId = extractResponseRequestId(response, payload);
  return formatApiErrorMessage(rawMessage, response.status, fallback, requestId);
}

export async function previewApprovalDocument(item: ApprovalDocumentItem, signal: AbortSignal): Promise<Blob> {
  const path = `/approval-forms/${encodeURIComponent(item.businessType)}/${encodeURIComponent(item.businessId)}/preview`;
  const query = new URLSearchParams({ expectedApprovalInstanceId: item.id });
  const response = await apiFetch(`${path}?${query}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(await readApprovalFormErrorMessage(response, "审批单预览读取失败"));
  return response.blob();
}

export async function downloadRetainedApprovalDocument(item: ApprovalDocumentItem): Promise<{ blob: Blob; fileName: string }> {
  const path = `/approval-forms/${encodeURIComponent(item.businessType)}/${encodeURIComponent(item.businessId)}/retained-download`;
  const query = new URLSearchParams({ expectedApprovalInstanceId: item.id });
  const response = await apiFetch(`${path}?${query}`, { method: "POST", cache: "no-store" });
  if (!response.ok) throw new Error(await readApprovalFormErrorMessage(response, "审批单下载失败"));
  return { blob: await response.blob(), fileName: parsePdfFileName(response, `审批单-${item.code}.pdf`) };
}

export async function batchMergeApprovalDocuments(
  items: ApprovalDocumentBatchItem[]
): Promise<{ blob: Blob; fileName: string }> {
  const response = await apiFetch("/approval-forms/batch-merge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
    cache: "no-store"
  });
  if (!response.ok) {
    throw new Error(await readApprovalFormErrorMessage(response, "批量合并审批单失败"));
  }
  return {
    blob: await response.blob(),
    fileName: parsePdfFileName(response, `批量审批单-${items.length}份.pdf`)
  };
}

export interface ApprovalDocumentListQuery {
  cursor?: string;
  keyword?: string;
  docType?: string;
  projectId?: string;
  applicant?: string;
  dateFrom?: string;
  dateTo?: string;
}

export async function listApprovalDocuments(
  cursorOrQuery?: string | ApprovalDocumentListQuery
): Promise<{ items: ApprovalDocumentItem[]; nextCursor: string | null }> {
  const queryInput: ApprovalDocumentListQuery =
    typeof cursorOrQuery === "string"
      ? { cursor: cursorOrQuery }
      : (cursorOrQuery ?? {});
  const params = new URLSearchParams();
  const cursor = queryInput.cursor?.trim();
  const keyword = queryInput.keyword?.trim();
  const docType = queryInput.docType?.trim();
  const projectId = queryInput.projectId?.trim();
  const applicant = queryInput.applicant?.trim();
  const dateFrom = queryInput.dateFrom?.trim();
  const dateTo = queryInput.dateTo?.trim();
  if (cursor) params.set("cursor", cursor);
  if (keyword) params.set("keyword", keyword);
  if (docType) params.set("docType", docType);
  if (projectId) params.set("projectId", projectId);
  if (applicant) params.set("applicant", applicant);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  const suffix = params.toString();
  const response = await apiFetch(`/approval-forms${suffix ? `?${suffix}` : ""}`);
  if (!response.ok) throw new Error(formatApiErrorMessage("审批单清单读取失败，请重试", response.status, "审批单清单读取失败"));
  return response.json();
}

export async function approvalDocumentCapability(businessType: string, businessId: string, expectedApprovalInstanceId?: string): Promise<{ available: boolean; incomplete?: boolean }> {
  const query = expectedApprovalInstanceId ? `?expectedApprovalInstanceId=${encodeURIComponent(expectedApprovalInstanceId)}` : "";
  const response = await apiFetch(`/approval-forms/${encodeURIComponent(businessType)}/${encodeURIComponent(businessId)}/capability${query}`);
  if (!response.ok) throw new Error("审批单下载权限读取失败，请刷新后重试");
  return response.json();
}
