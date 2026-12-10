import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export const REQUEST_ID_HEADER = "x-request-id";
export const REQUEST_ID_RESPONSE_HEADER = "X-Request-Id";

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{4,64}$/u;

const requestIdStorage = new AsyncLocalStorage<string>();

export interface RequestWithId {
  requestId?: string;
  headers?: Record<string, string | string[] | undefined>;
  method?: string;
  originalUrl?: string;
  url?: string;
}

export function sanitizeIncomingRequestId(raw: unknown): string | undefined {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== "string") return undefined;
  const trimmed = candidate.trim();
  if (!SAFE_REQUEST_ID_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export function generateRequestId(): string {
  return `REQ-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export function resolveRequestId(raw: unknown): string {
  return sanitizeIncomingRequestId(raw) ?? generateRequestId();
}

export function runWithRequestId<T>(requestId: string, callback: () => T): T {
  return requestIdStorage.run(requestId, callback);
}

export function getCurrentRequestId(): string | undefined {
  return requestIdStorage.getStore();
}
