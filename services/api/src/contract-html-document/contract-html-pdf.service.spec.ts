import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodePDFRawStream, degrees, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharpModule = require("sharp");
import { ConcurrencyGate } from "../common/concurrency-gate";
import { OfficeAttachmentValidationError } from "../contract-document/libreoffice-converter";
import * as pdfCjkCmap from "../pdf/pdf-cjk-cmap";
import * as pdfCjkVectorOverlay from "../pdf/pdf-cjk-vector-overlay";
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
      // 第、页、共 only appear in the printed margin, proving the Chinese footer was embedded
      // and Kangxi radical ⻚ (U+2EDA) was normalized to standard 页 (U+9875).
      for (const codePoint of ["7B2C", "5171", "9875"]) expect(fontMaps.toUpperCase()).toContain(`<${codePoint}>`);
      expect(fontMaps.toUpperCase()).not.toContain("<2EDA>");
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
    for (const selector of ["body", "h1", "h2", "h3"]) {
      const match = cleanDoc.match(new RegExp(`\\b${selector}\\s*\\{[^}]*font-family:\\s*([^;]+);`, "u"));
      expect(match).not.toBeNull();
      expect(match![1].indexOf("Noto Sans CJK SC")).toBeGreaterThan(-1);
      expect(match![1].indexOf("Noto Sans CJK SC")).toBeLessThan(match![1].indexOf("Noto Sans SC"));
      if (selector !== "h2") {
        expect(match![1].indexOf("Noto Serif CJK SC")).toBeGreaterThan(-1);
        expect(match![1].indexOf("Noto Serif CJK SC")).toBeLessThan(match![1].indexOf("Noto Sans CJK SC"));
      }
    }
    expect(cleanDoc).toMatch(/body\s*\{[^}]*overflow-wrap:\s*break-word;/u);
    expect(cleanDoc).toMatch(/\bp\s*\{[^}]*orphans:\s*3;\s*widows:\s*3;/u);
    expect(cleanDoc).toContain(".bill-table td.num-col, .bill-table p.num-col { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }");
    expect(cleanDoc).toContain(".info-table td, .info-table td p { font-variant-numeric: tabular-nums lining-nums; }");
    expect(cleanDoc).toContain("@bottom-center");
    expect(cleanDoc).toMatch(/\.signature-table p\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/u);
    expect(cleanDoc).not.toContain("contract-pdf-watermark");

    const suppressedFooterDoc = buildContractHtmlPrintDocument("<p>含附件正文</p>", { suppressPageFooter: true });
    expect(suppressedFooterDoc).not.toContain("@bottom-center");
    expect(suppressedFooterDoc).not.toContain("counter(page)");
    expect(suppressedFooterDoc).not.toContain("counter(pages)");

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

  it("嵌入带 /Rotate 90、180、270 的预转换 Excel PDF 附件时自动交换展示宽高并正向绘制", async () => {
    const validBodyPdf = await PDFDocument.create();
    validBodyPdf.addPage([595.28, 841.89]);
    const validBodyBytes = Buffer.from(await validBodyPdf.save());

    const rotatedExcelPdf = await PDFDocument.create();
    const rot90 = rotatedExcelPdf.addPage([595.28, 841.89]);
    rot90.setRotation(degrees(90));
    rot90.drawRectangle({ x: 20, y: 20, width: 100, height: 40 });

    const rot180 = rotatedExcelPdf.addPage([841.89, 595.28]);
    rot180.setRotation(degrees(180));
    rot180.drawRectangle({ x: 20, y: 20, width: 100, height: 40 });

    const rot270 = rotatedExcelPdf.addPage([595.28, 841.89]);
    rot270.setRotation(degrees(270));
    rot270.drawRectangle({ x: 20, y: 20, width: 100, height: 40 });

    const blankRot90 = rotatedExcelPdf.addPage([595.28, 841.89]);
    blankRot90.setRotation(degrees(90));

    const rotatedExcelBytes = Buffer.from(await rotatedExcelPdf.save({ useObjectStreams: false }));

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

    const service = new ContractHtmlPdfService(mockChromium);
    const mergedBytes = await service.render("<p>合同正文</p>", [
      {
        originalName: "横版旋转单价表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: rotatedExcelBytes,
        preConvertedPdf: true
      }
    ]);

    const mergedPdf = await PDFDocument.load(mergedBytes);
    expect(mergedPdf.getPageCount()).toBe(5);

    const multiply = (
      m1: [number, number, number, number, number, number],
      m2: [number, number, number, number, number, number]
    ): [number, number, number, number, number, number] => [
      m1[0] * m2[0] + m1[1] * m2[2],
      m1[0] * m2[1] + m1[1] * m2[3],
      m1[2] * m2[0] + m1[3] * m2[2],
      m1[2] * m2[1] + m1[3] * m2[3],
      m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
      m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
    ];
    const apply = (
      m: [number, number, number, number, number, number],
      x: number,
      y: number
    ): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

    const checkEmbeddedContent = (
      pageIndex: number,
      sourceRotation: 90 | 180 | 270,
      srcW: number,
      srcH: number
    ) => {
      const page = mergedPdf.getPage(pageIndex);
      expect(page.getRotation().angle).toBe(0);
      expect(page.getWidth()).toBeCloseTo(841.89, 1);
      expect(page.getHeight()).toBeCloseTo(595.28, 1);

      const contents = page.node.Contents();
      const chunks: string[] = [];
      if (contents instanceof PDFRawStream) {
        chunks.push(Buffer.from(decodePDFRawStream(contents).decode()).toString("latin1"));
      } else if (contents instanceof PDFArray) {
        for (let i = 0; i < contents.size(); i += 1) {
          const stream = mergedPdf.context.lookup(contents.get(i));
          if (stream instanceof PDFRawStream) {
            chunks.push(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
          }
        }
      }
      const streamText = chunks.join("\n");
      let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
      const stack: Array<[number, number, number, number, number, number]> = [];
      const doMatrices: Array<[number, number, number, number, number, number]> = [];
      for (const rawLine of streamText.split(/\r?\n/u)) {
        const line = rawLine.trim();
        if (line === "q") stack.push([...ctm]);
        else if (line === "Q") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
        else if (line.endsWith(" cm")) {
          const nums = line.slice(0, -3).trim().split(/\s+/u).map(Number);
          if (nums.length === 6) ctm = multiply(nums as [number, number, number, number, number, number], ctm);
        } else if (line.endsWith(" Do")) {
          doMatrices.push([...ctm]);
        }
      }
      // First Do is titleOverlay, second Do is embedded source page, third Do is unified pageNumberOverlay
      expect(doMatrices).toHaveLength(3);
      const embedCtm = doMatrices[1];
      // Visual bottom-left and visual top-right of the source page must map to bottom-left and top-right of the upright frame
      const srcVisualBl: [number, number] = sourceRotation === 90
        ? [srcW, 0]
        : sourceRotation === 180
          ? [srcW, srcH]
          : [0, srcH];
      const srcVisualTr: [number, number] = sourceRotation === 90
        ? [0, srcH]
        : sourceRotation === 180
          ? [0, 0]
          : [srcW, 0];
      const [blX, blY] = apply(embedCtm, srcVisualBl[0], srcVisualBl[1]);
      const [trX, trY] = apply(embedCtm, srcVisualTr[0], srcVisualTr[1]);
      expect(blX).toBeGreaterThanOrEqual(15);
      expect(trX).toBeLessThanOrEqual(841.89 - 15);
      expect(blY).toBeGreaterThanOrEqual(15);
      expect(trY).toBeLessThanOrEqual(595.28 - 39);
      expect(trX - blX).toBeGreaterThan(trY - blY);
    };

    checkEmbeddedContent(1, 90, 595.28, 841.89);
    checkEmbeddedContent(2, 180, 841.89, 595.28);
    checkEmbeddedContent(3, 270, 595.28, 841.89);

    // Blank /Rotate 90 page preserves its /Rotate 90 and receives upright title overlay rotated +90
    const blankPage = mergedPdf.getPage(4);
    expect(blankPage.getRotation().angle).toBe(90);
    expect(blankPage.node.Resources()?.toString()).toContain("/XObject");
  });

  it("保存合同 PDF 前调用 normalizePdfToUnicodeCmaps，将正文与附件中的康熙部首 ToUnicode CMap 规范化为标准汉字", async () => {
    const extractCmapText = async (bytes: Buffer): Promise<string> => {
      const loaded = await PDFDocument.load(bytes);
      return loaded.context
        .enumerateIndirectObjects()
        .map(([, object]) => object)
        .filter(
          (object): object is PDFRawStream =>
            object instanceof PDFRawStream && object.getContentsSize() <= 128_000
        )
        .map((stream) => {
          const filter = stream.dict.get(PDFName.of("Filter"))?.toString();
          const decoded = filter === "/FlateDecode" ? decodePDFRawStream(stream).decode() : stream.getContents();
          return Buffer.from(decoded).toString("latin1");
        })
        .filter((text) => text.includes("begincmap") && text.includes("endcmap"))
        .join("\n")
        .toUpperCase();
    };

    const bodyPdf = await PDFDocument.create();
    const bodyPage = bodyPdf.addPage([595.28, 841.89]);
    const bodyCmap = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "1 begincodespacerange",
      "<0000> <FFFF>",
      "endcodespacerange",
      "4 beginbfchar",
      "<0001> <2F2F>", // ⼯ -> 工 (5DE5)
      "<0002> <2F45>", // ⽅ -> 方 (65B9)
      "<0003> <2EDA>", // ⻚ -> 页 (9875)
      "<0004> <2ED3>", // ⻓ -> 长 (957F)
      "endbfchar",
      "1 beginbfrange",
      "<0010> <0011> [<2F08> <2FA6>]", // ⼈ -> 人 (4EBA), ⾦ -> 金 (91D1)
      "endbfrange",
      "endcmap",
      "end",
      "end"
    ].join("\n");
    const bodyCmapRef = bodyPdf.context.register(bodyPdf.context.flateStream(Buffer.from(bodyCmap, "latin1")));
    bodyPage.node.set(PDFName.of("JGTestCmap"), bodyCmapRef);
    const bodyBytes = Buffer.from(await bodyPdf.save());

    const attachmentPdf = await PDFDocument.create();
    const attachmentPage = attachmentPdf.addPage([595.28, 841.89]);
    const attachmentCmap = [
      "begincmap",
      "2 beginbfchar",
      "<0005> <2F47>", // ⽇ -> 日 (65E5)
      "<0006> <2EC5>", // ⻅ -> 见 (89C1)
      "endbfchar",
      "endcmap"
    ].join("\n");
    const attachmentCmapRef = attachmentPdf.context.register(
      attachmentPdf.context.flateStream(Buffer.from(attachmentCmap, "latin1"))
    );
    attachmentPage.node.set(PDFName.of("JGAttachmentCmap"), attachmentCmapRef);
    const attachmentBytes = Buffer.from(await attachmentPdf.save());

    const mockChromium = {
      pool: {
        withContext: jest.fn(async (callback: (context: unknown) => Promise<Uint8Array>) => {
          const page = {
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn().mockResolvedValue(undefined),
            pdf: jest.fn().mockResolvedValue(bodyBytes),
            close: jest.fn().mockResolvedValue(undefined)
          };
          return callback({ newPage: jest.fn().mockResolvedValue(page) });
        }),
        close: jest.fn().mockResolvedValue(undefined)
      }
    } as unknown as SharedChromiumService;

    const spy = jest.spyOn(pdfCjkCmap, "normalizePdfToUnicodeCmaps");
    try {
      const service = new ContractHtmlPdfService(mockChromium);
      const output = await service.render("<p>工程合同正文</p>", [
        { originalName: "资质附件.pdf", mimeType: "application/pdf", buffer: attachmentBytes }
      ]);

      expect(spy).toHaveBeenCalledTimes(1);

      const cmapText = await extractCmapText(output);
      for (const expectedCodePoint of ["5DE5", "65B9", "9875", "957F", "4EBA", "91D1", "65E5", "89C1"]) {
        expect(cmapText).toContain(`<${expectedCodePoint}>`);
      }
      for (const kangxiRadical of ["2F2F", "2F45", "2EDA", "2ED3", "2F08", "2FA6", "2F47", "2EC5"]) {
        expect(cmapText).not.toContain(`<${kangxiRadical}>`);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("含附件合并时关闭正文 CSS @bottom-center 页码，改由 pdf-lib 统一压印连续总页码且无双重重叠", async () => {
    const attachmentPdf = await PDFDocument.create();
    attachmentPdf.addPage([595.28, 841.89]);
    attachmentPdf.addPage([595.28, 841.89]);
    const attachmentPdfBytes = Buffer.from(await attachmentPdf.save());
    const tinyPng = await sharp({
      create: { width: 240, height: 120, channels: 3, background: { r: 30, g: 120, b: 200 } }
    }).png().toBuffer();

    // 1. Mocked Chromium verification: HTML sent to Chromium must NOT contain @bottom-center when attachments exist,
    //    and unified vector overlay receives exact continuous page labels across body + attachments.
    const capturedHtmls: string[] = [];
    const mockBodyPdf = await PDFDocument.create();
    mockBodyPdf.addPage([595.28, 841.89]);
    const mockBodyBytes = Buffer.from(await mockBodyPdf.save());
    const mockChromium = {
      pool: {
        withContext: jest.fn(async (callback: (context: unknown) => Promise<Uint8Array>) => {
          const page = {
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn(async (content: string) => {
              capturedHtmls.push(content);
            }),
            pdf: jest.fn().mockResolvedValue(mockBodyBytes),
            close: jest.fn().mockResolvedValue(undefined)
          };
          return callback({ newPage: jest.fn().mockResolvedValue(page) });
        }),
        close: jest.fn().mockResolvedValue(undefined)
      }
    } as unknown as SharedChromiumService;

    const overlaySpy = jest.spyOn(pdfCjkVectorOverlay, "buildCjkVectorOverlayPdf");
    const cmapSpy = jest.spyOn(pdfCjkCmap, "normalizePdfToUnicodeCmaps");
    try {
      const mockedService = new ContractHtmlPdfService(mockChromium);
      await mockedService.render("<h1>材料采购合同</h1><p>甲方乙方签约条款</p>", [
        { originalName: "营业执照.pdf", mimeType: "application/pdf", buffer: attachmentPdfBytes },
        { originalName: "资质照片.png", mimeType: "image/png", buffer: tinyPng }
      ]);

      expect(capturedHtmls).toHaveLength(1);
      expect(capturedHtmls[0]).not.toContain("@bottom-center");
      expect(capturedHtmls[0]).not.toContain("counter(page)");
      expect(capturedHtmls[0]).not.toContain("counter(pages)");
      expect(cmapSpy).toHaveBeenCalledTimes(1);

      const pageNumberCall = overlaySpy.mock.calls.find(
        ([pages]) => pages.length === 4 && pages[0]?.items?.[0]?.text === "第 1 页 / 共 4 页"
      );
      expect(pageNumberCall).toBeDefined();
      const stampedTexts = pageNumberCall![0].map((spec) => spec.items[0]?.text);
      expect(stampedTexts).toEqual([
        "第 1 页 / 共 4 页",
        "第 2 页 / 共 4 页",
        "第 3 页 / 共 4 页",
        "第 4 页 / 共 4 页"
      ]);
    } finally {
      overlaySpy.mockRestore();
      cmapSpy.mockRestore();
    }

    // 2. Real Chromium verification: body HTML intentionally omits "第/共/页", proving CSS @bottom-center
    //    emitted ZERO footer glyphs onto body pages (no double page numbers), while every merged page
    //    receives the unified vector footer XObject and byte-deterministic output.
    const browserPdf = new ContractHtmlPdfService();
    const realOverlaySpy = jest.spyOn(pdfCjkVectorOverlay, "buildCjkVectorOverlayPdf");
    const realCmapSpy = jest.spyOn(pdfCjkCmap, "normalizePdfToUnicodeCmaps");
    try {
      const bodyHtmlWithoutFooterChars = "<h1>材料采购合同</h1><p>甲方乙方签约条款与价款约定</p>";
      const [firstMerged, secondMerged] = await Promise.all([
        browserPdf.render(bodyHtmlWithoutFooterChars, [
          { originalName: "营业执照.pdf", mimeType: "application/pdf", buffer: attachmentPdfBytes },
          { originalName: "资质照片.png", mimeType: "image/png", buffer: tinyPng }
        ]),
        browserPdf.render(bodyHtmlWithoutFooterChars, [
          { originalName: "营业执照.pdf", mimeType: "application/pdf", buffer: attachmentPdfBytes },
          { originalName: "资质照片.png", mimeType: "image/png", buffer: tinyPng }
        ])
      ]);
      expect(firstMerged.equals(secondMerged)).toBe(true);
      expect(realCmapSpy).toHaveBeenCalledTimes(2);

      const mergedPdf = await PDFDocument.load(firstMerged);
      expect(mergedPdf.getPageCount()).toBe(4);
      for (const page of mergedPdf.getPages()) {
        expect(page.node.Resources()?.toString()).toContain("/XObject");
      }

      const fontMaps = mergedPdf.context.enumerateIndirectObjects()
        .map(([, object]) => object)
        .filter((object): object is PDFRawStream => object instanceof PDFRawStream &&
          object.dict.get(PDFName.of("Filter"))?.toString() === "/FlateDecode" &&
          object.getContentsSize() < 32_000)
        .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString())
        .filter((value) => value.includes("begincmap"))
        .join("\n")
        .toUpperCase();
      // Since body HTML omits 第/共/页 and CSS @bottom-center is suppressed, none of those glyphs
      // appear in Chromium's embedded font CMaps (proving zero overlapping CSS footer on body pages).
      for (const codePoint of ["7B2C", "5171", "9875", "2EDA"]) {
        expect(fontMaps).not.toContain(`<${codePoint}>`);
      }

      const realUnifiedCalls = realOverlaySpy.mock.calls.filter(
        ([pages]) => pages.length === 4 && pages[0]?.items?.[0]?.text === "第 1 页 / 共 4 页"
      );
      expect(realUnifiedCalls).toHaveLength(2);
      expect(realUnifiedCalls[0][0].map((spec) => spec.items[0]?.text)).toEqual([
        "第 1 页 / 共 4 页",
        "第 2 页 / 共 4 页",
        "第 3 页 / 共 4 页",
        "第 4 页 / 共 4 页"
      ]);
    } finally {
      realOverlaySpy.mockRestore();
      realCmapSpy.mockRestore();
      await browserPdf.onModuleDestroy();
    }
  });
});
