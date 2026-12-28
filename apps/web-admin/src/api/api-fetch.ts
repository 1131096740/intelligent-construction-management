import { useAuthStore } from "../auth/auth.store";
import { createApiFetch } from "./http";
import { publishApiRequestFailure } from "./api-request-failure";
import { createOperatingReadFetch } from "./operating-read-fetch";
import { createReadCacheFetch } from "./read-cache";

export interface ApiFetchNavigationHandlers {
  redirectToLogin: () => void;
  redirectToPasswordChange: () => void;
  isOnLoginRoute?: () => boolean;
}

let navigationHandlers: ApiFetchNavigationHandlers | null = null;

/**
 * 由路由层在初始化时注入跳页回调，避免底层 api-fetch 反向依赖 routes 形成全局循环依赖。
 */
export function configureApiFetchNavigation(
  handlers: ApiFetchNavigationHandlers | null
): void {
  navigationHandlers = handlers;
}

function isCurrentlyOnLoginRoute(): boolean {
  if (navigationHandlers?.isOnLoginRoute) {
    return navigationHandlers.isOnLoginRoute();
  }
  return typeof window !== "undefined" && window.location.pathname === "/login";
}

function isUnauthorizedHttpFailure(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "status" in error &&
      (error as { status?: unknown }).status === 401
  );
}

/**
 * 接入 Pinia 登录态与路由回调的默认鉴权 fetch。
 * 当已有登录用户且不在 `/login` 时，登录态过期（refresh 失败）转入原位锁屏解锁态，
 * 保护隐藏业务视图并在重新验证解锁后重新加载当前页；否则清理会话并跳登录页。
 */
export const apiFetch = createReadCacheFetch(
  createOperatingReadFetch(createApiFetch({
    getAccessToken: () => useAuthStore().accessToken,
    refresh: () => useAuthStore().refreshTokens({ clearSessionOnFailure: false }),
    onUnauthorized: () => {
      const auth = useAuthStore();
      if (auth.user && !isCurrentlyOnLoginRoute()) {
        if (!auth.sessionExpired) {
          auth.markSessionExpired();
        }
        return;
      }
      if (auth.user || auth.accessToken || auth.refreshToken || auth.cookieMode) {
        auth.clearSession();
      }
      navigationHandlers?.redirectToLogin();
    },
    onPasswordChangeRequired: () => {
      const auth = useAuthStore();
      if (auth.user && !auth.user.mustChangePassword) {
        auth.user = { ...auth.user, mustChangePassword: true };
        auth.persist();
      }
      navigationHandlers?.redirectToPasswordChange();
    },
    onRequestFailure: (path, error) => {
      const auth = useAuthStore();
      if (auth.sessionExpired && isUnauthorizedHttpFailure(error)) {
        return;
      }
      publishApiRequestFailure(path, error);
    }
  }), () => useAuthStore().user),
  () => {
    const auth = useAuthStore();
    return `${auth.user?.id ?? "anon"}:${auth.accessToken ? "auth" : "guest"}`;
  }
);
