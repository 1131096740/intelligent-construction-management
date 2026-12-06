export type NotionBillColumnType = "text" | "number" | "select" | "multi_select";
export type NotionBillSystemKey = "name" | "spec" | "unit" | "quantity" | "taxRate" | "unitPriceExclTax" | "unitPriceInclTax"
  | "amountExclTax" | "taxAmount" | "amountInclTax" | "remark";
export interface NotionBillColumn {
  id: string;
  name: string;
  type: NotionBillColumnType;
  options?: string[];
  width?: number;
  locked?: boolean;
  systemKey?: NotionBillSystemKey;
}
export interface NotionBillRow {
  id: string;
  cells: Record<string, string | number | string[]>;
  amountManual?: boolean;
  priceInputMode?: "incl" | "excl";
}
export interface NotionBillDocument {
  columns: NotionBillColumn[];
  rows: NotionBillRow[];
  totalAmountExclTaxYuan: number;
  totalTaxAmountYuan: number;
  totalAmountInclTaxYuan: number;
  totalAmountYuan: number;
}
const systemColumns: readonly [NotionBillSystemKey, string, NotionBillColumnType][] = [
  ["name", "名称", "text"], ["spec", "规格型号", "text"], ["unit", "单位", "text"],
  ["quantity", "数量", "number"], ["taxRate", "税率(%)", "number"],
  ["unitPriceExclTax", "不含税单价(元)", "number"], ["unitPriceInclTax", "含税单价(元)", "number"],
  ["amountExclTax", "不含税合价(元)", "number"], ["taxAmount", "税金(元)", "number"],
  ["amountInclTax", "含税合价(元)", "number"], ["remark", "备注", "text"]
];
const columnTypes = new Set(["text", "number", "select", "multi_select"]);
const invalidIds = new Set(["__proto__", "prototype", "constructor"]);

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function simpleText(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\r\n?/gu, "\n") : "";
}

export const notionBillTaxPresets = [0, 1, 3, 6, 9, 13] as const;

export function readBillTaxRate(value: unknown) {
  const rate = readNotionBillNumber(typeof value === "string" ? value.normalize("NFKC").trim().replace(/%$/u, "") : value);
  return rate !== undefined && rate >= 0 ? rate : undefined;
}

export const notionBillTotalFields: Partial<Record<NotionBillSystemKey,
  "totalAmountExclTaxYuan" | "totalTaxAmountYuan" | "totalAmountInclTaxYuan">> = {
  amountExclTax: "totalAmountExclTaxYuan",
  taxAmount: "totalTaxAmountYuan",
  amountInclTax: "totalAmountInclTaxYuan"
};

export function hasBillPrice({ cells }: Pick<NotionBillRow, "cells">) {
  return ["quantity", "unitPriceExclTax", "unitPriceInclTax", "amountInclTax"].some(key => typeof cells[key] === "number");
}

export function notionBillTaxRates(bill: NotionBillDocument) {
  return [...new Set(bill.rows.flatMap(({ cells }) => typeof cells.taxRate === "number" ? [cells.taxRate] : []))]
    .sort((left, right) => left - right);
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const round4 = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000;

export function notionBillTaxBreakdown(amountInclTax: number, rate: number) {
  const amountExclTax = round2(amountInclTax / (1 + rate / 100));
  return { amountExclTax, taxAmount: round2(amountInclTax - amountExclTax), amountInclTax };
}

export function priceNotionBillRow(row: NotionBillRow): NotionBillRow {
  const cells = { ...row.cells };
  const priceInputMode = row.priceInputMode ?? "incl";
  const rate = readBillTaxRate(cells.taxRate) ?? 0;
  const factor = 1 + rate / 100;
  const incl = priceInputMode === "incl";
  const priceKey = incl ? "unitPriceInclTax" : "unitPriceExclTax";
  const derivedPriceKey = incl ? "unitPriceExclTax" : "unitPriceInclTax";
  const price = readNotionBillNumber(cells[priceKey]);
  const quantity = readNotionBillNumber(cells.quantity);
  const manualAmount = row.amountManual ? readNotionBillNumber(cells.amountInclTax) : undefined;
  delete cells[derivedPriceKey];
  for (const key of Object.keys(notionBillTotalFields)) delete cells[key];
  if (price !== undefined) {
    const derivedPrice = round4(incl ? price / factor : price * factor);
    if (Number.isFinite(derivedPrice)) cells[derivedPriceKey] = derivedPrice;
  }
  const lineAmount = price !== undefined && quantity !== undefined ? round2(quantity * price) : undefined;
  const amount = manualAmount === undefined ? lineAmount : round2(manualAmount);
  if (amount !== undefined) {
    const gross = incl || manualAmount !== undefined ? amount : round2(amount * factor);
    if (Number.isSafeInteger(Math.round(gross * 100))) {
      Object.assign(cells, incl || manualAmount !== undefined ? notionBillTaxBreakdown(gross, rate)
        : { amountExclTax: amount, taxAmount: round2(gross - amount), amountInclTax: gross });
    }
  }
  return { id: row.id, cells, priceInputMode, ...(manualAmount !== undefined ? { amountManual: true } : {}) };
}

export function priceNotionBill(bill: NotionBillDocument): NotionBillDocument {
  const rows = bill.rows.map(priceNotionBillRow);
  const cents = { amountExclTax: 0n, taxAmount: 0n, amountInclTax: 0n };
  for (const { cells } of rows) {
    cents.amountExclTax += BigInt(Math.round(Number(cells.amountExclTax ?? 0) * 100));
    cents.taxAmount += BigInt(Math.round(Number(cells.taxAmount ?? 0) * 100));
    cents.amountInclTax += BigInt(Math.round(Number(cells.amountInclTax ?? 0) * 100));
  }
  return {
    ...bill, rows, totalAmountExclTaxYuan: round2(Number(cents.amountExclTax) / 100),
    totalTaxAmountYuan: round2(Number(cents.taxAmount) / 100), totalAmountInclTaxYuan: round2(Number(cents.amountInclTax) / 100),
    totalAmountYuan: round2(Number(cents.amountInclTax) / 100)
  };
}

const headerAliases: Record<NotionBillSystemKey, readonly string[]> = {
  name: ["名称", "项目名称", "品名"], spec: ["规格型号", "规格"], unit: ["单位"], quantity: ["数量"],
  taxRate: ["税率(%)", "税率", "税率%"],
  unitPriceExclTax: ["不含税单价(元)", "不含税单价"],
  unitPriceInclTax: ["含税单价(元)", "含税单价", "单价(元)", "单价"],
  amountExclTax: ["不含税合价(元)", "不含税合价", "不含税金额(元)", "不含税金额"],
  taxAmount: ["税金(元)", "税金", "税额(元)", "税额"],
  amountInclTax: ["含税合价(元)", "含税合价", "含税金额(元)", "含税金额", "合价(元)", "合价", "金额(元)", "金额"],
  remark: ["备注"]
};

export function notionBillHeaderKey(value: string) {
  const title = value.normalize("NFKC").replace(/\s/gu, "");
  return systemColumns.find(([key]) => headerAliases[key].includes(title))?.[0];
}

export function isNotionBillTotalRow(cells: NotionBillRow["cells"]) {
  return cells.name === "合计" && Object.entries(cells).every(([key, value]) =>
    key === "name" || Object.hasOwn(notionBillTotalFields, key) || value === "");
}

export function importedNotionBillRow(row: NotionBillRow): NotionBillRow {
  const excl = readNotionBillNumber(row.cells.unitPriceExclTax);
  const incl = readNotionBillNumber(row.cells.unitPriceInclTax);
  const amount = readNotionBillNumber(row.cells.amountInclTax);
  const exclusive = excl === undefined ? undefined : priceNotionBillRow({ ...row, priceInputMode: "excl" });
  const inclusive = priceNotionBillRow({ ...row, priceInputMode: "incl" });
  const useExcl = exclusive && (incl === undefined || exclusive.cells.unitPriceInclTax === incl &&
    (inclusive.cells.unitPriceExclTax !== excl || amount !== undefined &&
      inclusive.cells.amountInclTax !== amount && exclusive.cells.amountInclTax === amount));
  const calculated = useExcl ? exclusive : inclusive;
  return {
    ...row, priceInputMode: calculated.priceInputMode,
    ...(amount !== undefined && calculated.cells.amountInclTax !== round2(amount) ? { amountManual: true } : {})
  };
}

export function formatNotionBillMoney(value: number) {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatNotionBillCell(column: NotionBillColumn, value: NotionBillRow["cells"][string] | undefined) {
  if (Array.isArray(value)) return value.join("、");
  if (typeof value === "number" && column.systemKey) {
    if (column.systemKey === "taxRate") return `${value}%`;
    if (notionBillTotalFields[column.systemKey]) return formatNotionBillMoney(value);
    if (column.systemKey === "unitPriceExclTax" || column.systemKey === "unitPriceInclTax") {
      return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    }
  }
  return String(value ?? "");
}

export function defaultNotionBillDocument(): NotionBillDocument {
  return {
    columns: systemColumns.map(([id, name, type]) => ({ id, name, type, systemKey: id, locked: true })),
    rows: [], totalAmountExclTaxYuan: 0, totalTaxAmountYuan: 0, totalAmountInclTaxYuan: 0, totalAmountYuan: 0
  };
}

export function readNotionBillNumber(value: unknown): number | undefined {
  const normalized = typeof value === "string" ? value.normalize("NFKC").trim() : value;
  if (typeof normalized === "number") return Number.isFinite(normalized) ? normalized : undefined;
  if (typeof normalized !== "string" ||
    !/^[-+]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/u.test(normalized)) return;
  const number = Number(normalized.replace(/,/gu, ""));
  return Number.isFinite(number) ? number : undefined;
}

function normalizeCell(value: unknown, type: NotionBillColumnType) {
  if (type === "number") return readNotionBillNumber(value);
  if (type === "multi_select") return Array.isArray(value) ? [...new Set(value.map(simpleText).filter(Boolean))] : undefined;
  if (typeof value === "string" || typeof value === "number" && Number.isFinite(value)) return String(value).trim();
}

function uniqueId(preferred: string, base: string, used: Set<string>) {
  let id = preferred && !invalidIds.has(preferred) && !used.has(preferred) ? preferred : base;
  for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
  used.add(id);
  return id;
}

export function normalizeNotionBill(input: unknown, contractTaxRate?: string): NotionBillDocument {
  const raw = recordValue(input);
  const rawColumns = Array.isArray(raw.columns) ? raw.columns.map(recordValue) : [];
  const legacyKeys: Record<string, string> = { unitPriceInclTax: "unitPrice", amountInclTax: "amount" };
  const legacyDocument = rawColumns.some(item => item.systemKey === "unitPrice" || item.systemKey === "amount");
  const claimed = new Set<string>();
  const used = new Set(systemColumns.map(([id]) => String(id)));
  const bindings = defaultNotionBillDocument().columns.map(column => {
    const available = rawColumns.filter(item => !claimed.has(simpleText(item.id)));
    const matches = (key: string) => available.find(item => item.systemKey === key || !item.systemKey && item.id === key);
    const current = available.find(item => item.systemKey === column.id ||
      !item.systemKey && item.id === column.id && (!legacyDocument || ["name", "spec", "unit", "quantity", "remark"].includes(column.id)));
    const legacyKey = legacyKeys[column.id];
    const legacy = !current && legacyKey ? matches(legacyKey) : undefined;
    const sourceId = simpleText((current || legacy)?.id) || column.id;
    if (current || legacy) claimed.add(sourceId);
    const shadowed = !current && !legacy && rawColumns.some(item => item.id === sourceId);
    return { column, sourceId: shadowed ? undefined : sourceId, legacyId: !current ? simpleText(legacy?.id) || legacyKey : undefined };
  });
  rawColumns.forEach((item, index) => {
    const sourceId = simpleText(item.id);
    const name = simpleText(item.name);
    if (!sourceId || invalidIds.has(sourceId) || claimed.has(sourceId) || !name || item.systemKey) return;
    claimed.add(sourceId);
    const type = columnTypes.has(String(item.type)) ? item.type as NotionBillColumnType : "text";
    const options = Array.isArray(item.options) ? [...new Set(item.options.map(simpleText).filter(Boolean))] : [];
    const width = readNotionBillNumber(item.width);
    const column: NotionBillColumn = {
      id: uniqueId(sourceId, `column-${index + 1}`, used), name, type,
      ...(options.length && (type === "select" || type === "multi_select") ? { options } : {}),
      ...(width !== undefined && width > 0 ? { width } : {})
    };
    bindings.push({ column, sourceId, legacyId: undefined });
  });

  const rowIds = new Set<string>();
  const rows = (Array.isArray(raw.rows) ? raw.rows : []).flatMap((value, index): NotionBillRow[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const row = recordValue(value);
    const values = recordValue(row.cells);
    const cells: NotionBillRow["cells"] = {};
    let migrated = false;
    for (const { column, sourceId, legacyId } of bindings) {
      const id = legacyId && Object.hasOwn(values, legacyId) ? legacyId : sourceId;
      if (!id || !Object.hasOwn(values, id)) continue;
      migrated ||= id === legacyId;
      const cell = column.systemKey === "taxRate" ? readBillTaxRate(values[id]) : normalizeCell(values[id], column.type);
      if (cell !== undefined) cells[column.id] = cell;
    }
    if (migrated && cells.taxRate === undefined && hasBillPrice({ cells })) {
      const taxRate = readBillTaxRate(contractTaxRate);
      if (taxRate !== undefined) cells.taxRate = taxRate;
    }
    const normalizedRow: NotionBillRow = {
      id: uniqueId(simpleText(row.id), `row-${index + 1}`, rowIds), cells,
      ...(row.amountManual === true ? { amountManual: true } : {}),
      ...(row.priceInputMode === "excl" || row.priceInputMode === "incl" ? { priceInputMode: row.priceInputMode } : {})
    };
    if (migrated && row.amountManual !== true && typeof cells.amountInclTax === "number" &&
      (cells.amountInclTax !== 0 || cells.quantity !== undefined && cells.unitPriceInclTax !== undefined)) {
      normalizedRow.amountManual = priceNotionBillRow(normalizedRow).cells.amountInclTax !== cells.amountInclTax;
    }
    return [normalizedRow];
  });
  return priceNotionBill({ ...defaultNotionBillDocument(), columns: bindings.map(({ column }) => column), rows });
}
