import * as ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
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
      { at: new Date("2026-12-10T02:15:00.000Z") }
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
    // Confidentiality row appended cleanly below totals
    expect(sheet.getRow(5).getCell(1).value).toBe(watermarkText);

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
  });
});
