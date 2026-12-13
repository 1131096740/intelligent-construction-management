import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { RoleKey } from "@jiangkong/shared-domain";

export const REFRESH_TOKEN_COOKIE_NAME = "jg_refresh_token";
export const TRUSTED_DEVICE_COOKIE_NAME = "jg_trusted_device";
export const RECOVERY_ESCAPE_COOKIE_NAME = "jg_2fa_escape";
export const DEFAULT_AUTH_COOKIE_PATH = "/api/auth";
export const TRUSTED_DEVICE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 5 * 60;
export const RECOVERY_ESCAPE_TTL_SECONDS = 5 * 60;

export const INDEPENDENT_AUTH_SECRET_KEYS = [
  "AUTH_TRUSTED_DEVICE_SECRET",
  "AUTH_2FA_CHALLENGE_SECRET",
  "BUSINESS_ENTRY_CREATE_TARGET_SECRET"
] as const;

export type IndependentAuthSecretKey = (typeof INDEPENDENT_AUTH_SECRET_KEYS)[number];

const BASELINE_SECRET_COMPARISON_KEYS = [
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "FILE_DOWNLOAD_SECRET",
  "SMS_CODE_SECRET",
  "OPERATING_LEDGER_DB_WRITE_SECRET"
] as const;

const PLACEHOLDER_SECRET_MARKERS = new Set([
  "local-access-secret",
  "local-refresh-secret",
  "local-file-secret",
  "replace-with-long-random-secret",
  "Jgzg@2026"
]);

export const TOP_ROLE_2FA_ROLE_KEYS: readonly RoleKey[] = [
  "chairman",
  "general_manager",
  "finance_director",
  "super_admin"
];

const TOP_ROLE_2FA_SET = new Set<string>(TOP_ROLE_2FA_ROLE_KEYS);
const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export interface CookieAwareRequest {
  secure?: boolean;
  socket?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
}

export interface CookieAwareResponse {
  append?: (name: string, value: string | string[]) => unknown;
  setHeader?: (name: string, value: string | string[]) => unknown;
  getHeader?: (name: string) => unknown;
}

export interface TrustedDevicePayload {
  uid: string;
  ver: number;
  did: string;
  iat: number;
  exp: number;
}

export interface TwoFactorChallengePayload {
  sub: string;
  ver: number;
  phone: string;
  nonce: string;
  exp: number;
  type: "login_2fa";
}

export interface RecoveryEscapePayload {
  sub: string;
  ver: number;
  nonce: string;
  exp: number;
  type: "chairman_recovery_escape";
}

export function isTopRoleTwoFactorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_TOP_ROLE_2FA_ENABLED === "true";
}

export function isRefreshCookieOnlyMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_COOKIE_REFRESH_ONLY === "true";
}

export function requiresTopRoleTwoFactor(roleKeys: readonly string[]): boolean {
  return roleKeys.some((role) => TOP_ROLE_2FA_SET.has(role));
}

export function maskPhoneForTwoFactor(phone: string | null | undefined): string {
  if (!phone) return "已绑定手机号";
  const digits = phone.replace(/\D/gu, "");
  if (digits.length >= 7) {
    return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  }
  if (digits.length >= 4) {
    return `****${digits.slice(-4)}`;
  }
  return "已绑定手机号";
}

export function resolveAuthCookiePath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.AUTH_COOKIE_PATH?.trim();
  if (configured && configured.startsWith("/") && !/[;\r\n\s]/u.test(configured)) {
    return configured;
  }
  return DEFAULT_AUTH_COOKIE_PATH;
}

export function isSecureCookieRequest(
  request?: CookieAwareRequest | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const override = env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false" && env.NODE_ENV !== "production") return false;
  if (env.NODE_ENV === "production") return true;
  if (request?.secure) return true;
  const rawPeer = request?.socket?.remoteAddress?.trim();
  if (rawPeer && LOOPBACK_PEERS.has(rawPeer)) {
    const protoHeader = request?.headers?.["x-forwarded-proto"];
    const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader)
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (proto === "https") return true;
  }
  return false;
}

export function parseCookieHeader(
  header: string | string[] | undefined
): Record<string, string> {
  const raw = Array.isArray(header) ? header.join("; ") : header;
  if (!raw || typeof raw !== "string") return {};
  const cookies: Record<string, string> = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name) continue;
    const rawValue = part.slice(idx + 1).trim();
    if (!rawValue) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function readCookie(
  request: CookieAwareRequest | null | undefined,
  name: string
): string | undefined {
  const cookies = parseCookieHeader(request?.headers?.cookie);
  const value = cookies[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function formatHttpOnlyCookie(
  name: string,
  value: string,
  options: {
    maxAgeSeconds: number;
    secure: boolean;
    path?: string;
    sameSite?: "Lax" | "Strict";
  }
): string {
  const path = options.path ?? resolveAuthCookiePath();
  const sameSite = options.sameSite ?? "Lax";
  const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds));
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`
  ];
  if (maxAge === 0) {
    parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  }
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function appendSetCookie(
  response: CookieAwareResponse | null | undefined,
  cookieHeaderValue: string
): void {
  if (!response) return;
  if (typeof response.append === "function") {
    response.append("Set-Cookie", cookieHeaderValue);
    return;
  }
  if (typeof response.setHeader === "function") {
    const existing = typeof response.getHeader === "function" ? response.getHeader("Set-Cookie") : undefined;
    if (Array.isArray(existing)) {
      response.setHeader("Set-Cookie", [...existing.map(String), cookieHeaderValue]);
    } else if (typeof existing === "string" && existing) {
      response.setHeader("Set-Cookie", [existing, cookieHeaderValue]);
    } else {
      response.setHeader("Set-Cookie", [cookieHeaderValue]);
    }
  }
}

function isPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  return (
    PLACEHOLDER_SECRET_MARKERS.has(trimmed) ||
    /^(?:replace-with-|placeholder|changeme|default[-_]?secret|your[-_]?secret)/iu.test(trimmed)
  );
}

function fallbackSecretLabel(key: IndependentAuthSecretKey): string {
  return key === "BUSINESS_ENTRY_CREATE_TARGET_SECRET"
    ? "JWT_ACCESS_SECRET"
    : "JWT_REFRESH_SECRET";
}

export function validateIndependentSigningSecrets(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    keys?: readonly IndependentAuthSecretKey[];
    logger?: { warn(message: string): unknown };
  } = {}
): { warnings: string[] } {
  if (env.NODE_ENV !== "production") {
    return { warnings: [] };
  }

  const keysToCheck = options.keys ?? INDEPENDENT_AUTH_SECRET_KEYS;
  const requireIndependent = env.AUTH_REQUIRE_INDEPENDENT_SECRETS === "true";
  const comparisonKeys = Array.from(
    new Set<string>([...INDEPENDENT_AUTH_SECRET_KEYS, ...BASELINE_SECRET_COMPARISON_KEYS])
  );
  const missingKeys: IndependentAuthSecretKey[] = [];
  const warnings: string[] = [];

  for (const key of keysToCheck) {
    const raw = env[key]?.trim();
    if (!raw) {
      missingKeys.push(key);
      if (!requireIndependent) {
        const message =
          `[安全告警] 生产环境未配置独立密钥 ${key}，当前临时回退至 ${fallbackSecretLabel(key)} 独立域前缀签名；` +
          "请尽快配置至少 32 位高强度随机密钥（配置 AUTH_REQUIRE_INDEPENDENT_SECRETS=true 可在缺失时阻断启动）。";
        warnings.push(message);
        (options.logger ?? console).warn(message);
      }
      continue;
    }

    if (raw.length < 32 || isPlaceholderSecret(raw)) {
      throw new Error(`${key} 必须配置为至少 32 位的非占位符独立生产密钥`);
    }

    for (const otherKey of comparisonKeys) {
      if (otherKey === key) continue;
      const otherValue = env[otherKey]?.trim();
      if (otherValue && otherValue === raw) {
        throw new Error(`${key} 不得与 ${otherKey} 使用相同密钥，必须保持彼此独立`);
      }
    }
  }

  if (missingKeys.length > 0 && requireIndependent) {
    throw new Error(
      `AUTH_REQUIRE_INDEPENDENT_SECRETS=true 已启用，生产环境缺少独立密钥: ${missingKeys.join(", ")}`
    );
  }

  return { warnings };
}

function resolveSigningSecret(envKey: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env[envKey]?.trim();
  if (configured) return configured;
  return env.JWT_REFRESH_SECRET?.trim() || "local-refresh-secret";
}

function signDomainToken(domain: string, payload: object, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(`${domain}:${encoded}`).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyDomainToken<T extends { exp: number }>(
  domain: string,
  token: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;
  const expected = createHmac("sha256", secret).update(`${domain}:${encoded}`).digest("base64url");
  const sigBuf = Buffer.from(signature, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
    if (!parsed || typeof parsed !== "object" || typeof parsed.exp !== "number" || parsed.exp <= nowSeconds) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function signTrustedDeviceToken(
  input: { userId: string; sessionVersion: number; deviceId?: string; nowSeconds?: number },
  env: NodeJS.ProcessEnv = process.env
): string {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload: TrustedDevicePayload = {
    uid: input.userId,
    ver: input.sessionVersion,
    did: input.deviceId ?? randomUUID(),
    iat: nowSeconds,
    exp: nowSeconds + TRUSTED_DEVICE_TTL_SECONDS
  };
  return signDomainToken(
    "jg-trusted-device-v1",
    payload,
    resolveSigningSecret("AUTH_TRUSTED_DEVICE_SECRET", env)
  );
}

export function verifyTrustedDeviceToken(
  token: string | undefined,
  expected: { userId: string; sessionVersion: number; nowSeconds?: number },
  env: NodeJS.ProcessEnv = process.env
): TrustedDevicePayload | null {
  const nowSeconds = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const parsed = verifyDomainToken<TrustedDevicePayload>(
    "jg-trusted-device-v1",
    token,
    resolveSigningSecret("AUTH_TRUSTED_DEVICE_SECRET", env),
    nowSeconds
  );
  if (!parsed) return null;
  if (
    parsed.uid !== expected.userId ||
    parsed.ver !== expected.sessionVersion ||
    typeof parsed.did !== "string" ||
    !parsed.did ||
    typeof parsed.iat !== "number" ||
    !Number.isSafeInteger(parsed.iat) ||
    parsed.iat <= 0 ||
    parsed.iat > nowSeconds
  ) {
    return null;
  }
  return parsed;
}

export function signTwoFactorChallengeToken(
  input: { userId: string; sessionVersion: number; phone: string; nonce?: string; nowSeconds?: number },
  env: NodeJS.ProcessEnv = process.env
): { token: string; nonce: string; expiresAt: number } {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const nonce = input.nonce ?? randomUUID();
  const expiresAt = nowSeconds + TWO_FACTOR_CHALLENGE_TTL_SECONDS;
  const payload: TwoFactorChallengePayload = {
    sub: input.userId,
    ver: input.sessionVersion,
    phone: input.phone,
    nonce,
    exp: expiresAt,
    type: "login_2fa"
  };
  return {
    token: signDomainToken(
      "jg-login-2fa-v1",
      payload,
      resolveSigningSecret("AUTH_2FA_CHALLENGE_SECRET", env)
    ),
    nonce,
    expiresAt
  };
}

export function verifyTwoFactorChallengeToken(
  token: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  env: NodeJS.ProcessEnv = process.env
): TwoFactorChallengePayload | null {
  const parsed = verifyDomainToken<TwoFactorChallengePayload>(
    "jg-login-2fa-v1",
    token,
    resolveSigningSecret("AUTH_2FA_CHALLENGE_SECRET", env),
    nowSeconds
  );
  if (!parsed) return null;
  if (
    parsed.type !== "login_2fa" ||
    typeof parsed.sub !== "string" ||
    !parsed.sub ||
    typeof parsed.phone !== "string" ||
    !parsed.phone ||
    typeof parsed.nonce !== "string" ||
    !parsed.nonce ||
    typeof parsed.ver !== "number"
  ) {
    return null;
  }
  return parsed;
}

export function signRecoveryEscapeToken(
  input: { userId: string; sessionVersion: number; nonce?: string; nowSeconds?: number },
  env: NodeJS.ProcessEnv = process.env
): { token: string; nonce: string; expiresAt: number } {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const nonce = input.nonce ?? randomUUID();
  const expiresAt = nowSeconds + RECOVERY_ESCAPE_TTL_SECONDS;
  const payload: RecoveryEscapePayload = {
    sub: input.userId,
    ver: input.sessionVersion,
    nonce,
    exp: expiresAt,
    type: "chairman_recovery_escape"
  };
  return {
    token: signDomainToken(
      "jg-chairman-recovery-escape-v1",
      payload,
      resolveSigningSecret("AUTH_2FA_CHALLENGE_SECRET", env)
    ),
    nonce,
    expiresAt
  };
}

export function verifyRecoveryEscapeToken(
  token: string | undefined,
  expected: { userId: string; sessionVersion: number; nowSeconds?: number },
  env: NodeJS.ProcessEnv = process.env
): RecoveryEscapePayload | null {
  const nowSeconds = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const parsed = verifyDomainToken<RecoveryEscapePayload>(
    "jg-chairman-recovery-escape-v1",
    token,
    resolveSigningSecret("AUTH_2FA_CHALLENGE_SECRET", env),
    nowSeconds
  );
  if (!parsed) return null;
  if (
    parsed.type !== "chairman_recovery_escape" ||
    parsed.sub !== expected.userId ||
    parsed.ver !== expected.sessionVersion ||
    typeof parsed.nonce !== "string" ||
    !parsed.nonce
  ) {
    return null;
  }
  return parsed;
}
