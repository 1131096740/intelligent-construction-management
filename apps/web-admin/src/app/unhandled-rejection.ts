import { formatUnknownApiError } from "../api/error-message";
import { attemptStaleChunkReload, isStaleChunkError } from "./chunk-reload-guard";
import { toastError } from "../lib/feedback-toast";

export const UNHANDLED_REJECTION_FALLBACK_MESSAGE =
  "操作未能完成，请稍后重试；若持续出现请联系管理员。";
export const UNHANDLED_REJECTION_TOAST_COOLDOWN_MS = 3_000;

export interface UnhandledRejectionHandlerDeps {
  isStaleChunk?: (error: unknown) => boolean;
  tryChunkReload?: () => boolean;
  formatError?: (error: unknown, fallback: string) => string;
  notifyError?: (message: string) => unknown;
  logError?: (label: string, reason: unknown) => void;
  now?: () => number;
  cooldownMs?: number;
}

export function isAbortLikeRejection(reason: unknown): boolean {
  if (!reason || typeof reason !== "object") return false;
  const candidate = reason as { name?: unknown; code?: unknown };
  return candidate.name === "AbortError" || candidate.code === "ERR_CANCELED";
}

/**
 * 构建全局 `unhandledrejection` 兜底处理器：
 * - 主动忽略 `AbortError` / `ERR_CANCELED` 取消请求；
 * - 过期静态资源分包错误自动交由单次安全刷新机制处理；
 * - 其他未捕获异步异常记录日志并在冷却窗口内给出一条友好中文提示，防止静默黑洞与弹窗轰炸。
 */
export function createUnhandledRejectionHandler(
  deps: UnhandledRejectionHandlerDeps = {}
): (event: PromiseRejectionEvent) => void {
  const isStaleChunk = deps.isStaleChunk ?? isStaleChunkError;
  const tryChunkReload = deps.tryChunkReload ?? (() => attemptStaleChunkReload());
  const formatError = deps.formatError ?? formatUnknownApiError;
  const notifyError = deps.notifyError ?? ((message: string) => toastError(message));
  const logError = deps.logError ?? ((label: string, reason: unknown) => console.error(label, reason));
  const now = deps.now ?? Date.now;
  const cooldownMs = deps.cooldownMs ?? UNHANDLED_REJECTION_TOAST_COOLDOWN_MS;

  let lastToastAt = -Infinity;

  return (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (isAbortLikeRejection(reason)) {
      return;
    }
    if (isStaleChunk(reason) && tryChunkReload()) {
      event.preventDefault();
      return;
    }
    logError("[web-admin] 未处理的异步异常", reason);
    const timestamp = now();
    if (timestamp - lastToastAt < cooldownMs) {
      return;
    }
    lastToastAt = timestamp;
    const message = formatError(reason, UNHANDLED_REJECTION_FALLBACK_MESSAGE);
    notifyError(message);
  };
}
