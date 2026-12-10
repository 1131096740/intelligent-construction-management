import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";

export interface ActiveSessionItem {
  id: string;
  deviceLabel: string;
  ipAddress: string;
  loginAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface ActiveSessionsReadModel {
  sessions: ActiveSessionItem[];
  currentSessionId: string | null;
  availableActions: Array<"revoke_session" | "revoke_other_sessions">;
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    if (typeof data.message === "string") {
      message = formatApiErrorMessage(data.message, response.status, fallback, requestId);
    } else if (Array.isArray(data.message)) {
      message = formatApiErrorMessage(
        data.message.filter((item): item is string => typeof item === "string").join("；"),
        response.status,
        fallback,
        requestId
      );
    } else {
      message = formatApiErrorMessage("", response.status, fallback, requestId);
    }
  } catch {
    message = formatApiErrorMessage(message, response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(message, response.status, code);
}

async function readJson<T>(path: string, fallback: string): Promise<T> {
  const response = await apiFetch(path, { method: "GET" });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown, fallback: string): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function deleteJson<T>(path: string, fallback: string): Promise<T> {
  const response = await apiFetch(path, { method: "DELETE" });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

export function fetchActiveSessions(): Promise<ActiveSessionsReadModel> {
  return readJson<ActiveSessionsReadModel>("/auth/sessions", "读取在线设备会话失败");
}

export function revokeActiveSession(
  sessionId: string
): Promise<{ ok: true; revokedSessionId: string; revokedCurrent: boolean }> {
  return deleteJson<{ ok: true; revokedSessionId: string; revokedCurrent: boolean }>(
    `/auth/sessions/${encodeURIComponent(sessionId)}`,
    "下线指定设备失败"
  );
}

export function revokeOtherActiveSessions(
  refreshToken?: string | null
): Promise<{ ok: true; revokedCount: number; keptSessionId: string }> {
  return postJson<{ ok: true; revokedCount: number; keptSessionId: string }>(
    "/auth/sessions/revoke-others",
    refreshToken ? { refreshToken } : {},
    "下线其他设备失败"
  );
}
