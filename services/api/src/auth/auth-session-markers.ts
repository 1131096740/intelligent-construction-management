import { TRUSTED_DEVICE_TTL_SECONDS } from "./auth-cookies";

export const SESSION_ROTATED_TTL_MS = 30_000;
export const REFRESH_ROTATION_GRACE_MS = 20_000;
export const SESSION_REVOKED_TTL_MS = 24 * 60 * 60 * 1000;
export const USER_REVOKE_OTHERS_TTL_MS = 60_000;
export const TRUSTED_DEVICE_TTL_MS = TRUSTED_DEVICE_TTL_SECONDS * 1000;

export function sessionRotatedKey(sessionId: string): string {
  return `session-rotated:${sessionId}`;
}

export function sessionRevokedKey(sessionId: string): string {
  return `session-revoked:${sessionId}`;
}

export function userRevokeOthersKey(userId: string): string {
  return `user-revoke-others:${userId}`;
}

export function trustedDeviceActiveKey(userId: string, deviceId: string): string {
  return `trusted-device-active:${userId}:${deviceId}`;
}

export function trustedDeviceRevokedKey(userId: string, deviceId: string): string {
  return `trusted-device-revoked:${userId}:${deviceId}`;
}

export function trustedDeviceRevokedBeforeKey(userId: string): string {
  return `trusted-device-revoked-before:${userId}`;
}

export function trustedDeviceExemptKey(userId: string, deviceId: string): string {
  return `trusted-device-exempt:${userId}:${deviceId}`;
}

export function recoveryEscapeActiveKey(userId: string, nonce: string): string {
  return `recovery-escape-active:${userId}:${nonce}`;
}
