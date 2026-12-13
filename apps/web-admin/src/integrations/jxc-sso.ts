import { canAccessJxcIntegration, type RoleKey } from "@jiangkong/shared-domain";
import { apiFetch } from "../api/api-fetch";
import { formatApiErrorMessage, formatUnknownApiError } from "../api/error-message";
import { withAuth } from "../api/http";

export const JXC_SSO_TICKET_API_PATH = "/integrations/jxc/sso-ticket";
export const JXC_SSO_POPUP_BLOCKED_MESSAGE =
  "浏览器拦截了新窗口，请允许当前站点弹出窗口后重试";
const JXC_SSO_DEFAULT_ERROR_MESSAGE = "打开建材进销存失败，请稍后重试";

export interface JxcSsoUserLike {
  roleKeys?: readonly RoleKey[] | null;
}

export interface JxcSsoLaunchResponse {
  launchUrl: string;
  expiresInSeconds: number;
}

export interface JxcPopupWindowLike {
  opener: unknown;
  location: {
    replace(url: string): void;
  };
  close(): void;
}

export interface JxcWindowLike {
  open(url?: string, target?: string, features?: string): JxcPopupWindowLike | null;
}

export interface RequestJxcSsoLaunchOptions {
  fetchImpl?: typeof fetch;
  isProduction?: boolean;
}

export interface OpenJxcSystemOptions {
  accessToken?: string;
  fetchImpl?: typeof fetch;
  windowRef?: JxcWindowLike;
  onError?: (message: string) => void;
  isProduction?: boolean;
}

export type OpenJxcSystemResult =
  | { ok: true; launchUrl: string }
  | { ok: false; error: string };

export function canOpenJxcSystem(user: JxcSsoUserLike | null | undefined): boolean {
  return canAccessJxcIntegration(user?.roleKeys);
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function isProductionRuntime(override?: boolean): boolean {
  if (typeof override === "boolean") {
    return override;
  }
  if (import.meta.env?.PROD) {
    return true;
  }
  return typeof process !== "undefined" && process.env?.NODE_ENV === "production";
}

function isValidHttpLaunchUrl(value: unknown, isProduction = isProductionRuntime()): value is string {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }
  try {
    const parsed = new URL(value);
    if (!parsed.hostname || parsed.username || parsed.password) {
      return false;
    }
    if (parsed.protocol === "https:") {
      return true;
    }
    return !isProduction && parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function extractApiErrorMessage(text: string, status: number): string {
  if (!text) {
    return formatApiErrorMessage("", status, JXC_SSO_DEFAULT_ERROR_MESSAGE);
  }
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    const message = Array.isArray(parsed.message)
      ? parsed.message.filter((item): item is string => typeof item === "string").join("；")
      : typeof parsed.message === "string"
        ? parsed.message
        : "";
    return formatApiErrorMessage(message, status, JXC_SSO_DEFAULT_ERROR_MESSAGE);
  } catch {
    return formatApiErrorMessage(text, status, JXC_SSO_DEFAULT_ERROR_MESSAGE);
  }
}

export async function requestJxcSsoLaunch(
  accessToken?: string,
  options: RequestJxcSsoLaunchOptions = {}
): Promise<JxcSsoLaunchResponse> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" }
  };

  let response: Response;
  try {
    if (typeof accessToken === "string" || options.fetchImpl) {
      const fetchFn = options.fetchImpl ?? fetch;
      response = await fetchFn(
        `/api${JXC_SSO_TICKET_API_PATH}`,
        withAuth(init, accessToken ?? null)
      );
    } else {
      response = await apiFetch(JXC_SSO_TICKET_API_PATH, init);
    }
  } catch (error) {
    throw new Error(formatUnknownApiError(error, JXC_SSO_DEFAULT_ERROR_MESSAGE));
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(extractApiErrorMessage(text, response.status));
  }

  const data = (await response.json()) as Partial<JxcSsoLaunchResponse> | null;
  if (!data || !isValidHttpLaunchUrl(data.launchUrl, isProductionRuntime(options.isProduction))) {
    throw new Error("未获取到有效的建材进销存免登地址，请联系管理员");
  }

  return {
    launchUrl: data.launchUrl,
    expiresInSeconds:
      typeof data.expiresInSeconds === "number" && Number.isFinite(data.expiresInSeconds)
        ? data.expiresInSeconds
        : 30
  };
}

export async function openJxcSystem(
  options: OpenJxcSystemOptions = {}
): Promise<OpenJxcSystemResult> {
  const windowRef =
    options.windowRef ?? (typeof window !== "undefined" ? (window as unknown as JxcWindowLike) : null);

  if (!windowRef) {
    const error = "当前环境不支持打开新标签页";
    options.onError?.(error);
    return { ok: false, error };
  }

  // Open synchronously within the click gesture to avoid browser popup blockers.
  const popup = windowRef.open("about:blank", "_blank");
  if (popup) {
    try {
      popup.opener = null;
    } catch {
      /* Ignore read-only opener implementations. */
    }
  }

  try {
    const { launchUrl } = await requestJxcSsoLaunch(options.accessToken, {
      fetchImpl: options.fetchImpl,
      isProduction: options.isProduction
    });

    if (popup) {
      try {
        popup.opener = null;
      } catch {
        /* Ignore read-only opener implementations. */
      }
      popup.location.replace(launchUrl);
      return { ok: true, launchUrl };
    }

    const fallbackPopup = windowRef.open(launchUrl, "_blank", "noopener,noreferrer");
    if (fallbackPopup) {
      return { ok: true, launchUrl };
    }

    options.onError?.(JXC_SSO_POPUP_BLOCKED_MESSAGE);
    return { ok: false, error: JXC_SSO_POPUP_BLOCKED_MESSAGE };
  } catch (error) {
    if (popup) {
      try {
        popup.close();
      } catch {
        /* Ignore close errors on already-closed windows. */
      }
    }
    const message = formatUnknownApiError(error, JXC_SSO_DEFAULT_ERROR_MESSAGE);
    options.onError?.(message);
    return { ok: false, error: message };
  }
}
