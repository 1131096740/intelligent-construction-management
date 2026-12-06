import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { extname } from "node:path";
import { Readable } from "node:stream";
import type { MemoryUploadedFile } from "../file/uploaded-file";
import {
  defaultNotionBillDocument, normalizeNotionBill, notionBillAmountCents, type NotionBillDocument, type NotionBillSystemKey
} from "./contract-simple-workbench.types";

export const SIMPLE_BILL_UPLOAD_LIMIT = 10 * 1024 * 1024;
export const SIMPLE_BILL_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const headerAliases: Record<NotionBillSystemKey, readonly string[]> = {
  name: ["名称", "项目名称", "品名"], spec: ["规格", "规格型号"], unit: ["单位"], quantity: ["数量"],
  unitPrice: ["单价", "单价(元)"], amount: ["金额", "金额(元)", "合价", "合价(元)"], remark: ["备注"]
};

function headerKey(value: string) {
  return value.normalize("NFKC").replace(/\s/gu, "");
}

function cellValue(cell: ExcelJS.Cell): string | number {
  const value = cell.value;
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)) {
    const result = value.result;
    return typeof result === "number" || typeof result === "string" ? result : "";
  }
  return cell.text.trim();
}

export async function importSimpleBill(file: MemoryUploadedFile | undefined): Promise<NotionBillDocument> {
  const format = extname(file?.originalname ?? "").toLowerCase();
  if (!file?.buffer.length || file.buffer.length > SIMPLE_BILL_UPLOAD_LIMIT || ![".xlsx", ".csv"].includes(format)) {
    throw new BadRequestException("请选择不超过十兆的 XLSX 或 CSV 合同清单");
  }
  const workbook = new ExcelJS.Workbook();
  let sheet: ExcelJS.Worksheet | undefined;
  try {
    if (format === ".csv") {
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
      sheet = await workbook.csv.read(Readable.from([csv]), { map: (value: string) => value });
    } else {
      await workbook.xlsx.read(Readable.from([file.buffer]));
      sheet = workbook.worksheets[0];
    }
  } catch {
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
    const system = columns.find(column => column.systemKey && !used.has(column.id) &&
      headerAliases[column.systemKey].includes(headerKey(name)));
    const id = system?.id ?? `import-${index}`;
    if (!system) columns.push({ id, name, type: "text" });
    mapped.set(index, id);
    used.add(id);
  });
  if (!mapped.size) throw new BadRequestException("合同清单缺少可读取的表头");
  const rows: NotionBillDocument["rows"] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells = Object.fromEntries([...mapped].map(([index, id]) => [id, cellValue(row.getCell(index))]));
    const firstValue = Object.values(cells).find(value => value !== "");
    if (firstValue === undefined) return;
    if (firstValue === "合计" && Object.entries(cells).every(([key, value]) =>
      key === "name" || key === "amount" || value === "")) return;
    const calculated = notionBillAmountCents(Number(cells.quantity || 0), Number(cells.unitPrice || 0));
    const enteredAmount = cells.amount;
    const amountManual = enteredAmount !== undefined && enteredAmount !== "" && Number.isFinite(Number(enteredAmount)) &&
      notionBillAmountCents(Number(enteredAmount)) !== calculated;
    rows.push({ id: `row-${rowNumber - 1}`, cells, ...(amountManual ? { amountManual } : {}) });
  });
  return normalizeNotionBill({ columns, rows });
}

export async function exportSimpleBill(bill: NotionBillDocument) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("合同清单", { views: [{ state: "frozen", ySplit: 1 }] });
  const header = sheet.addRow(bill.columns.map(column => column.name));
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF284364" } };
  bill.rows.forEach(row => sheet.addRow(bill.columns.map(column => {
    const value = row.cells[column.id];
    return Array.isArray(value) ? value.join("、") : value ?? "";
  })));
  const total = sheet.addRow(bill.columns.map(column =>
    column.systemKey === "name" ? "合计" : column.systemKey === "amount" ? bill.totalAmountYuan : ""));
  total.font = { bold: true };
  bill.columns.forEach((column, index) => {
    const excelColumn = sheet.getColumn(index + 1);
    let width = 10;
    excelColumn.eachCell(cell => {
      width = Math.max(width, Array.from(cell.text).reduce((size, char) => size + (char.codePointAt(0)! > 255 ? 2 : 1), 2));
    });
    excelColumn.width = Math.min(width, 60);
    if (column.systemKey === "amount") excelColumn.numFmt = "0.00";
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
