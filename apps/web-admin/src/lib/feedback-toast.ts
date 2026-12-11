import { MessagePlugin } from "tdesign-vue-next";

export const TOAST_DURATION_SUCCESS = 2500;
export const TOAST_DURATION_INFO = 3000;
export const TOAST_DURATION_WARNING = 4500;
export const TOAST_DURATION_ERROR = 7000;

export interface FeedbackToastOptions {
  duration?: number;
  closeBtn?: boolean;
}

const REQUEST_ID_HINT_PATTERN = /\brequestId\b|请求编号|追踪编号/i;
const LONG_ERROR_THRESHOLD = 30;

function normalizeToastContent(content: string): string {
  return content.trim();
}

function shouldForceErrorCloseButton(content: string): boolean {
  return content.length > LONG_ERROR_THRESHOLD || REQUEST_ID_HINT_PATTERN.test(content);
}

export function toastSuccess(content: string, options: FeedbackToastOptions = {}) {
  const normalized = normalizeToastContent(content);
  if (!normalized) return null;
  return MessagePlugin.success({
    content: normalized,
    duration: options.duration ?? TOAST_DURATION_SUCCESS,
    closeBtn: options.closeBtn ?? false
  });
}

export function toastInfo(content: string, options: FeedbackToastOptions = {}) {
  const normalized = normalizeToastContent(content);
  if (!normalized) return null;
  return MessagePlugin.info({
    content: normalized,
    duration: options.duration ?? TOAST_DURATION_INFO,
    closeBtn: options.closeBtn ?? false
  });
}

export function toastWarning(content: string, options: FeedbackToastOptions = {}) {
  const normalized = normalizeToastContent(content);
  if (!normalized) return null;
  return MessagePlugin.warning({
    content: normalized,
    duration: options.duration ?? TOAST_DURATION_WARNING,
    closeBtn: options.closeBtn ?? true
  });
}

export function toastError(content: string, options: FeedbackToastOptions = {}) {
  const normalized = normalizeToastContent(content);
  if (!normalized) return null;
  const closeBtn = shouldForceErrorCloseButton(normalized)
    ? true
    : (options.closeBtn ?? true);
  return MessagePlugin.error({
    content: normalized,
    duration: options.duration ?? TOAST_DURATION_ERROR,
    closeBtn
  });
}

export const feedbackToast = {
  success: toastSuccess,
  info: toastInfo,
  warning: toastWarning,
  error: toastError
} as const;
