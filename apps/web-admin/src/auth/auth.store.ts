import { defineReactiveStore } from "../stores/reactive-store";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  extractResponseRequestId,
  formatApiErrorMessage,
  formatUnknownApiError
} from "../api/error-message";
import { clearAllApiReadCaches } from "../api/read-cache";
import {
  clearApprovalQueueEntries,
  notifyApprovalSessionExpired
} from "../lib/approval-queue";
import { clearApplicationSession } from "../lib/employee-application-session";
import { clearUserLocalDraftsOnLogout } from "../lib/logout-draft-cleanup";
import { pendingAttachmentStore } from "../lib/pending-attachment-store";
import { clearScreenLockState, writeScreenLockState } from "../lib/screen-lock-state";
import { acquireAuthRefreshLock } from "./refresh-lock";

function clearContinuousApprovalState() {
  clearApprovalQueueEntries();
}

function pauseContinuousApprovalOnSessionExpired() {
  notifyApprovalSessionExpired();
}

export const AUTH_STORAGE_KEY = "jiangkong-web-admin-auth";
export const AUTH_REQUEST_TIMEOUT_MS = 15_000;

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
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

async function postAuth<T>(
  path: string,
  body: unknown,
  timeoutMs = AUTH_REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timedOut = false;
  const timer = controller
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    let response: Response;
    try {
      response = await fetch(`/api/auth/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch (error) {
      if (timedOut) {
        throw new Error("请求超时，请检查网络或稍后重试。");
      }
      throw new Error(formatUnknownApiError(error, "登录请求失败"));
    }

    if (!response.ok) {
      const text = await response.text();
      throw new AuthRequestError(
        formatAuthError(text, response.status, "登录请求失败", extractResponseRequestId(response)),
        response.status
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (timedOut && !(error instanceof AuthRequestError)) {
      throw new Error("请求超时，请检查网络或稍后重试。");
    }
    throw error;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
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
const lastKnownUserIdByStore = new WeakMap<object, string>();
const pendingServerLogoutByStore = new WeakMap<
  object,
  { refreshToken: string | null; cookieMode: boolean }
>();
const pendingSwitchCleanupByStore = new WeakMap<object, Promise<void>>();

async function clearOtherUsersPendingAttachments(activeUserId: string): Promise<void> {
  try {
    await pendingAttachmentStore().clearOtherOwners(activeUserId);
  } catch {
    // IndexedDB cleanup on account switch must never block authentication.
  }
}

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

export const useAuthStore = defineReactiveStore("auth", {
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
      lastKnownUserIdByStore.set(this, session.user.id);
      pendingServerLogoutByStore.delete(this);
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
        clearContinuousApprovalState();
        if (previousUserId) {
          void clearUserLocalDraftsOnLogout({
            userId: previousUserId,
            local: getStorage(),
            session: getSessionStorage(),
            clearAllPendingAttachments: true
          });
        }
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
        clearContinuousApprovalState();
        void clearUserLocalDraftsOnLogout({
          userId: previousUserId,
          local: getStorage(),
          session: getSessionStorage()
        });
        void clearOtherUsersPendingAttachments(session.user.id);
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
      const userId = this.user?.id;
      if (this.refreshToken || this.cookieMode || userId) {
        pendingServerLogoutByStore.set(this, {
          refreshToken: this.refreshToken,
          cookieMode: this.cookieMode
        });
      }
      this.accessToken = null;
      this.refreshToken = null;
      this.cookieMode = false;
      this.sessionExpired = true;
      clearAllApiReadCaches();
      pauseContinuousApprovalOnSessionExpired();
      if (userId) {
        lastKnownUserIdByStore.set(this, userId);
        writeScreenLockState({ userId, reason: "session_expired" }, getStorage());
      }
      this.persist();
    },
    clearSession() {
      const userId = this.user?.id;
      if (userId) {
        lastKnownUserIdByStore.set(this, userId);
        clearScreenLockState(userId, getStorage());
      }
      this.accessToken = null;
      this.refreshToken = null;
      this.cookieMode = false;
      this.user = null;
      this.sessionExpired = false;
      clearAllApiReadCaches();
      clearContinuousApprovalState();
      this.persist();
    },
    applyAuthenticatedSession(result: AuthenticatedSessionResponse): AuthUser {
      const previousUserId = this.user?.id ?? lastKnownUserIdByStore.get(this) ?? null;
      const useCookieOnly = Boolean(result.refreshCookieOnly || !result.tokens.refreshToken);
      this.accessToken = result.tokens.accessToken;
      this.cookieMode = useCookieOnly;
      this.refreshToken = useCookieOnly ? null : result.tokens.refreshToken;
      const user = normalizeUser(result.user);
      this.user = user;
      this.sessionExpired = false;
      lastKnownUserIdByStore.set(this, user.id);
      pendingServerLogoutByStore.delete(this);
      clearScreenLockState(undefined, getStorage());
      clearAllApiReadCaches();
      if (!previousUserId || previousUserId !== user.id) {
        clearContinuousApprovalState();
      }
      const cleanupTasks: Promise<void>[] = [clearOtherUsersPendingAttachments(user.id)];
      if (previousUserId && previousUserId !== user.id) {
        cleanupTasks.push(
          clearUserLocalDraftsOnLogout({
            userId: previousUserId,
            local: getStorage(),
            session: getSessionStorage()
          })
        );
      }
      pendingSwitchCleanupByStore.set(
        this,
        Promise.all(cleanupTasks).then(() => undefined)
      );
      this.persist();
      return user;
    },
    async login(phone: string, password: string, emergencyEscapeToken?: string) {
      const trimmedEscapeToken = emergencyEscapeToken?.trim();
      const result = await postAuth<LoginApiResponse>("login", {
        phone,
        password,
        ...(trimmedEscapeToken ? { emergencyEscapeToken: trimmedEscapeToken } : {})
      });

      if ("requiresTwoFactor" in result) {
        throw new TwoFactorChallengeError(
          result.challengeToken,
          result.maskedPhone,
          result.retryAfterSeconds
        );
      }

      const user = this.applyAuthenticatedSession(result);
      await pendingSwitchCleanupByStore.get(this);
      return user;
    },
    async verifyTwoFactorLogin(challengeToken: string, code: string) {
      const result = await postAuth<AuthenticatedSessionResponse>("login/verify-2fa", {
        challengeToken,
        code
      });
      const user = this.applyAuthenticatedSession(result);
      await pendingSwitchCleanupByStore.get(this);
      return user;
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

      const adoptRotatedInMemory = (): boolean =>
        Boolean(
          user &&
            this.user?.id === user.id &&
            this.accessToken &&
            this.accessToken !== accessToken &&
            (cookieMode || (this.refreshToken && this.refreshToken !== refreshToken))
        );

      const adoptRotatedFromStorage = (): boolean => {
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
          this.sessionExpired = false;
          lastKnownUserIdByStore.set(this, stored.user.id);
          return true;
        }
        return false;
      };

      // Fast path before waiting on locks: adopt a fresher session already rotated in another tab.
      if (adoptRotatedFromStorage()) {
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
      entry.promise = acquireAuthRefreshLock(async () => {
        // Must re-read AUTH_STORAGE_KEY first inside the lock: if another tab rotated tokens
        // while we waited, adopt the latest session directly without consuming the old refreshToken.
        if (adoptRotatedInMemory() || adoptRotatedFromStorage()) {
          return true;
        }
        if (user && !this.user) {
          return false;
        }

        try {
          const result = await postAuth<{ tokens: AuthTokens; refreshCookieOnly?: boolean }>(
            "refresh",
            cookieMode ? {} : { refreshToken }
          );
          if (this.user?.id !== user?.id || this.refreshToken !== refreshToken || this.cookieMode !== cookieMode) {
            if (adoptRotatedInMemory()) {
              return true;
            }
            // Another tab or action rotated/changed the session while our refresh was in flight.
            const latest = parsePersistedSession(getStorage()?.getItem(AUTH_STORAGE_KEY));
            if (latest && user && latest.user.id === user.id && latest.accessToken) {
              this.accessToken = latest.accessToken;
              this.cookieMode = Boolean(latest.cookieMode);
              this.refreshToken = latest.cookieMode ? null : (latest.refreshToken ?? null);
              this.user = latest.user;
              this.sessionExpired = false;
              lastKnownUserIdByStore.set(this, latest.user.id);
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
          if (adoptRotatedInMemory() || adoptRotatedFromStorage()) {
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
      }, { storage: getStorage() });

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
      const initialRefreshToken = this.refreshToken;
      const initialCookieMode = this.cookieMode;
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
        if (response.status === 401 && await this.refreshTokens({ clearSessionOnFailure: false })) {
          response = await send();
        }
      } catch (error) {
        throw new Error(formatUnknownApiError(error, "密码校验失败，请重新输入"));
      }
      if (response.status === 401) {
        if (this.user) {
          this.markSessionExpired();
          if (initialRefreshToken || initialCookieMode) {
            pendingServerLogoutByStore.set(this, {
              refreshToken: initialRefreshToken,
              cookieMode: initialCookieMode
            });
          }
          throw new AuthRequestError("登录状态已过期，请重新验证密码后继续", 401);
        }
        if (initialRefreshToken || initialCookieMode) {
          pendingServerLogoutByStore.set(this, {
            refreshToken: initialRefreshToken,
            cookieMode: initialCookieMode
          });
        }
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
      const wasSessionExpired = this.sessionExpired;
      const pendingServerLogout = pendingServerLogoutByStore.get(this);
      const effectiveRefreshToken = refreshToken ?? pendingServerLogout?.refreshToken ?? null;
      const shouldCallBackendLogout = Boolean(
        refreshToken ||
          cookieMode ||
          wasSessionExpired ||
          pendingServerLogout?.cookieMode ||
          pendingServerLogout?.refreshToken
      );
      const userId = this.user?.id ?? lastKnownUserIdByStore.get(this) ?? null;
      const storage = getStorage();
      const session = getSessionStorage();
      const cleanupPromise = clearUserLocalDraftsOnLogout({
        userId,
        local: storage,
        session,
        clearAllPendingAttachments: true
      });
      clearApplicationSession(session);
      clearScreenLockState(userId, storage);
      pendingServerLogoutByStore.delete(this);
      lastKnownUserIdByStore.delete(this);
      this.clearSession();
      await cleanupPromise;

      if (!shouldCallBackendLogout) {
        return;
      }

      try {
        await postAuth(
          "logout",
          effectiveRefreshToken ? { refreshToken: effectiveRefreshToken } : {}
        );
      } catch {
        // 登出是尽力而为：本地态已清，后端撤销失败不阻塞用户。
      }
    }
  }
});
