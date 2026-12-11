import { useAuthStore } from "../auth/auth.store";
import { createApiFetch } from "./http";
import { publishApiRequestFailure } from "./api-request-failure";
import { createOperatingReadFetch } from "./operating-read-fetch";
import { createReadCacheFetch } from "./read-cache";

export interface ApiFetchNavigationHandlers {
  redirectToLogin: () => void;
  redirectToPasswordChange: () => void;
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

/**
 * 接入 Pinia 登录态与路由回调的默认鉴权 fetch。
 * 登录态失效（refresh 也救不回）时清理并跳登录页，带上 redirect 以便回跳。
 */
export const apiFetch = createReadCacheFetch(
  createOperatingReadFetch(createApiFetch({
    getAccessToken: () => useAuthStore().accessToken,
    refresh: () => useAuthStore().refreshTokens({ clearSessionOnFailure: false }),
    onUnauthorized: () => {
      useAuthStore().clearSession();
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
    onRequestFailure: publishApiRequestFailure
  }), () => useAuthStore().user),
  () => {
    const auth = useAuthStore();
    return `${auth.user?.id ?? "anon"}:${auth.accessToken ? "auth" : "guest"}`;
  }
);
