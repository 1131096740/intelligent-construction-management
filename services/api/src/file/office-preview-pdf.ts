import {
  BadRequestException,
  HttpException,
  Logger,
  ServiceUnavailableException
} from "@nestjs/common";
import type { FileObject } from "@prisma/client";
import {
  OfficeAttachmentValidationError,
  type OfficeAttachmentExtension
} from "../contract-document/libreoffice-converter";
import { OoxmlSecurityError } from "../contract-document/ooxml-security-validator";

export const OFFICE_PREVIEW_PDF_CONVERTER = Symbol("OFFICE_PREVIEW_PDF_CONVERTER");

export type OfficePreviewPdfConverter = (
  sourceBuffer: Buffer,
  extension: OfficeAttachmentExtension
) => Promise<Buffer>;

export const OFFICE_PREVIEW_MIME_TO_EXTENSION: Readonly<
  Record<string, OfficeAttachmentExtension>
> = Object.freeze({
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx"
});

export const UNSUPPORTED_PREVIEW_FILE_MESSAGE =
  "仅 PDF、Word（DOC/DOCX）、Excel（XLS/XLSX）和常见图片格式（JPG/PNG/WebP/GIF）支持在线预览，请下载原文件查看";

const PDF_MAGIC_PREFIX = Buffer.from("%PDF", "ascii");

export function resolveOfficePreviewExtension(
  file: Pick<FileObject, "mimeType">
): OfficeAttachmentExtension | null {
  const normalizedMime = file.mimeType.trim().toLowerCase();
  return OFFICE_PREVIEW_MIME_TO_EXTENSION[normalizedMime] ?? null;
}

export function isOfficePreviewMime(mimeType: string): boolean {
  return resolveOfficePreviewExtension({ mimeType }) !== null;
}

export function buildOfficePreviewCacheKey(
  file: Pick<FileObject, "id" | "contentSha256" | "sizeBytes">
): string {
  const versionToken = file.contentSha256?.trim() || String(file.sizeBytes);
  return `preview-cache/v1/${file.id}/${versionToken}.pdf`;
}

export function replaceExtWithPdf(originalName: string): string {
  const trimmed = originalName.trim();
  if (!trimmed) {
    return "preview.pdf";
  }
  if (/\.[^./\\]+$/u.test(trimmed)) {
    return trimmed.replace(/\.[^./\\]+$/u, ".pdf");
  }
  return `${trimmed}.pdf`;
}

export function isValidCachedPdfBuffer(buffer: unknown): buffer is Buffer {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= PDF_MAGIC_PREFIX.length &&
    buffer.subarray(0, PDF_MAGIC_PREFIX.length).equals(PDF_MAGIC_PREFIX)
  );
}

const officePreviewLogger = new Logger("OfficePreviewPdf");

export function mapOfficePreviewConversionError(error: unknown): never {
  if (error instanceof HttpException) {
    throw error;
  }
  if (error instanceof OoxmlSecurityError || error instanceof OfficeAttachmentValidationError) {
    throw new BadRequestException(error.message);
  }
  officePreviewLogger.error({
    event: "office_preview_conversion_failed",
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage: error instanceof Error ? error.message : String(error)
  });
  throw new ServiceUnavailableException("附件在线预览转换失败，请稍后重试或下载原文件查看");
}
