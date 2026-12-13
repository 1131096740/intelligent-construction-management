import { randomBytes } from "node:crypto";

export const INITIAL_USER_TEMPORARY_PASSWORD_ENV = "INITIAL_USER_TEMPORARY_PASSWORD";
export const TEMPORARY_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * 生成服务端一次性随机临时密码（15 字节 = 120 bit 熵，base64url 编码为 20 个 URL 安全字符，无空白）。
 * 满足密码策略 8..72 字节要求，且每次创建/重置独立随机，彻底废除全公司静态初始密码。
 */
export function generateOneTimeTemporaryPassword(): string {
  return randomBytes(15).toString("base64url");
}

export function createOneTimeTemporaryPassword(nowMs = Date.now()): {
  temporaryPassword: string;
  temporaryPasswordExpiresAt: Date;
} {
  return {
    temporaryPassword: generateOneTimeTemporaryPassword(),
    temporaryPasswordExpiresAt: new Date(nowMs + TEMPORARY_PASSWORD_TTL_MS)
  };
}
