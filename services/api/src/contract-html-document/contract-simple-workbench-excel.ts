import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { escapeSpreadsheetText } from "../core-flow/ledger-excel";
import { assertSafeXlsxArchive } from "../file/bounded-xlsx";
import { readUploadedFileBuffer, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import {
  defaultNotionBillDocument, importedNotionBillRow, isNotionBillTotalRow, normalizeNotionBill,
  notionBillHeaderKey, notionBillTotalFields, validateNotionBillInput, type NotionBillDocument
} from "@jiangkong/shared-domain";

export const SIMPLE_BILL_UPLOAD_LIMIT = 10 * 1024 * 1024;
export const SIMPLE_BILL_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function formatNumericCell(value: number, cell: ExcelJS.Cell, key: string) {
  return key === "taxRate" && cell.numFmt?.replace(/"[^"]*"/gu, "").includes("%")
    ? Number((value * 100).toPrecision(15))
    : value;
}

function cellValue(cell: ExcelJS.Cell, key: string): string | number {
  const value = cell.value;
  if (typeof value === "number") return formatNumericCell(value, cell, key);
  if (value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)) {
    const result = value.result;
    if (typeof result === "number") return formatNumericCell(result, cell, key);
    return typeof result === "string" ? result : "";
  }
  return cell.text.trim();
}

export async function importSimpleBill(file: DiskOrMemoryUploadedFile | undefined): Promise<NotionBillDocument> {
  const format = extname(file?.originalname ?? "").toLowerCase();
  const buffer = file ? await readUploadedFileBuffer(file) : Buffer.alloc(0);
  if (!buffer.length || buffer.length > SIMPLE_BILL_UPLOAD_LIMIT || ![".xlsx", ".csv"].includes(format)) {
    throw new BadRequestException("请选择不超过十兆的 XLSX 或 CSV 合同清单");
  }
  const workbook = new ExcelJS.Workbook();
  let sheet: ExcelJS.Worksheet | undefined;
  try {
    if (format === ".csv") {
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      sheet = await workbook.csv.read(Readable.from([csv]), { map: (value: string) => value });
    } else {
      if (
        buffer.length < 4 ||
        buffer[0] !== 0x50 ||
        buffer[1] !== 0x4b ||
        buffer[2] !== 0x03 ||
        buffer[3] !== 0x04
      ) {
        throw new BadRequestException("无法读取合同清单，请检查文件格式");
      }
      await assertSafeXlsxArchive(buffer, 10_001, 100, { allowMergedCells: true, allowEmptyDimension: true });
      await workbook.xlsx.read(Readable.from([buffer]));
      sheet = workbook.worksheets[0];
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException("无法读取合同清单，请检查文件格式");
  }
  if (!sheet || sheet.rowCount > 10001 || sheet.columnCount > 100) {
    throw new BadRequestException("合同清单须包含表头，且不得超过一万行、一百列");
  }
  const { columns } = defaultNotionBillDocument();
  const mapped = new Map<number, string>();
  const used = new Set<string>();
  sheet.getRow(1).eachCell((cell, index) => {
    const name = cell.text.trim();
    if (!name) return;
    const key = notionBillHeaderKey(name);
    const system = columns.find(column => column.systemKey === key && key && !used.has(column.id));
    const id = system?.id ?? `import-${index}`;
    if (!system) columns.push({ id, name, type: "text" });
    mapped.set(index, id);
    used.add(id);
  });
  if (!mapped.size) throw new BadRequestException("合同清单缺少可读取的表头");
  const rows: NotionBillDocument["rows"] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells = Object.fromEntries([...mapped].map(([index, id]) => [id, cellValue(row.getCell(index), id)]));
    if (!Object.values(cells).some(value => value !== "") || isNotionBillTotalRow(cells)) return;
    rows.push(importedNotionBillRow({ id: `row-${rowNumber - 1}`, cells }));
  });
  const billError = validateNotionBillInput({ columns, rows });
  if (billError) throw new BadRequestException(billError);
  return normalizeNotionBill({ columns, rows });
}

export async function exportSimpleBill(bill: NotionBillDocument) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("合同清单", { views: [{ state: "frozen", ySplit: 1 }] });
  const header = sheet.addRow(bill.columns.map(column => escapeSpreadsheetText(column.name)));
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF284364" } };
  bill.rows.forEach(row => sheet.addRow(bill.columns.map(column => {
    const value = row.cells[column.id];
    if (Array.isArray(value)) return escapeSpreadsheetText(value.join("、"));
    if (typeof value === "number") return value;
    return value == null ? "" : escapeSpreadsheetText(String(value));
  })));
  const total = sheet.addRow(bill.columns.map(({ systemKey }) => {
    if (systemKey === "name") return "合计";
    const key = systemKey && notionBillTotalFields[systemKey];
    return key ? bill[key] : "";
  }));
  total.font = { bold: true };
  bill.columns.forEach((column, index) => {
    const excelColumn = sheet.getColumn(index + 1);
    let width = 10;
    excelColumn.eachCell(cell => {
      width = Math.max(width, Array.from(cell.text).reduce((size, char) => size + (char.codePointAt(0)! > 255 ? 2 : 1), 2));
    });
    excelColumn.width = Math.min(width, 60);
    if (column.systemKey && notionBillTotalFields[column.systemKey]) excelColumn.numFmt = "#,##0.00";
    if (column.systemKey === "unitPriceInclTax" || column.systemKey === "unitPriceExclTax") excelColumn.numFmt = "#,##0.00##";
    if (column.systemKey === "taxRate") excelColumn.numFmt = '0.####"%"';
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
