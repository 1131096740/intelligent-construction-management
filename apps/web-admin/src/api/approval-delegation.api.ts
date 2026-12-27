import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  ApprovalDelegationDutyScope,
  ApprovalDelegationReadModel,
  ApprovalRuleAssignmentsReadModel,
  CreateApprovalDelegationPayload,
  UserOptionReadModel
} from "./approval-progress.api";

export type {
  ApprovalDelegationDutyScope,
  ApprovalDelegationReadModel,
  ApprovalRuleAssignmentsReadModel,
  CreateApprovalDelegationPayload,
  UserOptionReadModel
} from "./approval-progress.api";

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

async function deleteJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(
    path,
    body !== undefined
      ? {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        }
      : { method: "DELETE" }
  );
  await ensureOk(response, "操作失败");
  return response.json() as Promise<TResponse>;
}

export function listApprovalDelegations() {
  return readJson<ApprovalDelegationReadModel[]>("/approval-delegations");
}

export function fetchApprovalDelegationDutyOptions() {
  return readJson<Array<{value: string; label: string} & ApprovalDelegationDutyScope>>("/approval-delegations/duty-options");
}

export function fetchApprovalDelegationUserOptions(dutyId?: string) {
  return readJson<UserOptionReadModel[]>(`/approval-delegations/user-options${dutyId ? `?dutyId=${encodeURIComponent(dutyId)}` : ""}`);
}

export function createApprovalDelegation(body: CreateApprovalDelegationPayload) {
  return postJson<ApprovalDelegationReadModel>("/approval-delegations", body);
}

export function revokeApprovalDelegation(delegationId: string, reason?: string) {
  const normalizedReason = typeof reason === "string" ? reason.trim() : "";
  const encodedId = encodeURIComponent(delegationId);
  const query = normalizedReason ? `?reason=${encodeURIComponent(normalizedReason)}` : "";
  return deleteJson<ApprovalDelegationReadModel>(
    `/approval-delegations/${encodedId}${query}`,
    normalizedReason ? { reason: normalizedReason } : undefined
  );
}

export function fetchApprovalRuleAssignments(projectId?: string) {
  return readJson<ApprovalRuleAssignmentsReadModel>(`/approval-rule-assignments${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`);
}

export function fetchApprovalDelegationDutyCapability(dutyId: string) {
  return readJson<{canDelegate: boolean; actionKey?: CreateApprovalDelegationPayload["actionKey"]; resourceType?: CreateApprovalDelegationPayload["resourceType"]; resourceId?: string}>(`/approval-delegations/duty-capability?dutyId=${encodeURIComponent(dutyId)}`);
}
export function fetchApprovalDelegationRevokeCapability(id: string) {
  return readJson<{canRevoke: boolean}>(`/approval-delegations/${encodeURIComponent(id)}/revoke-capability`);
}
