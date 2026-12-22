export const PDFJS_CMAP_URL = "/pdfjs/cmaps/";
export const PDFJS_STANDARD_FONT_DATA_URL = "/pdfjs/standard_fonts/";

export interface PdfDocumentInitOptions {
  url: string;
  cMapUrl: string;
  cMapPacked: true;
  standardFontDataUrl: string;
}

export function buildPdfDocumentInit(url: string): PdfDocumentInitOptions {
  return {
    url,
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_DATA_URL
  };
}

export type PdfPreviewErrorKind = "invalid" | "password" | "render" | "load";

export interface ClassifiedPdfPreviewError {
  kind: PdfPreviewErrorKind;
  message: string;
  allowDownloadHint: boolean;
}

function extractErrorDetails(cause: unknown): { name: string; message: string } {
  if (cause instanceof Error) {
    return { name: cause.name || "", message: cause.message || "" };
  }
  if (cause && typeof cause === "object") {
    const record = cause as { name?: unknown; message?: unknown };
    return {
      name: typeof record.name === "string" ? record.name : "",
      message: typeof record.message === "string" ? record.message : ""
    };
  }
  return { name: "", message: typeof cause === "string" ? cause : "" };
}

export function isRenderingCancelledError(cause: unknown): boolean {
  const { name, message } = extractErrorDetails(cause);
  return name === "RenderingCancelledException" || message === "RenderingCancelledException";
}

export function classifyPdfPreviewError(
  cause: unknown,
  label: string,
  stage: "load" | "render" | "page" = "load"
): ClassifiedPdfPreviewError {
  const safeLabel = label.trim() || "PDF 文档";
  const { name, message } = extractErrorDetails(cause);
  const lowerMessage = message.toLowerCase();

  if (
    name === "PasswordException" ||
    lowerMessage.includes("no password given") ||
    lowerMessage.includes("incorrect password")
  ) {
    return {
      kind: "password",
      message: `${safeLabel}已加密，暂不支持在线预览，请下载原件查看。`,
      allowDownloadHint: true
    };
  }

  if (
    name === "InvalidPDFException" ||
    name === "MissingPDFException" ||
    name === "FormatError" ||
    lowerMessage.includes("invalid pdf structure") ||
    lowerMessage.includes("missing pdf") ||
    lowerMessage.includes("bad xref") ||
    lowerMessage.includes("no pdf header") ||
    lowerMessage.includes("stream must have data")
  ) {
    return {
      kind: "invalid",
      message: `${safeLabel}文件格式异常或为历史占位存根，无法在线预览（下载原件也可能无法打开）。`,
      allowDownloadHint: false
    };
  }

  if (stage === "page") {
    return {
      kind: "render",
      message: `${safeLabel}本页渲染失败，请重试或核对原件。`,
      allowDownloadHint: true
    };
  }

  if (stage === "render") {
    return {
      kind: "render",
      message: `${safeLabel}渲染失败，请重试或核对原件。`,
      allowDownloadHint: true
    };
  }

  return {
    kind: "load",
    message: `${safeLabel}加载失败，请重试；如仍失败请下载原件核对。`,
    allowDownloadHint: true
  };
}
