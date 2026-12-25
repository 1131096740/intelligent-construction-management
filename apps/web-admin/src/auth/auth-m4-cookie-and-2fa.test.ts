import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_STORAGE_KEY,
  TwoFactorChallengeError,
  useAuthStore
} from "./auth.store";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null
  };
}

beforeEach(() => {
  setActiveStoreRegistry(createStoreRegistry());
  globalThis.localStorage = memoryStorage();
});

describe("useAuthStore M4 2FA & HttpOnly refresh-cookie mode", () => {
  it("throws TwoFactorChallengeError on 2FA challenge and completes login via verifyTwoFactorLogin", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            requiresTwoFactor: true,
            challengeToken: "challenge-tok-1",
            maskedPhone: "138****8000",
            retryAfterSeconds: 60
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, maskedPhone: "138****8000", retryAfterSeconds: 60 }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: {
              id: "exec-1",
              name: "杨董事长",
              phone: "13800138000",
              mustChangePassword: false,
              roleKeys: ["chairman"],
              globalRoleKeys: ["chairman"]
            },
            tokens: { accessToken: "access-2fa", refreshToken: "", expiresIn: 900 },
            refreshCookieOnly: true
          }),
          { status: 200 }
        )
      );
    globalThis.fetch = fetchMock as never;

    const store = useAuthStore();
    await expect(store.login("13800138000", "StrongPass")).rejects.toBeInstanceOf(
      TwoFactorChallengeError
    );
    expect(store.isAuthenticated).toBe(false);

    const resend = await store.resendTwoFactorLogin("challenge-tok-1");
    expect(resend.retryAfterSeconds).toBe(60);

    const user = await store.verifyTwoFactorLogin("challenge-tok-1", "123456");
    expect(user.id).toBe("exec-1");
    expect(store.isAuthenticated).toBe(true);
    expect(store.cookieMode).toBe(true);
    expect(store.refreshToken).toBeNull();
    const persisted = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? "{}");
    expect(persisted.cookieMode).toBe(true);
    expect(persisted.refreshToken).toBeUndefined();
  });

  it("refreshes and logs out via HttpOnly cookie with credentials same-origin and zero localStorage refreshToken", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: {
              id: "u-cookie",
              name: "财务总监",
              phone: "13900001111",
              mustChangePassword: false,
              roleKeys: ["finance_director"],
              globalRoleKeys: ["finance_director"]
            },
            tokens: { accessToken: "access-1", refreshToken: "", expiresIn: 900 },
            refreshCookieOnly: true
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tokens: { accessToken: "access-2", refreshToken: "", expiresIn: 900 },
            refreshCookieOnly: true
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as never;

    const store = useAuthStore();
    await store.login("13900001111", "StrongPass");
    expect(store.cookieMode).toBe(true);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).not.toContain("refreshToken");

    // Restore on a fresh store keeps cookieMode
    setActiveStoreRegistry(createStoreRegistry());
    const restoredStore = useAuthStore();
    restoredStore.restore();
    expect(restoredStore.isAuthenticated).toBe(true);
    expect(restoredStore.cookieMode).toBe(true);
    expect(restoredStore.refreshToken).toBeNull();

    const refreshed = await restoredStore.refreshTokens();
    expect(refreshed).toBe(true);
    expect(restoredStore.accessToken).toBe("access-2");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/refresh");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      credentials: "same-origin",
      body: "{}"
    });

    await restoredStore.logout();
    expect(restoredStore.isAuthenticated).toBe(false);
    expect(fetchMock.mock.calls[2][0]).toBe("/api/auth/logout");
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
      credentials: "same-origin",
      body: "{}"
    });
  });

  it("still calls POST /api/auth/logout after markSessionExpired in HttpOnly cookie mode to revoke jg_refresh_token and jg_trusted_device", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: {
              id: "u-cookie-exp",
              name: "财务总监",
              phone: "13900001112",
              mustChangePassword: false,
              roleKeys: ["finance_director"],
              globalRoleKeys: ["finance_director"]
            },
            tokens: { accessToken: "access-c1", refreshToken: "", expiresIn: 900 },
            refreshCookieOnly: true
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as never;

    const store = useAuthStore();
    await store.login("13900001112", "StrongPass");
    store.markSessionExpired();
    expect(store.cookieMode).toBe(false);
    expect(store.sessionExpired).toBe(true);

    await store.logout();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/logout");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      credentials: "same-origin",
      body: "{}"
    });
  });
});
