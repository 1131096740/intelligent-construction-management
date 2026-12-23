import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId
} from "./error-message";

export interface CostAttributionCandidate {
  factId: string;
  expenseCashCostLinkId?: string;
  sourceType: string;
  sourceBusinessId?: string | null;
  sourceBusinessCode: string;
  targetPath?: string | null;
  occurredAt: string;
  amountCents: string;
  description: string | null;
  companyName: string;
  activeConfirmationId: string | null;
  activeStatus: string | null;
  cashEvidenceChanged?: boolean;
}

export interface CostAttributionConfirmation {
  id: string;
  factId: string;
  expenseCashCostLinkId?: string;
  attributedAmountCents?: string;
  sourceType?: string | null;
  sourceBusinessId?: string | null;
  factCode: string;
  targetPath?: string | null;
  status: string;
  statusLabel: string;
  companyEntityId: string;
  companyEntityVersionId: string;
  companyName: string;
  reason: string;
  requestedByUserId: string;
  requestedAt: string;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  revision: number;
}

export interface CostAttributionPage {
  candidates: CostAttributionCandidate[];
  confirmations: CostAttributionConfirmation[];
}

async function readJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      extractApiErrorMessage(body, response.status, "读取成本归属失败", extractResponseRequestId(response.headers, body))
    );
  }
  return response.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    let payload: unknown = null;
    try {
      const raw = await response.clone().text();
      const trimmed = raw.trim();
      if (trimmed) {
        try {
          payload = JSON.parse(trimmed);
        } catch {
          payload = trimmed;
        }
      }
    } catch {
      payload = null;
    }
    const requestId = extractResponseRequestId(response.headers, payload);
    throw new Error(extractApiErrorMessage(payload, response.status, "提交成本归属失败", requestId));
  }
  return response.json() as Promise<T>;
}

export function fetchCostAttributions(projectId: string) {
  return readJson<CostAttributionPage>(`/projects/${projectId}/cost-attributions`);
}

export function requestCostAttribution(
  projectId: string,
  factId: string,
  body: { companyEntityId: string; reason: string; idempotencyKey: string; expenseCashCostLinkId?: string }
) {
  return postJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${factId}`,
    body
  );
}

export function reviewCostAttribution(
  projectId: string,
  id: string,
  body: {
    decision: "confirm" | "return";
    revision: number;
    reason?: string;
    password?: string;
  }
) {
  return postJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/review`,
    body
  );
}
