import { createHash } from "node:crypto";
import { PDFDocument, PDFPage, PageSizes } from "pdf-lib";
import sharpModule = require("sharp");

const sharp = sharpModule as unknown as typeof import("sharp").default;

export const MAX_COUNTERPARTY_IMAGE_COUNT = 50;
export const MAX_COUNTERPARTY_IMAGE_DIMENSION = 16_000;
export const MAX_COUNTERPARTY_IMAGE_PIXELS = 40_000_000;
export const MAX_COUNTERPARTY_TOTAL_IMAGE_PIXELS = 200_000_000;
export const MAX_COUNTERPARTY_TOTAL_INPUT_BYTES = 100 * 1024 * 1024;
export const MAX_COUNTERPARTY_TOTAL_OUTPUT_BYTES = 100 * 1024 * 1024;
const COUNTERPARTY_IMAGE_MAX_EDGE = 2400;

export type SignedPdfPageInspection = {
  width: number;
  height: number;
  rotationDegrees: number;
  orientation: "portrait" | "landscape";
};

export type SignedPdfInspection = {
  sha256: string;
  pageCount: number;
  pages: SignedPdfPageInspection[];
};

export type CounterpartyImageInput = {
  buffer: Uint8Array;
  name: string;
};

export type MergedCounterpartyPdf = {
  buffer: Uint8Array;
  pageCount: number;
};

function readPngDimensions(buffer: Uint8Array): { width: number; height: number } {
  if (
    buffer.length < 24 ||
    buffer[12] !== 0x49 || buffer[13] !== 0x48 || buffer[14] !== 0x44 || buffer[15] !== 0x52
  ) {
    throw new Error("乙方签章 PNG 图片格式不正确");
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false)
  };
}

function readJpegDimensions(buffer: Uint8Array): { width: number; height: number } {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error("乙方签章 JPEG 图片格式不正确");
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      throw new Error("乙方签章 JPEG 图片格式不正确");
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) break;
    const marker = buffer[offset]!;
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9) continue;
    if (offset + 2 > buffer.length) {
      throw new Error("乙方签章 JPEG 图片格式不正确");
    }
    const length = view.getUint16(offset, false);
    if (length < 2 || offset + length > buffer.length) {
      throw new Error("乙方签章 JPEG 图片格式不正确");
    }
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (offset + 7 > buffer.length) {
        throw new Error("乙方签章 JPEG 图片格式不正确");
      }
      return {
        height: view.getUint16(offset + 3, false),
        width: view.getUint16(offset + 5, false)
      };
    }
    offset += length;
  }
  throw new Error("乙方签章 JPEG 图片格式不正确");
}

function assertBoundedImageDimensions(
  width: number,
  height: number,
  name: string,
  totalPixels: number
): number {
  const label = name ? ` ${name}` : "";
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
    height > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
    width > MAX_COUNTERPARTY_IMAGE_PIXELS / height
  ) {
    throw new Error(`乙方签章图片${label}像素尺寸超过系统限制，请压缩或调整分辨率后重新上传`);
  }
  const pixels = width * height;
  const nextTotalPixels = totalPixels + pixels;
  if (nextTotalPixels > MAX_COUNTERPARTY_TOTAL_IMAGE_PIXELS) {
    throw new Error("乙方签章图片总像素超过系统限制，请分批或压缩后重新上传");
  }
  return nextTotalPixels;
}

// 将多张乙方签章图片等比缩放居中拼接到 A4 PDF，作为灵活格式文件的规范化预览。
export async function mergeCounterpartyImagesToPdf(
  images: CounterpartyImageInput[]
): Promise<MergedCounterpartyPdf> {
  if (images.length === 0) {
    throw new Error("乙方签章图片不能为空");
  }
  if (images.length > MAX_COUNTERPARTY_IMAGE_COUNT) {
    throw new Error(`乙方签章图片数量超过系统限制，最多支持 ${MAX_COUNTERPARTY_IMAGE_COUNT} 张`);
  }
  let totalInputBytes = 0;
  let totalPixels = 0;
  const validatedImages: Array<{ image: CounterpartyImageInput; kind: "png" | "jpeg" }> = [];
  for (const image of images) {
    totalInputBytes += image.buffer.byteLength;
    if (totalInputBytes > MAX_COUNTERPARTY_TOTAL_INPUT_BYTES) {
      throw new Error("乙方签章图片总大小超过系统限制，请压缩后重新上传");
    }
    const kind = detectRasterKind(image.buffer);
    if (!kind) {
      throw new Error(`乙方签章图片${image.name ? ` ${image.name}` : ""}格式不受支持，仅支持 PNG 或 JPEG`);
    }
    const headerDimensions = kind === "png"
      ? readPngDimensions(image.buffer)
      : readJpegDimensions(image.buffer);
    totalPixels = assertBoundedImageDimensions(
      headerDimensions.width,
      headerDimensions.height,
      image.name,
      totalPixels
    );
    validatedImages.push({ image, kind });
  }

  const document = await PDFDocument.create();
  const [pageWidth, pageHeight] = PageSizes.A4;
  const margin = 36;
  const maxContentWidth = pageWidth - margin * 2;
  const maxContentHeight = pageHeight - margin * 2;

  for (const { image, kind } of validatedImages) {
    const bytes = Uint8Array.from(image.buffer);
    let normalizedBytes: Buffer;
    try {
      const pipeline = sharp(bytes, {
        limitInputPixels: MAX_COUNTERPARTY_IMAGE_PIXELS,
        pages: 1
      })
        .rotate()
        .resize(COUNTERPARTY_IMAGE_MAX_EDGE, COUNTERPARTY_IMAGE_MAX_EDGE, {
          fit: "inside",
          withoutEnlargement: true
        });
      const output = await (kind === "png"
        ? pipeline.png()
        : pipeline.jpeg({ quality: 88 })
      ).toBuffer({ resolveWithObject: true });
      if (
        output.info.width <= 0 ||
        output.info.height <= 0 ||
        output.info.width > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
        output.info.height > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
        output.info.width > MAX_COUNTERPARTY_IMAGE_PIXELS / output.info.height
      ) {
        throw new Error(`乙方签章图片${image.name ? ` ${image.name}` : ""}像素尺寸超过系统限制，请压缩或调整分辨率后重新上传`);
      }
      normalizedBytes = output.data;
    } catch (error) {
      if (error instanceof Error && error.message.includes("系统限制")) {
        throw error;
      }
      if (error instanceof Error && /pixel limit|exceeds/i.test(error.message)) {
        throw new Error(`乙方签章图片${image.name ? ` ${image.name}` : ""}像素尺寸超过系统限制，请压缩或调整分辨率后重新上传`);
      }
      throw new Error(`乙方签章图片${image.name ? ` ${image.name}` : ""}无法读取，请上传完好的 PNG 或 JPEG 图片`);
    }

    const embedded = kind === "png"
      ? await document.embedPng(Uint8Array.from(normalizedBytes))
      : await document.embedJpg(Uint8Array.from(normalizedBytes));
    const scale = Math.min(maxContentWidth / embedded.width, maxContentHeight / embedded.height);
    const width = embedded.width * scale;
    const height = embedded.height * scale;
    const page = document.addPage(PageSizes.A4);
    page.drawImage(embedded, {
      x: (pageWidth - width) / 2,
      y: (pageHeight - height) / 2,
      width,
      height
    });
  }
  const outputBuffer = new Uint8Array(await document.save());
  if (outputBuffer.byteLength > MAX_COUNTERPARTY_TOTAL_OUTPUT_BYTES) {
    throw new Error("乙方签章合并 PDF 大小超过系统限制，请压缩图片后重新上传");
  }
  return { buffer: outputBuffer, pageCount: images.length };
}

function detectRasterKind(buffer: Uint8Array): "png" | "jpeg" | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return "png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
  return null;
}

export async function inspectSignedPdf(source: Uint8Array): Promise<SignedPdfInspection> {
  const sha256 = createHash("sha256").update(source).digest("hex");
  let document: PDFDocument;
  let pages: PDFPage[];

  try {
    document = await PDFDocument.load(source, {
      ignoreEncryption: false,
      updateMetadata: false
    });
    pages = document.getPages();
  } catch {
    throw new Error("无法读取合同 PDF 原件，请确认文件未损坏、未加密后重新上传");
  }

  if (pages.length === 0) {
    throw new Error("合同 PDF 原件没有可用页面，请上传包含完整合同内容的 PDF");
  }

  return {
    sha256,
    pageCount: pages.length,
    pages: pages.map((page) => {
      const { width, height } = page.getSize();
      const rotationDegrees = page.getRotation().angle;
      const quarterTurn = Math.abs(rotationDegrees) % 180 === 90;
      const displayedWidth = quarterTurn ? height : width;
      const displayedHeight = quarterTurn ? width : height;

      return {
        width,
        height,
        rotationDegrees,
        orientation: displayedWidth >= displayedHeight ? "landscape" : "portrait"
      };
    })
  };
}

export type SignedAppendixSourceFile = {
  buffer: Uint8Array;
  mimeType: string;
  name: string;
};

/**
 * 将 1~20 份有序的 PDF 与/或图片（JPEG/PNG/WEBP）封装合并为一份标准多页 PDF，
 * 供已签补充协议或变更并入原合同写入 `ContractFormalFile` 使用。
 */
export async function buildSignedAppendixPdfFromFiles(
  files: readonly SignedAppendixSourceFile[]
): Promise<{ buffer: Buffer; pageCount: number; sha256: string }> {
  if (!files.length) {
    throw new Error("签署原件不能为空");
  }
  const mergedDoc = await PDFDocument.create();
  const [pageWidth, pageHeight] = PageSizes.A4;
  const margin = 36;
  const maxContentWidth = pageWidth - margin * 2;
  const maxContentHeight = pageHeight - margin * 2;
  let totalInputBytes = 0;

  for (const item of files) {
    totalInputBytes += item.buffer.byteLength;
    if (totalInputBytes > MAX_COUNTERPARTY_TOTAL_INPUT_BYTES) {
      throw new Error("签署原件总大小超过系统限制，请压缩后重新上传");
    }
    if (item.mimeType === "application/pdf") {
      const sourcePdf = await PDFDocument.load(item.buffer, {
        ignoreEncryption: false,
        updateMetadata: false
      });
      const indices = sourcePdf.getPageIndices();
      if (!indices.length) {
        throw new Error("签署原件 PDF 没有可用页面，请重新上传");
      }
      const copiedPages = await mergedDoc.copyPages(sourcePdf, indices);
      for (const copied of copiedPages) {
        mergedDoc.addPage(copied);
      }
      continue;
    }
    if (
      item.mimeType !== "image/jpeg" &&
      item.mimeType !== "image/png" &&
      item.mimeType !== "image/webp"
    ) {
      throw new Error("签署原件仅支持 PDF、JPG、PNG 或 WEBP 格式");
    }
    const bytes = Uint8Array.from(item.buffer);
    const pipeline = sharp(bytes, {
      limitInputPixels: MAX_COUNTERPARTY_IMAGE_PIXELS,
      pages: 1
    })
      .rotate()
      .resize(COUNTERPARTY_IMAGE_MAX_EDGE, COUNTERPARTY_IMAGE_MAX_EDGE, {
        fit: "inside",
        withoutEnlargement: true
      });
    const usePng = item.mimeType === "image/png";
    const output = await (usePng
      ? pipeline.png()
      : pipeline.jpeg({ quality: 88 })
    ).toBuffer({ resolveWithObject: true });
    if (
      output.info.width <= 0 ||
      output.info.height <= 0 ||
      output.info.width > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
      output.info.height > MAX_COUNTERPARTY_IMAGE_DIMENSION ||
      output.info.width > MAX_COUNTERPARTY_IMAGE_PIXELS / output.info.height
    ) {
      throw new Error("签署原件图片像素尺寸超过系统限制，请压缩后重新上传");
    }
    const embedded = usePng
      ? await mergedDoc.embedPng(Uint8Array.from(output.data))
      : await mergedDoc.embedJpg(Uint8Array.from(output.data));
    const scale = Math.min(maxContentWidth / embedded.width, maxContentHeight / embedded.height);
    const width = embedded.width * scale;
    const height = embedded.height * scale;
    const page = mergedDoc.addPage(PageSizes.A4);
    page.drawImage(embedded, {
      x: (pageWidth - width) / 2,
      y: (pageHeight - height) / 2,
      width,
      height
    });
  }

  const outputBytes = Buffer.from(await mergedDoc.save());
  if (outputBytes.byteLength > MAX_COUNTERPARTY_TOTAL_OUTPUT_BYTES) {
    throw new Error("合并后的签署原件 PDF 超过系统大小限制，请压缩图片后重新上传");
  }
  const pageCount = mergedDoc.getPageCount();
  if (pageCount <= 0) {
    throw new Error("合并后的签署原件 PDF 没有可用页面");
  }
  return {
    buffer: outputBytes,
    pageCount,
    sha256: createHash("sha256").update(outputBytes).digest("hex")
  };
}
