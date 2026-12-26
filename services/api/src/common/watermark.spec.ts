import * as ExcelJS from "exceljs";
import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream
} from "pdf-lib";
import {
  applyExcelBufferWatermark,
  applyExcelWorkbookWatermark,
  buildExcelWatermarkText
} from "./export-watermark";
import {
  applyDynamicPdfWatermark,
  buildDynamicPdfWatermarkText,
  formatMaskedPhoneTail
} from "./pdf-watermark";

describe("PDF and Excel dynamic watermarks", () => {
  it("formats masked phone tail and Shanghai timestamp cleanly", () => {
    const fixedDate = new Date("2026-12-10T10:35:00.000Z"); // 18:35 Asia/Shanghai
    expect(formatMaskedPhoneTail("13800138899")).toBe("8899");
    expect(formatMaskedPhoneTail("+86-138-0013-8899")).toBe("8899");
    expect(formatMaskedPhoneTail("12")).toBe("");
    expect(formatMaskedPhoneTail(null)).toBe("");

    const pdfText = buildDynamicPdfWatermarkText(
      { name: "王总监", phone: "13800138899" },
      { at: fixedDate }
    );
    expect(pdfText).toBe("王总监 尾号8899 · 2026-12-10 18:35 · 建工智管·内部机密");

    const excelText = buildExcelWatermarkText(
      { name: "王总监", phone: "13800138899" },
      { at: fixedDate, documentCode: "HT-2026-018" }
    );
    expect(excelText).toBe(
      "导出人：王总监（尾号8899） | 导出时间：2026-12-10 18:35 | 单号：HT-2026-018 | 内部经营机密，严禁外传"
    );
  });

  it("applies diagonal translucent CJK watermark onto valid PDF while preserving page count and PDF validity", async () => {
    const source = await PDFDocument.create();
    source.addPage([595, 842]);
    source.addPage([595, 842]);
    const original = Buffer.from(await source.save());

    const result = await applyDynamicPdfWatermark(
      original,
      { name: "张董事长", phone: "13912345678" },
      { at: new Date("2026-12-10T09:00:00.000Z") }
    );

    expect(result.watermarked).toBe(true);
    expect(result.watermarkText).toContain("张董事长 尾号5678");
    expect(result.watermarkText).toContain("建工智管·内部机密");
    expect(result.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(result.buffer.length).toBeGreaterThan(original.length);

    const reloaded = await PDFDocument.load(result.buffer);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it("keeps dynamic watermark and footer upright across /Rotate 0, 90, 180, and 270 pages with non-zero cropBox", async () => {
    const source = await PDFDocument.create();
    const pageSpecs = [
      { rotation: 0 as const, media: [842, 595] as const, crop: { x: 0, y: 0, width: 842, height: 595 } },
      { rotation: 90 as const, media: [620, 880] as const, crop: { x: 10, y: 15, width: 595, height: 842 } },
      { rotation: 180 as const, media: [880, 620] as const, crop: { x: 15, y: 10, width: 842, height: 595 } },
      { rotation: 270 as const, media: [620, 880] as const, crop: { x: 12, y: 18, width: 595, height: 842 } }
    ];
    for (const spec of pageSpecs) {
      const page = source.addPage([spec.media[0], spec.media[1]]);
      page.setCropBox(spec.crop.x, spec.crop.y, spec.crop.width, spec.crop.height);
      if (spec.rotation !== 0) page.setRotation(degrees(spec.rotation));
    }
    const original = Buffer.from(await source.save({ useObjectStreams: false }));

    const result = await applyDynamicPdfWatermark(
      original,
      { name: "王审核", phone: "13800138000" },
      { at: new Date("2026-12-10T09:00:00.000Z") }
    );
    expect(result.watermarked).toBe(true);

    const output = await PDFDocument.load(result.buffer);
    expect(output.getPageCount()).toBe(4);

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

    pageSpecs.forEach((spec, index) => {
      const page = output.getPage(index);
      const xObjects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      const entries = xObjects.entries();
      expect(entries).toHaveLength(1);
      const formObj = output.context.lookup(entries[0][1]) as PDFRawStream;
      const bbox = formObj.dict.lookup(PDFName.of("BBox"), PDFArray);
      const overlayW = bbox.lookup(2, PDFNumber).asNumber() - bbox.lookup(0, PDFNumber).asNumber();
      const overlayH = bbox.lookup(3, PDFNumber).asNumber() - bbox.lookup(1, PDFNumber).asNumber();
      // All 4 pages visually display as 842 x 595 landscape
      expect(overlayW).toBeCloseTo(842, 2);
      expect(overlayH).toBeCloseTo(595, 2);

      const contents = page.node.Contents();
      const chunks: string[] = [];
      if (contents instanceof PDFRawStream) {
        chunks.push(Buffer.from(decodePDFRawStream(contents).decode()).toString("latin1"));
      } else if (contents instanceof PDFArray) {
        for (let i = 0; i < contents.size(); i += 1) {
          const stream = output.context.lookup(contents.get(i));
          if (stream instanceof PDFRawStream) {
            chunks.push(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
          }
        }
      }
      const streamText = chunks.join("\n");
      let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
      const stack: Array<[number, number, number, number, number, number]> = [];
      let drawCtm: [number, number, number, number, number, number] | null = null;
      for (const rawLine of streamText.split(/\r?\n/u)) {
        const line = rawLine.trim();
        if (line === "q") stack.push([...ctm]);
        else if (line === "Q") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
        else if (line.endsWith(" cm")) {
          const nums = line.slice(0, -3).trim().split(/\s+/u).map(Number);
          if (nums.length === 6) ctm = multiply(nums as [number, number, number, number, number, number], ctm);
        } else if (line.endsWith(" Do")) {
          drawCtm = [...ctm];
        }
      }
      expect(drawCtm).not.toBeNull();
      const toVisual = (px: number, py: number): [number, number] => {
        const dx = px - spec.crop.x;
        const dy = py - spec.crop.y;
        if (spec.rotation === 90) return [dy, spec.crop.width - dx];
        if (spec.rotation === 180) return [spec.crop.width - dx, spec.crop.height - dy];
        if (spec.rotation === 270) return [spec.crop.height - dy, dx];
        return [dx, dy];
      };
      const [blX, blY] = toVisual(...apply(drawCtm!, 0, 0));
      const [brX, brY] = toVisual(...apply(drawCtm!, overlayW, 0));
      const [tlX, tlY] = toVisual(...apply(drawCtm!, 0, overlayH));
      expect(blX).toBeCloseTo(0, 2);
      expect(blY).toBeCloseTo(0, 2);
      expect(brX).toBeCloseTo(842, 2);
      expect(brY).toBeCloseTo(0, 2);
      expect(tlX).toBeCloseTo(0, 2);
      expect(tlY).toBeCloseTo(595, 2);
    });
  });

  it("fails safely without throwing on oversized or corrupt PDFs", async () => {
    const source = await PDFDocument.create();
    source.addPage([595, 842]);
    const original = Buffer.from(await source.save());

    const oversized = await applyDynamicPdfWatermark(
      original,
      { name: "测试人", phone: "13900001234" },
      { maxBytes: 10 }
    );
    expect(oversized.watermarked).toBe(false);
    expect(oversized.skippedReason).toBe("oversized_pdf");
    expect(oversized.buffer).toBe(original);

    const corrupt = Buffer.from("not-a-valid-pdf-payload", "utf8");
    const nonPdf = await applyDynamicPdfWatermark(corrupt, { name: "测试人" });
    expect(nonPdf.watermarked).toBe(false);
    expect(nonPdf.skippedReason).toBe("not_pdf");
    expect(nonPdf.buffer).toBe(corrupt);
  });

  it("injects workbook metadata, print header/footer, and confidentiality footer row onto Excel exports without disturbing rows", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("合同台账");
    sheet.columns = [
      { header: "合同编号", key: "code", width: 20 },
      { header: "金额（元）", key: "amount", width: 16 }
    ];
    sheet.addRow({ code: "HT-2026-001", amount: 50000 });
    sheet.addRow({ code: "合计", amount: 50000 });

    const watermarkText = applyExcelWorkbookWatermark(
      workbook,
      { name: "李财务", phone: "13688889999" },
      { at: new Date("2026-12-10T02:15:00.000Z"), appendConfidentialityRow: true }
    );

    expect(watermarkText).toBe("导出人：李财务（尾号9999） | 导出时间：2026-12-10 10:15 | 内部经营机密，严禁外传");
    expect(workbook.creator).toBe("李财务（建工智管）");
    expect(workbook.description).toBe(watermarkText);
    expect(sheet.headerFooter?.oddHeader).toContain("导出人：李财务（尾号9999）");
    expect(sheet.headerFooter?.oddFooter).toContain("内部经营机密，严禁外传");

    // Existing row indices remain intact (header=1, data=2, totals=3)
    expect(sheet.getRow(1).getCell(1).value).toBe("合同编号");
    expect(sheet.getRow(2).getCell(1).value).toBe("HT-2026-001");
    expect(sheet.getRow(3).getCell(2).value).toBe(50000);
    // Confidentiality row appended cleanly below totals using cross-platform Microsoft YaHei font
    expect(sheet.getRow(5).getCell(1).value).toBe(watermarkText);
    expect(sheet.getRow(5).getCell(1).font?.name).toBe("Microsoft YaHei");

    // Round-trip buffer watermark works cleanly too
    const rawWorkbook = new ExcelJS.Workbook();
    const rawSheet = rawWorkbook.addWorksheet("付款台账");
    rawSheet.addRow(["单号", "金额"]);
    rawSheet.addRow(["FK-2026-001", 1000]);
    const rawBuf = Buffer.from(await rawWorkbook.xlsx.writeBuffer());

    const watermarkedBuf = await applyExcelBufferWatermark(
      rawBuf,
      { name: "陈出纳", phone: "13500004321" },
      { at: new Date("2026-12-10T03:00:00.000Z") }
    );
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(watermarkedBuf as unknown as ExcelJS.Buffer);
    expect(reloaded.description).toContain("陈出纳（尾号4321）");
    expect(reloaded.worksheets[0].headerFooter?.oddFooter).toContain("内部经营机密，严禁外传");
    expect(reloaded.worksheets[0].getRow(2).getCell(1).value).toBe("FK-2026-001");
    // Default buffer watermark preserves data-sheet rowCount untouched
    expect(reloaded.worksheets[0].rowCount).toBe(2);
  });

  it("neutralizes OWASP formula prefixes and strips control characters in Excel watermark metadata and footer cells without disturbing numeric totals", () => {
    const formulaNames = [
      "=CMD|' /C calc'!A0",
      "+1+1",
      "-2+3",
      "@SUM(A1:A5)",
      "\t=HYPERLINK(\"http://evil.example\")",
      "\r\n=1+2\u0000"
    ];

    for (const rawName of formulaNames) {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("付款台账");
      sheet.addRow(["单号", "金额"]);
      sheet.addRow(["FK-001", 12345.67]);
      sheet.addRow(["合计", { formula: "SUM(B2:B2)", result: 12345.67 }]);

      const text = applyExcelWorkbookWatermark(
        workbook,
        { name: rawName, phone: "13900008888" },
        { at: new Date("2026-12-10T03:00:00.000Z"), documentCode: "=DOC\r\n001", appendConfidentialityRow: true }
      );

      // Creator & lastModifiedBy must never start with formula prefixes or contain control chars
      expect(workbook.creator).not.toMatch(/^[\t\r\s]*[=+\-@]/u);
      expect(workbook.creator).toMatch(/^'/u);
      expect(workbook.creator).not.toMatch(/\p{Cc}/u);
      expect(workbook.lastModifiedBy).toBe(workbook.creator);

      // Confidentiality row text & print headers/footers must contain no control chars
      expect(text).not.toMatch(/\p{Cc}/u);
      expect(text).toContain("导出人：'");
      expect(text).toContain("单号：'=DOC 001");
      expect(sheet.headerFooter?.oddHeader).not.toMatch(/\p{Cc}/u);
      expect(sheet.headerFooter?.oddFooter).not.toMatch(/\p{Cc}/u);

      // Numeric data and formula totals remain 100% intact
      expect(sheet.getRow(2).getCell(2).value).toBe(12345.67);
      expect(sheet.getRow(3).getCell(2).value).toEqual({ formula: "SUM(B2:B2)", result: 12345.67 });
      expect(sheet.getRow(5).getCell(1).value).toBe(text);
    }
  });
});
