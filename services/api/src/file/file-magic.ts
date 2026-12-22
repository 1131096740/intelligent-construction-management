import { BadRequestException } from "@nestjs/common";

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const PDF_ROOT_PATTERN = /\/Root\b/u;
const PDF_PAGES_OR_OBJSTM_PATTERN = /\/Pages\b|\/ObjStm\b/u;
const PDF_EOF_PATTERN = /%%EOF(?:\s|$)/u;
const PDF_XREF_PATTERN = /\b(?:startxref|xref)\b|\/Type\s*\/XRef\b/u;
const INVALID_PDF_STRUCTURE_MESSAGE =
  "PDF 文件结构不完整或已损坏，请重新导出或扫描真实有效的 PDF 后再上传";
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF87A_MAGIC = Buffer.from("GIF87a", "ascii");
const GIF89A_MAGIC = Buffer.from("GIF89a", "ascii");
const RIFF_MAGIC = Buffer.from("RIFF", "ascii");
const WEBP_MAGIC = Buffer.from("WEBP", "ascii");
const ZIP_LOCAL_HEADER_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const ACTIVE_MARKUP_SIGNATURE_PATTERN =
  /(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b|<svg\b|<iframe\b|<object\b|<embed\b|<\?xml\b|xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg)/iu;

const INVALID_CONTENT_MESSAGE =
  "文件内容与扩展名不匹配或存在安全风险，请上传真实有效的 PDF、Word、Excel 或图片资料";

function startsWithMagic(buffer: Buffer, magic: Buffer): boolean {
  return buffer.length >= magic.length && buffer.subarray(0, magic.length).equals(magic);
}

function isWebp(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).equals(RIFF_MAGIC) &&
    buffer.subarray(8, 12).equals(WEBP_MAGIC)
  );
}

function containsActiveHtmlOrSvgSignature(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 512).toString("utf8").replace(/^\uFEFF/u, "");
  return ACTIVE_MARKUP_SIGNATURE_PATTERN.test(sample);
}

function isSafePlainTextHeader(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  if (buffer.includes(0x00)) return false;
  return !containsActiveHtmlOrSvgSignature(buffer);
}

export interface ResolveCanonicalPrivateFileMimeOptions {
  pdfTailBytes?: Buffer;
  pdfContainsPagesOrObjStm?: boolean;
}

export function containsPdfPagesOrObjStm(buffer: Buffer): boolean {
  return PDF_PAGES_OR_OBJSTM_PATTERN.test(buffer.toString("latin1"));
}

function assertValidPdfStructure(
  headBytes: Buffer,
  options?: ResolveCanonicalPrivateFileMimeOptions
): void {
  const headText = headBytes.toString("latin1");
  const tailText = options?.pdfTailBytes
    ? options.pdfTailBytes.toString("latin1")
    : headText;
  const combinedText = options?.pdfTailBytes ? `${headText}\n${tailText}` : headText;

  const hasEof = PDF_EOF_PATTERN.test(tailText);
  const hasRoot = PDF_ROOT_PATTERN.test(combinedText);
  const hasXref = PDF_XREF_PATTERN.test(combinedText);
  const hasPagesOrObjStm =
    options?.pdfContainsPagesOrObjStm === true ||
    PDF_PAGES_OR_OBJSTM_PATTERN.test(combinedText);

  if (!hasEof || !hasRoot || !hasXref || !hasPagesOrObjStm) {
    throw new BadRequestException(INVALID_PDF_STRUCTURE_MESSAGE);
  }
}

/**
 * Validates file magic bytes against the normalized lowercase file extension
 * and returns the server-authoritative canonical MIME type.
 * Client-supplied Content-Type is never trusted.
 */
export function resolveCanonicalPrivateFileMime(
  normalizedExtension: string,
  headerBytes: Buffer,
  options?: ResolveCanonicalPrivateFileMimeOptions
): string {
  switch (normalizedExtension) {
    case ".pdf":
      if (!startsWithMagic(headerBytes, PDF_MAGIC)) {
        throw new BadRequestException(INVALID_CONTENT_MESSAGE);
      }
      assertValidPdfStructure(headerBytes, options);
      return "application/pdf";

    case ".png":
      if (startsWithMagic(headerBytes, PNG_MAGIC)) {
        return "image/png";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".jpg":
    case ".jpeg":
      if (startsWithMagic(headerBytes, JPEG_MAGIC)) {
        return "image/jpeg";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".webp":
      if (isWebp(headerBytes)) {
        return "image/webp";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".gif":
      if (
        startsWithMagic(headerBytes, GIF87A_MAGIC) ||
        startsWithMagic(headerBytes, GIF89A_MAGIC)
      ) {
        return "image/gif";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".docx":
      if (startsWithMagic(headerBytes, ZIP_LOCAL_HEADER_MAGIC)) {
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".xlsx":
      if (startsWithMagic(headerBytes, ZIP_LOCAL_HEADER_MAGIC)) {
        return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".doc":
      if (startsWithMagic(headerBytes, OLE2_MAGIC)) {
        return "application/msword";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".xls":
      if (startsWithMagic(headerBytes, OLE2_MAGIC)) {
        return "application/vnd.ms-excel";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".csv":
      if (isSafePlainTextHeader(headerBytes)) {
        return "text/csv";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    case ".txt":
      if (isSafePlainTextHeader(headerBytes)) {
        return "text/plain";
      }
      throw new BadRequestException(INVALID_CONTENT_MESSAGE);

    default:
      throw new BadRequestException(
        "文件格式不支持，请上传 PDF、Word、Excel 或图片资料"
      );
  }
}
