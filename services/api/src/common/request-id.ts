import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";

export const REQUEST_ID_HEADER = "x-request-id";
export const REQUEST_ID_RESPONSE_HEADER = "X-Request-Id";

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{4,64}$/u;
const MAX_USER_AGENT_LENGTH = 256;
const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export interface RequestContext {
  requestId: string;
  ipAddress?: string;
  userAgent?: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestContext>();

export interface RequestWithId {
  requestId?: string;
  clientIp?: string;
  clientUserAgent?: string;
  ip?: string;
  socket?: { remoteAddress?: string };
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

function hasControlCharacters(value: string): boolean {
  return /\p{Cc}/u.test(value);
}

function normalizeIpLiteral(raw: unknown): string | undefined {
  const candidate = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (typeof candidate !== "string") return undefined;
  if (hasControlCharacters(candidate)) return undefined;
  const trimmed = candidate.trim();
  if (!trimmed) return undefined;
  const stripped = trimmed.startsWith("::ffff:") && isIP(trimmed.slice(7)) === 4
    ? trimmed.slice(7)
    : trimmed;
  return isIP(stripped) ? stripped : undefined;
}

function isLoopbackIp(ip: string): boolean {
  return LOOPBACK_PEERS.has(ip);
}

function extractForwardedForIp(raw: unknown): string | undefined {
  const candidate = Array.isArray(raw) ? raw.join(",") : raw;
  if (typeof candidate !== "string" || hasControlCharacters(candidate)) return undefined;
  // Walk right-to-left because Nginx appends $remote_addr on the right (`$proxy_add_x_forwarded_for`).
  // Skip trailing loopback proxy hops so client-injected left-side entries cannot spoof the IP.
  const parts = candidate.split(",");
  let rightmostValidIp: string | undefined;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i] ?? "";
    if (!part.trim()) return rightmostValidIp;
    const normalized = normalizeIpLiteral(part);
    if (!normalized) return rightmostValidIp;
    if (!rightmostValidIp) rightmostValidIp = normalized;
    if (!isLoopbackIp(normalized)) return normalized;
  }
  return rightmostValidIp;
}

/**
 * Extract the real client IP safely behind our local loopback Nginx reverse proxy.
 * Only trusts X-Real-IP / X-Forwarded-For when the direct TCP peer is loopback
 * (127.0.0.1, ::1, ::ffff:127.0.0.1); public/direct peers cannot spoof these headers.
 */
export function extractClientIp(request?: RequestWithId | null): string | undefined {
  if (!request) return undefined;
  const rawPeer = request.socket?.remoteAddress ?? request.ip;
  const isLoopbackPeer = typeof rawPeer === "string" && LOOPBACK_PEERS.has(rawPeer.trim());

  if (isLoopbackPeer) {
    const realIp = normalizeIpLiteral(request.headers?.["x-real-ip"]);
    if (realIp) return realIp;
    const forwardedIp = extractForwardedForIp(request.headers?.["x-forwarded-for"]);
    if (forwardedIp) return forwardedIp;
  }

  return normalizeIpLiteral(rawPeer) ?? normalizeIpLiteral(request.ip);
}

export function normalizeUserAgent(raw: unknown): string | undefined {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== "string") return undefined;
  const cleaned = candidate.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_USER_AGENT_LENGTH);
}

/**
 * Parse a raw HTTP User-Agent string into a concise, readable Chinese/enterprise device label.
 */
export function formatUserAgentLabel(raw?: string | null): string {
  const ua = normalizeUserAgent(raw);
  if (!ua) return "—";

  let browser = "浏览器";
  if (/wxwork/i.test(ua)) {
    browser = "企业微信";
  } else if (/MicroMessenger/i.test(ua)) {
    browser = "微信内置浏览器";
  } else if (/DingTalk/i.test(ua)) {
    browser = "钉钉内置浏览器";
  } else if (/Feishu|Lark/i.test(ua)) {
    browser = "飞书内置浏览器";
  } else if (/Edg(?:A|iOS)?\//i.test(ua)) {
    browser = "Edge";
  } else if (/OPR\/|Opera/i.test(ua)) {
    browser = "Opera";
  } else if (/Firefox\/|FxiOS\//i.test(ua)) {
    browser = "Firefox";
  } else if (/Chrome\/|CriOS\//i.test(ua)) {
    browser = "Chrome";
  } else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) {
    browser = "Safari";
  } else if (/curl\//i.test(ua)) {
    browser = "命令行工具";
  } else if (/Postman|Insomnia|node|undici/i.test(ua)) {
    browser = "接口客户端";
  }

  let os = "";
  if (/iPhone|iPad|iPod/i.test(ua)) {
    os = /iPad/i.test(ua) ? "iPadOS" : "iOS";
  } else if (/HarmonyOS/i.test(ua)) {
    os = "鸿蒙";
  } else if (/Android/i.test(ua)) {
    os = "Android";
  } else if (/Windows NT/i.test(ua)) {
    os = "Windows";
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    os = "macOS";
  } else if (/Linux/i.test(ua)) {
    os = "Linux";
  }

  return os ? `${browser} / ${os}` : browser;
}

export function runWithRequestContext<T>(context: RequestContext, callback: () => T): T {
  return requestContextStorage.run(context, callback);
}

export function runWithRequestId<T>(requestId: string, callback: () => T): T {
  const current = requestContextStorage.getStore();
  return requestContextStorage.run(
    {
      requestId,
      ...(current?.ipAddress ? { ipAddress: current.ipAddress } : {}),
      ...(current?.userAgent ? { userAgent: current.userAgent } : {})
    },
    callback
  );
}

export function getCurrentRequestContext(): RequestContext | undefined {
  return requestContextStorage.getStore();
}

export function getCurrentRequestId(): string | undefined {
  return requestContextStorage.getStore()?.requestId;
}
