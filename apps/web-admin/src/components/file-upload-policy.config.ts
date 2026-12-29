import { formatFileSize } from "./file-upload-summary.config";

export interface FileUploadPolicy {
  acceptAttribute: string;
  acceptText: string;
  limitBytes: number;
  limitText: string;
}

export const PRIVATE_FILE_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
export const CONTRACT_SIGNED_SCAN_EXTENSIONS = [
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp"
] as const;
export const CONTRACT_SIGNED_SCAN_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp"
] as const;
export const CONTRACT_SIGNED_SCAN_ACCEPT =
  CONTRACT_SIGNED_SCAN_EXTENSIONS.join(",");
export const CONTRACT_DOCUMENT_WITH_OFFICE_EXTENSIONS = [
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp"
] as const;
export const CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT =
  CONTRACT_DOCUMENT_WITH_OFFICE_EXTENSIONS.join(",");
const SPOT_PROCUREMENT_QUOTATION_EXTENSIONS = [
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg"
] as const;
const SPOT_PROCUREMENT_REFERENCE_PHOTO_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg"
] as const;

export const CONTRACT_SIGNED_SCAN_UPLOAD_POLICY: FileUploadPolicy = {
  acceptAttribute: CONTRACT_SIGNED_SCAN_ACCEPT,
  acceptText: "PDF 或图片（JPG / PNG / WEBP）",
  limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
  limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
};

export const CORE_ARCHIVE_UPLOAD_POLICY: FileUploadPolicy = {
  acceptAttribute: ".pdf,.png,.jpg,.jpeg",
  acceptText: "归档文件、常见图片",
  limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
  limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
};

export const PDF_ARCHIVE_UPLOAD_POLICY: FileUploadPolicy = {
  acceptAttribute: "application/pdf",
  acceptText: "归档文件",
  limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
  limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
};

export const FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY: FileUploadPolicy = {
  acceptAttribute: ".pdf,.docx,.png,.jpg,.jpeg",
  acceptText: "合同最终归档（PDF、Word 或常见图片）",
  limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
  limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
};

export const SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY: FileUploadPolicy = {
  acceptAttribute: SPOT_PROCUREMENT_QUOTATION_EXTENSIONS.join(","),
  acceptText: "报价单（Word、Excel、PDF 或常见图片）",
  limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
  limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
};

export const SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY: FileUploadPolicy =
  {
    acceptAttribute:
      SPOT_PROCUREMENT_REFERENCE_PHOTO_EXTENSIONS.join(","),
    acceptText: "现场参考照片（PNG、JPG 或 JPEG）",
    limitBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
    limitText: buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)
  };

export function spotProcurementQuotationFileError(file: {
  name: string;
  size: number;
}) {
  const fileName = file.name.toLowerCase();
  if (
    !SPOT_PROCUREMENT_QUOTATION_EXTENSIONS.some((extension) =>
      fileName.endsWith(extension)
    )
  ) {
    return `报价附件“${file.name}”的文件格式不支持`;
  }
  if (file.size > SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes) {
    return `报价附件“${file.name}”${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}`;
  }
  return null;
}

export function spotProcurementReferencePhotoFileError(file: {
  name: string;
  size: number;
}) {
  const fileName = file.name.toLowerCase();
  if (
    !SPOT_PROCUREMENT_REFERENCE_PHOTO_EXTENSIONS.some((extension) =>
      fileName.endsWith(extension)
    )
  ) {
    return `现场参考照片“${file.name}”的文件格式不支持`;
  }
  if (
    file.size >
    SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitBytes
  ) {
    return `现场参考照片“${file.name}”${SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitText}`;
  }
  return null;
}

function buildUploadLimitText(limitBytes: number) {
  return `不超过 ${formatFileSize(limitBytes)}`;
}

const CONTRACT_SIGNED_SCAN_MIME_SET = new Set<string>(CONTRACT_SIGNED_SCAN_MIME_TYPES);

function normalizedExtension(fileName: string | null | undefined): string {
  const trimmed = (fileName ?? "").trim().toLowerCase();
  const dotIndex = trimmed.lastIndexOf(".");
  return dotIndex >= 0 ? trimmed.slice(dotIndex) : "";
}

function normalizedMime(mimeType: string | null | undefined): string {
  return (mimeType ?? "").trim().toLowerCase();
}

export interface ResolvedSignedScanUploadPolicy {
  accept: string;
  allowsImages: boolean;
  allowedMimeTypes: readonly string[];
  formatHint: string;
}

export function resolveSignedScanUploadPolicy(
  policy?: { mimeType?: string | null; mimeTypes?: readonly string[] | null } | null
): ResolvedSignedScanUploadPolicy {
  const rawList = Array.isArray(policy?.mimeTypes)
    ? policy.mimeTypes.map((item) => normalizedMime(item)).filter(Boolean)
    : [];
  const effectiveMimes = rawList.length
    ? rawList
    : policy?.mimeType
      ? [normalizedMime(policy.mimeType)].filter(Boolean)
      : [...CONTRACT_SIGNED_SCAN_MIME_TYPES];
  const allowsImages = effectiveMimes.some((mime) => mime.startsWith("image/"));
  if (!allowsImages) {
    return {
      accept: ".pdf",
      allowsImages: false,
      allowedMimeTypes: ["application/pdf"],
      formatHint: "PDF"
    };
  }
  return {
    accept: CONTRACT_SIGNED_SCAN_ACCEPT,
    allowsImages: true,
    allowedMimeTypes: CONTRACT_SIGNED_SCAN_MIME_TYPES,
    formatHint: "PDF 或图片（JPG / PNG / WEBP）"
  };
}

/**
 * 校验合同双签原件文件格式（默认支持 PDF 与 JPG/JPEG/PNG/WEBP 图片；当 `allowsImages: false` 时仅允许 PDF）。
 * 兼容 Windows/WPS 等浏览器返回 `file.type === ""` 或 `application/octet-stream` 的场景，
 * 按扩展名 + MIME 双兜底，防止误拦合法文件。
 */
export function isAllowedContractSignedScanFile(
  file: {
    name: string;
    type?: string | null;
  },
  options: { allowsImages?: boolean } = {}
): boolean {
  const allowsImages = options.allowsImages !== false;
  const ext = normalizedExtension(file.name);
  const mime = normalizedMime(file.type);
  if (!allowsImages) {
    if (ext === ".pdf") {
      return !mime || mime === "application/octet-stream" || mime === "application/pdf" || mime === "application/x-pdf";
    }
    return mime === "application/pdf" || mime === "application/x-pdf";
  }
  const extAllowed = (CONTRACT_SIGNED_SCAN_EXTENSIONS as readonly string[]).includes(ext);
  if (extAllowed) {
    if (!mime || mime === "application/octet-stream") return true;
    if (ext === ".pdf") {
      return mime === "application/pdf" || mime === "application/x-pdf";
    }
    return mime.startsWith("image/");
  }
  return Boolean(mime && CONTRACT_SIGNED_SCAN_MIME_SET.has(mime));
}

export function validateContractSignedScanFile(
  file: {
    name: string;
    type?: string | null;
    size: number;
  },
  options: { allowsImages?: boolean } = {}
): string | null {
  const allowsImages = options.allowsImages !== false;
  if (!isAllowedContractSignedScanFile(file, { allowsImages })) {
    return allowsImages
      ? `文件“${file.name || "未命名文件"}”格式不支持，仅支持 PDF 或图片（JPG / PNG / WEBP）`
      : `文件“${file.name || "未命名文件"}”格式不支持，当前合同仅支持 PDF 文件`;
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `文件“${file.name || "未命名文件"}”内容为空，请重新选择有效文件`;
  }
  if (file.size > PRIVATE_FILE_UPLOAD_MAX_BYTES) {
    return `文件“${file.name || "未命名文件"}”${CONTRACT_SIGNED_SCAN_UPLOAD_POLICY.limitText}`;
  }
  return null;
}

export function validateContractDocumentFile(
  file: { name: string; type?: string | null; size: number },
  allowedExtensions: readonly string[] = CONTRACT_DOCUMENT_WITH_OFFICE_EXTENSIONS
): string | null {
  const ext = normalizedExtension(file.name);
  const mime = normalizedMime(file.type);
  const extAllowed = allowedExtensions.includes(ext);
  const mimeAllowed = Boolean(mime && CONTRACT_SIGNED_SCAN_MIME_SET.has(mime));
  if (!extAllowed && !mimeAllowed) {
    return `文件“${file.name || "未命名文件"}”格式不支持，请上传 PDF、Office 文档或常见图片（JPG / PNG / WEBP）`;
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `文件“${file.name || "未命名文件"}”内容为空，请重新选择有效文件`;
  }
  if (file.size > PRIVATE_FILE_UPLOAD_MAX_BYTES) {
    return `文件“${file.name || "未命名文件"}”${buildUploadLimitText(PRIVATE_FILE_UPLOAD_MAX_BYTES)}`;
  }
  return null;
}

export function inferContractFileMimeType(
  fileName?: string | null,
  explicitMimeType?: string | null
): string | undefined {
  const mime = normalizedMime(explicitMimeType);
  if (mime && mime !== "application/octet-stream") {
    return mime;
  }
  const ext = normalizedExtension(fileName);
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return undefined;
}

export function isContractSignedScanImageFile(file: {
  name?: string | null;
  type?: string | null;
}): boolean {
  const mime = inferContractFileMimeType(file.name, file.type);
  return Boolean(mime && mime.startsWith("image/"));
}
