import { defineStore } from "pinia";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  extractResponseRequestId,
  formatApiErrorMessage,
  formatUnknownApiError
} from "../api/error-message";
import { clearAllApiReadCaches } from "../api/read-cache";
import { clearApprovalQueueEntries } from "../lib/approval-queue";
import { clearContractDraftLocalRecoveriesForUser } from "../pages/contracts/workbench/contract-draft-local-recovery";

export const AUTH_STORAGE_KEY = "jiangkong-web-admin-auth";

export interface AuthUser {
  id: string;
  name: string;
  phone: string | null;
  mustChangePassword: boolean;
  roleKeys: RoleKey[];
  globalRoleKeys: RoleKey[];
}

interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

interface AuthenticatedSessionResponse {
  user: AuthUser;
  tokens: AuthTokens;
}

interface PersistedSession {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  user: AuthUser | null;
}

export class AuthRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function getStorage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

async function postAuth<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw new Error(formatUnknownApiError(error, "登录请求失败"));
  }

  if (!response.ok) {
    const text = await response.text();
    throw new AuthRequestError(
      formatAuthError(text, response.status, "登录请求失败", extractResponseRequestId(response)),
      response.status
    );
  }

  return response.json() as Promise<T>;
}

function formatAuthError(
  text: string,
  status: number,
  fallback: string,
  headerRequestId?: string | null
) {
  if (!text) {
    return formatApiErrorMessage(text, status, fallback, headerRequestId);
  }

  try {
    const parsed = JSON.parse(text) as { message?: unknown; requestId?: unknown };
    const message = Array.isArray(parsed.message)
      ? parsed.message.filter((item): item is string => typeof item === "string").join("；")
      : typeof parsed.message === "string"
        ? parsed.message
        : "";
    const requestId =
      typeof parsed.requestId === "string" ? parsed.requestId : headerRequestId;

    return formatApiErrorMessage(message, status, fallback, requestId);
  } catch {
    return formatApiErrorMessage(text, status, fallback, headerRequestId);
  }
}

function normalizeUser(user: AuthUser): AuthUser {
  return {
    ...user,
    roleKeys: Array.isArray(user.roleKeys) ? user.roleKeys : [],
    globalRoleKeys: Array.isArray(user.globalRoleKeys) ? user.globalRoleKeys : []
  };
}

async function sendSensitiveAccountChange(
  session: { accessToken: string | null; refreshTokens(): Promise<boolean>; clearSession(): void },
  send: () => Promise<Response>,
  fallback: string
): Promise<AuthenticatedSessionResponse> {
  if (!session.accessToken) throw new Error("请先登录");
  let response: Response;
  try {
    response = await send();
    // A 401 is a rejected request, so renewing authentication cannot replay a committed change.
    if (response.status === 401 && await session.refreshTokens()) response = await send();
  } catch (error) {
    throw new Error(formatUnknownApiError(error, fallback));
  }
  if (response.status === 401) {
    session.clearSession();
    throw new AuthRequestError("登录已过期，请返回登录后重试", 401);
  }
  if (!response.ok) {
    throw new Error(
      formatAuthError(
        await response.text(),
        response.status,
        fallback,
        extractResponseRequestId(response)
      )
    );
  }
  return response.json() as Promise<AuthenticatedSessionResponse>;
}

const refreshInFlightByStore = new WeakMap<
  object,
  { refreshToken: string; promise: Promise<boolean> }
>();
const crossTabSyncCleanupByWindow = new WeakMap<Window, () => void>();

function parsePersistedSession(raw: string | null | undefined): PersistedSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken &&
      typeof parsed.refreshToken === "string" &&
      parsed.refreshToken &&
      parsed.user &&
      typeof parsed.user === "object" &&
      typeof parsed.user.id === "string"
    ) {
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        user: normalizeUser(parsed.user as AuthUser)
      };
    }
  } catch {
    return null;
  }
  return null;
}

export const useAuthStore = defineStore("auth", {
  state: (): AuthState => ({
    accessToken: null,
    refreshToken: null,
    user: null
  }),
  getters: {
    isAuthenticated: (state) => Boolean(state.accessToken && state.user)
  },
  actions: {
    persist() {
      const storage = getStorage();
      if (!storage) {
        return;
      }

      if (this.accessToken && this.refreshToken && this.user) {
        const session: PersistedSession = {
          accessToken: this.accessToken,
          refreshToken: this.refreshToken,
          user: normalizeUser(this.user)
        };
        storage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      } else {
        storage.removeItem(AUTH_STORAGE_KEY);
      }
    },
    restore() {
      const raw = getStorage()?.getItem(AUTH_STORAGE_KEY);
      if (!raw) {
        return;
      }

      const session = parsePersistedSession(raw);
      if (!session) {
        this.clearSession();
        return;
      }
      this.accessToken = session.accessToken;
      this.refreshToken = session.refreshToken;
      this.user = session.user;
    },
    syncFromStorageEvent(newValue: string | null) {
      const previousUserId = this.user?.id ?? null;
      if (!newValue) {
        this.accessToken = null;
        this.refreshToken = null;
        this.user = null;
        clearAllApiReadCaches();
        clearApprovalQueueEntries();
        return;
      }
      const session = parsePersistedSession(newValue);
      if (!session) {
        return;
      }
      this.accessToken = session.accessToken;
      this.refreshToken = session.refreshToken;
      this.user = session.user;
      if (previousUserId && previousUserId !== session.user.id) {
        clearAllApiReadCaches();
        clearApprovalQueueEntries();
      }
    },
    installCrossTabSync(
      win: Window | undefined = typeof window === "undefined" ? undefined : window,
      onExternalLogout?: () => void
    ): () => void {
      if (!win || typeof win.addEventListener !== "function") {
        return () => undefined;
      }
      const existing = crossTabSyncCleanupByWindow.get(win);
      if (existing) {
        return existing;
      }
      const onStorage = (event: StorageEvent) => {
        if (event.key !== AUTH_STORAGE_KEY) return;
        const wasAuthenticated = this.isAuthenticated;
        this.syncFromStorageEvent(event.newValue);
        if (wasAuthenticated && !this.isAuthenticated) {
          onExternalLogout?.();
        }
      };
      win.addEventListener("storage", onStorage);
      const cleanup = () => {
        win.removeEventListener("storage", onStorage);
        crossTabSyncCleanupByWindow.delete(win);
      };
      crossTabSyncCleanupByWindow.set(win, cleanup);
      return cleanup;
    },
    clearSession() {
      this.accessToken = null;
      this.refreshToken = null;
      this.user = null;
      clearAllApiReadCaches();
      clearApprovalQueueEntries();
      this.persist();
    },
    async login(phone: string, password: string) {
      const result = await postAuth<{ user: AuthUser; tokens: AuthTokens }>("login", {
        phone,
        password
      });

      const previousUserId = this.user?.id ?? null;
      this.accessToken = result.tokens.accessToken;
      this.refreshToken = result.tokens.refreshToken;
      const user = normalizeUser(result.user);
      this.user = user;
      clearAllApiReadCaches();
      if (!previousUserId || previousUserId !== user.id) {
        clearApprovalQueueEntries();
      }
      this.persist();

      return user;
    },
    async refreshTokens({ clearSessionOnFailure = true }: { clearSessionOnFailure?: boolean } = {}): Promise<boolean> {
      const accessToken = this.accessToken;
      const refreshToken = this.refreshToken;
      const user = this.user;
      if (!refreshToken) {
        return false;
      }

      // Adopt a fresher session already rotated in another tab before burning the old refresh token.
      const stored = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
      if (
        stored &&
        user &&
        stored.user.id === user.id &&
        stored.refreshToken !== refreshToken &&
        stored.accessToken !== accessToken
      ) {
        this.accessToken = stored.accessToken;
        this.refreshToken = stored.refreshToken;
        this.user = stored.user;
        return true;
      }

      // Single-flight refresh lock shared across apiFetch and sendSensitiveAccountChange.
      const inFlight = refreshInFlightByStore.get(this);
      if (inFlight && inFlight.refreshToken === refreshToken) {
        return inFlight.promise;
      }

      const entry: { refreshToken: string; promise: Promise<boolean> } = {
        refreshToken,
        promise: Promise.resolve(false)
      };
      entry.promise = (async () => {
        try {
          const result = await postAuth<{ tokens: AuthTokens }>("refresh", {
            refreshToken
          });
          if (this.user?.id !== user?.id || this.refreshToken !== refreshToken) {
            // Another tab or action rotated/changed the session while our refresh was in flight.
            const latest = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
            if (latest && user && latest.user.id === user.id && latest.accessToken) {
              this.accessToken = latest.accessToken;
              this.refreshToken = latest.refreshToken;
              this.user = latest.user;
              return true;
            }
            return false;
          }
          this.accessToken = result.tokens.accessToken;
          this.refreshToken = result.tokens.refreshToken;
          this.persist();
          return true;
        } catch {
          // If a storage event already rotated this tab's session while our refresh was in flight, treat as refreshed.
          if (
            user &&
            this.user?.id === user.id &&
            this.refreshToken &&
            this.refreshToken !== refreshToken &&
            this.accessToken &&
            this.accessToken !== accessToken
          ) {
            return true;
          }
          // Before clearing session, check if another tab rotated the token concurrently in storage.
          const latest = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
          if (
            latest &&
            user &&
            latest.user.id === user.id &&
            latest.refreshToken !== refreshToken &&
            latest.accessToken !== accessToken
          ) {
            this.accessToken = latest.accessToken;
            this.refreshToken = latest.refreshToken;
            this.user = latest.user;
            return true;
          }
          if (clearSessionOnFailure && this.user?.id === user?.id && this.refreshToken === refreshToken) {
            this.clearSession();
          }
          return false;
        } finally {
          if (refreshInFlightByStore.get(this) === entry) {
            refreshInFlightByStore.delete(this);
          }
        }
      })();

      refreshInFlightByStore.set(this, entry);
      return entry.promise;
    },
    async changePassword(oldPassword: string, newPassword: string, name?: string) {
      const result = await sendSensitiveAccountChange(this, () => fetch("/api/auth/change-password", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` },
        body: JSON.stringify({ oldPassword, newPassword, ...(name ? { name } : {}) })
      }), "修改密码失败");
      this.accessToken = result.tokens.accessToken;
      this.refreshToken = result.tokens.refreshToken;
      this.user = normalizeUser(result.user);
      this.persist();
    },
    async updateProfile(name: string, phone: string, currentPassword: string, code?: string) {
      const result = await sendSensitiveAccountChange(this, () => fetch("/api/auth/profile", {
        method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` },
        body: JSON.stringify({ name, phone, currentPassword, ...(code ? { code } : {}) })
      }), "修改账号资料失败");
      this.accessToken = result.tokens.accessToken;
      this.refreshToken = result.tokens.refreshToken;
      this.user = normalizeUser(result.user);
      this.persist();
    },
    async logout() {
      const refreshToken = this.refreshToken;
      const userId = this.user?.id;
      const storage = getStorage();
      if (storage && userId) {
        clearContractDraftLocalRecoveriesForUser(storage, userId);
      }
      this.clearSession();

      if (!refreshToken) {
        return;
      }

      try {
        await postAuth("logout", { refreshToken });
      } catch {
        // 登出是尽力而为：本地态已清，后端撤销失败不阻塞用户。
      }
    }
  }
});
