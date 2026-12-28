import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_REQUEST_TIMEOUT_MS, AUTH_STORAGE_KEY, AuthRequestError, useAuthStore } from "./auth.store";
import { AUTH_REFRESH_LOCK_NAME } from "./refresh-lock";
import { EMPLOYEE_APPLICATION_STORAGE_KEY } from "../lib/employee-application-session";
import { SCREEN_LOCK_STORAGE_KEY, writeScreenLockState } from "../lib/screen-lock-state";
import {
  getContractDraftDeviceId,
  writeContractDraftLocalRecovery
} from "../pages/contracts/workbench/contract-draft-local-recovery";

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

function loginResponse() {
  return new Response(
    JSON.stringify({
      user: {
        id: "u1",
        name: "合同部 李工",
        phone: "13800000001",
        mustChangePassword: false,
        roleKeys: ["finance_staff", "super_admin"],
        globalRoleKeys: ["finance_staff"]
      },
      tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresIn: 900 }
    }),
    { status: 200 }
  );
}

async function seedSession() {
  globalThis.fetch = vi.fn(async () => loginResponse()) as never;
  const store = useAuthStore();
  await store.login("13800000001", "Jgzg@2026");
  return store;
}

beforeEach(() => {
  setActiveStoreRegistry(createStoreRegistry());
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useAuthStore", () => {
  it("stores tokens and user on successful login and persists the session", async () => {
    const store = await seedSession();

    expect(store.isAuthenticated).toBe(true);
    expect(store.accessToken).toBe("access-1");
    expect(store.user?.name).toBe("合同部 李工");
    expect(store.user?.roleKeys).toEqual(["finance_staff", "super_admin"]);
    expect(store.user?.globalRoleKeys).toEqual(["finance_staff"]);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toContain("refresh-1");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toContain('"globalRoleKeys":["finance_staff"]');
  });

  it("throws and stays unauthenticated on bad credentials", async () => {
    globalThis.fetch = vi.fn(async () => new Response("nope", { status: 401 })) as never;
    const store = useAuthStore();

    await expect(store.login("13800000001", "wrong")).rejects.toThrow();
    expect(store.isAuthenticated).toBe(false);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it("shows a friendly message for backend credential errors", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: "Invalid phone or password",
            error: "Unauthorized",
            statusCode: 401
          }),
          { status: 401 }
        )
    ) as never;
    const store = useAuthStore();

    await expect(store.login("13800000001", "wrong")).rejects.toThrow("手机号或密码错误");
    expect(store.isAuthenticated).toBe(false);
  });

  it("shows a Chinese message when the login request cannot reach the server", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("failed for fetch");
    }) as never;
    const store = useAuthStore();

    await expect(store.login("13800000001", "Jgzg@2026")).rejects.toThrow(
      "网络连接失败，请检查网络后重试。"
    );
    expect(store.isAuthenticated).toBe(false);
  });

  it("clears the session and storage on logout", async () => {
    const store = await seedSession();
    writeContractDraftLocalRecovery(localStorage, {
      userId: "u1",
      deviceId: getContractDraftDeviceId(localStorage)!,
      projectId: "project-1",
      contractVersionId: "version-1",
      serverRevision: 1
    }, { contractName: "退出前本机副本" });
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 200 })) as never;

    await store.logout();

    expect(store.isAuthenticated).toBe(false);
    expect(store.accessToken).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)))
      .not.toEqual(expect.arrayContaining([
        expect.stringContaining("contract-draft-local-recovery")
      ]));
  });

  it("restores a persisted session from storage", () => {
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({
        accessToken: "access-x",
        refreshToken: "refresh-x",
        user: {
          id: "u9",
          name: "出纳",
          phone: "13800000002",
          mustChangePassword: false,
          roleKeys: ["super_admin"]
        }
      })
    );
    const store = useAuthStore();

    store.restore();

    expect(store.isAuthenticated).toBe(true);
    expect(store.user?.id).toBe("u9");
    expect(store.user?.roleKeys).toEqual(["super_admin"]);
    expect(store.user?.globalRoleKeys).toEqual([]);
    expect(store.accessToken).toBe("access-x");
  });

  it("refreshes tokens and returns true on success", async () => {
    const store = await seedSession();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            tokens: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 }
          }),
          { status: 200 }
        )
    ) as never;

    const ok = await store.refreshTokens();

    expect(ok).toBe(true);
    expect(store.accessToken).toBe("access-2");
    expect(store.refreshToken).toBe("refresh-2");
  });

  it("changes the first-login password, saves the real name, and rotates the local session", async () => {
    const store = await seedSession();
    store.user = { ...store.user!, mustChangePassword: true };
    store.persist();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            user: {
              ...store.user,
              name: "杨济旭",
              mustChangePassword: false
            },
            tokens: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 },
            ok: true
          }),
          { status: 200 }
        )
    ) as never;

    await store.changePassword("Jgzg@2026", "Personal@2026", "杨济旭");

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/auth/change-password",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer access-1"
        })
      })
    );
    expect(JSON.parse(String((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body))).toEqual({
      oldPassword: "Jgzg@2026",
      newPassword: "Personal@2026",
      name: "杨济旭"
    });
    expect(store.accessToken).toBe("access-2");
    expect(store.refreshToken).toBe("refresh-2");
    expect(store.user?.name).toBe("杨济旭");
    expect(store.user?.mustChangePassword).toBe(false);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toContain('"mustChangePassword":false');
  });

  it("renews an expired access credential once before retrying a rejected password change", async () => {
    const store = await seedSession();
    const requests: Array<{ path: string; authorization: string | null; body: unknown }> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const path = String(input);
      requests.push({ path, authorization: new Headers(init?.headers).get("Authorization"), body: JSON.parse(String(init?.body)) });
      if (path === "/api/auth/refresh") return new Response(JSON.stringify({
        tokens: { accessToken: "renewed-access", refreshToken: "renewed-refresh", expiresIn: 900 }
      }), { status: 200 });
      if (requests.filter((request) => request.path === "/api/auth/change-password").length === 1) {
        return new Response(JSON.stringify({ message: "登录凭证无效，请重新登录" }), { status: 401 });
      }
      return new Response(JSON.stringify({ user: store.user,
        tokens: { accessToken: "changed-access", refreshToken: "changed-refresh", expiresIn: 900 }
      }), { status: 200 });
    }) as never;

    await store.changePassword("Synthetic-Current-01", "Synthetic-New-01");

    expect(requests).toEqual([
      { path: "/api/auth/change-password", authorization: "Bearer access-1", body: { oldPassword: "Synthetic-Current-01", newPassword: "Synthetic-New-01" } },
      { path: "/api/auth/refresh", authorization: null, body: { refreshToken: "refresh-1" } },
      { path: "/api/auth/change-password", authorization: "Bearer renewed-access", body: { oldPassword: "Synthetic-Current-01", newPassword: "Synthetic-New-01" } }
    ]);
    expect(store.accessToken).toBe("changed-access");
    expect(store.refreshToken).toBe("changed-refresh");
  });

  it("updates the signed-in user's name and login phone with a rotated session", async () => {
    const store = await seedSession();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            user: { ...store.user, name: "杨济旭", phone: "13900000001" },
            tokens: { accessToken: "access-3", refreshToken: "refresh-3", expiresIn: 900 }
          }),
          { status: 200 }
        )
    ) as never;

    await store.updateProfile("杨济旭", "13900000001", "current-password");

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/auth/profile",
      expect.objectContaining({
        method: "PATCH",
        headers: expect.objectContaining({ Authorization: "Bearer access-1" })
      })
    );
    expect(store.user?.name).toBe("杨济旭");
    expect(store.user?.phone).toBe("13900000001");
    expect(store.accessToken).toBe("access-3");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toContain("13900000001");
  });

  it("clears an expired session when renewal fails without resending the password change", async () => {
    const store = await seedSession();
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      paths.push(String(input));
      return new Response(JSON.stringify({ message: "登录凭证无效，请重新登录" }), { status: 401 });
    }) as never;

    await expect(store.changePassword("Synthetic-Current-01", "Synthetic-New-01")).rejects.toThrow("登录已过期，请返回登录后重试");
    expect(paths).toEqual(["/api/auth/change-password", "/api/auth/refresh"]);
    expect(store.isAuthenticated).toBe(false);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it("does not renew or replay a password change after an uncertain network failure", async () => {
    const store = await seedSession();
    globalThis.fetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as never;

    await expect(store.changePassword("Synthetic-Current-01", "Synthetic-New-01")).rejects.toThrow();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("renews a rejected profile change once and keeps its phone-verification payload", async () => {
    const store = await seedSession();
    let changes = 0;
    const bodies: unknown[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input) === "/api/auth/refresh") return new Response(JSON.stringify({
        tokens: { accessToken: "renewed-access", refreshToken: "renewed-refresh", expiresIn: 900 }
      }), { status: 200 });
      changes += 1;
      bodies.push(JSON.parse(String(init?.body)));
      if (changes === 1) return new Response("{}", { status: 401 });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer renewed-access");
      return new Response(JSON.stringify({ user: { ...store.user, phone: "13900000002" },
        tokens: { accessToken: "changed-access", refreshToken: "changed-refresh", expiresIn: 900 }
      }), { status: 200 });
    }) as never;

    await store.updateProfile("合成员工", "13900000002", "Synthetic-Current-01", "123456");
    expect(bodies).toEqual([
      { name: "合成员工", phone: "13900000002", currentPassword: "Synthetic-Current-01", code: "123456" },
      { name: "合成员工", phone: "13900000002", currentPassword: "Synthetic-Current-01", code: "123456" }
    ]);
    expect(store.user?.phone).toBe("13900000002");
  });

  it("shows a business message when password change fails", async () => {
    const store = await seedSession();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: "Invalid old password",
            statusCode: 400
          }),
          { status: 400 }
        )
    ) as never;

    await expect(store.changePassword("wrong", "Personal@2026")).rejects.toThrow("当前密码不正确");
  });

  it("returns false and clears the session when refresh fails", async () => {
    const store = await seedSession();
    globalThis.fetch = vi.fn(async () => new Response("no", { status: 401 })) as never;

    const ok = await store.refreshTokens();

    expect(ok).toBe(false);
    expect(store.isAuthenticated).toBe(false);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it("shares a single in-flight refresh promise across concurrent callers", async () => {
    const store = await seedSession();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchSpy = vi.fn(async () => {
      await gate;
      return new Response(
        JSON.stringify({
          tokens: { accessToken: "access-shared", refreshToken: "refresh-shared", expiresIn: 900 }
        }),
        { status: 200 }
      );
    });
    globalThis.fetch = fetchSpy as never;

    const p1 = store.refreshTokens();
    const p2 = store.refreshTokens();
    release();
    const results = await Promise.all([p1, p2]);

    expect(results).toEqual([true, true]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(store.accessToken).toBe("access-shared");
    expect(store.refreshToken).toBe("refresh-shared");
  });

  it("adopts fresher tokens rotated by another tab before sending a stale refresh token", async () => {
    const store = await seedSession();
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({
        accessToken: "access-from-tab-a",
        refreshToken: "refresh-from-tab-a",
        user: store.user
      })
    );
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as never;

    const ok = await store.refreshTokens();

    expect(ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(store.accessToken).toBe("access-from-tab-a");
    expect(store.refreshToken).toBe("refresh-from-tab-a");
  });

  it("synchronizes rotated tokens and external logout via window storage events", async () => {
    const store = await seedSession();
    const listeners = new Map<string, (event: StorageEvent) => void>();
    const fakeWindow = {
      addEventListener: vi.fn((type: string, cb: (event: StorageEvent) => void) => listeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => listeners.delete(type))
    } as unknown as Window;
    const onExternalLogout = vi.fn();

    const cleanup = store.installCrossTabSync(fakeWindow, onExternalLogout);
    const onStorage = listeners.get("storage")!;

    onStorage({
      key: AUTH_STORAGE_KEY,
      newValue: JSON.stringify({
        accessToken: "access-tab-sync",
        refreshToken: "refresh-tab-sync",
        user: store.user
      })
    } as StorageEvent);

    expect(store.accessToken).toBe("access-tab-sync");
    expect(store.refreshToken).toBe("refresh-tab-sync");
    expect(onExternalLogout).not.toHaveBeenCalled();

    onStorage({ key: AUTH_STORAGE_KEY, newValue: null } as StorageEvent);

    expect(store.isAuthenticated).toBe(false);
    expect(onExternalLogout).toHaveBeenCalledTimes(1);

    cleanup();
    expect(fakeWindow.removeEventListener).toHaveBeenCalledWith("storage", onStorage);
  });

  it("keeps the session alive when another tab rotates via storage event before this tab's stale refresh fails 401", async () => {
    const store = await seedSession();
    let rejectRefreshFetch!: (res: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          rejectRefreshFetch = resolve;
        })
    ) as never;

    // Tab B starts refreshing RT1
    const refreshPromise = store.refreshTokens();

    // Concurrently Tab A finishes rotating to (AT2, RT2) and fires storage sync into Tab B
    const rotated = JSON.stringify({
      accessToken: "access-2",
      refreshToken: "refresh-2",
      user: store.user
    });
    localStorage.setItem(AUTH_STORAGE_KEY, rotated);
    store.syncFromStorageEvent(rotated);

    // Now Tab B's stale POST /auth/refresh(RT1) comes back 401
    rejectRefreshFetch(new Response(JSON.stringify({ message: "refresh token rotated" }), { status: 401 }));

    const ok = await refreshPromise;

    expect(ok).toBe(true);
    expect(store.isAuthenticated).toBe(true);
    expect(store.accessToken).toBe("access-2");
    expect(store.refreshToken).toBe("refresh-2");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBe(rotated);
  });

  it("marks session expired without wiping user identity and resets on re-login or 2FA recovery", async () => {
    const store = await seedSession();
    expect(store.sessionExpired).toBe(false);

    store.markSessionExpired();
    expect(store.sessionExpired).toBe(true);
    expect(store.accessToken).toBeNull();
    expect(store.refreshToken).toBeNull();
    expect(store.cookieMode).toBe(false);
    expect(store.isAuthenticated).toBe(false);
    expect(store.user?.id).toBe("u1");
    expect(store.user?.name).toBe("合同部 李工");
    expect(store.user?.phone).toBe("13800000001");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();

    // Direct login recovery resets sessionExpired
    globalThis.fetch = vi.fn(async () => loginResponse()) as never;
    await store.login("13800000001", "Jgzg@2026");
    expect(store.sessionExpired).toBe(false);
    expect(store.isAuthenticated).toBe(true);

    // 2FA recovery also resets sessionExpired
    store.markSessionExpired();
    expect(store.sessionExpired).toBe(true);
    globalThis.fetch = vi.fn(async () => loginResponse()) as never;
    await store.verifyTwoFactorLogin("challenge-token", "123456");
    expect(store.sessionExpired).toBe(false);
    expect(store.isAuthenticated).toBe(true);

    // clearSession also clears sessionExpired and user
    store.markSessionExpired();
    store.clearSession();
    expect(store.sessionExpired).toBe(false);
    expect(store.user).toBeNull();
  });

  it("serializes concurrent multi-tab refreshTokens via navigator.locks and adopts rotated tokens on lock re-read without re-consuming old refreshToken", async () => {
    const sharedStorage = memoryStorage();
    globalThis.localStorage = sharedStorage;

    let queue = Promise.resolve();
    const lockRequestSpy = vi.fn(
      async <T>(_name: string, task: () => Promise<T>): Promise<T> => {
        const next = queue.then(task, task);
        queue = next.then(
          () => undefined,
          () => undefined
        );
        return next;
      }
    );
    vi.stubGlobal("navigator", { locks: { request: lockRequestSpy } });

    const registryA = createStoreRegistry();
    const registryB = createStoreRegistry();
    const seedPayload = {
      user: {
        id: "u1",
        name: "合同部 李工",
        phone: "13800000001",
        mustChangePassword: false,
        roleKeys: ["finance_staff"],
        globalRoleKeys: ["finance_staff"]
      },
      tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresIn: 900 }
    };

    setActiveStoreRegistry(registryA);
    const tabA = useAuthStore();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(seedPayload), { status: 200 })) as never;
    await tabA.login("13800000001", "Jgzg@2026");

    setActiveStoreRegistry(registryB);
    const tabB = useAuthStore();
    tabB.restore();

    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const refreshFetch = vi.fn(async () => {
      await refreshGate;
      return new Response(
        JSON.stringify({
          tokens: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 }
        }),
        { status: 200 }
      );
    });
    globalThis.fetch = refreshFetch as never;

    const pA = tabA.refreshTokens();
    const pB = tabB.refreshTokens();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseRefresh();

    await expect(Promise.all([pA, pB])).resolves.toEqual([true, true]);
    expect(lockRequestSpy).toHaveBeenCalledTimes(2);
    expect(lockRequestSpy).toHaveBeenCalledWith(AUTH_REFRESH_LOCK_NAME, expect.any(Function));
    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(tabA.accessToken).toBe("access-2");
    expect(tabA.refreshToken).toBe("refresh-2");
    expect(tabB.accessToken).toBe("access-2");
    expect(tabB.refreshToken).toBe("refresh-2");
  });

  it("degrades to fallback mutex + localStorage lease when navigator.locks is absent without double-consuming refreshToken", async () => {
    const sharedStorage = memoryStorage();
    globalThis.localStorage = sharedStorage;
    vi.stubGlobal("navigator", {});

    const registryA = createStoreRegistry();
    const registryB = createStoreRegistry();
    const seedPayload = {
      user: {
        id: "u1",
        name: "出纳",
        phone: "13800000002",
        mustChangePassword: false,
        roleKeys: ["finance_staff"],
        globalRoleKeys: ["finance_staff"]
      },
      tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresIn: 900 }
    };

    setActiveStoreRegistry(registryA);
    const tabA = useAuthStore();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(seedPayload), { status: 200 })) as never;
    await tabA.login("13800000002", "Jgzg@2026");

    setActiveStoreRegistry(registryB);
    const tabB = useAuthStore();
    tabB.restore();

    let releaseRefresh!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const refreshFetch = vi.fn(async () => {
      await gate;
      return new Response(
        JSON.stringify({
          tokens: { accessToken: "access-rotated", refreshToken: "refresh-rotated", expiresIn: 900 }
        }),
        { status: 200 }
      );
    });
    globalThis.fetch = refreshFetch as never;

    const pA = tabA.refreshTokens();
    const pB = tabB.refreshTokens();
    releaseRefresh();

    await expect(Promise.all([pA, pB])).resolves.toEqual([true, true]);
    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(tabA.accessToken).toBe("access-rotated");
    expect(tabB.accessToken).toBe("access-rotated");
    expect(tabB.refreshToken).toBe("refresh-rotated");
  });

  it("clears uncommitted local business/funds drafts, applicationToken, and screen lock on logout while keeping clearSession semantics", async () => {
    const store = await seedSession();
    localStorage.setItem("jg:business-form:v1:u1:expense-create", '{"value":{}}');
    localStorage.setItem("jiangkong-fund-transfer:v1:u1", '{"type":"register"}');
    localStorage.setItem("jiangkong-principal-return:v1:u1", '{"kind":"apply"}');
    localStorage.setItem("jiangkong-fund-advance:v1:u1", '{"idempotencyKey":"a1"}');
    localStorage.setItem("jg:public-cash-handover:u1", '{"type":"start"}');
    localStorage.setItem("jg:contract-seal-intent:v1:u1:v1", "{}");
    sessionStorage.setItem("jiangkong-expense-batch-payment:u1:c1", "{}");
    sessionStorage.setItem("jiangkong-expense-registered-payment:u1:c1", "{}");
    sessionStorage.setItem("jiangkong-original-debt-correction:u1:t1:e1", "{}");
    sessionStorage.setItem("jg:spot-payment-local-draft:v2:u1:p1", "{}");
    sessionStorage.setItem("spot-registered-execution:u1:p1", "{}");
    sessionStorage.setItem("jgzg.business-party.create.recovery.v1", "{}");
    sessionStorage.setItem(EMPLOYEE_APPLICATION_STORAGE_KEY, "app-tok-1");
    writeScreenLockState({ userId: "u1", reason: "manual" }, localStorage);

    // clearSession keeps business drafts and applicationToken untouched
    store.clearSession();
    expect(localStorage.getItem("jg:business-form:v1:u1:expense-create")).not.toBeNull();
    expect(sessionStorage.getItem(EMPLOYEE_APPLICATION_STORAGE_KEY)).toBe("app-tok-1");
    expect(localStorage.getItem(SCREEN_LOCK_STORAGE_KEY)).toBeNull();

    // Re-seed and invoke logout(): everything must be wiped cleanly
    const activeStore = await seedSession();
    writeScreenLockState({ userId: "u1", reason: "idle" }, localStorage);
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 200 })) as never;
    await activeStore.logout();

    expect(localStorage.getItem("jg:business-form:v1:u1:expense-create")).toBeNull();
    expect(localStorage.getItem("jiangkong-fund-transfer:v1:u1")).toBeNull();
    expect(localStorage.getItem("jiangkong-principal-return:v1:u1")).toBeNull();
    expect(localStorage.getItem("jiangkong-fund-advance:v1:u1")).toBeNull();
    expect(localStorage.getItem("jg:public-cash-handover:u1")).toBeNull();
    expect(localStorage.getItem("jg:contract-seal-intent:v1:u1:v1")).toBeNull();
    expect(localStorage.getItem(SCREEN_LOCK_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem("jiangkong-expense-batch-payment:u1:c1")).toBeNull();
    expect(sessionStorage.getItem("jiangkong-expense-registered-payment:u1:c1")).toBeNull();
    expect(sessionStorage.getItem("jiangkong-original-debt-correction:u1:t1:e1")).toBeNull();
    expect(sessionStorage.getItem("jg:spot-payment-local-draft:v2:u1:p1")).toBeNull();
    expect(sessionStorage.getItem("spot-registered-execution:u1:p1")).toBeNull();
    expect(sessionStorage.getItem("jgzg.business-party.create.recovery.v1")).toBeNull();
    expect(sessionStorage.getItem(EMPLOYEE_APPLICATION_STORAGE_KEY)).toBeNull();
  });

  it("forwards optional emergencyEscapeToken on login when provided", async () => {
    const fetchSpy = vi.fn(async () => loginResponse());
    globalThis.fetch = fetchSpy as never;
    const store = useAuthStore();

    await store.login("13800000001", "NewPass@2026", "escape-token-xyz");

    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      phone: "13800000001",
      password: "NewPass@2026",
      emergencyEscapeToken: "escape-token-xyz"
    });
    expect(store.isAuthenticated).toBe(true);
  });

  it("still calls POST /api/auth/logout after markSessionExpired so HttpOnly refresh and trusted-device cookies are cleared on the server", async () => {
    const store = await seedSession();
    store.markSessionExpired();
    expect(store.sessionExpired).toBe(true);
    expect(store.refreshToken).toBeNull();
    expect(store.cookieMode).toBe(false);

    const logoutFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = logoutFetch as never;

    await store.logout();

    expect(logoutFetch).toHaveBeenCalledTimes(1);
    expect(logoutFetch).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ refreshToken: "refresh-1" })
      })
    );
    expect(store.sessionExpired).toBe(false);
    expect(store.user).toBeNull();
  });

  it("wipes IndexedDB pending attachments on logout and purges previous user attachments on account switch", async () => {
    const records: Array<{ id: string; owner: string; bytes: ArrayBuffer }> = [
      { id: "id-u1", owner: "u1", bytes: new Uint8Array([1, 2]).buffer },
      { id: "id-guest", owner: "guest", bytes: new Uint8Array([3, 4]).buffer }
    ];
    const mockIdb = {
      open: vi.fn(() => {
        const db = {
          onversionchange: null,
          close: vi.fn(),
          transaction: () => {
            const tx: {
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              abort: () => void;
              objectStore: () => unknown;
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort: vi.fn(),
              objectStore: () => ({
                delete: (id: string) => {
                  const idx = records.findIndex((item) => item.id === id);
                  if (idx >= 0) records.splice(idx, 1);
                },
                clear: () => {
                  records.length = 0;
                  queueMicrotask(() => tx.oncomplete?.());
                },
                getAll: () => {
                  const req: { result: typeof records; onsuccess: (() => void) | null } = {
                    result: [...records],
                    onsuccess: null
                  };
                  queueMicrotask(() => {
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
                index: () => ({
                  getAllKeys: (owner: string) => {
                    const req: { result: string[]; onsuccess: (() => void) | null } = {
                      result: records.filter((r) => r.owner === owner).map((r) => r.id),
                      onsuccess: null
                    };
                    queueMicrotask(() => {
                      req.onsuccess?.();
                      tx.oncomplete?.();
                    });
                    return req;
                  }
                })
              })
            };
            return tx;
          }
        };
        const req = {
          result: db,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          onupgradeneeded: null as (() => void) | null
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      })
    } as unknown as IDBFactory;
    vi.stubGlobal("indexedDB", mockIdb);

    // 1. Account switch: fresh login as u2 clears u1 and guest IndexedDB attachments, preserving u2's own
    records.push({ id: "id-u2", owner: "u2", bytes: new Uint8Array([5, 6]).buffer });
    localStorage.setItem("jg:business-form:v1:u1:expense-create", '{"value":{"amount":888}}');
    const store = await seedSession();
    expect(records.map((r) => r.owner)).toEqual(["u1"]);

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          user: {
            id: "u2",
            name: "财务人员",
            phone: "13800000099",
            mustChangePassword: false,
            roleKeys: ["finance_staff"],
            globalRoleKeys: ["finance_staff"]
          },
          tokens: { accessToken: "access-u2", refreshToken: "refresh-u2", expiresIn: 900 }
        }),
        { status: 200 }
      )
    ) as never;
    await store.login("13800000099", "Jgzg@2026");

    expect(localStorage.getItem("jg:business-form:v1:u1:expense-create")).toBeNull();
    expect(records).toHaveLength(0);

    // 2. Explicit logout wipes all IndexedDB attachments including any fallback owners
    records.push(
      { id: "id-u2-2", owner: "u2", bytes: new Uint8Array([7, 8]).buffer },
      { id: "id-stale", owner: "offline-backfill", bytes: new Uint8Array([9]).buffer }
    );
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 200 })) as never;
    await store.logout();

    expect(records).toHaveLength(0);
  });

  it("aborts stalled postAuth(refresh) after 15s timeout so refreshTokens and navigator.locks never deadlock", async () => {
    vi.useFakeTimers();
    try {
      let lockReleased = false;
      vi.stubGlobal("navigator", {
        locks: {
          request: vi.fn(async (_name: string, task: () => Promise<boolean>) => {
            try {
              return await task();
            } finally {
              lockReleased = true;
            }
          })
        }
      });

      const store = await seedSession();
      let capturedSignal: AbortSignal | undefined;
      globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted", "AbortError"));
          });
        });
      }) as never;

      const refreshPromise = store.refreshTokens({ clearSessionOnFailure: false });
      await vi.advanceTimersByTimeAsync(AUTH_REQUEST_TIMEOUT_MS - 1);
      expect(capturedSignal?.aborted).toBe(false);
      expect(lockReleased).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(refreshPromise).resolves.toBe(false);
      expect(capturedSignal?.aborted).toBe(true);
      expect(lockReleased).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches to in-place session_expired instead of clearing user on verifyUnlockPassword 401 when refresh fails", async () => {
    const store = await seedSession();
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      paths.push(String(input));
      return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
    }) as never;

    await expect(store.verifyUnlockPassword("Jgzg@2026")).rejects.toBeInstanceOf(AuthRequestError);
    expect(paths).toEqual(["/api/auth/verify-password", "/api/auth/refresh"]);
    expect(store.sessionExpired).toBe(true);
    expect(store.user?.id).toBe("u1");
    expect(store.accessToken).toBeNull();
    expect(store.refreshToken).toBeNull();
    expect(localStorage.getItem(SCREEN_LOCK_STORAGE_KEY)).toContain("session_expired");

    // Subsequent logout still revokes server session with the captured refreshToken
    const logoutFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = logoutFetch as never;
    await store.logout();
    expect(logoutFetch).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({
        body: JSON.stringify({ refreshToken: "refresh-1" })
      })
    );
  });
});
