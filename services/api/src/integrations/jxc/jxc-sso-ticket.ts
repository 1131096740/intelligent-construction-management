import { createHmac, randomUUID } from "node:crypto";
import type { RoleKey } from "@jiangkong/shared-domain";

export const JXC_SSO_VERSION = 1 as const;
export const JXC_SSO_ISSUER = "jiangkong-api" as const;
export const JXC_SSO_AUDIENCE = "jiancai-jinxiaocun" as const;
export const JXC_SSO_TICKET_TTL_SECONDS = 30;
export const JXC_SSO_MIN_SECRET_LENGTH = 16;

export interface JxcSsoTicketPayload {
  v: typeof JXC_SSO_VERSION;
  iss: typeof JXC_SSO_ISSUER;
  aud: typeof JXC_SSO_AUDIENCE;
  jti: string;
  iat: number;
  exp: number;
  sub: string;
  name: string;
  roleKeys: RoleKey[];
  globalRoleKeys: RoleKey[];
}

export interface JxcSsoLaunchResult {
  launchUrl: string;
  expiresInSeconds: number;
}

export function resolveJxcSsoSecret(rawSecret: string | undefined): string | null {
  if (typeof rawSecret !== "string") {
    return null;
  }
  if (rawSecret.length < JXC_SSO_MIN_SECRET_LENGTH || rawSecret.trim().length < JXC_SSO_MIN_SECRET_LENGTH) {
    return null;
  }
  return rawSecret;
}

export function normalizeJxcBaseUrl(rawBaseUrl: string | undefined): string | null {
  if (typeof rawBaseUrl !== "string") {
    return null;
  }
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    return null;
  }
  return trimmed.replace(/\/+$/, "");
}

export function buildJxcSsoTicketPayload(input: {
  sub: string;
  name: string;
  roleKeys: readonly RoleKey[];
  globalRoleKeys: readonly RoleKey[];
  nowMs?: number;
  jti?: string;
}): JxcSsoTicketPayload {
  const iat = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const exp = iat + JXC_SSO_TICKET_TTL_SECONDS;
  return {
    v: JXC_SSO_VERSION,
    iss: JXC_SSO_ISSUER,
    aud: JXC_SSO_AUDIENCE,
    jti: input.jti ?? randomUUID(),
    iat,
    exp,
    sub: input.sub,
    name: input.name,
    roleKeys: [...input.roleKeys],
    globalRoleKeys: [...input.globalRoleKeys]
  };
}

export function signJxcSsoTicket(payload: JxcSsoTicketPayload, secret: string): string {
  const validSecret = resolveJxcSsoSecret(secret);
  if (!validSecret) {
    throw new Error("建材进销存免登密钥长度不能少于 16 位");
  }
  const payloadB64Url = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64Url = createHmac("sha256", validSecret).update(payloadB64Url).digest("base64url");
  return `${payloadB64Url}.${sigB64Url}`;
}

export function buildJxcSsoLaunchUrl(baseUrl: string, ticket: string): string {
  return `${baseUrl}/api/v1/sso/callback?ticket=${encodeURIComponent(ticket)}`;
}
