import { TRUSTED_DEVICE_TTL_SECONDS } from "./auth-cookies";

export const SESSION_ROTATED_TTL_MS = 30_000;
export const REFRESH_ROTATION_GRACE_MS = 20_000;
export const SESSION_REVOKED_TTL_MS = 24 * 60 * 60 * 1000;
export const USER_REVOKE_OTHERS_TTL_MS = 60_000;
export const TRUSTED_DEVICE_TTL_MS = TRUSTED_DEVICE_TTL_SECONDS * 1000;

export const AUTH_SECURITY_MARKER_TYPES = [
  "session_rotated",
  "session_revoked",
  "user_revoke_others",
  "trusted_device_active",
  "trusted_device_revoked",
  "trusted_device_revoked_before",
  "trusted_device_exempt",
  "recovery_escape_active"
] as const;

export type AuthSecurityMarkerType = (typeof AUTH_SECURITY_MARKER_TYPES)[number];

export interface AuthSecurityMarkerDescriptor {
  key: string;
  markerType: AuthSecurityMarkerType;
  userId: string | null;
  subjectId: string;
}

export function sessionRotatedKey(sessionId: string): string {
  return `session-rotated:${sessionId}`;
}

export function sessionRotatedMarker(
  sessionId: string,
  userId: string | null = null
): AuthSecurityMarkerDescriptor {
  return {
    key: sessionRotatedKey(sessionId),
    markerType: "session_rotated",
    userId,
    subjectId: sessionId
  };
}

export function sessionRevokedKey(sessionId: string): string {
  return `session-revoked:${sessionId}`;
}

export function sessionRevokedMarker(
  sessionId: string,
  userId: string | null = null
): AuthSecurityMarkerDescriptor {
  return {
    key: sessionRevokedKey(sessionId),
    markerType: "session_revoked",
    userId,
    subjectId: sessionId
  };
}

export function userRevokeOthersKey(userId: string): string {
  return `user-revoke-others:${userId}`;
}

export function userRevokeOthersMarker(userId: string): AuthSecurityMarkerDescriptor {
  return {
    key: userRevokeOthersKey(userId),
    markerType: "user_revoke_others",
    userId,
    subjectId: userId
  };
}

export function trustedDeviceActiveKey(userId: string, deviceId: string): string {
  return `trusted-device-active:${userId}:${deviceId}`;
}

export function trustedDeviceActiveMarker(
  userId: string,
  deviceId: string
): AuthSecurityMarkerDescriptor {
  return {
    key: trustedDeviceActiveKey(userId, deviceId),
    markerType: "trusted_device_active",
    userId,
    subjectId: deviceId
  };
}

export function trustedDeviceRevokedKey(userId: string, deviceId: string): string {
  return `trusted-device-revoked:${userId}:${deviceId}`;
}

export function trustedDeviceRevokedMarker(
  userId: string,
  deviceId: string
): AuthSecurityMarkerDescriptor {
  return {
    key: trustedDeviceRevokedKey(userId, deviceId),
    markerType: "trusted_device_revoked",
    userId,
    subjectId: deviceId
  };
}

export function trustedDeviceRevokedBeforeKey(userId: string): string {
  return `trusted-device-revoked-before:${userId}`;
}

export function trustedDeviceRevokedBeforeMarker(userId: string): AuthSecurityMarkerDescriptor {
  return {
    key: trustedDeviceRevokedBeforeKey(userId),
    markerType: "trusted_device_revoked_before",
    userId,
    subjectId: userId
  };
}

export function trustedDeviceExemptKey(userId: string, deviceId: string): string {
  return `trusted-device-exempt:${userId}:${deviceId}`;
}

export function trustedDeviceExemptMarker(
  userId: string,
  deviceId: string
): AuthSecurityMarkerDescriptor {
  return {
    key: trustedDeviceExemptKey(userId, deviceId),
    markerType: "trusted_device_exempt",
    userId,
    subjectId: deviceId
  };
}

export function recoveryEscapeActiveKey(userId: string, nonce: string): string {
  return `recovery-escape-active:${userId}:${nonce}`;
}

export function recoveryEscapeActiveMarker(
  userId: string,
  nonce: string
): AuthSecurityMarkerDescriptor {
  return {
    key: recoveryEscapeActiveKey(userId, nonce),
    markerType: "recovery_escape_active",
    userId,
    subjectId: nonce
  };
}
