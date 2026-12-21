import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharpModule = require("sharp");
import {
  BACKEND_IMAGE_COMPRESS_MIN_BYTES,
  BACKEND_IMAGE_MAX_INPUT_PIXELS,
  BACKEND_IMAGE_MAX_LONG_EDGE,
  imageOptimizationConcurrencyGate,
  optimizeUploadedImageFallback
} from "./image-upload-optimizer";

const sharp = sharpModule as unknown as typeof import("sharp").default;

function createNoisyRgbRaw(width: number, height: number): Buffer {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x12345678;
  for (let i = 0; i < raw.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raw[i] = (seed >>> 24) & 0xff;
  }
  return raw;
}

describe("optimizeUploadedImageFallback (backend sharp high-fidelity guard)", () => {
  it("never modifies non-image files (PDF/Word/Excel/GIF) regardless of size", async () => {
    const fakePdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2 * 1024 * 1024, 0x20)]);
    const result = await optimizeUploadedImageFallback({
      source: fakePdf,
      originalName: "大型施工合同.pdf",
      canonicalMimeType: "application/pdf",
      sizeBytes: fakePdf.length
    });
    expect(result.optimized).toBe(false);
    expect(result.originalName).toBe("大型施工合同.pdf");
    expect(result.canonicalMimeType).toBe("application/pdf");
    expect(result.sizeBytes).toBe(fakePdf.length);
  });

  it("skips small images at or below 500 KB", async () => {
    const smallJpg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 220, g: 220, b: 220 } }
    })
      .jpeg({ quality: 85 })
      .toBuffer();
    expect(smallJpg.length).toBeLessThanOrEqual(BACKEND_IMAGE_COMPRESS_MIN_BYTES);

    const result = await optimizeUploadedImageFallback({
      source: smallJpg,
      originalName: "小票据.jpg",
      canonicalMimeType: "image/jpeg",
      sizeBytes: smallJpg.length
    });
    expect(result.optimized).toBe(false);
    expect(result.sizeBytes).toBe(smallJpg.length);
  });

  it("resizes >2400px oversized JPEG down to max 2400px and shrinks file size (also works from temp file path)", async () => {
    const raw = createNoisyRgbRaw(3000, 2000);
    const oversizedJpg = await sharp(raw, { raw: { width: 3000, height: 2000, channels: 3 } })
      .jpeg({ quality: 98 })
      .toBuffer();
    expect(oversizedJpg.length).toBeGreaterThan(BACKEND_IMAGE_COMPRESS_MIN_BYTES);

    const tempDir = await mkdtemp(join(tmpdir(), "jg-img-opt-"));
    const tempFile = join(tempDir, "photo.jpg");
    try {
      await writeFile(tempFile, oversizedJpg);
      const result = await optimizeUploadedImageFallback({
        source: tempFile,
        originalName: "现场大照片.jpg",
        canonicalMimeType: "image/jpeg",
        sizeBytes: oversizedJpg.length
      });

      expect(result.optimized).toBe(true);
      expect(result.canonicalMimeType).toBe("image/jpeg");
      expect(result.originalName).toBe("现场大照片.jpg");
      expect(result.buffer).toBeDefined();
      expect(result.sizeBytes).toBeLessThan(oversizedJpg.length);

      const meta = await sharp(result.buffer!).metadata();
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(
        BACKEND_IMAGE_MAX_LONG_EDGE
      );
      expect(meta.width).toBe(2400);
      expect(meta.height).toBe(1600);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("converts opaque >500 KB PNG to JPEG (.jpg) while preserving transparency on alpha PNG (.png)", async () => {
    const width = 1000;
    const height = 800;
    const opaqueRaw = createNoisyRgbRaw(width, height);
    const opaquePng = await sharp(opaqueRaw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    expect(opaquePng.length).toBeGreaterThan(BACKEND_IMAGE_COMPRESS_MIN_BYTES);

    const opaqueResult = await optimizeUploadedImageFallback({
      source: opaquePng,
      originalName: "发票高清截图.png",
      canonicalMimeType: "image/png",
      sizeBytes: opaquePng.length
    });
    expect(opaqueResult.optimized).toBe(true);
    expect(opaqueResult.canonicalMimeType).toBe("image/jpeg");
    expect(opaqueResult.originalName).toBe("发票高清截图.jpg");
    expect(opaqueResult.sizeBytes).toBeLessThan(opaquePng.length);

    // Transparent RGBA PNG > 500 KB must remain image/png and preserve alpha
    const rgbaRaw = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      rgbaRaw[i * 4] = opaqueRaw[i * 3];
      rgbaRaw[i * 4 + 1] = opaqueRaw[i * 3 + 1];
      rgbaRaw[i * 4 + 2] = opaqueRaw[i * 3 + 2];
      rgbaRaw[i * 4 + 3] = i % 2 === 0 ? 128 : 255;
    }
    const alphaPng = await sharp(rgbaRaw, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(alphaPng.length).toBeGreaterThan(BACKEND_IMAGE_COMPRESS_MIN_BYTES);

    const alphaResult = await optimizeUploadedImageFallback({
      source: alphaPng,
      originalName: "电子公章透明底.png",
      canonicalMimeType: "image/png",
      sizeBytes: alphaPng.length
    });
    expect(alphaResult.optimized).toBe(true);
    expect(alphaResult.canonicalMimeType).toBe("image/png");
    expect(alphaResult.originalName).toBe("电子公章透明底.png");
    expect(alphaResult.sizeBytes).toBeLessThan(alphaPng.length);
    const alphaStats = await sharp(alphaResult.buffer!).stats();
    expect(alphaStats.isOpaque).toBe(false);
  });

  it("avoids double-compressing already-frontend-compressed JPEG (<= 2400px and <= 1.5 MiB)", async () => {
    const raw = createNoisyRgbRaw(1200, 900);
    const precompressedJpg = await sharp(raw, { raw: { width: 1200, height: 900, channels: 3 } })
      .jpeg({ quality: 85 })
      .toBuffer();
    expect(precompressedJpg.length).toBeGreaterThan(BACKEND_IMAGE_COMPRESS_MIN_BYTES);
    expect(precompressedJpg.length).toBeLessThanOrEqual(Math.round(1.5 * 1024 * 1024));

    const result = await optimizeUploadedImageFallback({
      source: precompressedJpg,
      originalName: "前端已压缩回单.jpg",
      canonicalMimeType: "image/jpeg",
      sizeBytes: precompressedJpg.length
    });
    expect(result.optimized).toBe(false);
    expect(result.sizeBytes).toBe(precompressedJpg.length);
  });

  it("fails open safely on corrupt or synthetic test image buffers", async () => {
    const fakeJpg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(700 * 1024, 0x01)
    ]);
    const result = await optimizeUploadedImageFallback({
      source: fakeJpg,
      originalName: "损坏图片.jpg",
      canonicalMimeType: "image/jpeg",
      sizeBytes: fakeJpg.length
    });
    expect(result.optimized).toBe(false);
    expect(result.sizeBytes).toBe(fakeJpg.length);
  });

  it("enforces 40MP pixel limit and fails open safely when concurrency gate is saturated", async () => {
    expect(BACKEND_IMAGE_MAX_INPUT_PIXELS).toBe(40_000_000);

    // 1. Pixel bomb PNG (10000x10000 = 100MP > 40MP) MUST fail open without decoding full raster.
    const png1px = await sharp({
      create: { width: 1, height: 1, channels: 3, background: { r: 255, g: 255, b: 255 } }
    })
      .png()
      .toBuffer();
    const paddedBomb = Buffer.concat([png1px, Buffer.alloc(600 * 1024, 0x00)]);
    paddedBomb.writeUInt32BE(10_000, 16);
    paddedBomb.writeUInt32BE(10_000, 20);
    const bombResult = await optimizeUploadedImageFallback({
      source: paddedBomb,
      originalName: "超大像素炸弹.png",
      canonicalMimeType: "image/png",
      sizeBytes: paddedBomb.length
    });
    expect(bombResult.optimized).toBe(false);
    expect(bombResult.sizeBytes).toBe(paddedBomb.length);

    // 2. When concurrency gate is saturated, optimizer MUST fail open instead of rejecting uploads.
    const raw = createNoisyRgbRaw(1000, 800);
    const opaquePng = await sharp(raw, { raw: { width: 1000, height: 800, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    const prevStats = imageOptimizationConcurrencyGate.stats();
    imageOptimizationConcurrencyGate.configure({ maxConcurrency: 1, maxQueueSize: 0 });
    let releaseHold!: () => void;
    const hold = imageOptimizationConcurrencyGate.run(
      () => new Promise<void>((resolve) => { releaseHold = resolve; })
    );
    try {
      const busyResult = await optimizeUploadedImageFallback({
        source: opaquePng,
        originalName: "并发高峰截图.png",
        canonicalMimeType: "image/png",
        sizeBytes: opaquePng.length
      });
      expect(busyResult.optimized).toBe(false);
      expect(busyResult.sizeBytes).toBe(opaquePng.length);
    } finally {
      releaseHold();
      await hold;
      imageOptimizationConcurrencyGate.configure({
        maxConcurrency: prevStats.maxConcurrency,
        maxQueueSize: prevStats.maxQueueSize
      });
    }
  });
});
