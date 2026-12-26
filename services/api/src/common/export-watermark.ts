import * as ExcelJS from "exceljs";
import { escapeSpreadsheetText, LEDGER_DEFAULT_FONT_NAME } from "../core-flow/ledger-excel";
import {
  formatMaskedPhoneTail,
  formatShanghaiWatermarkTimestamp,
  resolveWatermarkActorSafely,
  type WatermarkActor
} from "./pdf-watermark";

export interface ExcelWatermarkOptions {
  at?: Date;
  documentCode?: string | null;
  appendConfidentialityRow?: boolean;
}

function sanitizeWatermarkField(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim();
}

function safeSpreadsheetSegment(raw?: string | null): string {
  const cleaned = sanitizeWatermarkField(raw);
  if (!cleaned) return "";
  return escapeSpreadsheetText(cleaned);
}

export function buildExcelWatermarkText(
  actor: WatermarkActor,
  options: { at?: Date; documentCode?: string | null } = {}
): string {
  const actorName = safeSpreadsheetSegment(actor.name) || "已授权用户";
  const tail = formatMaskedPhoneTail(actor.phone);
  const actorSegment = tail ? `${actorName}（尾号${tail}）` : actorName;
  const timestamp = formatShanghaiWatermarkTimestamp(options.at);
  const docCode = safeSpreadsheetSegment(options.documentCode);
  const segments = [
    `导出人：${actorSegment}`,
    `导出时间：${timestamp}`,
    ...(docCode ? [`单号：${docCode}`] : []),
    "内部经营机密，严禁外传"
  ];
  return escapeSpreadsheetText(segments.join(" | "));
}

function escapeExcelHeaderFooterText(text: string): string {
  return sanitizeWatermarkField(text).replace(/&/gu, "&&");
}

/**
 * Injects dynamic confidentiality metadata, print header/footer trace lines,
 * and an optional subtle confidentiality metadata row below the table without
 * disturbing headers, auto-filters, data row indices, or totals rows.
 */
export function applyExcelWorkbookWatermark(
  workbook: ExcelJS.Workbook,
  actor: WatermarkActor,
  options: ExcelWatermarkOptions = {}
): string {
  const watermarkText = buildExcelWatermarkText(actor, options);
  const safeFooter = escapeExcelHeaderFooterText(watermarkText);
  const safeActorName = safeSpreadsheetSegment(actor.name);
  const safeDocCode = safeSpreadsheetSegment(options.documentCode);

  workbook.creator = safeActorName ? escapeSpreadsheetText(`${safeActorName}（建工智管）`) : "建工智管";
  workbook.lastModifiedBy = workbook.creator;
  workbook.company = "建工智管";
  workbook.subject = safeDocCode
    ? escapeSpreadsheetText(`建工智管受控导出（${safeDocCode}）`)
    : "建工智管受控导出";
  workbook.description = watermarkText;

  // Keep data-sheet rowCount untouched by default so downstream Excel parsers & totals
  // stay 100% compatible; print header/footer + workbook core metadata always carry the watermark.
  const appendRow = options.appendConfidentialityRow === true;

  for (const sheet of workbook.worksheets) {
    sheet.headerFooter = {
      ...(sheet.headerFooter ?? {}),
      oddHeader: `&C&8&K86909C${safeFooter}`,
      evenHeader: `&C&8&K86909C${safeFooter}`,
      oddFooter: `&L&8&K86909C${safeFooter}&R&8第 &P 页 / 共 &N 页`,
      evenFooter: `&L&8&K86909C${safeFooter}&R&8第 &P 页 / 共 &N 页`
    };

    if (appendRow && sheet.rowCount > 0) {
      const colCount = Math.max(1, sheet.columnCount || 1);
      // Leave one blank spacer row after data/totals so Excel table auto-filters stay clean
      const noteRowIndex = sheet.rowCount + 2;
      const row = sheet.getRow(noteRowIndex);
      row.getCell(1).value = escapeSpreadsheetText(watermarkText);
      row.getCell(1).font = {
        name: LEDGER_DEFAULT_FONT_NAME,
        size: 9,
        italic: true,
        color: { argb: "FF86909C" }
      };
      row.getCell(1).alignment = { vertical: "middle", horizontal: "left" };
      if (colCount > 1) {
        try {
          sheet.mergeCells(noteRowIndex, 1, noteRowIndex, colCount);
        } catch {
          // Ignore merge collision if caller already merged trailing cells
        }
      }
      row.height = 18;
    }
  }

  return watermarkText;
}

export async function applyExcelBufferWatermark(
  buffer: Buffer,
  actor: WatermarkActor,
  options: ExcelWatermarkOptions = {}
): Promise<Buffer> {
  if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false" || !buffer?.length) {
    return buffer;
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  applyExcelWorkbookWatermark(workbook, actor, options);
  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export async function watermarkExportedExcelBuffer(
  prisma: Parameters<typeof resolveWatermarkActorSafely>[0],
  actorUserId: string | null | undefined,
  buffer: Buffer,
  options: ExcelWatermarkOptions = {}
): Promise<Buffer> {
  if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false" || !buffer?.length) {
    return buffer;
  }
  const actor = await resolveWatermarkActorSafely(prisma, actorUserId);
  return applyExcelBufferWatermark(buffer, actor, options);
}
