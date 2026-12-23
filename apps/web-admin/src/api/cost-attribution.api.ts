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
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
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

async function sendJson<T>(
  path: string,
  method: "POST" | "PATCH",
  body: unknown,
  fallback: string
): Promise<T> {
  const response = await apiFetch(path, {
    method,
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
    throw new Error(extractApiErrorMessage(payload, response.status, fallback, requestId));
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
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${factId}`,
    "POST",
    body,
    "提交成本归属失败"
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
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/review`,
    "POST",
    body,
    "提交成本归属复核失败"
  );
}

export function withdrawCostAttribution(
  projectId: string,
  id: string,
  body: { revision?: number; reason?: string } = {}
) {
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/withdraw`,
    "POST",
    body,
    "撤回成本归属确认失败"
  );
}

export function updateCostAttributionDraft(
  projectId: string,
  id: string,
  body: { companyEntityId: string; reason: string; revision?: number }
) {
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/draft`,
    "PATCH",
    body,
    "保存成本归属草稿失败"
  );
}

export function resubmitCostAttribution(
  projectId: string,
  id: string,
  body: { companyEntityId?: string; reason?: string; revision?: number } = {}
) {
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/resubmit`,
    "POST",
    body,
    "重新提交成本归属确认失败"
  );
}

export function abandonCostAttribution(
  projectId: string,
  id: string,
  body: { revision?: number; reason?: string } = {}
) {
  return sendJson<CostAttributionConfirmation>(
    `/projects/${projectId}/cost-attributions/${id}/abandon`,
    "POST",
    body,
    "放弃成本归属草稿失败"
  );
}
