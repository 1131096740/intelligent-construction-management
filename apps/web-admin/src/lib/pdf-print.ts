import { openBlobInNewTab } from "./new-tab-navigation";

export type PrintPdfMode = "iframe" | "new_tab" | "download_fallback" | "failed";

export type PrintPdfFallbackReason = "safari_async_popup_blocked" | "new_tab_failed";

export interface PrintPdfBlobOptions {
  fileName?: string;
  /**
   * 标记调用是否发生在 `await` 等异步回调之后：
   * Safari / iOS WebKit 在失去同步用户手势后会拦截新标签页弹窗，
   * 此时优先走清晰的下载/预览降级，避免静默拦截后无响应。
   */
  afterAsyncGesture?: boolean;
  onFallback?: (blob: Blob, reason: PrintPdfFallbackReason) => void;
  userAgent?: string;
  windowRef?: Pick<Window, "open" | "setTimeout"> | null;
  documentRef?: Pick<Document, "createElement" | "body"> | null;
  createObjectURL?: (obj: Blob) => string;
  revokeObjectURL?: (url: string) => void;
}

export interface PrintPdfResult {
  ok: boolean;
  mode: PrintPdfMode;
  message?: string;
}

/**
 * 识别 macOS Safari 与全部 iOS/iPadOS WebKit 浏览器：
 * 这些内核在隐藏 0x0 iframe 中调用 `contentWindow.print()` 会打印空白页，必须改用受控新标签页或安全下载降级。
 */
export function isSafariOrIosWebKit(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : ""
): boolean {
  if (!userAgent) return false;
  const isIos = /iPad|iPhone|iPod/i.test(userAgent);
  const isDesktopSafari =
    /Safari/i.test(userAgent) &&
    !/Chrome|CriOS|Chromium|Edg|EdgiOS|OPR|FxiOS|Firefox|Android/i.test(userAgent);
  return isIos || isDesktopSafari;
}

function triggerPdfDownloadFallback(
  blob: Blob,
  fileName: string,
  options: Pick<PrintPdfBlobOptions, "documentRef" | "createObjectURL" | "revokeObjectURL">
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
  const doc =
    options.documentRef !== undefined
      ? options.documentRef
      : typeof document !== "undefined"
        ? document
        : null;

  if (!createUrl || !doc || typeof doc.createElement !== "function" || !doc.body) {
    return false;
  }

  const downloadUrl = createUrl(blob);
  const anchor = doc.createElement("a");
  anchor.href = downloadUrl;
  anchor.download = fileName;
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  revokeUrl?.(downloadUrl);
  return true;
}

function runFallback(
  blob: Blob,
  fileName: string,
  reason: PrintPdfFallbackReason,
  options: PrintPdfBlobOptions
): PrintPdfResult {
  const fallbackMessage =
    reason === "safari_async_popup_blocked"
      ? "Safari 浏览器在异步合并后可能拦截打印新标签页，已自动转为下载 PDF，请打开文件后打印。"
      : "当前浏览器限制了新标签页打印，已自动下载 PDF，请打开文件后打印。";

  if (options.onFallback) {
    options.onFallback(blob, reason);
    return {
      ok: true,
      mode: "download_fallback",
      message: fallbackMessage
    };
  }

  const downloaded = triggerPdfDownloadFallback(blob, fileName, options);
  if (downloaded) {
    return {
      ok: true,
      mode: "download_fallback",
      message: fallbackMessage
    };
  }

  return {
    ok: false,
    mode: "failed",
    message: "当前浏览器环境无法直接呼起打印，请先下载 PDF 后再打印。"
  };
}

function openForPrintOrFallback(
  blob: Blob,
  fileName: string,
  options: PrintPdfBlobOptions
): PrintPdfResult {
  // 仅当调用方传入空 MIME（如 new Blob([pdfBytes])）时补全为 application/pdf；
  // 绝不改写显式非空非 PDF 类型（如 text/html），保持 openBlobInNewTab 安全降级策略。
  const normalizedBlob = blob.type.trim()
    ? blob
    : new Blob([blob], { type: "application/pdf" });

  let downgradedToDownload = false;
  const opened = openBlobInNewTab(normalizedBlob, {
    fileName,
    windowRef: options.windowRef,
    documentRef: options.documentRef,
    createObjectURL: options.createObjectURL,
    revokeObjectURL: options.revokeObjectURL,
    downloadFallback: (safeBlob, downloadName) => {
      downgradedToDownload = true;
      if (options.onFallback) {
        options.onFallback(safeBlob, "new_tab_failed");
      } else {
        triggerPdfDownloadFallback(safeBlob, downloadName, options);
      }
    }
  });
  if (downgradedToDownload) {
    return {
      ok: true,
      mode: "download_fallback",
      message: "当前文件类型不支持新标签页直接打印，已自动转为安全下载。"
    };
  }
  if (opened) {
    return {
      ok: true,
      mode: "new_tab",
      message: "已在新标签页打开 PDF，请使用浏览器打印功能打印。"
    };
  }
  return runFallback(normalizedBlob, fileName, "new_tab_failed", options);
}

/**
 * 通过隐藏 iframe 直接呼起浏览器原生打印对话框打印 PDF Blob（打印完毕后自动回收 ObjectURL）。
 * - Safari / iOS WebKit 绕开隐藏 iframe 打印空白缺陷，优先经 `openBlobInNewTab` 在受控新标签页打开；
 * - 若调用发生在 `await` 异步回调之后（`afterAsyncGesture: true`）或新标签页打开失败，则优雅降级为下载/回调并给出明确提示。
 */
export function printPdfBlob(
  blob: Blob,
  options: PrintPdfBlobOptions = {}
): PrintPdfResult {
  const fileName = options.fileName?.trim() || "document.pdf";

  if (isSafariOrIosWebKit(options.userAgent)) {
    if (options.afterAsyncGesture) {
      return runFallback(blob, fileName, "safari_async_popup_blocked", options);
    }
    return openForPrintOrFallback(blob, fileName, options);
  }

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
  const doc =
    options.documentRef !== undefined
      ? options.documentRef
      : typeof document !== "undefined"
        ? document
        : null;
  const win =
    options.windowRef !== undefined
      ? options.windowRef
      : typeof window !== "undefined"
        ? window
        : null;

  if (!createUrl || !doc || typeof doc.createElement !== "function" || !doc.body) {
    return openForPrintOrFallback(blob, fileName, options);
  }

  const url = createUrl(blob);
  const iframe = doc.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.setAttribute("aria-hidden", "true");

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    iframe.remove();
    revokeUrl?.(url);
  };

  const scheduleCleanup = (delayMs: number) => {
    if (win && typeof win.setTimeout === "function") {
      win.setTimeout(cleanup, delayMs);
    } else if (typeof setTimeout === "function") {
      setTimeout(cleanup, delayMs);
    }
  };

  iframe.onload = () => {
    try {
      const frameWindow = iframe.contentWindow;
      if (!frameWindow) {
        cleanup();
        openForPrintOrFallback(blob, fileName, options);
        return;
      }
      frameWindow.addEventListener("afterprint", cleanup, { once: true });
      frameWindow.focus();
      frameWindow.print();
      scheduleCleanup(120_000);
    } catch {
      cleanup();
      openForPrintOrFallback(blob, fileName, options);
    }
  };

  iframe.src = url;
  doc.body.appendChild(iframe);
  return { ok: true, mode: "iframe" };
}
