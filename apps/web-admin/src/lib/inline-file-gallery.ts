import type { JgNavIconName } from "../components/JgNavIcon.vue";

export type InlineFileKind = "image" | "pdf" | "docx_with_pdf" | "office_pdf" | "other";

export type InlineFileUploadState = "pending" | "uploading" | "uploaded" | "failed";

export interface InlineFileTag {
  label: string;
  theme?: "default" | "primary" | "success" | "warning" | "danger";
}

export interface InlineFileGalleryItem {
  /** 唯一标识（如附件绑定 ID、文件 ID 或本地临时 ID） */
  id: string;
  /** 已上传后的后端私有文件 ID */
  fileId?: string;
  /** 若为 Word（DOCX）且服务端已有转换 PDF，则填入转换后 PDF 的文件 ID */
  convertedPdfFileId?: string;
  /** 刚选择的本地 File/Blob，用于上传前 0ms 即时本地预览 */
  localFile?: File | Blob | null;
  /** 自定义预览拉取器（用于已签结算附件、合同正文 PDF 等专用接口） */
  loadPreviewBlob?: (signal?: AbortSignal) => Promise<{ blob: Blob; fileName?: string; mimeType?: string }>;
  /** 自定义下载处理器 */
  onDownload?: () => Promise<void>;
  /** 展示文件名 */
  fileName: string;
  /** MIME 类型（缺失时按扩展名推断） */
  mimeType?: string;
  /** 文件大小（字节） */
  sizeBytes?: number;
  /** 本地上传状态（仅 0ms 上传队列使用） */
  uploadState?: InlineFileUploadState;
  uploadProgressText?: string;
  uploadError?: string;
  /** 业务标签与辅助元信息 */
  tags?: InlineFileTag[];
  metaItems?: string[];
  /** 是否允许访问/下载（默认 true） */
  canDownload?: boolean;
  /** 不可访问时的业务说明 */
  disabledReason?: string | null;
  /** 是否显示移除按钮 */
  canRemove?: boolean;
}

export const PDF_AUTO_EXPAND_MAX_PAGES = 3;
export const INLINE_GALLERY_DEFAULT_CONCURRENCY = 3;

const SAFE_INLINE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif"
]);

const SAFE_INLINE_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

function lowerExt(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
}

export function isSafeInlineImage(fileName: string, mimeType?: string): boolean {
  const mime = (mimeType || "").toLowerCase().split(";")[0].trim();
  if (mime) {
    return SAFE_INLINE_IMAGE_MIMES.has(mime);
  }
  return SAFE_INLINE_IMAGE_EXTS.has(lowerExt(fileName));
}

export function isPdfFile(fileName: string, mimeType?: string): boolean {
  const mime = (mimeType || "").toLowerCase().split(";")[0].trim();
  if (mime === "application/pdf") return true;
  return lowerExt(fileName) === ".pdf";
}

const OFFICE_WORD_MIMES = new Set([
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
]);

const OFFICE_EXCEL_MIMES = new Set([
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
]);

const OFFICE_WORD_EXTS = new Set([".doc", ".docx"]);
const OFFICE_EXCEL_EXTS = new Set([".xls", ".xlsx"]);

export function isWordDocumentFile(fileName: string, mimeType?: string): boolean {
  const mime = (mimeType || "").toLowerCase().split(";")[0].trim();
  if (OFFICE_WORD_MIMES.has(mime)) {
    return true;
  }
  return OFFICE_WORD_EXTS.has(lowerExt(fileName));
}

export function isExcelDocumentFile(fileName: string, mimeType?: string): boolean {
  const mime = (mimeType || "").toLowerCase().split(";")[0].trim();
  if (OFFICE_EXCEL_MIMES.has(mime)) {
    return true;
  }
  return OFFICE_EXCEL_EXTS.has(lowerExt(fileName));
}

export function isOfficeDocumentFile(fileName: string, mimeType?: string): boolean {
  return isWordDocumentFile(fileName, mimeType) || isExcelDocumentFile(fileName, mimeType);
}

export function isWordDocxFile(fileName: string, mimeType?: string): boolean {
  return isWordDocumentFile(fileName, mimeType);
}

export function classifyInlineFileKind(
  item: Pick<
    InlineFileGalleryItem,
    "fileName" | "mimeType" | "convertedPdfFileId" | "fileId" | "loadPreviewBlob" | "canDownload"
  >
): InlineFileKind {
  if (item.convertedPdfFileId?.trim()) {
    return "docx_with_pdf";
  }
  if (isSafeInlineImage(item.fileName, item.mimeType)) {
    return "image";
  }
  if (isPdfFile(item.fileName, item.mimeType)) {
    return "pdf";
  }
  if (
    isOfficeDocumentFile(item.fileName, item.mimeType) &&
    (Boolean(item.loadPreviewBlob) || (Boolean(item.fileId?.trim()) && item.canDownload !== false))
  ) {
    return "office_pdf";
  }
  return "other";
}

export function isInlineDocumentPreviewKind(kind: InlineFileKind): boolean {
  return kind === "pdf" || kind === "docx_with_pdf" || kind === "office_pdf";
}

export function isOfficeInlinePreviewKind(kind: InlineFileKind): boolean {
  return kind === "docx_with_pdf" || kind === "office_pdf";
}

export function resolveInlineDownloadLabel(
  fileName: string,
  mimeType?: string
): string {
  if (isWordDocumentFile(fileName, mimeType)) {
    return "下载原版 Word";
  }
  if (isExcelDocumentFile(fileName, mimeType)) {
    return "下载原版 Excel";
  }
  return "下载原件";
}

export function resolveInlinePdfDisplayMode(
  numPages: number,
  expanded: boolean,
  autoExpandMaxPages = PDF_AUTO_EXPAND_MAX_PAGES
): "inline-all" | "scrollable-reader" {
  if (expanded || numPages <= autoExpandMaxPages) {
    return "inline-all";
  }
  return "scrollable-reader";
}

export function fileFormatBadge(
  fileName: string,
  mimeType?: string
): { label: string; theme: "default" | "primary" | "success" | "warning" | "danger"; icon: JgNavIconName } {
  const ext = lowerExt(fileName);
  const mime = (mimeType || "").toLowerCase().split(";")[0].trim();

  if (mime === "application/pdf" || ext === ".pdf") {
    return { label: "PDF", theme: "danger", icon: "contract" };
  }
  if (SAFE_INLINE_IMAGE_MIMES.has(mime) || SAFE_INLINE_IMAGE_EXTS.has(ext)) {
    return { label: ext ? ext.slice(1).toUpperCase() : "图片", theme: "primary", icon: "archive" };
  }
  if (
    ext === ".docx" ||
    ext === ".doc" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mime === "application/msword"
  ) {
    const isLegacyDoc = ext === ".doc" || (!ext && mime === "application/msword");
    return { label: isLegacyDoc ? "DOC" : "DOCX", theme: "primary", icon: "contract" };
  }
  if (
    ext === ".xlsx" ||
    ext === ".xls" ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.ms-excel"
  ) {
    const isLegacyXls = ext === ".xls" || (!ext && mime === "application/vnd.ms-excel");
    return { label: isLegacyXls ? "XLS" : "XLSX", theme: "success", icon: "ledger" };
  }
  if (ext === ".zip" || ext === ".rar" || ext === ".7z" || mime === "application/zip") {
    return { label: ext ? ext.slice(1).toUpperCase() : "ZIP", theme: "warning", icon: "archive" };
  }
  if (ext === ".dwg" || ext === ".dxf") {
    return { label: "CAD", theme: "default", icon: "template" };
  }
  return {
    label: ext ? ext.slice(1).toUpperCase() : "文件",
    theme: "default",
    icon: "archive"
  };
}

export function formatInlineFileSize(sizeBytes: number | undefined): string {
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) return "";
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export interface BoundedConcurrencyQueue {
  run: <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  clearPending: () => void;
  readonly activeCount: number;
  readonly pendingCount: number;
}

function createAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

/**
 * 限制内联画廊同时拉取私有文件的并发数（默认最多 3 路），
 * 防止详情页含几十份附件时一次性打爆带宽与后端连接池。
 */
export function createBoundedConcurrencyQueue(
  maxConcurrent = INLINE_GALLERY_DEFAULT_CONCURRENCY
): BoundedConcurrencyQueue {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const pending: Array<{ execute: () => void; cancel: () => void }> = [];

  const pump = () => {
    while (active < limit && pending.length > 0) {
      const next = pending.shift();
      next?.execute();
    }
  };

  return {
    run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) {
        return Promise.reject(createAbortError());
      }
      return new Promise<T>((resolve, reject) => {
        let settled = false;
        let onAbort: (() => void) | undefined;

        const detachAbort = () => {
          if (signal && onAbort) {
            signal.removeEventListener("abort", onAbort);
            onAbort = undefined;
          }
        };

        const finishResolve = (value: T) => {
          if (settled) return;
          settled = true;
          detachAbort();
          resolve(value);
        };

        const finishReject = (reason: unknown) => {
          if (settled) return;
          settled = true;
          detachAbort();
          reject(reason);
        };

        const execute = () => {
          if (settled) {
            pump();
            return;
          }
          if (signal?.aborted) {
            finishReject(createAbortError());
            pump();
            return;
          }
          detachAbort();
          active += 1;
          Promise.resolve()
            .then(task)
            .then(finishResolve, finishReject)
            .finally(() => {
              active = Math.max(0, active - 1);
              pump();
            });
        };

        const entry = {
          execute,
          cancel: () => finishReject(createAbortError())
        };

        if (active < limit) {
          execute();
        } else {
          if (signal) {
            onAbort = () => {
              const idx = pending.indexOf(entry);
              if (idx >= 0) pending.splice(idx, 1);
              finishReject(createAbortError());
            };
            signal.addEventListener("abort", onAbort, { once: true });
          }
          pending.push(entry);
        }
      });
    },
    clearPending() {
      const entries = pending.splice(0, pending.length);
      for (const entry of entries) {
        entry.cancel();
      }
    },
    get activeCount() {
      return active;
    },
    get pendingCount() {
      return pending.length;
    }
  };
}

/** 跨同页兄弟画廊（如多张 EvidenceFileCards）共享的默认并发队列，全局上限严格控制在 3 路。 */
export const sharedInlineGalleryQueue = createBoundedConcurrencyQueue(
  INLINE_GALLERY_DEFAULT_CONCURRENCY
);
