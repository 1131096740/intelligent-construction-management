import type { LocationQuery, RouteLocationNormalizedLoaded, RouteLocationRaw, Router } from "vue-router";
import { stringifyRouteLocation } from "./business-record-route";

export const NEW_TAB_WINDOW_FEATURES = "noopener,noreferrer";
export const NEW_TAB_ANCHOR_REL = "noopener noreferrer";
export const SAFE_NEW_TAB_BLOB_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
]);

export function normalizeBlobMimeType(mimeType: string | null | undefined): string {
  return (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isSafeNewTabBlobMime(mimeType: string | null | undefined): boolean {
  return SAFE_NEW_TAB_BLOB_MIMES.has(normalizeBlobMimeType(mimeType));
}

export interface MinimalNewTabRouter {
  resolve?: (to: RouteLocationRaw) => { href?: string };
  push: (to: RouteLocationRaw) => unknown;
}

export interface OpenRouteInNewTabOptions {
  windowRef?: Pick<Window, "open"> | null;
  /**
   * 仅用于无法依赖真实浏览器 `noopener` 语义的测试或受限环境显式要求：
   * 注意在现代浏览器（Chromium / Safari / Firefox）中，`window.open(url, "_blank", "noopener,noreferrer")`
   * 按 WHATWG HTML 规范即使打开成功也会返回 `null`；默认不对正常 `null` 回退当前页，避免双标签同时跳转。
   */
  fallbackOnNullReturn?: boolean;
}

function hasUnsafeControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 校验目标链接为安全的站内路径，防止开放重定向、反斜杠/控制字符绕过或 javascript: 协议注入。
 */
export function isSafeInternalHref(href: string): boolean {
  if (!href || hasUnsafeControlChar(href)) return false;
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  if (/^\/%(?:2f|5c)/iu.test(trimmed)) return false;
  if (trimmed.includes("\\")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed, "https://internal.invalid");
    return parsed.origin === "https://internal.invalid";
  } catch {
    return false;
  }
}

/**
 * 校验站内路由跳转目标（如登录/改密页 query.redirect），仅允许安全的站内相对路由。
 */
export function isSafeInternalRouteTarget(target: unknown): target is string {
  return typeof target === "string" && isSafeInternalHref(target);
}

/**
 * 解析登录/改密后重定向目标，非法或外部跳转统一回退到站内安全默认路由。
 */
export function resolveSafeInternalRedirect(
  redirect: unknown,
  fallback = "/首页"
): string {
  return isSafeInternalRouteTarget(redirect) ? redirect.trim() : fallback;
}

/**
 * 校验外部/Blob/站内预览链接协议（用于独立全屏阅读 PDF / 图片 / 下载票据）。
 */
export function isSafePreviewOrDownloadUrl(url: string): boolean {
  if (!url || hasUnsafeControlChar(url)) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (isSafeInternalHref(trimmed)) return true;
  if (trimmed.startsWith("/")) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "blob:"
    );
  } catch {
    return false;
  }
}

/**
 * 解析 Vue Router 目标路由为可直接赋给 `<a :href>` 或 `window.open` 的 href。
 */
export function resolveRouteHref(
  router: Pick<MinimalNewTabRouter, "resolve"> | null | undefined,
  to: RouteLocationRaw | null | undefined
): string {
  if (!to) return "";
  const rawPath =
    typeof to === "string"
      ? to
      : "path" in to && typeof to.path === "string"
        ? to.path
        : "";
  if (rawPath && !isSafeInternalHref(rawPath)) {
    return "";
  }
  if (router && typeof router.resolve === "function") {
    try {
      const resolved = router.resolve(to);
      if (typeof resolved?.href === "string" && resolved.href.trim()) {
        return isSafeInternalHref(resolved.href) ? resolved.href : "";
      }
    } catch {
      // Fall through to pure stringification below.
    }
  }
  const fallback = stringifyRouteLocation(to);
  return isSafeInternalHref(fallback) ? fallback : "";
}

/**
 * 以程序化方式在新标签页打开站内业务路由（如 dropdown 选项、移动端回调等无法直接渲染 <a> 的场景）。
 *
 * - 统一经 `router.resolve(to).href` 解析完整基路径与编码参数；
 * - 强制使用 `noopener,noreferrer`，绝不向新标签页暴露 `window.opener`；
 * - 若当前运行环境不支持 `window.open` 或调用抛错（或显式启用 `fallbackOnNullReturn` 且被拦截返回 `null`），
 *   则安全降级为当前标签页 `router.push(to)`，保障操作可达。
 */
export function openRouteInNewTab(
  router: MinimalNewTabRouter,
  to: RouteLocationRaw,
  options: OpenRouteInNewTabOptions = {}
): boolean {
  const href = resolveRouteHref(router, to);
  if (!href || !isSafeInternalHref(href)) {
    return false;
  }

  const win =
    options.windowRef !== undefined
      ? options.windowRef
      : typeof window !== "undefined"
        ? window
        : null;

  if (!win || typeof win.open !== "function") {
    void router.push(to);
    return false;
  }

  try {
    const opened = win.open(href, "_blank", NEW_TAB_WINDOW_FEATURES);
    if (opened && typeof opened === "object") {
      try {
        opened.opener = null;
      } catch {
        // Ignore read-only opener on cross-realm proxies.
      }
      return true;
    }
    if (options.fallbackOnNullReturn) {
      void router.push(to);
      return false;
    }
    return true;
  } catch {
    void router.push(to);
    return false;
  }
}

/**
 * 在新标签页安全打开受控文件 / PDF / 图片预览链接（强制 `noopener,noreferrer`）。
 */
export function openUrlInNewTab(
  url: string,
  windowRef?: Pick<Window, "open"> | null
): boolean {
  const trimmed = url.trim();
  if (!isSafePreviewOrDownloadUrl(trimmed)) {
    return false;
  }
  const win =
    windowRef !== undefined
      ? windowRef
      : typeof window !== "undefined"
        ? window
        : null;
  if (!win || typeof win.open !== "function") {
    return false;
  }
  try {
    const opened = win.open(trimmed, "_blank", NEW_TAB_WINDOW_FEATURES);
    if (opened && typeof opened === "object") {
      try {
        opened.opener = null;
      } catch {
        // Ignore read-only opener.
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 从 Blob 创建独立 ObjectURL 并在新标签页打开全屏阅读，避免原弹窗关闭提前释放 URL 导致新标签白屏。
 * 仅允许安全白名单 MIME（PDF / JPEG / PNG / WEBP / GIF）打开同源 blob: 标签页；
 * 任何非白名单类型（如 HTML / SVG / XML / 未知流）一律强制剥离类型并安全降级为附件下载，绝不打开同源脚本页面。
 */
export function openBlobInNewTab(
  blob: Blob,
  options: {
    fileName?: string;
    windowRef?: Pick<Window, "open"> | null;
    documentRef?: Pick<Document, "createElement" | "body"> | null;
    createObjectURL?: (obj: Blob) => string;
    revokeObjectURL?: (url: string) => void;
    revokeAfterMs?: number;
    downloadFallback?: (safeBlob: Blob, fileName: string) => void;
  } = {}
): boolean {
  const createUrl =
    options.createObjectURL ??
    (typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? (value: Blob) => URL.createObjectURL(value)
      : null);
  const revokeUrl =
    options.revokeObjectURL ??
    (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
      ? (value: string) => URL.revokeObjectURL(value)
      : null);

  const normalizedMime = normalizeBlobMimeType(blob.type);
  if (!isSafeNewTabBlobMime(normalizedMime)) {
    const safeDownloadBlob = new Blob([blob], { type: "application/octet-stream" });
    const downloadName = options.fileName?.trim() || "download";
    if (options.downloadFallback) {
      options.downloadFallback(safeDownloadBlob, downloadName);
      return true;
    }
    const doc =
      options.documentRef !== undefined
        ? options.documentRef
        : typeof document !== "undefined"
          ? document
          : null;
    if (!createUrl || !doc || typeof doc.createElement !== "function" || !doc.body) {
      return false;
    }
    const downloadUrl = createUrl(safeDownloadBlob);
    const anchor = doc.createElement("a");
    anchor.href = downloadUrl;
    anchor.download = downloadName;
    doc.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    revokeUrl?.(downloadUrl);
    return true;
  }

  if (!createUrl) return false;

  const safePreviewBlob =
    blob.type === normalizedMime ? blob : new Blob([blob], { type: normalizedMime });
  const objectUrl = createUrl(safePreviewBlob);
  const opened = openUrlInNewTab(objectUrl, options.windowRef);

  if (!opened) {
    revokeUrl?.(objectUrl);
    return false;
  }

  if (revokeUrl && typeof setTimeout === "function") {
    const delayMs = options.revokeAfterMs ?? 5 * 60_000;
    setTimeout(() => {
      revokeUrl(objectUrl);
    }, delayMs);
  }
  return true;
}

/**
 * 读取路由 query 中的单个字符串参数（兼容 string | null | Array）。
 */
export function readSingleRouteQuery(
  query: LocationQuery | Record<string, unknown>,
  key: string
): string {
  const raw = query[key];
  if (typeof raw === "string") {
    return raw.trim();
  }
  if (Array.isArray(raw)) {
    const first = raw.find((item): item is string => typeof item === "string" && item.trim().length > 0);
    return first ? first.trim() : "";
  }
  return "";
}

/**
 * 关闭由 `?recordId=` 触发的详情视图时清理 URL 中的深链参数，避免页面刷新后重复自动展开。
 */
export function clearRouteQueryKeys(
  router: Pick<Router, "replace">,
  route: Pick<RouteLocationNormalizedLoaded, "path" | "query" | "hash">,
  keys: readonly string[]
): boolean {
  const hasAny = keys.some((key) => route.query[key] !== undefined);
  if (!hasAny) return false;
  const nextQuery: LocationQuery = { ...route.query };
  for (const key of keys) {
    delete nextQuery[key];
  }
  void router.replace({
    path: route.path,
    query: nextQuery,
    hash: route.hash
  });
  return true;
}

export interface MinimalEventTarget {
  addEventListener: (event: string, listener: () => void) => void;
  removeEventListener: (event: string, listener: () => void) => void;
}

export interface ReturnFocusRefreshOptions {
  minIntervalMs?: number;
  initialDelayMs?: number;
  shouldRefresh?: () => boolean;
  now?: () => number;
  windowRef?: MinimalEventTarget | null;
  documentRef?: (MinimalEventTarget & { visibilityState: DocumentVisibilityState }) | null;
}

/**
 * 监听从新标签页办结单据后切回原待办页面的 visibilitychange / focus 事件，
 * 按冷却时间节流触发轻量刷新，避免快速切窗产生接口风暴。
 */
export function createReturnFocusRefreshController(
  onRefresh: () => void,
  options: ReturnFocusRefreshOptions = {}
): { trigger: () => boolean; dispose: () => void } {
  const minIntervalMs = options.minIntervalMs ?? 5_000;
  const initialDelayMs = options.initialDelayMs ?? 1_500;
  const now = options.now ?? Date.now;
  const win =
    options.windowRef !== undefined
      ? options.windowRef
      : typeof window !== "undefined"
        ? window
        : null;
  const doc =
    options.documentRef !== undefined
      ? options.documentRef
      : typeof document !== "undefined"
        ? document
        : null;

  const startedAt = now();
  let lastTriggeredAt = -Infinity;
  let disposed = false;

  const trigger = (): boolean => {
    if (disposed) return false;
    if (doc && doc.visibilityState === "hidden") return false;
    const currentTime = now();
    if (currentTime - startedAt < initialDelayMs) return false;
    if (currentTime - lastTriggeredAt < minIntervalMs) return false;
    if (options.shouldRefresh && !options.shouldRefresh()) return false;
    lastTriggeredAt = currentTime;
    onRefresh();
    return true;
  };

  const handleVisibilityChange = () => {
    if (doc?.visibilityState === "visible") {
      trigger();
    }
  };
  const handleFocus = () => {
    trigger();
  };

  doc?.addEventListener("visibilitychange", handleVisibilityChange);
  win?.addEventListener("focus", handleFocus);

  return {
    trigger,
    dispose() {
      if (disposed) return;
      disposed = true;
      doc?.removeEventListener("visibilitychange", handleVisibilityChange);
      win?.removeEventListener("focus", handleFocus);
    }
  };
}
