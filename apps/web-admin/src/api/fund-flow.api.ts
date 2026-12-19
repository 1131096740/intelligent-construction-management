import { apiFetch } from "./api-fetch";
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";
function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export type FundFlowType =
  | "receipt"
  | "payment"
  | "transfer_in"
  | "transfer_out"
  | "refund";

export type FundFlowSort =
  | "occurredAt:desc"
  | "occurredAt:asc"
  | "createdAt:desc"
  | "createdAt:asc"
  | "amount:desc"
  | "amount:asc";

export interface FundFlowFilters {
  projectId?: string;
  companyEntityId?: string;
  dateFrom?: string;
  dateTo?: string;
  type?: FundFlowType | null;
  keyword?: string;
  sort?: FundFlowSort;
  page?: number;
  pageSize?: number;
}

export interface FundFlowRow {
  id: string;
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  occurredAt: string;
  createdAt?: string;
  holderKind: string;
  holderId: string;
  holderName: string;
  direction: "in" | "out";
  directionLabel: string;
  type: FundFlowType;
  typeLabel: string;
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceTypeLabel: string;
  sourceBusinessCode: string;
  description: string | null;
  handlerName?: string | null;
  counterpartyName?: string | null;
  paymentRequestId?: string | null;
  targetPath?: string | null;
}

export interface FundFlowPage {
  rows: FundFlowRow[];
  summary: {
    inflowCents: string;
    outflowCents: string;
    refundCents: string;
    rowCount: number;
  };
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  filters: {
    projectId: string | null;
    companyEntityId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    type: FundFlowType | null;
  };
}

function queryString(filters: FundFlowFilters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, String(value));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

function parseFundFlowErrorResponse(rawBody: string): {
  message: string;
  body: unknown;
} {
  const trimmed = rawBody.trim();
  if (!trimmed) return { message: "", body: undefined };
  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown; errors?: unknown };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return { message: parsed.message.trim(), body: parsed };
    }
    if (Array.isArray(parsed.message)) {
      const joined = parsed.message
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((item) => item.trim())
        .join("；");
      if (joined) return { message: joined, body: parsed };
    }
    if (Array.isArray(parsed.errors)) {
      const joined = parsed.errors
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((item) => item.trim())
        .join("；");
      if (joined) return { message: joined, body: parsed };
    }
    return { message: "", body: parsed };
  } catch {
    return { message: trimmed, body: undefined };
  }
}

async function throwFundFlowResponseError(response: Response, fallback: string): Promise<never> {
  const rawBody = await response.text().catch(() => "");
  const parsed = parseFundFlowErrorResponse(rawBody);
  const requestId = extractResponseRequestId(response, parsed.body);
  throw new Error(formatApiErrorMessage(parsed.message, response.status, fallback, requestId));
}

export async function fetchFundFlows(filters: FundFlowFilters = {}) {
  const response = await apiFetch(`/fund-flows${queryString(filters)}`);
  if (!response.ok) {
    await throwFundFlowResponseError(response, "读取资金流水失败");
  }
  return response.json() as Promise<FundFlowPage>;
}

export async function downloadFundFlowExport(filters: FundFlowFilters = {}) {
  const response = await apiFetch(`/fund-flows/export${queryString(filters)}`);
  if (!response.ok) {
    await throwFundFlowResponseError(response, "导出资金流水失败");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  saveBlob(
    blob,
    match ? decodeURIComponent(match[1]) : "资金流水.xlsx"
  );
}
