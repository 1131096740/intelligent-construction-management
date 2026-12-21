export const IMAGE_COMPRESSION_THRESHOLD_BYTES = 500 * 1024; // 500 KiB = 512,000 B（高保真档）
export const IMAGE_COMPRESSION_MAX_LONG_EDGE = 2400;
export const IMAGE_COMPRESSION_QUALITY = 0.85;

/** 记录已经过默认高保真压缩流程处理的 Blob/File，避免表单选文件与底层 apiFetch 重复二次压缩。 */
const processedImageBlobs = new WeakSet<Blob>();
/** 兼容 FormData.append/entries 克隆 File 实例导致 WeakSet 失配：保留有上限的文件指纹集合。 */
const processedImageFingerprints = new Set<string>();
/** 记录调用方显式要求保留原图（keepOriginal: true）的 Blob/File，避免底层 apiFetch 静默二次压缩覆盖。 */
const keepOriginalImageBlobs = new WeakSet<Blob>();
const keepOriginalImageFingerprints = new Set<string>();
const MAX_IMAGE_FINGERPRINT_CACHE = 500;

function fileFingerprint(blob: Blob): string | null {
  if (typeof File === "undefined" || !(blob instanceof File)) return null;
  return `${blob.name}\0${blob.size}\0${blob.type}\0${blob.lastModified}`;
}

function rememberFingerprint(target: Set<string>, blob: Blob): void {
  const key = fileFingerprint(blob);
  if (!key) return;
  if (target.has(key)) target.delete(key);
  target.add(key);
  if (target.size > MAX_IMAGE_FINGERPRINT_CACHE) {
    const oldest = target.values().next().value;
    if (oldest !== undefined) target.delete(oldest);
  }
}

function forgetFingerprint(target: Set<string>, blob: Blob): void {
  const key = fileFingerprint(blob);
  if (key) target.delete(key);
}

function isBlobProcessed(blob: Blob): boolean {
  if (processedImageBlobs.has(blob)) return true;
  const key = fileFingerprint(blob);
  return key !== null && processedImageFingerprints.has(key);
}

function isBlobKeepOriginal(blob: Blob): boolean {
  if (keepOriginalImageBlobs.has(blob)) return true;
  const key = fileFingerprint(blob);
  return key !== null && keepOriginalImageFingerprints.has(key);
}

/** 将已由前端组件完成高保真压缩（如从本机 IndexedDB 恢复重建）的 Blob/File 标记为已处理，避免底层 apiFetch 二次有损重编码。 */
export function markImageBlobProcessed(blob: Blob): void {
  processedImageBlobs.add(blob);
  rememberFingerprint(processedImageFingerprints, blob);
}

/** 标记该 Blob/File 按用户选择保留原图，阻止后续 apiFetch 拦截器静默压缩。 */
export function markImageBlobKeepOriginal(blob: Blob): void {
  keepOriginalImageBlobs.add(blob);
  rememberFingerprint(keepOriginalImageFingerprints, blob);
}

const COMPRESSIBLE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp"
]);

const NEVER_COMPRESS_EXTENSIONS = new Set([
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".zip",
  ".rar",
  ".7z",
  ".gif",
  ".svg",
  ".dwg",
  ".dxf",
  ".txt",
  ".csv",
  ".ppt",
  ".pptx"
]);

export type SmartImageSkipReason =
  | "disabled"
  | "keep_original"
  | "already_processed"
  | "non_image"
  | "below_threshold"
  | "not_smaller"
  | "decode_or_encode_failed";

export interface DecodedRasterImage {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number) => void;
  close?: () => void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext: (contextId: "2d") => CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  toBlob?: (callback: BlobCallback, type?: string, quality?: number) => void;
  convertToBlob?: (options?: { type?: string; quality?: number }) => Promise<Blob>;
}

export interface SmartImageCompressOptions {
  /** 勾选「保留原图」后跳过压缩，原字节直传 */
  keepOriginal?: boolean;
  /** 全局/前端降级开关，开启后立即退回原图直传 */
  disabled?: boolean;
  /** 触发压缩的体积门槛（默认 1.5 MiB，小于等于该值直接跳过） */
  thresholdBytes?: number;
  /** 最长边上限（默认 2000px，等比缩放不裁切） */
  maxLongEdge?: number;
  /** 有损输出质量（默认 0.82） */
  quality?: number;
  /** 测试注入用图像解码器 */
  decodeImage?: (file: File) => Promise<DecodedRasterImage>;
  /** 测试注入用画布工厂 */
  createCanvas?: (width: number, height: number) => CanvasLike;
  /** 测试注入用画布编码器 */
  encodeCanvas?: (canvas: CanvasLike, mimeType: string, quality: number) => Promise<Blob | null>;
  /** 测试注入用透明通道检测 */
  hasAlpha?: (canvas: CanvasLike, ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) => boolean;
}

export interface SmartImageCompressResult {
  file: File;
  originalFile: File;
  compressed: boolean;
  skipReason?: SmartImageSkipReason;
  originalBytes: number;
  finalBytes: number;
  savedBytes: number;
  outputMimeType: string;
  summaryText: string;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function fileExtensionLower(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index >= 0 ? fileName.slice(index).toLowerCase() : "";
}

function inferCompressibleMime(file: File): "image/jpeg" | "image/png" | "image/webp" | null {
  const ext = fileExtensionLower(file.name);
  if (NEVER_COMPRESS_EXTENSIONS.has(ext)) return null;

  const normalizedMime = (file.type || "").toLowerCase().trim();
  if (normalizedMime) {
    if (!COMPRESSIBLE_IMAGE_MIMES.has(normalizedMime)) return null;
    if (normalizedMime === "image/jpg" || normalizedMime === "image/jpeg") return "image/jpeg";
    if (normalizedMime === "image/png") return "image/png";
    if (normalizedMime === "image/webp") return "image/webp";
    return null;
  }

  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return null;
}

export function isCompressibleImageFile(file: File): boolean {
  return inferCompressibleMime(file) !== null;
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxLongEdge: number
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function replaceExtensionForMime(originalName: string, mimeType: string): string {
  const targetExt =
    mimeType === "image/jpeg"
      ? ".jpg"
      : mimeType === "image/png"
        ? ".png"
        : mimeType === "image/webp"
          ? ".webp"
          : "";
  if (!targetExt) return originalName;
  const currentExt = fileExtensionLower(originalName);
  if (
    (targetExt === ".jpg" && (currentExt === ".jpg" || currentExt === ".jpeg")) ||
    currentExt === targetExt
  ) {
    return originalName;
  }
  if (!currentExt) return `${originalName}${targetExt}`;
  return `${originalName.slice(0, -currentExt.length)}${targetExt}`;
}

async function defaultDecodeImage(file: File): Promise<DecodedRasterImage> {
  if (typeof globalThis.createImageBitmap === "function") {
    try {
      const bitmap = await globalThis.createImageBitmap(file, {
        imageOrientation: "from-image"
      });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, width, height) => {
          ctx.drawImage(bitmap, 0, 0, width, height);
        },
        close: () => {
          if (typeof bitmap.close === "function") bitmap.close();
        }
      };
    } catch {
      // Fallback to HTMLImageElement if createImageBitmap options are unsupported.
    }
  }

  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("Current environment does not support image decoding");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Image decode failed"));
      element.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, width, height) => {
        ctx.drawImage(img, 0, 0, width, height);
      }
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function defaultCreateCanvas(width: number, height: number): CanvasLike {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  throw new Error("Canvas is unavailable");
}

function defaultHasAlpha(
  canvas: CanvasLike,
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
): boolean {
  try {
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Sample every 4th pixel for fast alpha detection on large screenshots.
    for (let index = 3; index < data.length; index += 16) {
      if (data[index] < 250) return true;
    }
    return false;
  } catch {
    return true;
  }
}

async function defaultEncodeCanvas(
  canvas: CanvasLike,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  if (typeof canvas.toBlob === "function") {
    return new Promise<Blob | null>((resolve) => {
      canvas.toBlob!((blob) => resolve(blob), mimeType, quality);
    });
  }
  if (typeof canvas.convertToBlob === "function") {
    return canvas.convertToBlob({ type: mimeType, quality });
  }
  return null;
}

function buildPassthroughResult(
  file: File,
  skipReason: SmartImageSkipReason
): SmartImageCompressResult {
  return {
    file,
    originalFile: file,
    compressed: false,
    skipReason,
    originalBytes: file.size,
    finalBytes: file.size,
    savedBytes: 0,
    outputMimeType: file.type,
    summaryText: ""
  };
}

/**
 * 智能防呆客户端图片压缩（高保真档）：
 * - PDF / Word / Excel / ZIP / GIF / SVG 等非目标格式 100% 跳过，保证原字节与哈希不变；
 * - 体积 <= 500 KB 的图片跳过，不做无意义重编码；
 * - 大图（> 500 KB）等比缩放至最长边 2400px，质量 0.85，通过 Canvas 重绘自然剥离 EXIF/GPS 隐私信息；
 * - 仅在压缩后严格小于原体积时替换，任何异常均无缝回退原图，绝不阻断业务上传。
 */
export async function smartCompressImage(
  file: File,
  options: SmartImageCompressOptions = {}
): Promise<SmartImageCompressResult> {
  if (options.disabled) {
    return buildPassthroughResult(file, "disabled");
  }
  const sourceMime = inferCompressibleMime(file);
  if (!sourceMime) {
    return buildPassthroughResult(file, "non_image");
  }
  if (options.keepOriginal) {
    keepOriginalImageBlobs.add(file);
    rememberFingerprint(keepOriginalImageFingerprints, file);
    return buildPassthroughResult(file, "keep_original");
  }
  if (options.keepOriginal === false) {
    keepOriginalImageBlobs.delete(file);
    forgetFingerprint(keepOriginalImageFingerprints, file);
  }
  const usesDefaultProfile =
    options.thresholdBytes === undefined &&
    options.maxLongEdge === undefined &&
    options.quality === undefined &&
    options.decodeImage === undefined &&
    options.createCanvas === undefined &&
    options.encodeCanvas === undefined &&
    options.hasAlpha === undefined;
  if (options.keepOriginal !== false && isBlobKeepOriginal(file)) {
    return buildPassthroughResult(file, "keep_original");
  }
  if (usesDefaultProfile && isBlobProcessed(file)) {
    return buildPassthroughResult(file, "already_processed");
  }
  const thresholdBytes = options.thresholdBytes ?? IMAGE_COMPRESSION_THRESHOLD_BYTES;
  if (file.size <= thresholdBytes) {
    return buildPassthroughResult(file, "below_threshold");
  }

  const maxLongEdge = options.maxLongEdge ?? IMAGE_COMPRESSION_MAX_LONG_EDGE;
  const quality = options.quality ?? IMAGE_COMPRESSION_QUALITY;
  const decodeImage = options.decodeImage ?? defaultDecodeImage;
  const createCanvas = options.createCanvas ?? defaultCreateCanvas;
  const encodeCanvas = options.encodeCanvas ?? defaultEncodeCanvas;
  const hasAlpha = options.hasAlpha ?? defaultHasAlpha;

  let decoded: DecodedRasterImage | null = null;
  try {
    decoded = await decodeImage(file);
    const target = computeScaledDimensions(decoded.width, decoded.height, maxLongEdge);
    const canvas = createCanvas(target.width, target.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return buildPassthroughResult(file, "decode_or_encode_failed");
    }

    // Choose safe output MIME matching backend magic-byte/extension validators:
    // - JPEG stays JPEG: composite directly onto a single white-filled canvas (no second canvas allocation)
    // - Opaque PNG converts to JPEG (high savings, extension updated to .jpg) reusing the same canvas
    // - Transparent PNG stays PNG (preserves alpha & .png extension)
    // - WebP stays WebP
    let outputMime: "image/jpeg" | "image/png" | "image/webp" = sourceMime;
    if (sourceMime === "image/jpeg") {
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, target.width, target.height);
      decoded.draw(ctx, target.width, target.height);
    } else {
      ctx.clearRect(0, 0, target.width, target.height);
      decoded.draw(ctx, target.width, target.height);
      if (sourceMime === "image/png" && !hasAlpha(canvas, ctx)) {
        outputMime = "image/jpeg";
        // Re-fill the same canvas white and redraw once so edges never turn black without doubling peak memory.
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, target.width, target.height);
        decoded.draw(ctx, target.width, target.height);
      }
    }

    const blob = await encodeCanvas(canvas, outputMime, quality);
    if (!blob || blob.size === 0 || blob.size >= file.size) {
      if (usesDefaultProfile) {
        markImageBlobProcessed(file);
      }
      return buildPassthroughResult(file, "not_smaller");
    }
    const finalized = finalizeCompressedFile(file, blob, outputMime);
    markImageBlobProcessed(finalized.file);
    return finalized;
  } catch {
    return buildPassthroughResult(file, "decode_or_encode_failed");
  } finally {
    decoded?.close?.();
  }
}

function finalizeCompressedFile(
  originalFile: File,
  blob: Blob,
  outputMime: string
): SmartImageCompressResult {
  const actualMime = blob.type || outputMime;
  const nextName = replaceExtensionForMime(originalFile.name, actualMime);
  const compressedFile = new File([blob], nextName, {
    type: actualMime,
    lastModified: originalFile.lastModified
  });
  const savedBytes = Math.max(0, originalFile.size - compressedFile.size);
  return {
    file: compressedFile,
    originalFile,
    compressed: true,
    originalBytes: originalFile.size,
    finalBytes: compressedFile.size,
    savedBytes,
    outputMimeType: actualMime,
    summaryText: `已智能压缩 ${formatByteSize(originalFile.size)} → ${formatByteSize(compressedFile.size)}`
  };
}

export async function smartCompressFiles(
  files: readonly File[],
  options: SmartImageCompressOptions = {}
): Promise<SmartImageCompressResult[]> {
  const results: SmartImageCompressResult[] = [];
  for (const file of files) {
    results.push(await smartCompressImage(file, options));
  }
  return results;
}

export function formatCompressionFeedback(results: readonly SmartImageCompressResult[]): string {
  const compressed = results.filter((item) => item.compressed);
  if (compressed.length === 0) return "";
  if (compressed.length === 1) {
    return compressed[0].summaryText;
  }
  const originalTotal = compressed.reduce((sum, item) => sum + item.originalBytes, 0);
  const finalTotal = compressed.reduce((sum, item) => sum + item.finalBytes, 0);
  return `已智能压缩 ${compressed.length} 张图片（${formatByteSize(originalTotal)} → ${formatByteSize(finalTotal)}）`;
}

function isFileEntry(value: FormDataEntryValue): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

/** 同步快速判断 FormData 中是否存在尚未处理且超过 500 KB 的可压缩照片（零微任务延迟）。 */
export function hasCompressibleUploadImage(
  formData: FormData,
  thresholdBytes = IMAGE_COMPRESSION_THRESHOLD_BYTES
): boolean {
  for (const [, value] of formData.entries()) {
    if (!isFileEntry(value)) continue;
    if (isBlobKeepOriginal(value)) continue;
    if (thresholdBytes === IMAGE_COMPRESSION_THRESHOLD_BYTES && isBlobProcessed(value)) {
      continue;
    }
    if (value.size > thresholdBytes && isCompressibleImageFile(value)) {
      return true;
    }
  }
  return false;
}

/**
 * 统一拦截即将发往后端的 FormData，对所有未压缩过的大图（> 500 KB）自动执行高保真压缩。
 * 若表单中不含需要压缩的图片，原样返回原 FormData 实例（零拷贝、零开销）。
 */
export async function prepareUploadFormData(
  formData: FormData,
  options: SmartImageCompressOptions = {}
): Promise<FormData> {
  if (options.disabled || options.keepOriginal) {
    return formData;
  }
  const thresholdBytes = options.thresholdBytes ?? IMAGE_COMPRESSION_THRESHOLD_BYTES;
  const usesDefaultProfile =
    options.thresholdBytes === undefined &&
    options.maxLongEdge === undefined &&
    options.quality === undefined &&
    options.decodeImage === undefined &&
    options.createCanvas === undefined &&
    options.encodeCanvas === undefined &&
    options.hasAlpha === undefined;

  const entries = Array.from(formData.entries());
  const hasCandidate = entries.some(([, value]) => {
    if (!isFileEntry(value)) return false;
    if (options.keepOriginal !== false && isBlobKeepOriginal(value)) return false;
    if (usesDefaultProfile && isBlobProcessed(value)) return false;
    return value.size > thresholdBytes && isCompressibleImageFile(value);
  });
  if (!hasCandidate) {
    return formData;
  }

  let changed = false;
  const nextEntries: Array<[string, FormDataEntryValue]> = [];
  for (const [key, value] of entries) {
    if (
      isFileEntry(value) &&
      value.size > thresholdBytes &&
      isCompressibleImageFile(value) &&
      !(options.keepOriginal !== false && isBlobKeepOriginal(value)) &&
      !(usesDefaultProfile && isBlobProcessed(value))
    ) {
      const result = await smartCompressImage(value, options);
      if (result.compressed) {
        changed = true;
        nextEntries.push([key, result.file]);
        continue;
      }
    }
    nextEntries.push([key, value]);
  }

  if (!changed) {
    return formData;
  }

  const rebuilt = new FormData();
  for (const [key, value] of nextEntries) {
    if (isFileEntry(value)) {
      rebuilt.append(key, value, value.name);
    } else {
      rebuilt.append(key, value);
    }
  }
  return rebuilt;
}
