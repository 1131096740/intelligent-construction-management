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
  ["quantity", "数量", "number"], ["taxRate", "税率（%）", "number"],
  ["unitPriceExclTax", "不含税单价（元）", "number"], ["unitPriceInclTax", "含税单价（元）", "number"],
  ["amountExclTax", "不含税合价（元）", "number"], ["taxAmount", "税金（元）", "number"],
  ["amountInclTax", "含税合价（元）", "number"], ["remark", "备注", "text"]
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
export const NOTION_BILL_MAX_SAFE_YUAN = 90_000_000_000_000;
const NON_NEGATIVE_BILL_SYSTEM_KEYS = new Set<NotionBillSystemKey>([
  "quantity", "taxRate", "unitPriceExclTax", "unitPriceInclTax", "amountExclTax", "taxAmount", "amountInclTax"
]);

export function isSafeNotionBillAmount(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= NOTION_BILL_MAX_SAFE_YUAN &&
    Number.isSafeInteger(Math.round(value * 100));
}

export function readBillTaxRate(value: unknown) {
  const rate = readNotionBillNumber(typeof value === "string" ? value.normalize("NFKC").trim().replace(/%$/u, "") : value);
  return rate !== undefined && rate >= 0 && rate <= 100 ? rate : undefined;
}

export const notionBillTotalFields: Partial<Record<NotionBillSystemKey,
  "totalAmountExclTaxYuan" | "totalTaxAmountYuan" | "totalAmountInclTaxYuan">> = {
  amountExclTax: "totalAmountExclTaxYuan",
  taxAmount: "totalTaxAmountYuan",
  amountInclTax: "totalAmountInclTaxYuan"
};

export function hasBillPrice({ cells }: Pick<NotionBillRow, "cells">) {
  return typeof cells.amountInclTax === "number" && isSafeNotionBillAmount(cells.amountInclTax);
}

export function notionBillTaxRates(bill: NotionBillDocument) {
  return [...new Set(bill.rows.flatMap(({ cells }) => typeof cells.taxRate === "number" ? [cells.taxRate] : []))]
    .sort((left, right) => left - right);
}

function parseDecimalNumberScaled(value: number, scale: number): bigint {
  if (!Number.isFinite(value)) return 0n;
  const raw = value.toString().trim().toLowerCase();
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const [mantissa, expPart] = unsigned.split("e");
  const exponent = expPart ? Number(expPart) : 0;
  const [intPart = "0", fracPart = ""] = mantissa.split(".");
  const digits = `${intPart}${fracPart}`.replace(/^0+(?=\d)/u, "") || "0";
  const shift = exponent - fracPart.length + scale;
  let scaled: bigint;
  if (shift >= 0) {
    scaled = BigInt(digits) * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    const num = BigInt(digits);
    const quotient = num / divisor;
    const remainder = num % divisor;
    scaled = remainder * 2n >= divisor ? quotient + 1n : quotient;
  }
  return negative ? -scaled : scaled;
}

function scaledBigIntToNumber(units: bigint, scale: number): number {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const base = 10n ** BigInt(scale);
  const whole = (abs / base).toString();
  const frac = (abs % base).toString().padStart(scale, "0");
  return Number(`${negative ? "-" : ""}${whole}.${frac}`);
}

const round2 = (value: number) => scaledBigIntToNumber(parseDecimalNumberScaled(value, 2), 2);

function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = (absNum + absDen / 2n) / absDen;
  return negative ? -quotient : quotient;
}

export function notionBillTaxBreakdown(amountInclTax: number, rate: number) {
  const grossCents = parseDecimalNumberScaled(amountInclTax, 2);
  const rateScaled4 = parseDecimalNumberScaled(rate, 4);
  const denominator = 1_000_000n + rateScaled4;
  const netCents = divideRoundHalfUp(grossCents * 1_000_000n, denominator);
  const taxCents = grossCents - netCents;
  return {
    amountExclTax: scaledBigIntToNumber(netCents, 2),
    taxAmount: scaledBigIntToNumber(taxCents, 2),
    amountInclTax: scaledBigIntToNumber(grossCents, 2)
  };
}

export function priceNotionBillRow(row: NotionBillRow): NotionBillRow {
  const cells = { ...row.cells };
  const priceInputMode = row.priceInputMode ?? "incl";
  const parsedRate = readBillTaxRate(cells.taxRate);
  if (cells.taxRate !== undefined) {
    if (parsedRate === undefined) delete cells.taxRate;
    else cells.taxRate = parsedRate;
  }
  const rate = parsedRate ?? 0;
  const rateScaled4 = parseDecimalNumberScaled(rate, 4);
  const rateFactorNum = 1_000_000n + rateScaled4;
  const incl = priceInputMode === "incl";
  const priceKey = incl ? "unitPriceInclTax" : "unitPriceExclTax";
  const derivedPriceKey = incl ? "unitPriceExclTax" : "unitPriceInclTax";
  const rawPrice = readNotionBillNumber(cells[priceKey]);
  const price = rawPrice !== undefined && isSafeNotionBillAmount(rawPrice) ? rawPrice : undefined;
  if (rawPrice !== undefined && price === undefined) delete cells[priceKey];
  const rawQuantity = readNotionBillNumber(cells.quantity);
  const quantity = rawQuantity !== undefined && rawQuantity >= 0 && rawQuantity <= NOTION_BILL_MAX_SAFE_YUAN ? rawQuantity : undefined;
  if (rawQuantity !== undefined && quantity === undefined) delete cells.quantity;
  const rawManualAmount = row.amountManual ? readNotionBillNumber(cells.amountInclTax) : undefined;
  const manualAmount = rawManualAmount !== undefined && isSafeNotionBillAmount(rawManualAmount) ? rawManualAmount : undefined;
  delete cells[derivedPriceKey];
  for (const key of Object.keys(notionBillTotalFields)) delete cells[key];
  if (price !== undefined) {
    const priceScaled4 = parseDecimalNumberScaled(price, 4);
    const derivedScaled4 = incl
      ? divideRoundHalfUp(priceScaled4 * 1_000_000n, rateFactorNum)
      : divideRoundHalfUp(priceScaled4 * rateFactorNum, 1_000_000n);
    const derivedPrice = scaledBigIntToNumber(derivedScaled4, 4);
    if (isSafeNotionBillAmount(derivedPrice)) cells[derivedPriceKey] = derivedPrice;
  }
  const lineAmountCents =
    price !== undefined && quantity !== undefined
      ? divideRoundHalfUp(
          parseDecimalNumberScaled(quantity, 4) * parseDecimalNumberScaled(price, 4),
          1_000_000n
        )
      : undefined;
  const amountCents =
    manualAmount === undefined
      ? lineAmountCents
      : parseDecimalNumberScaled(manualAmount, 2);
  const amount = amountCents === undefined ? undefined : scaledBigIntToNumber(amountCents, 2);
  if (amount !== undefined && amountCents !== undefined && isSafeNotionBillAmount(amount)) {
    const grossCents =
      incl || manualAmount !== undefined
        ? amountCents
        : divideRoundHalfUp(amountCents * rateFactorNum, 1_000_000n);
    const gross = scaledBigIntToNumber(grossCents, 2);
    if (isSafeNotionBillAmount(gross)) {
      Object.assign(
        cells,
        incl || manualAmount !== undefined
          ? notionBillTaxBreakdown(gross, rate)
          : {
              amountExclTax: amount,
              taxAmount: scaledBigIntToNumber(grossCents - amountCents, 2),
              amountInclTax: gross
            }
      );
    }
  }
  return { id: row.id, cells, priceInputMode, ...(manualAmount !== undefined ? { amountManual: true } : {}) };
}

export function priceNotionBill(bill: NotionBillDocument): NotionBillDocument {
  const rows = bill.rows.map(priceNotionBillRow);
  const cents = { amountExclTax: 0n, taxAmount: 0n, amountInclTax: 0n };
  for (const { cells } of rows) {
    if (typeof cells.amountExclTax === "number" && isSafeNotionBillAmount(cells.amountExclTax)) {
      cents.amountExclTax += parseDecimalNumberScaled(cells.amountExclTax, 2);
    }
    if (typeof cells.taxAmount === "number" && isSafeNotionBillAmount(cells.taxAmount)) {
      cents.taxAmount += parseDecimalNumberScaled(cells.taxAmount, 2);
    }
    if (typeof cells.amountInclTax === "number" && isSafeNotionBillAmount(cells.amountInclTax)) {
      cents.amountInclTax += parseDecimalNumberScaled(cells.amountInclTax, 2);
    }
  }
  const maxCents = BigInt(NOTION_BILL_MAX_SAFE_YUAN) * 100n;
  const safeYuan = (value: bigint) =>
    value >= 0n && value <= maxCents ? scaledBigIntToNumber(value, 2) : 0;
  const totalAmountInclTaxYuan = safeYuan(cents.amountInclTax);
  return {
    ...bill, rows,
    totalAmountExclTaxYuan: safeYuan(cents.amountExclTax),
    totalTaxAmountYuan: safeYuan(cents.taxAmount),
    totalAmountInclTaxYuan,
    totalAmountYuan: totalAmountInclTaxYuan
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

function addThousandsSeparators(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

function formatScaledDecimal(
  value: number,
  minFractionDigits: number,
  maxFractionDigits: number
): string {
  if (!Number.isFinite(value)) return "";
  const scaled = parseDecimalNumberScaled(value, maxFractionDigits);
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const base = 10n ** BigInt(maxFractionDigits);
  const whole = addThousandsSeparators((abs / base).toString());
  if (maxFractionDigits <= 0) {
    return `${negative ? "-" : ""}${whole}`;
  }
  let frac = (abs % base).toString().padStart(maxFractionDigits, "0");
  while (frac.length > minFractionDigits && frac.endsWith("0")) {
    frac = frac.slice(0, -1);
  }
  return `${negative ? "-" : ""}${whole}${frac.length > 0 ? `.${frac}` : ""}`;
}

export function formatNotionBillMoney(value: number) {
  return formatScaledDecimal(value, 2, 2);
}

export function formatNotionBillCell(column: NotionBillColumn, value: NotionBillRow["cells"][string] | undefined) {
  if (Array.isArray(value)) return value.join("、");
  if (typeof value === "number" && column.systemKey) {
    if (column.systemKey === "taxRate") return `${value}%`;
    if (notionBillTotalFields[column.systemKey]) return formatNotionBillMoney(value);
    if (column.systemKey === "unitPriceExclTax" || column.systemKey === "unitPriceInclTax") {
      return formatScaledDecimal(value, 2, 4);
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

function normalizeSystemNumber(value: unknown, systemKey: NotionBillSystemKey) {
  if (systemKey === "taxRate") return readBillTaxRate(value);
  const parsed = readNotionBillNumber(value);
  if (parsed === undefined || parsed < 0) return undefined;
  if (systemKey === "quantity") return parsed <= NOTION_BILL_MAX_SAFE_YUAN ? parsed : undefined;
  return isSafeNotionBillAmount(parsed) ? parsed : undefined;
}

export function validateNotionBillInput(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  const raw = recordValue(input);
  const rawColumns = Array.isArray(raw.columns) ? raw.columns.map(recordValue) : [];
  const rawRows = Array.isArray(raw.rows) ? raw.rows : [];
  const keyToIds = new Map<NotionBillSystemKey, string[]>();
  const legacyKeys: Partial<Record<NotionBillSystemKey, string>> = { unitPriceInclTax: "unitPrice", amountInclTax: "amount" };
  for (const [key] of systemColumns) {
    const ids = new Set<string>();
    const shadowedByCustom = rawColumns.some(column => simpleText(column.id) === key && !column.systemKey && Boolean(simpleText(column.name)));
    if (!shadowedByCustom) ids.add(key);
    if (legacyKeys[key]) {
      const legacyKey = legacyKeys[key]!;
      const legacyShadowed = rawColumns.some(column => simpleText(column.id) === legacyKey && !column.systemKey && Boolean(simpleText(column.name)));
      if (!legacyShadowed) ids.add(legacyKey);
    }
    for (const column of rawColumns) {
      const id = simpleText(column.id);
      if (!id) continue;
      if (column.systemKey === key || (legacyKeys[key] && column.systemKey === legacyKeys[key])) ids.add(id);
    }
    keyToIds.set(key, [...ids]);
  }
  let totalInclCents = 0n;
  const maxCents = BigInt(NOTION_BILL_MAX_SAFE_YUAN) * 100n;
  for (const value of rawRows) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const row = recordValue(value);
    const cells = recordValue(row.cells);
    for (const key of NON_NEGATIVE_BILL_SYSTEM_KEYS) {
      const ids = keyToIds.get(key) ?? [key];
      for (const id of ids) {
        if (!Object.hasOwn(cells, id)) continue;
        const cell = cells[id];
        if (cell === undefined || cell === null || (typeof cell === "string" && !cell.trim())) continue;
        if (key === "taxRate") {
          const rawRate = readNotionBillNumber(typeof cell === "string" ? cell.normalize("NFKC").trim().replace(/%$/u, "") : cell);
          if (rawRate === undefined || rawRate < 0 || rawRate > 100) {
            return "合同清单中的税率必须在 0% 到 100% 之间";
          }
          continue;
        }
        const parsed = readNotionBillNumber(cell);
        if (parsed === undefined) continue;
        if (parsed < 0) return "合同清单中的数量、单价和金额不能为负数";
        if (key === "quantity" ? parsed > NOTION_BILL_MAX_SAFE_YUAN : !isSafeNotionBillAmount(parsed)) {
          return "合同清单中的金额超出系统允许的安全上限，请核对后重试";
        }
      }
    }
    const readFirst = (key: NotionBillSystemKey) => {
      for (const id of keyToIds.get(key) ?? [key]) {
        if (!Object.hasOwn(cells, id)) continue;
        const parsed = readNotionBillNumber(cells[id]);
        if (parsed !== undefined) return parsed;
      }
      return undefined;
    };
    const rate = readBillTaxRate((keyToIds.get("taxRate") ?? ["taxRate"]).map(id => cells[id]).find(item => item !== undefined && item !== "")) ?? 0;
    const qty = readFirst("quantity");
    const priceMode = row.priceInputMode === "excl" ? "excl" : "incl";
    const price = priceMode === "excl" ? readFirst("unitPriceExclTax") : readFirst("unitPriceInclTax");
    const manualAmount = row.amountManual === true ? readFirst("amountInclTax") : undefined;
    const lineAmount = manualAmount !== undefined ? round2(manualAmount)
      : qty !== undefined && price !== undefined ? round2(qty * price) : undefined;
    if (lineAmount !== undefined) {
      const gross = priceMode === "excl" && manualAmount === undefined ? round2(lineAmount * (1 + rate / 100)) : lineAmount;
      if (!isSafeNotionBillAmount(lineAmount) || !isSafeNotionBillAmount(gross)) {
        return "合同清单中的金额超出系统允许的安全上限，请核对后重试";
      }
      totalInclCents += BigInt(Math.round(gross * 100));
      if (totalInclCents > maxCents) {
        return "合同清单总金额超出系统允许的安全上限，请核对后重试";
      }
    }
  }
  return null;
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
      const cell = column.systemKey && NON_NEGATIVE_BILL_SYSTEM_KEYS.has(column.systemKey)
        ? normalizeSystemNumber(values[id], column.systemKey)
        : normalizeCell(values[id], column.type);
      if (cell !== undefined) cells[column.id] = cell;
    }
    const legacyPriced = hasBillPrice({ cells }) ||
      (typeof cells.quantity === "number" && (typeof cells.unitPriceInclTax === "number" || typeof cells.unitPriceExclTax === "number"));
    if (migrated && cells.taxRate === undefined && legacyPriced) {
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
