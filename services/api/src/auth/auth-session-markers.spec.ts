import { TRUSTED_DEVICE_TTL_SECONDS } from "./auth-cookies";
import {
  AUTH_SECURITY_MARKER_TYPES,
  REFRESH_ROTATION_GRACE_MS,
  recoveryEscapeActiveKey,
  recoveryEscapeActiveMarker,
  SESSION_REVOKED_TTL_MS,
  SESSION_ROTATED_TTL_MS,
  sessionRevokedKey,
  sessionRevokedMarker,
  sessionRotatedKey,
  sessionRotatedMarker,
  TRUSTED_DEVICE_TTL_MS,
  trustedDeviceActiveKey,
  trustedDeviceActiveMarker,
  trustedDeviceExemptKey,
  trustedDeviceExemptMarker,
  trustedDeviceRevokedBeforeKey,
  trustedDeviceRevokedBeforeMarker,
  trustedDeviceRevokedKey,
  trustedDeviceRevokedMarker,
  USER_REVOKE_OTHERS_TTL_MS,
  userRevokeOthersKey,
  userRevokeOthersMarker
} from "./auth-session-markers";

describe("auth-session-markers", () => {
  it("defines the 8 database-checked security marker types and exact descriptors", () => {
    expect(AUTH_SECURITY_MARKER_TYPES).toEqual([
      "session_rotated",
      "session_revoked",
      "user_revoke_others",
      "trusted_device_active",
      "trusted_device_revoked",
      "trusted_device_revoked_before",
      "trusted_device_exempt",
      "recovery_escape_active"
    ]);

    expect(sessionRotatedMarker("sid-1", "u-1")).toEqual({
      key: sessionRotatedKey("sid-1"),
      markerType: "session_rotated",
      userId: "u-1",
      subjectId: "sid-1"
    });
    expect(sessionRotatedMarker("sid-2")).toEqual({
      key: "session-rotated:sid-2",
      markerType: "session_rotated",
      userId: null,
      subjectId: "sid-2"
    });

    expect(sessionRevokedMarker("sid-1", "u-1")).toEqual({
      key: sessionRevokedKey("sid-1"),
      markerType: "session_revoked",
      userId: "u-1",
      subjectId: "sid-1"
    });

    expect(userRevokeOthersMarker("u-1")).toEqual({
      key: userRevokeOthersKey("u-1"),
      markerType: "user_revoke_others",
      userId: "u-1",
      subjectId: "u-1"
    });

    expect(trustedDeviceActiveMarker("u-1", "dev-1")).toEqual({
      key: trustedDeviceActiveKey("u-1", "dev-1"),
      markerType: "trusted_device_active",
      userId: "u-1",
      subjectId: "dev-1"
    });

    expect(trustedDeviceRevokedMarker("u-1", "dev-1")).toEqual({
      key: trustedDeviceRevokedKey("u-1", "dev-1"),
      markerType: "trusted_device_revoked",
      userId: "u-1",
      subjectId: "dev-1"
    });

    expect(trustedDeviceRevokedBeforeMarker("u-1")).toEqual({
      key: trustedDeviceRevokedBeforeKey("u-1"),
      markerType: "trusted_device_revoked_before",
      userId: "u-1",
      subjectId: "u-1"
    });

    expect(trustedDeviceExemptMarker("u-1", "dev-1")).toEqual({
      key: trustedDeviceExemptKey("u-1", "dev-1"),
      markerType: "trusted_device_exempt",
      userId: "u-1",
      subjectId: "dev-1"
    });

    expect(recoveryEscapeActiveMarker("u-1", "nonce-1")).toEqual({
      key: recoveryEscapeActiveKey("u-1", "nonce-1"),
      markerType: "recovery_escape_active",
      userId: "u-1",
      subjectId: "nonce-1"
    });
  });

  it("preserves marker TTL constants", () => {
    expect(REFRESH_ROTATION_GRACE_MS).toBe(20_000);
    expect(SESSION_ROTATED_TTL_MS).toBe(30_000);
    expect(SESSION_REVOKED_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(USER_REVOKE_OTHERS_TTL_MS).toBe(60_000);
    expect(TRUSTED_DEVICE_TTL_MS).toBe(TRUSTED_DEVICE_TTL_SECONDS * 1000);
    expect(TRUSTED_DEVICE_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
});
