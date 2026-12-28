import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";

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

async function patchJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

export interface UpdateSimpleTakeoverHistoricalInvoicedPayload {
  historicalInvoicedCents?: string;
  historicalInvoicedYuan?: string | number | null;
  reason: string;
}

export interface UpdateSimpleTakeoverHistoricalInvoicedResult {
  takeoverId: string;
  contractId: string;
  projectId: string;
  beforeHistoricalInvoicedCents: string;
  historicalInvoicedCents: string;
  historicalInvoicedYuan: number;
  updatedAt: string;
}

export function updateSimpleTakeoverHistoricalInvoiced(
  takeoverId: string,
  body: UpdateSimpleTakeoverHistoricalInvoicedPayload
) {
  return patchJson<UpdateSimpleTakeoverHistoricalInvoicedResult>(
    `/contract-takeovers/simple/${encodeURIComponent(takeoverId)}/historical-invoiced`,
    body
  );
}
