import { defineStore } from "pinia";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  extractResponseRequestId,
  formatApiErrorMessage,
  formatUnknownApiError
} from "../api/error-message";
import { clearAllApiReadCaches } from "../api/read-cache";
import { clearApprovalQueueEntries } from "../lib/approval-queue";
import { clearContractDraftLocalRecoveriesForUser } from "../lib/contract-draft-local-recovery";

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
  refreshCookieOnly?: boolean;
}

interface TwoFactorChallengeResponse {
  requiresTwoFactor: true;
  challengeToken: string;
  maskedPhone: string;
  retryAfterSeconds: number;
}

type LoginApiResponse = AuthenticatedSessionResponse | TwoFactorChallengeResponse;

interface PersistedSession {
  accessToken: string;
  refreshToken?: string;
  cookieMode?: boolean;
  user: AuthUser;
}

interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  cookieMode: boolean;
  user: AuthUser | null;
  sessionExpired: boolean;
}

export class AuthRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class TwoFactorChallengeError extends Error {
  constructor(
    readonly challengeToken: string,
    readonly maskedPhone: string,
    readonly retryAfterSeconds: number
  ) {
    super("当前高权限账号在新设备登录，需要完成短信二次验证");
    this.name = "TwoFactorChallengeError";
  }
}

function getStorage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

async function postAuth<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth/${path}`, {
      method: "POST",
      credentials: "same-origin",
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
    const hasRefreshToken = typeof parsed.refreshToken === "string" && parsed.refreshToken.length > 0;
    const isCookieMode = parsed.cookieMode === true;
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken &&
      (hasRefreshToken || isCookieMode) &&
      parsed.user &&
      typeof parsed.user === "object" &&
      typeof parsed.user.id === "string"
    ) {
      return {
        accessToken: parsed.accessToken,
        ...(hasRefreshToken ? { refreshToken: parsed.refreshToken } : {}),
        ...(isCookieMode ? { cookieMode: true } : {}),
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
    cookieMode: false,
    user: null,
    sessionExpired: false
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

      if (this.accessToken && this.user && (this.refreshToken || this.cookieMode)) {
        const session: PersistedSession = this.cookieMode
          ? {
              accessToken: this.accessToken,
              cookieMode: true,
              user: normalizeUser(this.user)
            }
          : {
              accessToken: this.accessToken,
              refreshToken: this.refreshToken ?? "",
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
      this.refreshToken = session.cookieMode ? null : (session.refreshToken ?? null);
      this.cookieMode = Boolean(session.cookieMode);
      this.user = session.user;
      this.sessionExpired = false;
    },
    syncFromStorageEvent(newValue: string | null) {
      const previousUserId = this.user?.id ?? null;
      if (!newValue) {
        this.accessToken = null;
        this.refreshToken = null;
        this.cookieMode = false;
        this.user = null;
        this.sessionExpired = false;
        clearAllApiReadCaches();
        clearApprovalQueueEntries();
        return;
      }
      const session = parsePersistedSession(newValue);
      if (!session) {
        return;
      }
      this.accessToken = session.accessToken;
      this.refreshToken = session.cookieMode ? null : (session.refreshToken ?? null);
      this.cookieMode = Boolean(session.cookieMode);
      this.user = session.user;
      this.sessionExpired = false;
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
    markSessionExpired() {
      this.accessToken = null;
      this.refreshToken = null;
      this.cookieMode = false;
      this.sessionExpired = true;
      clearAllApiReadCaches();
      this.persist();
    },
    clearSession() {
      this.accessToken = null;
      this.refreshToken = null;
      this.cookieMode = false;
      this.user = null;
      this.sessionExpired = false;
      clearAllApiReadCaches();
      clearApprovalQueueEntries();
      this.persist();
    },
    applyAuthenticatedSession(result: AuthenticatedSessionResponse): AuthUser {
      const previousUserId = this.user?.id ?? null;
      const useCookieOnly = Boolean(result.refreshCookieOnly || !result.tokens.refreshToken);
      this.accessToken = result.tokens.accessToken;
      this.cookieMode = useCookieOnly;
      this.refreshToken = useCookieOnly ? null : result.tokens.refreshToken;
      const user = normalizeUser(result.user);
      this.user = user;
      this.sessionExpired = false;
      clearAllApiReadCaches();
      if (!previousUserId || previousUserId !== user.id) {
        clearApprovalQueueEntries();
      }
      this.persist();
      return user;
    },
    async login(phone: string, password: string) {
      const result = await postAuth<LoginApiResponse>("login", {
        phone,
        password
      });

      if ("requiresTwoFactor" in result) {
        throw new TwoFactorChallengeError(
          result.challengeToken,
          result.maskedPhone,
          result.retryAfterSeconds
        );
      }

      return this.applyAuthenticatedSession(result);
    },
    async verifyTwoFactorLogin(challengeToken: string, code: string) {
      const result = await postAuth<AuthenticatedSessionResponse>("login/verify-2fa", {
        challengeToken,
        code
      });
      return this.applyAuthenticatedSession(result);
    },
    async resendTwoFactorLogin(challengeToken: string) {
      return postAuth<{ ok: true; maskedPhone: string; retryAfterSeconds: number }>(
        "login/resend-2fa",
        { challengeToken }
      );
    },
    async refreshTokens({ clearSessionOnFailure = true }: { clearSessionOnFailure?: boolean } = {}): Promise<boolean> {
      const accessToken = this.accessToken;
      const refreshToken = this.refreshToken;
      const cookieMode = this.cookieMode;
      const user = this.user;
      if (!refreshToken && !cookieMode) {
        return false;
      }

      const flightKey = refreshToken ?? "__cookie__";

      // Adopt a fresher session already rotated in another tab before burning the old refresh token.
      const stored = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
      if (
        stored &&
        user &&
        stored.user.id === user.id &&
        stored.accessToken !== accessToken &&
        (cookieMode || stored.refreshToken !== refreshToken)
      ) {
        this.accessToken = stored.accessToken;
        this.cookieMode = Boolean(stored.cookieMode);
        this.refreshToken = stored.cookieMode ? null : (stored.refreshToken ?? null);
        this.user = stored.user;
        return true;
      }

      // Single-flight refresh lock shared across apiFetch and sendSensitiveAccountChange.
      const inFlight = refreshInFlightByStore.get(this);
      if (inFlight && inFlight.refreshToken === flightKey) {
        return inFlight.promise;
      }

      const entry: { refreshToken: string; promise: Promise<boolean> } = {
        refreshToken: flightKey,
        promise: Promise.resolve(false)
      };
      entry.promise = (async () => {
        try {
          const result = await postAuth<{ tokens: AuthTokens; refreshCookieOnly?: boolean }>(
            "refresh",
            cookieMode ? {} : { refreshToken }
          );
          if (this.user?.id !== user?.id || this.refreshToken !== refreshToken || this.cookieMode !== cookieMode) {
            // Another tab or action rotated/changed the session while our refresh was in flight.
            const latest = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
            if (latest && user && latest.user.id === user.id && latest.accessToken) {
              this.accessToken = latest.accessToken;
              this.cookieMode = Boolean(latest.cookieMode);
              this.refreshToken = latest.cookieMode ? null : (latest.refreshToken ?? null);
              this.user = latest.user;
              return true;
            }
            return false;
          }
          const nextCookieOnly = Boolean(result.refreshCookieOnly || cookieMode || !result.tokens.refreshToken);
          this.accessToken = result.tokens.accessToken;
          this.cookieMode = nextCookieOnly;
          this.refreshToken = nextCookieOnly ? null : result.tokens.refreshToken;
          this.sessionExpired = false;
          this.persist();
          return true;
        } catch {
          // If a storage event already rotated this tab's session while our refresh was in flight, treat as refreshed.
          if (
            user &&
            this.user?.id === user.id &&
            this.accessToken &&
            this.accessToken !== accessToken &&
            (cookieMode || (this.refreshToken && this.refreshToken !== refreshToken))
          ) {
            return true;
          }
          // Before clearing session, check if another tab rotated the token concurrently in storage.
          const latest = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
          if (
            latest &&
            user &&
            latest.user.id === user.id &&
            latest.accessToken !== accessToken &&
            (cookieMode || latest.refreshToken !== refreshToken)
          ) {
            this.accessToken = latest.accessToken;
            this.cookieMode = Boolean(latest.cookieMode);
            this.refreshToken = latest.cookieMode ? null : (latest.refreshToken ?? null);
            this.user = latest.user;
            return true;
          }
          if (
            clearSessionOnFailure &&
            this.user?.id === user?.id &&
            this.refreshToken === refreshToken &&
            this.cookieMode === cookieMode
          ) {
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
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` },
        body: JSON.stringify({ oldPassword, newPassword, ...(name ? { name } : {}) })
      }), "修改密码失败");
      const useCookieOnly = Boolean(result.refreshCookieOnly || this.cookieMode || !result.tokens.refreshToken);
      this.accessToken = result.tokens.accessToken;
      this.cookieMode = useCookieOnly;
      this.refreshToken = useCookieOnly ? null : result.tokens.refreshToken;
      this.user = normalizeUser(result.user);
      this.persist();
    },
    async updateProfile(name: string, phone: string, currentPassword: string, code?: string) {
      const result = await sendSensitiveAccountChange(this, () => fetch("/api/auth/profile", {
        method: "PATCH", credentials: "same-origin",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` },
        body: JSON.stringify({ name, phone, currentPassword, ...(code ? { code } : {}) })
      }), "修改账号资料失败");
      const useCookieOnly = Boolean(result.refreshCookieOnly || this.cookieMode || !result.tokens.refreshToken);
      this.accessToken = result.tokens.accessToken;
      this.cookieMode = useCookieOnly;
      this.refreshToken = useCookieOnly ? null : result.tokens.refreshToken;
      this.user = normalizeUser(result.user);
      this.persist();
    },
    async verifyUnlockPassword(password: string): Promise<{ ok: true }> {
      if (!this.accessToken) throw new Error("请先登录");
      const send = () =>
        fetch("/api/auth/verify-password", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.accessToken}`
          },
          body: JSON.stringify({ password })
        });
      let response: Response;
      try {
        response = await send();
        if (response.status === 401 && await this.refreshTokens()) {
          response = await send();
        }
      } catch (error) {
        throw new Error(formatUnknownApiError(error, "密码校验失败，请重新输入"));
      }
      if (response.status === 401) {
        this.clearSession();
        throw new AuthRequestError("登录已过期，请返回登录后重试", 401);
      }
      if (!response.ok) {
        throw new Error(
          formatAuthError(
            await response.text(),
            response.status,
            "密码校验失败，请重新输入",
            extractResponseRequestId(response)
          )
        );
      }
      return response.json() as Promise<{ ok: true }>;
    },
    async logout() {
      const refreshToken = this.refreshToken;
      const cookieMode = this.cookieMode;
      const userId = this.user?.id;
      const storage = getStorage();
      if (storage && userId) {
        clearContractDraftLocalRecoveriesForUser(storage, userId);
      }
      this.clearSession();

      if (!refreshToken && !cookieMode) {
        return;
      }

      try {
        await postAuth("logout", refreshToken ? { refreshToken } : {});
      } catch {
        // 登出是尽力而为：本地态已清，后端撤销失败不阻塞用户。
      }
    }
  }
});
