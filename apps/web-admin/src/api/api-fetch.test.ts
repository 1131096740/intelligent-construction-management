import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { apiFetch, configureApiFetchNavigation } from "./api-fetch";
import { useAuthStore } from "../auth/auth.store";

describe("apiFetch navigation decoupling", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    configureApiFetchNavigation(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("invokes registered redirectToLogin callback when 401 cannot be refreshed", async () => {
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
    configureApiFetchNavigation({ redirectToLogin, redirectToPasswordChange });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
    ) as typeof fetch;

    const response = await apiFetch("/api/projects");
    expect(response.status).toBe(401);
    expect(auth.accessToken).toBeNull();
    expect(redirectToLogin).toHaveBeenCalledTimes(1);
    expect(redirectToPasswordChange).not.toHaveBeenCalled();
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
