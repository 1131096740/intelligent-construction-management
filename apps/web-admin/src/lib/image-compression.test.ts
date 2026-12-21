import { describe, expect, it, vi } from "vitest";
import {
  IMAGE_COMPRESSION_MAX_LONG_EDGE,
  IMAGE_COMPRESSION_QUALITY,
  IMAGE_COMPRESSION_THRESHOLD_BYTES,
  computeScaledDimensions,
  formatByteSize,
  formatCompressionFeedback,
  hasCompressibleUploadImage,
  isCompressibleImageFile,
  prepareUploadFormData,
  smartCompressFiles,
  smartCompressImage,
  type CanvasLike
} from "./image-compression";
import { smartCompressImage as reexportedCompress } from "./smart-image-compress";

function makeFile(name: string, sizeBytes: number, type: string): File {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0x42;
  return new File([bytes], name, { type, lastModified: 1_700_000_000_000 });
}

function makeFakeCanvas(width: number, height: number): CanvasLike & {
  drawnSizes: Array<[number, number]>;
  filledBackground: boolean;
} {
  const drawnSizes: Array<[number, number]> = [];
  let filledBackground = false;
  const ctx = {
    fillStyle: "",
    clearRect: vi.fn(),
    fillRect: vi.fn(() => {
      filledBackground = true;
    }),
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }))
  } as unknown as CanvasRenderingContext2D;

  return {
    width,
    height,
    drawnSizes,
    get filledBackground() {
      return filledBackground;
    },
    getContext: () => ctx
  };
}

describe("image-compression (smart >500 KB high-fidelity client-side image compression)", () => {
  it("re-exports identical API from smart-image-compress.ts and locks high-fidelity defaults", () => {
    expect(reexportedCompress).toBe(smartCompressImage);
    expect(IMAGE_COMPRESSION_THRESHOLD_BYTES).toBe(500 * 1024);
    expect(IMAGE_COMPRESSION_MAX_LONG_EDGE).toBe(2400);
    expect(IMAGE_COMPRESSION_QUALITY).toBe(0.85);
  });

  it("NEVER compresses PDF, DOCX, XLSX, ZIP, GIF, or SVG files regardless of size", async () => {
    const decodeSpy = vi.fn();
    const cases = [
      makeFile("正式合同.pdf", 8 * 1024 * 1024, "application/pdf"),
      makeFile("补充协议.docx", 5 * 1024 * 1024, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      makeFile("结算清单.xlsx", 4 * 1024 * 1024, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
      makeFile("项目档案.zip", 10 * 1024 * 1024, "application/zip"),
      makeFile("动图.gif", 3 * 1024 * 1024, "image/gif"),
      makeFile("矢量图.svg", 2 * 1024 * 1024, "image/svg+xml")
    ];

    for (const file of cases) {
      expect(isCompressibleImageFile(file)).toBe(false);
      const result = await smartCompressImage(file, { decodeImage: decodeSpy });
      expect(result.compressed).toBe(false);
      expect(result.skipReason).toBe("non_image");
      expect(result.file).toBe(file);
      expect(result.summaryText).toBe("");
    }
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it("skips images at or below the 500 KB threshold byte-for-byte", async () => {
    const decodeSpy = vi.fn();
    const exactBoundary = makeFile("票据.jpg", IMAGE_COMPRESSION_THRESHOLD_BYTES, "image/jpeg");
    const smallPng = makeFile("小截图.png", 420 * 1024, "image/png");

    for (const file of [exactBoundary, smallPng]) {
      const result = await smartCompressImage(file, { decodeImage: decodeSpy });
      expect(result.compressed).toBe(false);
      expect(result.skipReason).toBe("below_threshold");
      expect(result.file).toBe(file);
    }
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it("bypasses compression when keepOriginal ('保留原图') or disabled kill-switch is enabled", async () => {
    const decodeSpy = vi.fn();
    const bigPhoto = makeFile("现场原图.jpg", 6 * 1024 * 1024, "image/jpeg");

    const kept = await smartCompressImage(bigPhoto, {
      keepOriginal: true,
      decodeImage: decodeSpy
    });
    expect(kept.compressed).toBe(false);
    expect(kept.skipReason).toBe("keep_original");
    expect(kept.file).toBe(bigPhoto);

    // Once marked keepOriginal, interceptor helpers MUST skip this file silently.
    const keepForm = new FormData();
    keepForm.append("file", bigPhoto, bigPhoto.name);
    expect(hasCompressibleUploadImage(keepForm)).toBe(false);
    expect(await prepareUploadFormData(keepForm, { decodeImage: decodeSpy })).toBe(keepForm);
    const repeatDefault = await smartCompressImage(bigPhoto, { decodeImage: decodeSpy });
    expect(repeatDefault.compressed).toBe(false);
    expect(repeatDefault.skipReason).toBe("keep_original");

    // Toggling keepOriginal explicitly back to false re-enables compression on the same File instance.
    const reenabled = await smartCompressImage(bigPhoto, {
      keepOriginal: false,
      decodeImage: async () => ({ width: 3200, height: 2400, draw: vi.fn() }),
      createCanvas: (w, h) => makeFakeCanvas(w, h),
      encodeCanvas: async () => new Blob([new Uint8Array(400 * 1024)], { type: "image/jpeg" })
    });
    expect(reenabled.compressed).toBe(true);

    const disabled = await smartCompressImage(bigPhoto, {
      disabled: true,
      decodeImage: decodeSpy
    });
    expect(disabled.compressed).toBe(false);
    expect(disabled.skipReason).toBe("disabled");
    expect(disabled.file).toBe(bigPhoto);
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it("scales >500 KB photos proportionally to max 2400px long edge at quality 0.85 and reports savings", async () => {
    expect(computeScaledDimensions(4000, 3000, 2400)).toEqual({ width: 2400, height: 1800 });
    expect(computeScaledDimensions(1800, 3600, 2400)).toEqual({ width: 1200, height: 2400 });
    expect(computeScaledDimensions(1200, 900, 2400)).toEqual({ width: 1200, height: 900 });

    const bigPhoto = makeFile("手机拍照.jpg", 5_800_000, "image/jpeg");
    const draw = vi.fn();
    const close = vi.fn();
    const createCanvasSpy = vi.fn((w: number, h: number) => makeFakeCanvas(w, h));
    const encodeSpy = vi.fn(async (_canvas: CanvasLike, mimeType: string, quality: number) => {
      expect(mimeType).toBe("image/jpeg");
      expect(quality).toBe(0.85);
      return new Blob([new Uint8Array(640 * 1024)], { type: "image/jpeg" });
    });

    const result = await smartCompressImage(bigPhoto, {
      decodeImage: async () => ({ width: 4032, height: 3024, draw, close }),
      createCanvas: createCanvasSpy,
      encodeCanvas: encodeSpy
    });

    expect(result.compressed).toBe(true);
    expect(result.file).not.toBe(bigPhoto);
    expect(result.file.name).toBe("手机拍照.jpg");
    expect(result.file.type).toBe("image/jpeg");
    expect(result.finalBytes).toBe(640 * 1024);
    expect(result.savedBytes).toBe(5_800_000 - 640 * 1024);
    expect(result.summaryText).toContain("已智能压缩");
    expect(result.summaryText).toContain("→");
    expect(createCanvasSpy).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledWith(expect.anything(), 2400, 1800);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("compresses >500 KB images inside FormData via prepareUploadFormData while leaving PDFs and already-processed files untouched", async () => {
    const pdf = makeFile("合同.pdf", 4_000_000, "application/pdf");
    const pdfForm = new FormData();
    pdfForm.append("file", pdf, pdf.name);
    pdfForm.append("idempotencyKey", "key-1");
    expect(await prepareUploadFormData(pdfForm)).toBe(pdfForm);

    const opaquePng = makeFile("现场回单.png", 900 * 1024, "image/png");
    const photoForm = new FormData();
    photoForm.append("file", opaquePng, opaquePng.name);
    photoForm.append("remark", "付款凭证");
    const prepared = await prepareUploadFormData(photoForm, {
      decodeImage: async () => ({ width: 3200, height: 2400, draw: vi.fn() }),
      createCanvas: (w, h) => makeFakeCanvas(w, h),
      hasAlpha: () => false,
      encodeCanvas: async (_canvas, mimeType) =>
        new Blob([new Uint8Array(260 * 1024)], { type: mimeType })
    });
    expect(prepared).not.toBe(photoForm);
    const uploaded = prepared.get("file") as File;
    expect(uploaded.name).toBe("现场回单.jpg");
    expect(uploaded.type).toBe("image/jpeg");
    expect(uploaded.size).toBe(260 * 1024);
    expect(prepared.get("remark")).toBe("付款凭证");

    // Re-running default prepareUploadFormData on the already-compressed output MUST skip without re-encoding.
    const repeatForm = new FormData();
    repeatForm.append("file", uploaded, uploaded.name);
    expect(await prepareUploadFormData(repeatForm)).toBe(repeatForm);
  });

  it("converts opaque >1.5 MiB PNG to JPEG (.jpg) reusing one canvas while keeping transparent PNG as PNG (.png)", async () => {
    const opaquePng = makeFile("高清截图.png", 3_000_000, "image/png");
    const opaqueCanvasSpy = vi.fn((w: number, h: number) => makeFakeCanvas(w, h));
    const opaqueResult = await smartCompressImage(opaquePng, {
      decodeImage: async () => ({ width: 2400, height: 1600, draw: vi.fn() }),
      createCanvas: opaqueCanvasSpy,
      hasAlpha: () => false,
      encodeCanvas: async (_canvas, mimeType) =>
        new Blob([new Uint8Array(280 * 1024)], { type: mimeType })
    });
    expect(opaqueResult.compressed).toBe(true);
    expect(opaqueResult.file.type).toBe("image/jpeg");
    expect(opaqueResult.file.name).toBe("高清截图.jpg");
    expect(opaqueCanvasSpy).toHaveBeenCalledTimes(1);

    const alphaPng = makeFile("公章透明图.png", 3_000_000, "image/png");
    const alphaResult = await smartCompressImage(alphaPng, {
      decodeImage: async () => ({ width: 2400, height: 2400, draw: vi.fn() }),
      createCanvas: (w, h) => makeFakeCanvas(w, h),
      hasAlpha: () => true,
      encodeCanvas: async (_canvas, mimeType) => {
        expect(mimeType).toBe("image/png");
        return new Blob([new Uint8Array(600 * 1024)], { type: "image/png" });
      }
    });
    expect(alphaResult.compressed).toBe(true);
    expect(alphaResult.file.type).toBe("image/png");
    expect(alphaResult.file.name).toBe("公章透明图.png");
  });

  it("falls back safely to the original file when compressed output is larger or decoding fails", async () => {
    const bigPhoto = makeFile("已极致压缩.jpg", 2_000_000, "image/jpeg");

    const notSmaller = await smartCompressImage(bigPhoto, {
      decodeImage: async () => ({ width: 2000, height: 1500, draw: vi.fn() }),
      createCanvas: (w, h) => makeFakeCanvas(w, h),
      encodeCanvas: async () => new Blob([new Uint8Array(2_100_000)], { type: "image/jpeg" })
    });
    expect(notSmaller.compressed).toBe(false);
    expect(notSmaller.skipReason).toBe("not_smaller");
    expect(notSmaller.file).toBe(bigPhoto);

    const corrupt = await smartCompressImage(bigPhoto, {
      decodeImage: async () => {
        throw new Error("corrupt JPEG stream");
      }
    });
    expect(corrupt.compressed).toBe(false);
    expect(corrupt.skipReason).toBe("decode_or_encode_failed");
    expect(corrupt.file).toBe(bigPhoto);
  });

  it("processes mixed batches and formats concise feedback summary", async () => {
    const pdf = makeFile("合同.pdf", 4_000_000, "application/pdf");
    const img1 = makeFile("照片1.jpg", 4_000_000, "image/jpeg");
    const img2 = makeFile("照片2.jpg", 5_000_000, "image/jpeg");

    const results = await smartCompressFiles([pdf, img1, img2], {
      decodeImage: async () => ({ width: 3000, height: 2000, draw: vi.fn() }),
      createCanvas: (w, h) => makeFakeCanvas(w, h),
      encodeCanvas: async () => new Blob([new Uint8Array(400 * 1024)], { type: "image/jpeg" })
    });

    expect(results[0].compressed).toBe(false);
    expect(results[0].file).toBe(pdf);
    expect(results[1].compressed).toBe(true);
    expect(results[2].compressed).toBe(true);
    expect(formatCompressionFeedback(results)).toMatch(/^已智能压缩 2 张图片（.+ → .+）$/u);
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(150 * 1024)).toBe("150 KB");
  });
});
