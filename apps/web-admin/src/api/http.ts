/**
 * 统一的鉴权 fetch 封装。
 *
 * - 自动给请求带上当前登录态的 access token。
 * - 401 时尝试用 refresh token 续期一次并重试；续期失败或重试仍 401 则清登录态。
 *
 * 逻辑做成纯工厂 + 依赖注入，便于单测；默认实例在 `api-fetch.ts` 里接 Pinia store。
 */
import { formatUnknownApiError } from "./error-message";

export interface AuthBridge {
  getAccessToken(): string | null;
  /** 用 refresh token 续期；成功返回 true（此后 getAccessToken 应返回新 token）。 */
  refresh(): Promise<boolean>;
  /** 登录态已失效（需清理并跳登录）。 */
  onUnauthorized(): void;
  /** 后端发现当前用户仍需强制改密。 */
  onPasswordChangeRequired?(): void;
  /** 只读通知最终失败；不得自动重放业务请求。 */
  onRequestFailure?(path: string, error: unknown): void;
}

export interface ApiFetchInit extends RequestInit {
  retryUnauthorized?: boolean;
  /** Override per-request timeout in ms (defaults to 30s). Set <= 0 to disable timeout. */
  timeoutMs?: number;
  /** Override transient retry count for safe GET requests (defaults to 2; forced to 0 for non-GET or one-shot requests). */
  maxRetries?: number;
  /** Auth and failure side effects belong only to the originating UI context. */
  responseIsCurrent?: () => boolean;
}

export interface CreateApiFetchOptions {
  defaultTimeoutMs?: number;
  defaultGetMaxRetries?: number;
  retryDelayMs?: (attempt: number) => number;
}

export const DEFAULT_API_TIMEOUT_MS = 30_000;
const TRANSIENT_RETRY_STATUSES = new Set([502, 503, 504]);

function defaultRetryDelayMs(attempt: number): number {
  const base = attempt === 0 ? 180 : 420;
  const jitter = Math.floor(Math.random() * 120);
  return base + jitter;
}

function isIdempotentGet(init: RequestInit): boolean {
  const method = (init.method ?? "GET").toUpperCase();
  return method === "GET";
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "name" in error &&
      (error as { name?: unknown }).name === "AbortError"
  );
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; message?: unknown };
  return (
    candidate.name === "TimeoutError" ||
    (typeof candidate.message === "string" && /timed out/i.test(candidate.message))
  );
}

function buildTimedSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number
): { signal: AbortSignal | undefined; cleanup: () => void; didTimeout: () => boolean } {
  if (timeoutMs <= 0) {
    return { signal: callerSignal ?? undefined, cleanup: () => undefined, didTimeout: () => false };
  }
  const abortSignalCtor = typeof AbortSignal !== "undefined" ? AbortSignal : undefined;
  const hasNativeTimeout = Boolean(abortSignalCtor && typeof abortSignalCtor.timeout === "function");
  const hasNativeAny = Boolean(abortSignalCtor && typeof abortSignalCtor.any === "function");

  if (!callerSignal && hasNativeTimeout) {
    const timeoutSignal = abortSignalCtor!.timeout(timeoutMs);
    return {
      signal: timeoutSignal,
      cleanup: () => undefined,
      didTimeout: () => timeoutSignal.aborted
    };
  }

  if (callerSignal && hasNativeTimeout && hasNativeAny) {
    const timeoutSignal = abortSignalCtor!.timeout(timeoutMs);
    return {
      signal: abortSignalCtor!.any([callerSignal, timeoutSignal]),
      cleanup: () => undefined,
      didTimeout: () => timeoutSignal.aborted && !callerSignal.aborted
    };
  }

  if (typeof AbortController === "undefined") {
    return { signal: callerSignal ?? undefined, cleanup: () => undefined, didTimeout: () => false };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    const timeoutError = new Error("signal timed out");
    timeoutError.name = "TimeoutError";
    controller.abort(timeoutError);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
    didTimeout: () => timedOut
  };
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function withAuth(init: RequestInit, token: string | null): RequestInit {
  if (!token) {
    return init;
  }

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  return { ...init, headers };
}

export function createApiFetch(
  bridge: AuthBridge,
  fetchImpl?: typeof fetch,
  options: CreateApiFetchOptions = {}
): (path: string, init?: ApiFetchInit) => Promise<Response> {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const defaultGetMaxRetries = options.defaultGetMaxRetries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
  let refreshInFlight: Promise<boolean> | null = null;

  const refreshOnce = () => {
    if (!refreshInFlight) {
      refreshInFlight = bridge.refresh().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  };

  return async function apiFetch(path: string, init: ApiFetchInit = {}): Promise<Response> {
    const {
      retryUnauthorized = true,
      timeoutMs = defaultTimeoutMs,
      maxRetries,
      responseIsCurrent = () => true,
      ...requestInit
    } = init;
    const callerSignal = requestInit.signal;
    const effectiveMaxRetries =
      isIdempotentGet(requestInit) && retryUnauthorized !== false
        ? Math.max(0, Math.min(2, maxRetries ?? defaultGetMaxRetries))
        : 0;
    const accessToken = bridge.getAccessToken();

    const sendAttempt = async (token: string | null) => {
      const timed = buildTimedSignal(callerSignal, timeoutMs);
      try {
        const finalInit = timed.signal ? { ...requestInit, signal: timed.signal } : requestInit;
        return await (fetchImpl ?? fetch)(`/api${path}`, withAuth(finalInit, token));
      } catch (error) {
        if (timed.didTimeout() && !callerSignal?.aborted) {
          const timeoutError = new Error("signal timed out");
          timeoutError.name = "TimeoutError";
          throw timeoutError;
        }
        throw error;
      } finally {
        timed.cleanup();
      }
    };

    const send = async (token: string | null = bridge.getAccessToken()) => {
      let attempt = 0;
      for (;;) {
        try {
          const response = await sendAttempt(token);
          if (
            TRANSIENT_RETRY_STATUSES.has(response.status) &&
            attempt < effectiveMaxRetries &&
            responseIsCurrent() &&
            !callerSignal?.aborted
          ) {
            await sleep(retryDelayMs(attempt), callerSignal);
            attempt += 1;
            continue;
          }
          return response;
        } catch (error) {
          if (callerSignal?.aborted && isAbortError(error)) {
            throw error;
          }
          const transient = !isAbortError(error) || isTimeoutError(error);
          if (
            transient &&
            attempt < effectiveMaxRetries &&
            responseIsCurrent() &&
            !callerSignal?.aborted
          ) {
            await sleep(retryDelayMs(attempt), callerSignal);
            attempt += 1;
            continue;
          }
          const fallbackMessage = isTimeoutError(error)
            ? "请求超时，请检查网络或稍后重试。"
            : "网络请求失败";
          const failure = new Error(formatUnknownApiError(error, fallbackMessage));
          if (responseIsCurrent()) bridge.onRequestFailure?.(path, failure);
          throw failure;
        }
      }
    };

    const reportFailedResponse = (response: Response) => {
      if (response.ok || !responseIsCurrent()) return;
      const failure = new Error(`HTTP ${response.status}`) as Error & { status: number };
      failure.status = response.status;
      bridge.onRequestFailure?.(path, failure);
    };

    const reportSuccessfulJsonFailure = (response: Response) => {
      if (!response.ok || typeof response.json !== "function") return response;
      const parseJson = response.json.bind(response);
      response.json = async () => {
        try {
          return await parseJson();
        } catch (error) {
          if (responseIsCurrent()) bridge.onRequestFailure?.(path, error);
          throw error;
        }
      };
      return response;
    };

    let response = await send(accessToken);

    if (response.status === 401 && responseIsCurrent()) {
      if (!retryUnauthorized) {
        reportFailedResponse(response);
        if (responseIsCurrent()) bridge.onUnauthorized();
        return response;
      }
      const currentAccessToken = bridge.getAccessToken();
      const sessionWasAlreadyRefreshed = Boolean(
        currentAccessToken && currentAccessToken !== accessToken
      );
      const refreshed = sessionWasAlreadyRefreshed || (await refreshOnce());

      if (refreshed && responseIsCurrent()) {
        response = await send();
      }

      if (response.status === 401 && responseIsCurrent()) {
        bridge.onUnauthorized();
      }
    }

    if (response.status === 403 && responseIsCurrent() && (await isPasswordChangeRequired(response)) && responseIsCurrent()) {
      bridge.onPasswordChangeRequired?.();
    }

    reportFailedResponse(response);
    return reportSuccessfulJsonFailure(response);
  };
}

async function isPasswordChangeRequired(response: Response) {
  try {
    return /Password change required/i.test(await response.clone().text());
  } catch {
    return false;
  }
}
