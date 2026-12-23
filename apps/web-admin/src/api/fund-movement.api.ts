import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type FundMovementKind =
  | "cross_project_payment"
  | "same_project_company_transfer"
  | "temporary_project_fund_use"
  | "temporary_project_fund_return"
  | "company_advance"
  | "company_advance_recovery"
  | "profit_distribution_execution";

export interface FundMovementListItem {
  repaymentBalances?:Array<{originalId:string;remainingCents:string;availableCents:string}>;
  id: string;
  kind: FundMovementKind;
  status: string;
  revision: number;
  sourceProjectId: string;
  beneficiaryProjectId: string;
  sourceCompanyEntityId: string;
  beneficiaryCompanyEntityId: string;
  sourceProjectName?: string | null;
  beneficiaryProjectName?: string | null;
  sourceCompanyName?: string | null;
  beneficiaryCompanyName?: string | null;
  handlerName?: string | null;
  reasonSummary?: string | null;
  sourceDocumentCode?: string | null;
  targetPath?: string | null;
  paymentAmountCents: string;
  projectFundUsedCents: string;
  companyAdvanceCents: string;
  createdAt: string;
  submittedAt: string | null;
  confirmedAt: string | null;
  isAbandoned?: boolean;
  withdrawReason?: string | null;
  canWithdraw?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  legs: Array<{
    id: string;
    legNo: number;
    role: string;
    projectId: string;
    operatingFactId: string | null;
  }>;
}

function errorMessage(response: Response, fallback: string) {
  return response.clone().json()
    .then((body: unknown) => {
      const requestId = extractResponseRequestId(response.headers, body);
      return extractApiErrorMessage(body, response.status, fallback, requestId);
    })
    .catch(() =>
      formatApiErrorMessage(
        `${fallback}：${response.status}`,
        response.status,
        fallback,
        extractResponseRequestId(response.headers)
      )
    );
}

export async function fetchFundMovements() {
  const response = await apiFetch("/fund-movements");
  if (response.ok) return response.json() as Promise<FundMovementListItem[]>;
  throw new Error(await errorMessage(response, "读取资金移动失败"));
}

export async function withdrawFundMovement(
  movementId: string,
  payload: { expectedRevision?: number; idempotencyKey?: string; reason?: string } = {}
) {
  const trimmedReason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  const response = await apiFetch(`/fund-movements/${encodeURIComponent(movementId)}/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(payload.expectedRevision !== undefined ? { expectedRevision: payload.expectedRevision } : {}),
      idempotencyKey: payload.idempotencyKey ?? crypto.randomUUID(),
      ...(trimmedReason ? { reason: trimmedReason } : {})
    })
  });
  if (response.ok) {
    return response.json() as Promise<{ movementId: string; status: string; revision: number }>;
  }
  throw new Error(await errorMessage(response, "撤回资金移动失败"));
}

export async function submitFundMovement(
  movementId: string,
  payload: { expectedRevision: number; idempotencyKey?: string }
) {
  const response = await apiFetch(`/fund-movements/${encodeURIComponent(movementId)}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevision: payload.expectedRevision,
      idempotencyKey: payload.idempotencyKey ?? crypto.randomUUID()
    })
  });
  if (response.ok) {
    return response.json() as Promise<{ movementId: string; status: string; revision: number }>;
  }
  throw new Error(await errorMessage(response, "重新提交资金移动失败"));
}

export async function abandonFundMovement(
  movementId: string,
  payload: { expectedRevision?: number; idempotencyKey?: string; reason?: string } = {}
) {
  const trimmedReason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  const response = await apiFetch(`/fund-movements/${encodeURIComponent(movementId)}/abandon`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(payload.expectedRevision !== undefined ? { expectedRevision: payload.expectedRevision } : {}),
      idempotencyKey: payload.idempotencyKey ?? crypto.randomUUID(),
      ...(trimmedReason ? { reason: trimmedReason } : {})
    })
  });
  if (response.ok) {
    return response.json() as Promise<{ movementId: string; status: string; revision: number }>;
  }
  throw new Error(await errorMessage(response, "放弃资金移动草稿失败"));
}
