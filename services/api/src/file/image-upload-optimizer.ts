import { extname } from "node:path";
import sharpModule = require("sharp");
import {
  ConcurrencyGate,
  parsePositiveIntEnv
} from "../common/concurrency-gate";

const sharp = sharpModule as unknown as typeof import("sharp").default;

/** 与前端高保真档对齐的后端图片兜底压缩参数。 */
export const BACKEND_IMAGE_COMPRESS_MIN_BYTES = 500 * 1024; // 500 KiB = 512,000 B
export const BACKEND_IMAGE_MAX_LONG_EDGE = 2400;
export const BACKEND_IMAGE_QUALITY = 85;
/**
 * 避免对前端刚按 2400px / 0.85 压缩完成的 JPEG/WebP 做二次有损重编码：
 * - 任意 > 2400px 超尺寸照片、任意 > 500 KB PNG、或仍 > 1.5 MiB 的 JPEG/WebP 必触发后端兜底压缩；
 * - 已符合长边 <= 2400px 且体积 <= 1.5 MiB 的 JPEG/WebP 直接放行，兼顾画质与省空间。
 */
export const BACKEND_LOSSY_RECOMPRESS_MIN_BYTES = Math.round(1.5 * 1024 * 1024);
/** 与合同 PDF 图片上限对齐（40MP），避免 3.6GiB 单机并发解压超大图吃满堆内存。 */
export const BACKEND_IMAGE_MAX_INPUT_PIXELS = 40_000_000;

export const imageOptimizationConcurrencyGate = new ConcurrencyGate({
  name: "image-upload-optimizer",
  maxConcurrency: parsePositiveIntEnv(process.env.IMAGE_UPLOAD_OPTIMIZER_MAX_CONCURRENCY, 2, {
    min: 1,
    max: 4
  }),
  maxQueueSize: parsePositiveIntEnv(process.env.IMAGE_UPLOAD_OPTIMIZER_MAX_QUEUE, 8, {
    min: 0,
    max: 32
  }),
  queueTimeoutMs: parsePositiveIntEnv(process.env.IMAGE_UPLOAD_OPTIMIZER_QUEUE_TIMEOUT_MS, 5_000, {
    min: 100,
    max: 60_000
  }),
  busyMessage: "图片优化并发繁忙，安全回退原图"
});

const OPTIMIZABLE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface OptimizeUploadedImageInput {
  source: Buffer | string;
  originalName: string;
  canonicalMimeType: string;
  sizeBytes: number;
}

export interface OptimizeUploadedImageResult {
  buffer?: Buffer;
  originalName: string;
  canonicalMimeType: string;
  sizeBytes: number;
  optimized: boolean;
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
  const currentExt = extname(originalName).toLowerCase();
  if (
    (targetExt === ".jpg" && (currentExt === ".jpg" || currentExt === ".jpeg")) ||
    currentExt === targetExt
  ) {
    return originalName;
  }
  if (!currentExt) return `${originalName}${targetExt}`;
  return `${originalName.slice(0, -currentExt.length)}${targetExt}`;
}

function passthrough(input: OptimizeUploadedImageInput): OptimizeUploadedImageResult {
  return {
    originalName: input.originalName,
    canonicalMimeType: input.canonicalMimeType,
    sizeBytes: input.sizeBytes,
    optimized: false
  };
}

function resolveOrientedLongEdge(width: number, height: number, orientation?: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 0;
  }
  // EXIF orientations 5..8 swap width & height; max(w, h) is invariant, kept explicit for clarity.
  const swapped = orientation !== undefined && orientation >= 5 && orientation <= 8;
  return swapped ? Math.max(height, width) : Math.max(width, height);
}

/**
 * 后端统一照片兜底压缩（基于 sharp）：
 * - 绝不触碰 PDF / Word / Excel / GIF / CSV / TXT 等非目标图片格式；
 * - 体积 <= 500 KB 的小图与透明手写签名直接跳过（零额外开销）；
 * - 超过 2400px 的大图、> 500 KB 的 PNG 或仍 > 1.5 MiB 的 JPEG/WebP 自动按 EXIF 旋转校正、
 *   等比限长边 2400px、剥离 EXIF/GPS 隐私元数据并按高保真质量 85 压缩；
 * - 不透明 PNG 自动转 JPEG（扩展名同步改为 .jpg），含透明通道的 PNG 保留透明与 .png；
 * - 仅在压缩结果严格小于原体积时替换，任何异常（如损坏图片或像素炸弹）安全回退原字节。
 */
export async function optimizeUploadedImageFallback(
  input: OptimizeUploadedImageInput
): Promise<OptimizeUploadedImageResult> {
  if (!OPTIMIZABLE_MIMES.has(input.canonicalMimeType)) {
    return passthrough(input);
  }
  if (input.sizeBytes <= BACKEND_IMAGE_COMPRESS_MIN_BYTES) {
    return passthrough(input);
  }

  try {
    return await imageOptimizationConcurrencyGate.run(async () => {
      const sharpOptions = {
        limitInputPixels: BACKEND_IMAGE_MAX_INPUT_PIXELS,
        sequentialRead: true
      };
      const metadata = await sharp(input.source, sharpOptions).metadata();

      const width = metadata.width ?? 0;
      const height = metadata.height ?? 0;
      if (width <= 0 || height <= 0 || width * height > BACKEND_IMAGE_MAX_INPUT_PIXELS) {
        return passthrough(input);
      }
      const longEdge = resolveOrientedLongEdge(width, height, metadata.orientation);
      const needsResize = longEdge > BACKEND_IMAGE_MAX_LONG_EDGE;
      const isLargePng = input.canonicalMimeType === "image/png";
      const isOversizedLossy =
        (input.canonicalMimeType === "image/jpeg" || input.canonicalMimeType === "image/webp") &&
        input.sizeBytes > BACKEND_LOSSY_RECOMPRESS_MIN_BYTES;

      if (!needsResize && !isLargePng && !isOversizedLossy) {
        return passthrough(input);
      }

      let outputMime = input.canonicalMimeType;
      if (input.canonicalMimeType === "image/png") {
        if (!metadata.hasAlpha) {
          outputMime = "image/jpeg";
        } else {
          const stats = await sharp(input.source, sharpOptions).stats();
          if (stats.isOpaque) {
            outputMime = "image/jpeg";
          }
        }
      }

      let pipeline = sharp(input.source, sharpOptions).rotate();

      if (needsResize) {
        pipeline = pipeline.resize({
          width: BACKEND_IMAGE_MAX_LONG_EDGE,
          height: BACKEND_IMAGE_MAX_LONG_EDGE,
          fit: "inside",
          withoutEnlargement: true
        });
      }

      if (outputMime === "image/jpeg") {
        pipeline = pipeline
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: BACKEND_IMAGE_QUALITY, mozjpeg: false });
      } else if (outputMime === "image/png") {
        pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
      } else if (outputMime === "image/webp") {
        pipeline = pipeline.webp({ quality: BACKEND_IMAGE_QUALITY });
      }

      const outputBuffer = await pipeline.toBuffer();
      if (!outputBuffer.length || outputBuffer.length >= input.sizeBytes) {
        return passthrough(input);
      }

      return {
        buffer: outputBuffer,
        originalName: replaceExtensionForMime(input.originalName, outputMime),
        canonicalMimeType: outputMime,
        sizeBytes: outputBuffer.length,
        optimized: true
      };
    });
  } catch {
    return passthrough(input);
  }
}
