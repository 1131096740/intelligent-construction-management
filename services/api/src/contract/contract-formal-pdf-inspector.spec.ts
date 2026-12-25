import { createHash } from "node:crypto";
import { PDFDocument, PDFHexString, PDFName, degrees } from "pdf-lib";
import {
  inspectSignedPdf,
  mergeCounterpartyImagesToPdf
} from "./contract-formal-pdf-inspector";

// 1x1 合法 PNG（含完整关键块）。
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);
// GIF 魔数，用于验证非 PNG/JPEG 被拒绝。
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00", "binary");

async function createEncryptedPdf() {
  const document = await PDFDocument.create();
  document.addPage([595, 842]);
  const encryptDict = document.context.obj({
    Filter: PDFName.of("Standard"),
    V: 2,
    R: 3,
    Length: 128,
    P: -4,
    O: PDFHexString.of("00".repeat(32)),
    U: PDFHexString.of("00".repeat(32))
  });
  document.context.trailerInfo.Encrypt = document.context.register(encryptDict);
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

describe("inspectSignedPdf", () => {
  it("hashes and inspects the original bytes without rewriting them", async () => {
    const document = await PDFDocument.create();
    document.addPage([842, 595]);
    const source = Buffer.from(await document.save({ useObjectStreams: false }));
    const original = Buffer.from(source);

    const result = await inspectSignedPdf(source);

    expect(result.sha256).toBe(createHash("sha256").update(source).digest("hex"));
    expect(result.pageCount).toBe(1);
    expect(result.pages).toEqual([
      expect.objectContaining({ width: 842, height: 595, rotationDegrees: 0 })
    ]);
    expect(source).toEqual(original);
  });

  it("reports every page orientation and rotation", async () => {
    const document = await PDFDocument.create();
    document.addPage([595, 842]);
    const rotated = document.addPage([595, 842]);
    rotated.setRotation(degrees(90));
    const source = Buffer.from(await document.save({ addDefaultPage: false }));

    const result = await inspectSignedPdf(source);

    expect(result.pages).toEqual([
      { width: 595, height: 842, rotationDegrees: 0, orientation: "portrait" },
      { width: 595, height: 842, rotationDegrees: 90, orientation: "landscape" }
    ]);
  });

  it.each([
    ["empty", Buffer.alloc(0)],
    ["damaged", Buffer.from("%PDF-1.7\nnot a real pdf")]
  ])("rejects a %s PDF", async (_name, source) => {
    await expect(inspectSignedPdf(source)).rejects.toThrow("无法读取合同 PDF 原件");
  });

  it("rejects a zero-page PDF", async () => {
    const document = await PDFDocument.create();
    const source = Buffer.from(await document.save({ addDefaultPage: false }));

    await expect(inspectSignedPdf(source)).rejects.toThrow("合同 PDF 原件没有可用页面");
  });

  it("rejects an encrypted PDF", async () => {
    await expect(inspectSignedPdf(await createEncryptedPdf())).rejects.toThrow(
      "无法读取合同 PDF 原件"
    );
  });
});

describe("mergeCounterpartyImagesToPdf", () => {
  it("把多张 PNG 等比居中拼成 A4 PDF，每张一页", async () => {
    const merged = await mergeCounterpartyImagesToPdf([
      { buffer: PNG_1PX, name: "签章1.png" },
      { buffer: PNG_1PX, name: "签章2.png" }
    ]);
    expect(merged.pageCount).toBe(2);
    const document = await PDFDocument.load(merged.buffer);
    expect(document.getPageCount()).toBe(2);
    for (const page of document.getPages()) {
      const { width, height } = page.getSize();
      expect(Math.round(width)).toBe(595);
      expect(Math.round(height)).toBe(842);
    }
  });

  it("拒绝空图片列表", async () => {
    await expect(mergeCounterpartyImagesToPdf([])).rejects.toThrow("乙方签章图片不能为空");
  });

  it("拒绝非 PNG/JPEG 的图片字节", async () => {
    await expect(
      mergeCounterpartyImagesToPdf([{ buffer: GIF_BYTES, name: "动画.gif" }])
    ).rejects.toThrow("仅支持 PNG 或 JPEG");
  });

  it("拒绝微小高像素 PNG/JPEG 像素炸弹及总像素超限，避免 OOM", async () => {
    // 1. 67-byte PNG claiming 20000x20000 (400MP > 40MP single-image cap)
    const pngBomb = Buffer.from(PNG_1PX);
    pngBomb.writeUInt32BE(20_000, 16);
    pngBomb.writeUInt32BE(20_000, 20);
    await expect(
      mergeCounterpartyImagesToPdf([{ buffer: pngBomb, name: "高像素炸弹.png" }])
    ).rejects.toThrow("像素尺寸超过系统限制");

    // 2. 23-byte JPEG SOF0 claiming 20000x20000
    const jpegBomb = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
      0x4e, 0x20, 0x4e, 0x20,
      0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
      0xff, 0xd9
    ]);
    await expect(
      mergeCounterpartyImagesToPdf([{ buffer: jpegBomb, name: "高像素炸弹.jpg" }])
    ).rejects.toThrow("像素尺寸超过系统限制");

    // 3. Total pixel budget across multiple images (6 * 38.5MP = 231MP > 200MP)
    const largeButSingleAllowedPng = Buffer.from(PNG_1PX);
    largeButSingleAllowedPng.writeUInt32BE(7_000, 16);
    largeButSingleAllowedPng.writeUInt32BE(5_500, 20);
    await expect(
      mergeCounterpartyImagesToPdf(
        Array.from({ length: 6 }, (_, index) => ({
          buffer: largeButSingleAllowedPng,
          name: `扫描件-${index + 1}.png`
        }))
      )
    ).rejects.toThrow("总像素超过系统限制");
  });
});
