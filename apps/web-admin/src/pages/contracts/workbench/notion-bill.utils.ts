import {
  defaultNotionBillDocument, importedNotionBillRow, isNotionBillTotalRow, notionBillHeaderKey,
  notionBillTotalFields, priceNotionBill as priceBill, priceNotionBillRow, readBillTaxRate, readNotionBillNumber
} from "@jiangkong/shared-domain";
import type { NotionBillColumn, NotionBillDocument, NotionBillRow } from "../../../api/simple-contract-workbench.api";

export { defaultNotionBillDocument as emptyNotionBill, priceNotionBill as priceBill } from "@jiangkong/shared-domain";

export function newBillRow(defaultTaxRate?: string): NotionBillRow {
  const taxRate = readBillTaxRate(defaultTaxRate);
  return { id: crypto.randomUUID(), cells: taxRate === undefined ? {} : { taxRate } };
}

export function tagNames(value: string) {
  return [...new Set(value.split(/[,，、\n]/u).map(item => item.trim()).filter(Boolean))];
}

export function billCellValue(column: Pick<NotionBillColumn, "type" | "systemKey">, value: string) {
  const { type, systemKey } = column;
  if (systemKey === "taxRate") return readBillTaxRate(value);
  if (type === "multi_select") return tagNames(value);
  if (type === "number") return readNotionBillNumber(value);
  return value;
}

export function parseSpreadsheet(text: string, delimiter: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  text = text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (char === '"' && (quoted || !cell)) {
      quoted = !quoted;
    } else if (!quoted && (char === delimiter || char === "\n")) {
      row.push(cell);
      cell = "";
      if (char === "\n") {
        rows.push(row);
        row = [];
      }
    } else {
      cell += char;
    }
  }
  if (row.length || cell) rows.push([...row, cell]);
  return rows;
}

export function setBillCell(row: NotionBillRow, column: NotionBillColumn, value: ReturnType<typeof billCellValue>) {
  if (value === undefined) delete row.cells[column.id];
  else row.cells[column.id] = value;
  if (column.systemKey === "amountInclTax") row.amountManual = value !== undefined;
  if (column.systemKey === "unitPriceExclTax") row.priceInputMode = "excl";
  if (column.systemKey === "unitPriceInclTax") row.priceInputMode = "incl";
}

export function pasteBillCells(bill: NotionBillDocument, matrix: string[][], firstRow: number, firstColumn: number, defaultTaxRate?: string) {
  const columns = bill.columns.map(column => ({ ...column, options: column.options && [...column.options] }));
  const rows = [...bill.rows];
  matrix.forEach((items, offset) => {
    const index = firstRow + offset;
    const existing = rows[index] ?? newBillRow(defaultTaxRate);
    const row = { ...existing, cells: { ...existing.cells } };
    const pasted: NotionBillRow["cells"] = {};
    items.forEach((raw, i) => {
      const column = columns[firstColumn + i];
      if (!column || column.systemKey === "taxAmount" || column.systemKey === "amountExclTax") return;
      const value = billCellValue(column, raw);
      if (value !== undefined) pasted[column.id] = value;
      if (!(column.systemKey === "taxRate" && !raw.trim() && !rows[index])) setBillCell(row, column, value);
      if (column.type === "multi_select" || column.type === "select") {
        const tags = Array.isArray(value) ? value : [String(value ?? "").trim()].filter(Boolean);
        column.options = [...new Set([...(column.options ?? []), ...tags])];
      }
    });
    if (pasted.unitPriceExclTax !== undefined && pasted.unitPriceInclTax !== undefined) {
      row.priceInputMode = importedNotionBillRow({ id: row.id, cells: { ...pasted, taxRate: row.cells.taxRate ?? 0 } }).priceInputMode;
    } else if (pasted.unitPriceExclTax !== undefined || pasted.unitPriceInclTax !== undefined) {
      row.priceInputMode = pasted.unitPriceExclTax !== undefined ? "excl" : "incl";
    }
    if (pasted.amountInclTax !== undefined && (pasted.quantity !== undefined ||
      pasted.unitPriceInclTax !== undefined || pasted.unitPriceExclTax !== undefined)) {
      row.amountManual = priceNotionBillRow({ ...row, amountManual: false }).cells.amountInclTax !== pasted.amountInclTax;
    }
    rows[index] = row;
  });
  return priceBill({ ...bill, columns, rows });
}

export function importBillCsv(text: string) {
  const [headers, ...rows] = parseSpreadsheet(text, ",");
  if (!headers?.some(header => header.trim())) throw new Error("合同清单缺少可读取的表头");
  if (rows.length > 10000 || headers.length > 100 || rows.some(row => row.length > 100)) {
    throw new Error("合同清单不得超过一万行、一百列");
  }
  const bill = defaultNotionBillDocument();
  const used = new Set<string>();
  const mapped = headers.map(value => {
    const title = value.trim().normalize("NFKC");
    if (!title) return;
    const key = notionBillHeaderKey(title);
    const system = bill.columns.find(column => key && column.systemKey === key && !used.has(column.id));
    if (system) {
      used.add(system.id);
      return system;
    }
    const column: NotionBillColumn = { id: crypto.randomUUID(), name: title, type: "text" };
    bill.columns.push(column);
    return column;
  });
  bill.rows = rows.flatMap(row => {
    if (!row.some(value => value.trim())) return [];
    const cells = Object.fromEntries(mapped.flatMap((column, index) => {
      if (!column) return [];
      const value = billCellValue(column, row[index] ?? "");
      return value === undefined ? [] : [[column.id, value]];
    }));
    return isNotionBillTotalRow(cells) ? [] : [importedNotionBillRow({ ...newBillRow(), cells })];
  });
  return priceBill(bill);
}

export function exportBillCsv(bill: NotionBillDocument) {
  const csvCell = (value: NotionBillRow["cells"][string] | undefined) => {
    let text = Array.isArray(value) ? value.join("、") : String(value ?? "");
    if (typeof value !== "number" && /^[\s]*[=+\-@]|^[\t\r\n]/u.test(text)) text = "'" + text;
    return '"' + text.replace(/"/gu, '""') + '"';
  };
  const totals = bill.columns.map(({ systemKey }) => {
    if (systemKey === "name") return csvCell("合计");
    const key = systemKey && notionBillTotalFields[systemKey];
    return csvCell(key ? bill[key] : undefined);
  });
  const rows = [bill.columns.map(column => csvCell(column.name)),
    ...bill.rows.map(row => bill.columns.map(column => csvCell(row.cells[column.id]))), totals];
  return new Blob(["\uFEFF", rows.map(row => row.join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
}
