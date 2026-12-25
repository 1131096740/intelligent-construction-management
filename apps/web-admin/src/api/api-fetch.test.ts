import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { apiFetch, configureApiFetchNavigation } from "./api-fetch";
import { subscribeApiRequestFailure } from "./api-request-failure";
import { useAuthStore } from "../auth/auth.store";

describe("apiFetch navigation decoupling and 401 in-place unlock", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  afterEach(() => {
    configureApiFetchNavigation(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("marks session expired in place without redirecting when 401 happens with an active user outside /login", async () => {
    const auth = useAuthStore();
    auth.accessToken = "expired-token";
    auth.refreshToken = null;
    auth.cookieMode = false;
    auth.user = {
      id: "user-1",
      name: "测试用户",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    };

    const redirectToLogin = vi.fn();
    const redirectToPasswordChange = vi.fn();
    configureApiFetchNavigation({
      isOnLoginRoute: () => false,
      redirectToLogin,
      redirectToPasswordChange
    });

    const failureSpy = vi.fn();
    const unsubscribe = subscribeApiRequestFailure(failureSpy);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
    ) as typeof fetch;

    try {
      const response = await apiFetch("/projects");
      expect(response.status).toBe(401);
      expect(auth.accessToken).toBeNull();
      expect(auth.sessionExpired).toBe(true);
      expect(auth.user?.id).toBe("user-1");
      expect(redirectToLogin).not.toHaveBeenCalled();
      expect(redirectToPasswordChange).not.toHaveBeenCalled();
      expect(failureSpy).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("suppresses concurrent 401 storm and calls markSessionExpired only once", async () => {
    const auth = useAuthStore();
    auth.accessToken = "expired-token";
    auth.refreshToken = null;
    auth.cookieMode = false;
    auth.user = {
      id: "user-1",
      name: "并发测试用户",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    };

    const markSpy = vi.spyOn(auth, "markSessionExpired");
    const redirectToLogin = vi.fn();
    configureApiFetchNavigation({
      isOnLoginRoute: () => false,
      redirectToLogin,
      redirectToPasswordChange: vi.fn()
    });

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
    ) as typeof fetch;

    const responses = await Promise.all([
      apiFetch("/projects"),
      apiFetch("/contracts"),
      apiFetch("/settlements")
    ]);

    expect(responses.map((res) => res.status)).toEqual([401, 401, 401]);
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(auth.sessionExpired).toBe(true);
    expect(auth.user?.id).toBe("user-1");
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it("clears session and invokes redirectToLogin when 401 occurs without user or on /login", async () => {
    const auth = useAuthStore();
    auth.accessToken = "expired-token";
    auth.user = null;

    const redirectToLogin = vi.fn();
    configureApiFetchNavigation({
      isOnLoginRoute: () => false,
      redirectToLogin,
      redirectToPasswordChange: vi.fn()
    });

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
    ) as typeof fetch;

    const guestResponse = await apiFetch("/projects");
    expect(guestResponse.status).toBe(401);
    expect(auth.sessionExpired).toBe(false);
    expect(redirectToLogin).toHaveBeenCalledTimes(1);

    // On /login route even if user exists, do not enter in-place unlock
    auth.user = {
      id: "user-1",
      name: "登录页用户",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    };
    configureApiFetchNavigation({
      isOnLoginRoute: () => true,
      redirectToLogin,
      redirectToPasswordChange: vi.fn()
    });

    const loginPageResponse = await apiFetch("/projects");
    expect(loginPageResponse.status).toBe(401);
    expect(auth.user).toBeNull();
    expect(auth.sessionExpired).toBe(false);
    expect(redirectToLogin).toHaveBeenCalledTimes(2);
  });

  it("invokes registered redirectToPasswordChange callback on PASSWORD_CHANGE_REQUIRED", async () => {
    const auth = useAuthStore();
    auth.accessToken = "valid-token";
    auth.user = {
      id: "user-2",
      name: "测试用户",
      phone: "13800000002",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    };

    const redirectToLogin = vi.fn();
    const redirectToPasswordChange = vi.fn();
    configureApiFetchNavigation({ redirectToLogin, redirectToPasswordChange });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ message: "Password change required before accessing this resource" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      )
    ) as typeof fetch;

    const response = await apiFetch("/api/projects");
    expect(response.status).toBe(403);
    expect(auth.user?.mustChangePassword).toBe(true);
    expect(redirectToPasswordChange).toHaveBeenCalledTimes(1);
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});
