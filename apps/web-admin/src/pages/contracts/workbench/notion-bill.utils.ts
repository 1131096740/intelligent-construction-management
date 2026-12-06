import type { NotionBillColumn, NotionBillDocument, NotionBillRow } from "../../../api/simple-contract-workbench.api";

const systemColumns = [
  ["name", "名称", "text"], ["spec", "规格型号", "text"], ["unit", "单位", "text"],
  ["quantity", "数量", "number"], ["unitPrice", "单价(元)", "number"], ["amount", "金额(元)", "number"], ["remark", "备注", "text"]
] as const;

export function emptyNotionBill(): NotionBillDocument {
  return {
    columns: systemColumns.map(([id, name, type]) => ({ id, name, type, systemKey: id, locked: true })),
    rows: [],
    totalAmountYuan: 0
  };
}

export function newBillRow(): NotionBillRow {
  return { id: crypto.randomUUID(), cells: { amount: 0 } };
}

function decimalParts(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  return [BigInt(mantissa.replace(".", "")), (mantissa.split(".")[1]?.length ?? 0) - Number(exponent)] as const;
}

function amountCents(value: number, price = 1) {
  const [left, leftScale] = decimalParts(value);
  const [right, rightScale] = decimalParts(price);
  const scale = leftScale + rightScale - 2;
  const product = left * right;
  const sign = product < 0n ? -1n : 1n;
  const absolute = product * sign;
  const factor = 10n ** BigInt(Math.abs(scale));
  const cents = scale > 0 ? sign * ((absolute + factor / 2n) / factor) : product * factor;
  return Number.isSafeInteger(Number(cents)) ? cents : 0n;
}

export function priceBill(bill: NotionBillDocument): NotionBillDocument {
  let total = 0n;
  const rows = bill.rows.map(row => {
    const cents = row.amountManual ? amountCents(Number(row.cells.amount ?? 0))
      : amountCents(Number(row.cells.quantity ?? 0), Number(row.cells.unitPrice ?? 0));
    total += cents;
    return { ...row, cells: { ...row.cells, amount: Number(cents) / 100 } };
  });
  return { ...bill, rows, totalAmountYuan: Number(total) / 100 };
}

export function tagNames(value: string) {
  return [...new Set(value.split(/[,，、\n]/u).map(item => item.trim()).filter(Boolean))];
}

export function billCellValue(type: NotionBillColumn["type"], value: string) {
  if (type === "multi_select") return tagNames(value);
  if (type === "number") {
    const normalized = value.trim().replace(/[,，]/gu, "");
    return normalized && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(normalized) && Number.isFinite(Number(normalized))
      ? Number(normalized) : undefined;
  }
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

export function pasteBillCells(bill: NotionBillDocument, matrix: string[][], firstRow: number, firstColumn: number) {
  const columns = bill.columns.map(column => ({ ...column, options: column.options && [...column.options] }));
  const rows = [...bill.rows];
  matrix.forEach((items, offset) => {
    const index = firstRow + offset;
    const existing = rows[index] ?? newBillRow();
    const row = { ...existing, cells: { ...existing.cells } };
    let pastedAmount: number | undefined;
    let includesFactors = false;
    items.forEach((raw, i) => {
      const column = columns[firstColumn + i];
      if (!column) return;
      const value = billCellValue(column.type, raw);
      if (value === undefined) delete row.cells[column.id];
      else row.cells[column.id] = value;
      if (column.systemKey === "amount") {
        row.amountManual = value !== undefined;
        pastedAmount = typeof value === "number" ? value : undefined;
      }
      if (column.systemKey === "quantity" || column.systemKey === "unitPrice") includesFactors = true;
      if (column.type === "multi_select" || column.type === "select") {
        const tags = Array.isArray(value) ? value : [String(value ?? "").trim()].filter(Boolean);
        column.options = [...new Set([...(column.options ?? []), ...tags])];
      }
    });
    if (pastedAmount !== undefined && includesFactors) {
      row.amountManual = amountCents(pastedAmount) !== amountCents(Number(row.cells.quantity ?? 0), Number(row.cells.unitPrice ?? 0));
    }
    rows[index] = row;
  });
  return priceBill({ ...bill, columns, rows });
}

const titleAliases: Record<string, string> = {
  项目名称: "名称", 品名: "名称", 规格: "规格型号", 金额: "金额(元)", 合价: "金额(元)", "合价(元)": "金额(元)", 单价: "单价(元)"
};

export function importBillCsv(text: string) {
  const [headers, ...rows] = parseSpreadsheet(text, ",");
  if (!headers?.some(header => header.trim())) throw new Error("合同清单缺少可读取的表头");
  if (rows.length > 10000 || headers.length > 100 || rows.some(row => row.length > 100)) {
    throw new Error("合同清单不得超过一万行、一百列");
  }
  const bill = emptyNotionBill();
  const mapped = headers.map(value => {
    const title = value.trim().normalize("NFKC");
    if (!title) return;
    const system = bill.columns.find(column => column.name === (titleAliases[title] ?? title));
    if (system) return system;
    const column: NotionBillColumn = { id: crypto.randomUUID(), name: title, type: "text" };
    bill.columns.push(column);
    return column;
  });
  const matrix = rows.flatMap(row => {
    if (!row.some(value => value.trim())) return [];
    const cells = bill.columns.map(column => row[mapped.findIndex(item => item?.id === column.id)] ?? "");
    if (cells[0] === "合计" && cells.every((value, index) => !value || index === 0 || index === 5)) return [];
    return [cells];
  });
  return pasteBillCells(bill, matrix, 0, 0);
}

export function exportBillCsv(bill: NotionBillDocument) {
  const csvCell = (value: NotionBillRow["cells"][string] | undefined) => {
    let text = Array.isArray(value) ? value.join("、") : String(value ?? "");
    if (typeof value !== "number" && /^[\s]*[=+\-@]|^[\t\r\n]/u.test(text)) text = "'" + text;
    return '"' + text.replace(/"/gu, '""') + '"';
  };
  const rows = [bill.columns.map(column => csvCell(column.name)),
    ...bill.rows.map(row => bill.columns.map(column => csvCell(row.cells[column.id])))];
  return new Blob(["\uFEFF", rows.map(row => row.join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
}
