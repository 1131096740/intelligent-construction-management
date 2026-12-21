import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharpModule = require("sharp");
import { ConcurrencyGate } from "../common/concurrency-gate";
import { OfficeAttachmentValidationError } from "../contract-document/libreoffice-converter";
import type { SharedChromiumService } from "../pdf/shared-chromium.service";
import {
  buildContractHtmlPrintDocument,
  ContractHtmlPdfService,
  DEFAULT_DRAFT_WATERMARK_TEXT,
  findContractChromiumExecutable
} from "./contract-html-pdf.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;

describe("合同正文 A4 PDF", () => {
  jest.setTimeout(65_000);

  it("在真实 Chromium 中打印中文多页，阻断外部请求，并产生稳定的字节", async () => {
    expect(await findContractChromiumExecutable()).toBeTruthy();
    const browserPdf = new ContractHtmlPdfService();
    let requests = 0;
    const server = createServer((_req, res) => { requests += 1; res.end("unexpected"); });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const html = `<h1>材料采购合同</h1><link rel="stylesheet" href="${target}"><img src="${target}">
        <script>fetch("${target}")</script><div style="background:url(${target})"><h2>一、合同双方</h2></div>
        <table><thead><tr><th>项目名称</th><th>价款</th></tr></thead><tbody>
        ${"<tr><td>工程项目钢材</td><td>人民币壹佰元整</td></tr>".repeat(38)}
        </tbody></table><h2>二、合同签署</h2><p>甲方盖章、乙方盖章</p>`;
      const [first, second] = await Promise.all([browserPdf.render(html), browserPdf.render(html)]);
      expect(first.subarray(0, 5).toString()).toBe("%PDF-");
      expect(second.equals(first)).toBe(true);
      const pdf = await PDFDocument.load(first);
      expect(pdf.getPageCount()).toBeGreaterThan(1);
      for (const page of pdf.getPages()) {
        expect(page.getWidth()).toBeCloseTo(595, 0);
        expect(page.getHeight()).toBeCloseTo(842, 0);
      }
      const resources = pdf.getPage(0).node.Resources();
      expect(resources?.toString()).toContain("/Font");
      const fontMaps = pdf.context.enumerateIndirectObjects()
        .map(([, object]) => object)
        .filter((object): object is PDFRawStream => object instanceof PDFRawStream &&
          object.dict.get(PDFName.of("Filter"))?.toString() === "/FlateDecode" &&
          object.getContentsSize() < 32_000)
        .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString())
        .filter((value) => value.includes("begincmap"))
        .join("\n");
      // 第、页、共 only appear in the printed margin, proving the Chinese footer was embedded.
      for (const codePoint of ["7B2C", "5171"]) expect(fontMaps.toUpperCase()).toContain(`<${codePoint}>`);
      expect(fontMaps).toMatch(/<(?:9875|2eda)>/iu);
      expect(requests).toBe(0);
    } finally {
      await browserPdf.onModuleDestroy();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("自动将上传的资质 PDF 和图片作为 A4 附页拼接在合同正文 PDF 末尾", async () => {
    const browserPdf = new ContractHtmlPdfService();
    try {
      const attachmentPdf = await PDFDocument.create();
      attachmentPdf.addPage([595.28, 841.89]);
      attachmentPdf.addPage([595.28, 841.89]);
      const attachmentPdfBytes = Buffer.from(await attachmentPdf.save());
      const tinyPng = await sharp({
        create: { width: 240, height: 120, channels: 3, background: { r: 30, g: 120, b: 200 } }
      }).png().toBuffer();
      const html = "<h1>材料采购合同</h1><h2>合同附件清单</h2><ol><li>附件1：营业执照.pdf</li><li>附件2：资质照片.png</li></ol>";
      const bodyOnly = await PDFDocument.load(await browserPdf.render(html));
      const merged = await PDFDocument.load(await browserPdf.render(html, [
        { originalName: "营业执照.pdf", mimeType: "application/pdf", buffer: attachmentPdfBytes },
        { originalName: "资质照片.png", mimeType: "image/png", buffer: tinyPng }
      ]));
      expect(merged.getPageCount()).toBe(bodyOnly.getPageCount() + 3);
      const imagePage = merged.getPage(merged.getPageCount() - 1);
      expect(imagePage.getWidth()).toBeCloseTo(842, 0);
      expect(imagePage.getHeight()).toBeCloseTo(595, 0);
    } finally {
      await browserPdf.onModuleDestroy();
    }
  });

  it("阻断高像素图片炸弹、超过 200 页的附件总页数，并通过 ConcurrencyGate 限制并发渲染", async () => {
    const validBodyPdf = await PDFDocument.create();
    validBodyPdf.addPage([595.28, 841.89]);
    const validBodyBytes = Buffer.from(await validBodyPdf.save());

    const mockChromium = {
      pool: {
        withContext: jest.fn(async (callback: (context: unknown) => Promise<Uint8Array>) => {
          const page = {
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn().mockResolvedValue(undefined),
            pdf: jest.fn().mockResolvedValue(validBodyBytes),
            close: jest.fn().mockResolvedValue(undefined)
          };
          return callback({ newPage: jest.fn().mockResolvedValue(page) });
        }),
        close: jest.fn().mockResolvedValue(undefined)
      }
    } as unknown as SharedChromiumService;

    const gate = new ConcurrencyGate({
      name: "test-html-pdf",
      maxConcurrency: 2,
      maxQueueSize: 0,
      busyMessage: "当前合同 PDF 生成请求较多，请稍后重试"
    });
    const service = new ContractHtmlPdfService(mockChromium, gate);

    // 1. High-pixel PNG bomb (10000x10000 = 100MP > 40MP limitInputPixels)
    const png1px = await sharp({
      create: { width: 1, height: 1, channels: 3, background: { r: 255, g: 255, b: 255 } }
    }).png().toBuffer();
    const pngBomb = Buffer.from(png1px);
    pngBomb.writeUInt32BE(10_000, 16);
    pngBomb.writeUInt32BE(10_000, 20);
    await expect(
      service.render("<p>正文</p>", [{ originalName: "像素炸弹.png", mimeType: "image/png", buffer: pngBomb }])
    ).rejects.toThrow(BadRequestException);

    // 2. Total pages > 200 (1 body page + 200 attachment pages = 201 > 200)
    const largeAttachmentPdf = await PDFDocument.create();
    for (let i = 0; i < 200; i += 1) largeAttachmentPdf.addPage([595.28, 841.89]);
    const largeAttachmentBytes = Buffer.from(await largeAttachmentPdf.save());
    await expect(
      service.render("<p>正文</p>", [{ originalName: "超长附件.pdf", mimeType: "application/pdf", buffer: largeAttachmentBytes }])
    ).rejects.toThrow("合同正文与附件总页数超过系统限制");

    // 3. ConcurrencyGate caps concurrent renders at maxConcurrency=2
    const waiters: Array<() => void> = [];
    const secondBlockingChromium = {
      pool: {
        withContext: jest.fn(async () => {
          await new Promise<void>((resolve) => waiters.push(resolve));
          return validBodyBytes;
        }),
        close: jest.fn().mockResolvedValue(undefined)
      }
    } as unknown as SharedChromiumService;
    const concurrentService = new ContractHtmlPdfService(secondBlockingChromium, gate);
    const p1 = concurrentService.render("<p>1</p>");
    const p2 = concurrentService.render("<p>2</p>");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(waiters).toHaveLength(2);
    await expect(concurrentService.render("<p>3</p>")).rejects.toThrow(ServiceUnavailableException);
    waiters.forEach((resolve) => resolve());
    await Promise.all([p1, p2]);
  });

  it("配置开源公文衬线字体栈、修复签章栏长名称自动换行并支持草稿斜纹水印", async () => {
    const cleanDoc = buildContractHtmlPrintDocument('<table class="signature-table"><tr><td><p>超长公司名称</p></td></tr></table>');
    expect(cleanDoc).toContain("Source Han Serif SC");
    expect(cleanDoc).toContain("Noto Serif CJK SC");
    expect(cleanDoc).toContain("LXGW WenKai");
    expect(cleanDoc).toMatch(/\.signature-table p\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/u);
    expect(cleanDoc).not.toContain("contract-pdf-watermark");

    const draftDoc = buildContractHtmlPrintDocument("<p>正文草稿</p>", { draftWatermark: true });
    expect(draftDoc).toContain("contract-pdf-watermark");
    expect(draftDoc).toContain("data:image/svg+xml;charset=utf-8,");
    expect(draftDoc).toContain(encodeURIComponent(DEFAULT_DRAFT_WATERMARK_TEXT));

    const browserPdf = new ContractHtmlPdfService();
    try {
      const html = `<h1>材料采购合同</h1><table class="signature-table"><tbody><tr><td><p>甲方（盖章）：云南某某某建设工程有限责任公司建工智管专项项目经理部</p></td><td><p>乙方（盖章）：超长名称供应链管理集团有限公司昆明高新区分公司</p></td></tr></tbody></table>`;
      const [firstDraft, secondDraft] = await Promise.all([
        browserPdf.render(html, [], { draftWatermark: true }),
        browserPdf.render(html, [], { draftWatermark: true })
      ]);
      expect(firstDraft.subarray(0, 5).toString()).toBe("%PDF-");
      expect(secondDraft.equals(firstDraft)).toBe(true);
    } finally {
      await browserPdf.onModuleDestroy();
    }
  });

  it("将上传的 Excel（.xls/.xlsx）参考附件转换为 PDF 并自动拼接至合同正文末尾", async () => {
    const validBodyPdf = await PDFDocument.create();
    validBodyPdf.addPage([595.28, 841.89]);
    const validBodyBytes = Buffer.from(await validBodyPdf.save());

    const convertedExcelPdf = await PDFDocument.create();
    const excelPage1 = convertedExcelPdf.addPage([841.89, 595.28]);
    // Page 1 has real content stream (tests embedPages + scale-below-header path);
    // Page 2 is intentionally blank without /Contents (tests copyPages + overlay fallback).
    excelPage1.drawRectangle({ x: 20, y: 20, width: 100, height: 40 });
    convertedExcelPdf.addPage([841.89, 595.28]);
    const convertedExcelBytes = Buffer.from(await convertedExcelPdf.save());

    const mockChromium = {
      pool: {
        withContext: jest.fn(async (callback: (context: unknown) => Promise<Uint8Array>) => {
          const page = {
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn().mockResolvedValue(undefined),
            pdf: jest.fn().mockResolvedValue(validBodyBytes),
            close: jest.fn().mockResolvedValue(undefined)
          };
          return callback({ newPage: jest.fn().mockResolvedValue(page) });
        }),
        close: jest.fn().mockResolvedValue(undefined)
      }
    } as unknown as SharedChromiumService;
    const converter = jest.fn(async () => convertedExcelBytes);
    const service = new ContractHtmlPdfService(mockChromium, undefined, converter);

    const xlsxBuffer = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    const mergedBytes = await service.render("<p>合同正文</p>", [
      {
        originalName: "合同单价表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: xlsxBuffer
      }
    ]);
    expect(converter).toHaveBeenCalledWith(xlsxBuffer, "xlsx");
    const mergedPdf = await PDFDocument.load(mergedBytes);
    expect(mergedPdf.getPageCount()).toBe(3);
    // Every merged Excel page carries a Chinese title overlay header (embedded font/XObject resources).
    expect(mergedPdf.getPage(1).node.Resources()?.toString()).toContain("/XObject");
    expect(mergedPdf.getPage(2).node.Resources()?.toString()).toContain("/XObject");

    // Pre-converted preview cache PDF MUST skip invoking LibreOffice converter while preserving header overlay.
    converter.mockClear();
    const cachedMergedBytes = await service.render("<p>合同正文</p>", [
      {
        originalName: "合同单价表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: convertedExcelBytes,
        preConvertedPdf: true
      }
    ]);
    expect(converter).not.toHaveBeenCalled();
    const cachedMergedPdf = await PDFDocument.load(cachedMergedBytes);
    expect(cachedMergedPdf.getPageCount()).toBe(3);
    expect(cachedMergedPdf.getPage(1).node.Resources()?.toString()).toContain("/XObject");

    const failingConverter = jest.fn(async () => {
      throw new OfficeAttachmentValidationError("表格文件损坏");
    });
    const rejectingService = new ContractHtmlPdfService(mockChromium, undefined, failingConverter);
    await expect(
      rejectingService.render("<p>合同正文</p>", [
        {
          originalName: "损坏清单.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
        }
      ])
    ).rejects.toThrow(BadRequestException);
  });
});
