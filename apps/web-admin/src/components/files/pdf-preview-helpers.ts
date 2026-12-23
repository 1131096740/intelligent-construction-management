export const PDFJS_CMAP_URL = "/pdfjs/cmaps/";
export const PDFJS_STANDARD_FONT_DATA_URL = "/pdfjs/standard_fonts/";

export type PdfDocumentSourceInput =
  | string
  | {
      data?: Uint8Array | null;
      url?: string | null;
    };

export interface PdfDocumentInitBaseOptions {
  cMapUrl: string;
  cMapPacked: true;
  standardFontDataUrl: string;
}

export type PdfDocumentInitOptions =
  | (PdfDocumentInitBaseOptions & { data: Uint8Array; url?: never })
  | (PdfDocumentInitBaseOptions & { url: string; data?: never });

export function buildPdfDocumentInit(source: PdfDocumentSourceInput): PdfDocumentInitOptions {
  const base: PdfDocumentInitBaseOptions = {
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_DATA_URL
  };

  if (typeof source === "string") {
    const trimmedUrl = source.trim();
    if (!trimmedUrl) {
      throw new Error("Missing PDF document source");
    }
    return {
      url: trimmedUrl,
      ...base
    };
  }

  if (source.data instanceof Uint8Array) {
    return {
      data: source.data,
      ...base
    };
  }

  const trimmedUrl = typeof source.url === "string" ? source.url.trim() : "";
  if (trimmedUrl) {
    return {
      url: trimmedUrl,
      ...base
    };
  }

  throw new Error("Missing PDF document source");
}

export type PdfPreviewErrorKind = "invalid" | "password" | "render" | "load";

export type PdfPreviewErrorCode =
  | "PDF_PASSWORD"
  | "PDF_INVALID"
  | "PDF_WORKER_INIT"
  | "PDF_NETWORK_STREAM"
  | "PDF_COMPAT"
  | "PDF_LOAD"
  | "PDF_RENDER";

export type PdfPreviewErrorStage = "load" | "render" | "page";

export interface ClassifiedPdfPreviewError {
  kind: PdfPreviewErrorKind;
  code: PdfPreviewErrorCode;
  message: string;
  allowDownloadHint: boolean;
}

function extractErrorDetails(cause: unknown): { name: string; message: string; status?: number } {
  if (cause instanceof Error) {
    const maybeStatus = (cause as Error & { status?: unknown }).status;
    return {
      name: cause.name || "",
      message: cause.message || "",
      status: typeof maybeStatus === "number" ? maybeStatus : undefined
    };
  }
  if (cause && typeof cause === "object") {
    const record = cause as { name?: unknown; message?: unknown; status?: unknown };
    return {
      name: typeof record.name === "string" ? record.name : "",
      message: typeof record.message === "string" ? record.message : "",
      status: typeof record.status === "number" ? record.status : undefined
    };
  }
  return { name: "", message: typeof cause === "string" ? cause : "" };
}

export function sanitizePdfErrorMessage(raw: string): string {
  return raw
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#)'"]+)\?[^\s#)'"]*/gi, "$1?<redacted>")
    .replace(/(^|[\s("'])(\/[^\s?#)'"]+)\?[^\s#)'"]*/g, "$1$2?<redacted>")
    .replace(
      /\b(ticket|token|access_token|signature|sign|auth|authorization|x-amz-signature|q-signature|key|secret)=([^&\s)'"]+)/gi,
      "$1=<redacted>"
    )
    .slice(0, 300);
}

export function logPdfPreviewError(
  stage: PdfPreviewErrorStage,
  classified: ClassifiedPdfPreviewError,
  cause: unknown
): void {
  const { name, message } = extractErrorDetails(cause);
  console.error("[pdf-preview]", {
    stage,
    code: classified.code,
    errorName: name || "Error",
    errorMessage: sanitizePdfErrorMessage(message)
  });
}

export function isRenderingCancelledError(cause: unknown): boolean {
  const { name, message } = extractErrorDetails(cause);
  return name === "RenderingCancelledException" || message === "RenderingCancelledException";
}

function withDiagnosticCode(message: string, code: PdfPreviewErrorCode): string {
  return `${message}（诊断码：${code}）`;
}

export function classifyPdfPreviewError(
  cause: unknown,
  label: string,
  stage: PdfPreviewErrorStage = "load"
): ClassifiedPdfPreviewError {
  const safeLabel = label.trim() || "PDF 文档";
  const { name, message, status } = extractErrorDetails(cause);
  const lowerMessage = message.toLowerCase();

  if (
    name === "PasswordException" ||
    lowerMessage.includes("no password given") ||
    lowerMessage.includes("incorrect password")
  ) {
    const code: PdfPreviewErrorCode = "PDF_PASSWORD";
    return {
      kind: "password",
      code,
      message: withDiagnosticCode(
        `${safeLabel}已加密，暂不支持在线预览，请下载原件查看。`,
        code
      ),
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
    const code: PdfPreviewErrorCode = "PDF_INVALID";
    return {
      kind: "invalid",
      code,
      message: withDiagnosticCode(
        `${safeLabel}文件格式异常或为历史占位存根，无法在线预览（下载原件也可能无法打开）。`,
        code
      ),
      allowDownloadHint: false
    };
  }

  if (
    lowerMessage.includes("setting up fake worker failed") ||
    lowerMessage.includes("globalworkeroptions.workersrc") ||
    lowerMessage.includes("failed to construct 'worker'") ||
    lowerMessage.includes("pdf.worker") ||
    lowerMessage.includes("failed to fetch dynamically imported module") ||
    lowerMessage.includes("error loading dynamically imported module") ||
    lowerMessage.includes("importing a module script failed")
  ) {
    const code: PdfPreviewErrorCode = "PDF_WORKER_INIT";
    return {
      kind: "load",
      code,
      message: withDiagnosticCode(
        `${safeLabel}加载失败，请刷新页面或重试（预览引擎初始化异常）；如仍失败请下载原件核对。`,
        code
      ),
      allowDownloadHint: true
    };
  }

  if (
    name === "UnexpectedResponseException" ||
    name === "ResponseException" ||
    (typeof status === "number" && (status === 0 || status >= 400)) ||
    lowerMessage.includes("unexpected server response") ||
    lowerMessage.includes("responseexception") ||
    lowerMessage.includes("status 0") ||
    lowerMessage.includes("failed to fetch") ||
    lowerMessage.includes("networkerror") ||
    lowerMessage.includes("network error") ||
    lowerMessage.includes("load failed") ||
    lowerMessage.includes("err_blocked") ||
    lowerMessage.includes("xhr")
  ) {
    const code: PdfPreviewErrorCode = "PDF_NETWORK_STREAM";
    return {
      kind: "load",
      code,
      message: withDiagnosticCode(
        `${safeLabel}加载失败，请重试（数据流读取受阻，可能受网络波动或浏览器插件拦截）；如仍失败请下载原件核对。`,
        code
      ),
      allowDownloadHint: true
    };
  }

  if (
    name === "TypeError" ||
    name === "SyntaxError" ||
    lowerMessage.includes("getorinsertcomputed") ||
    lowerMessage.includes("withresolvers") ||
    lowerMessage.includes("uint8array.fromhex") ||
    lowerMessage.includes("frombase64") ||
    lowerMessage.includes("structuredclone") ||
    lowerMessage.includes("is not a function") ||
    lowerMessage.includes("is not a constructor")
  ) {
    const code: PdfPreviewErrorCode = "PDF_COMPAT";
    return {
      kind: "load",
      code,
      message: withDiagnosticCode(
        `${safeLabel}加载失败，请升级浏览器或重试（当前浏览器内核兼容性受限）；如仍失败请下载原件核对。`,
        code
      ),
      allowDownloadHint: true
    };
  }

  if (stage === "page") {
    const code: PdfPreviewErrorCode = "PDF_RENDER";
    return {
      kind: "render",
      code,
      message: withDiagnosticCode(`${safeLabel}本页渲染失败，请重试或核对原件。`, code),
      allowDownloadHint: true
    };
  }

  if (stage === "render") {
    const code: PdfPreviewErrorCode = "PDF_RENDER";
    return {
      kind: "render",
      code,
      message: withDiagnosticCode(`${safeLabel}渲染失败，请重试或核对原件。`, code),
      allowDownloadHint: true
    };
  }

  const code: PdfPreviewErrorCode = "PDF_LOAD";
  return {
    kind: "load",
    code,
    message: withDiagnosticCode(
      `${safeLabel}加载失败，请重试；如仍失败请下载原件核对。`,
      code
    ),
    allowDownloadHint: true
  };
}
