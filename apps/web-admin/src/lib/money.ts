const YUAN_INPUT_PATTERN = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?$/;
const SIGNED_YUAN_INPUT_PATTERN = /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?$/;
const CENTS_TEXT_PATTERN = /^-?\d+$/;
const SPOT_PROCUREMENT_DECIMAL_TEXT_PATTERN = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/;
const SPOT_PROCUREMENT_MAX_INTEGER_DIGITS = 18;
const POSTGRES_BIGINT_MIN = -9_223_372_036_854_775_808n;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;

interface ParsedSpotProcurementDecimal {
  unscaled: bigint;
  scale: number;
}

function normalizeUnsignedDigits(value: string): string {
  return value.replace(/^0+(?=\d)/, "");
}

export function yuanTextToCentsText(value: string): string {
  if (typeof value !== "string" || !YUAN_INPUT_PATTERN.test(value)) {
    throw new Error("金额必须是非负数字，最多保留两位小数");
  }

  const [yuan, fraction = ""] = value.replaceAll(",", "").split(".");
  return normalizeUnsignedDigits(`${yuan}${fraction.padEnd(2, "0")}`);
}

export function signedYuanTextToCentsText(value: string): string {
  if (typeof value !== "string" || !SIGNED_YUAN_INPUT_PATTERN.test(value)) {
    throw new Error("金额必须是数字，最多保留两位小数；承担亏损时可填写负数");
  }

  const negative = value.startsWith("-");
  const unsigned = (negative ? value.slice(1) : value).replaceAll(",", "");
  const [yuan, fraction = ""] = unsigned.split(".");
  const cents = normalizeUnsignedDigits(`${yuan}${fraction.padEnd(2, "0")}`);
  const signedCents = negative && cents !== "0" ? `-${cents}` : cents;
  const amount = BigInt(signedCents);
  if (amount < POSTGRES_BIGINT_MIN || amount > POSTGRES_BIGINT_MAX) {
    throw new Error("金额超出系统可保存范围");
  }
  return signedCents;
}

export function centsTextToYuanText(value: string): string {
  if (typeof value !== "string" || !CENTS_TEXT_PATTERN.test(value)) {
    throw new Error("金额分值必须是十进制整数字符串");
  }

  const negative = value.startsWith("-");
  const digits = normalizeUnsignedDigits(negative ? value.slice(1) : value);
  const padded = digits.padStart(3, "0");
  const yuan = normalizeUnsignedDigits(padded.slice(0, -2));
  const fraction = padded.slice(-2);
  const groupedYuan = yuan.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = negative && digits !== "0" ? "-" : "";

  return `${sign}${groupedYuan}.${fraction}`;
}

/**
 * 将「分」格式化为可供输入框直接编辑的纯十进制「元」文本（不含千分位逗号）。
 */
export function centsTextToInputYuanText(value: string): string {
  return centsTextToYuanText(value).replaceAll(",", "");
}

function parseSpotProcurementDecimalText(
  value: string,
  field: "quantity" | "unitPrice"
): ParsedSpotProcurementDecimal {
  const match = SPOT_PROCUREMENT_DECIMAL_TEXT_PATTERN.exec(value);
  const invalidMessage =
    field === "quantity"
      ? "采购数量必须是大于 0、最多 2 位小数且可保存的普通十进制字符串"
      : "采购单价必须是大于等于 0、最多 2 位小数且可保存的普通十进制字符串";

  if (!match || match[1].length > SPOT_PROCUREMENT_MAX_INTEGER_DIGITS) {
    throw new Error(invalidMessage);
  }

  const fraction = match[2] ?? "";
  const unscaled = BigInt(`${match[1]}${fraction}`);
  if (field === "quantity" && unscaled === 0n) {
    throw new Error(invalidMessage);
  }

  return { unscaled, scale: fraction.length };
}

export function calculateSpotProcurementLineAmountCents(
  quantity: string,
  unitPrice: string
): string {
  const parsedQuantity = parseSpotProcurementDecimalText(quantity, "quantity");
  const parsedUnitPrice = parseSpotProcurementDecimalText(unitPrice, "unitPrice");
  const divisor =
    10n ** BigInt(parsedQuantity.scale + parsedUnitPrice.scale);
  const scaledAmount =
    parsedQuantity.unscaled * parsedUnitPrice.unscaled * 100n;
  const remainder = scaledAmount % divisor;
  let amountCents = scaledAmount / divisor;

  if (remainder * 2n >= divisor) {
    amountCents += 1n;
  }
  if (amountCents > POSTGRES_BIGINT_MAX) {
    throw new Error("采购明细金额超出系统可保存范围");
  }

  return amountCents.toString();
}

const DISPLAY_DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/u;

export interface YuanDisplayOptions {
  /**
   * - `summary`: 2 位小数；若为 4 位域且第 3/4 位含非零有效数字则完整保留 4 位，绝不静默丢精度
   * - `exact`: 保留全部小数位（至少 2 位）
   * - `fixed4`: 固定补足 4 位小数（用于单价/精算/税额纵列对齐）
   */
  mode?: "summary" | "exact" | "fixed4";
  emptyText?: string;
  currencyPrefix?: string;
}

export interface CentsDisplayOptions {
  emptyText?: string;
  currencyPrefix?: string;
}

function groupIntegerDigits(digits: string): string {
  return normalizeUnsignedDigits(digits).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

/**
 * 纯字符串格式化整数分金额（严禁经由 JS number，防超安全整数精度漂移）。
 * 负号统一置于币符前：`-¥1,280.50`。
 */
export function formatCentsDisplay(
  value: string | bigint | null | undefined,
  options: CentsDisplayOptions = {}
): string {
  const { emptyText = "—", currencyPrefix = "¥" } = options;
  if (value === null || value === undefined) {
    return emptyText;
  }
  const trimmed = typeof value === "bigint" ? value.toString() : value.trim();
  if (trimmed === "" || !CENTS_TEXT_PATTERN.test(trimmed)) {
    return emptyText;
  }
  const formatted = centsTextToYuanText(trimmed);
  if (formatted.startsWith("-")) {
    return `-${currencyPrefix}${formatted.slice(1)}`;
  }
  return `${currencyPrefix}${formatted}`;
}

/**
 * 纯字符串格式化元金额（支持 numeric(24,4) 最大 20 位整数 + 4 位小数，严禁经过 JS number）。
 * 负号统一置于币符前：`-¥25.5001`。
 */
export function formatYuanDisplay(
  value: string | null | undefined,
  options: YuanDisplayOptions = {}
): string {
  const { mode = "summary", emptyText = "—", currencyPrefix = "¥" } = options;
  if (value === null || value === undefined) return emptyText;
  const trimmed = value.trim();
  if (!trimmed) return emptyText;

  const match = DISPLAY_DECIMAL_PATTERN.exec(trimmed);
  if (!match) return trimmed;

  const [, rawSign, rawInteger, rawFraction = ""] = match;
  const normalizedInteger = normalizeUnsignedDigits(rawInteger);
  const isZero = normalizedInteger === "0" && /^0*$/u.test(rawFraction);
  const sign = rawSign === "-" && !isZero ? "-" : "";

  let fraction: string;
  if (mode === "fixed4") {
    fraction = rawFraction.length >= 4 ? rawFraction : rawFraction.padEnd(4, "0");
  } else if (mode === "exact") {
    fraction = rawFraction.length >= 2 ? rawFraction : rawFraction.padEnd(2, "0");
  } else {
    // summary: 仅当第 3/4 位全为 0（如 .xx00）时安全收口为 2 位；
    // 一旦存在第 3/4 位非零有效精度，完整保留 4 位避免混合小数位失真。
    if (rawFraction.length <= 2) {
      fraction = rawFraction.padEnd(2, "0");
    } else if (/^0+$/u.test(rawFraction.slice(2))) {
      fraction = rawFraction.slice(0, 2);
    } else {
      fraction = rawFraction.length < 4 ? rawFraction.padEnd(4, "0") : rawFraction;
    }
  }

  return `${sign}${currencyPrefix}${groupIntegerDigits(normalizedInteger)}.${fraction}`;
}

/**
 * 纯 BigInt 十进制字符串求和（支持任意小数位，严禁经过 JS number）。
 * 没有任何有效数字时返回 null。
 */
export function sumDecimalYuanTexts(
  values: ReadonlyArray<string | null | undefined>
): string | null {
  const parsed: Array<{ negative: boolean; intPart: string; fracPart: string }> = [];
  let maxScale = 0;
  for (const raw of values) {
    if (raw === null || raw === undefined) continue;
    const trimmed = raw.trim().replaceAll(",", "");
    if (!trimmed) continue;
    const match = DISPLAY_DECIMAL_PATTERN.exec(trimmed);
    if (!match) continue;
    const [, rawSign, rawInt, rawFrac = ""] = match;
    if (rawFrac.length > maxScale) maxScale = rawFrac.length;
    parsed.push({ negative: rawSign === "-", intPart: rawInt, fracPart: rawFrac });
  }
  if (!parsed.length) return null;

  let sum = 0n;
  for (const item of parsed) {
    const padded = `${item.intPart}${item.fracPart.padEnd(maxScale, "0")}`;
    const scaled = BigInt(padded);
    sum += item.negative ? -scaled : scaled;
  }

  const negative = sum < 0n;
  const absDigits = (negative ? -sum : sum).toString();
  if (maxScale === 0) {
    return `${negative ? "-" : ""}${absDigits}`;
  }
  const paddedAbs = absDigits.padStart(maxScale + 1, "0");
  const intOut = normalizeUnsignedDigits(paddedAbs.slice(0, -maxScale));
  const fracOut = paddedAbs.slice(-maxScale).replace(/0+$/u, "");
  return `${negative ? "-" : ""}${intOut}${fracOut ? `.${fracOut}` : ""}`;
}

export interface PercentDisplayOptions {
  emptyText?: string;
  /**
   * - `fixed2`（默认）：非整数基点固定保留 2 位小数（如 `1350 -> "13.50%"`，`1305 -> "13.05%"`），整数去 `.00`（`1300 -> "13%"`）
   * - `trim`：非整数基点去除末尾多余零（如 `1350 -> "13.5%"`，`1325 -> "13.25%"`），整数同样去 `.00`
   */
  fractionMode?: "fixed2" | "trim";
}

/**
 * 纯 BigInt/整数格式化基点百分比（100 bps = 1%）：
 * 整数自动省略无意义 `.00`（如 `1300 -> "13%"`、`0 -> "0%"`），带小数按模式保留 2 位或精确位（如 `1350 -> "13.50%"`）。
 */
export function formatPercentFromBps(
  bps: number | string | bigint | null | undefined,
  options: PercentDisplayOptions = {}
): string {
  const { emptyText = "—", fractionMode = "fixed2" } = options;
  if (bps === null || bps === undefined) return emptyText;

  let value: bigint;
  if (typeof bps === "bigint") {
    value = bps;
  } else if (typeof bps === "number") {
    if (!Number.isFinite(bps) || !Number.isInteger(bps)) return emptyText;
    value = BigInt(bps);
  } else {
    const trimmed = bps.trim();
    if (!CENTS_TEXT_PATTERN.test(trimmed)) return emptyText;
    value = BigInt(trimmed);
  }

  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const sign = negative && abs !== 0n ? "-" : "";

  if (frac === 0n) {
    return `${sign}${whole.toString()}%`;
  }
  const fracText = frac.toString().padStart(2, "0");
  const normalizedFrac = fractionMode === "trim" ? fracText.replace(/0+$/u, "") : fracText;
  return `${sign}${whole.toString()}.${normalizedFrac}%`;
}
