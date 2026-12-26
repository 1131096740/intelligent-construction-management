const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/u;
const CENTS_PATTERN = /^(-?)(\d+)$/u;
const SCIENTIFIC_PATTERN = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/u;

export type JgAmountUnit = "yuan" | "cents" | "wan";
export type JgAmountTone = "neutral" | "auto" | "inflow" | "outflow" | "risk";
export type JgAmountSize = "body" | "summary" | "hero";

export interface JgAmountFormatOptions {
  value?: string | number | bigint | null;
  cents?: string | number | bigint | null;
  unit?: JgAmountUnit;
  prefix?: string;
  hideSymbol?: boolean;
  emptyText?: string;
}

export interface JgAmountView {
  displayText: string;
  exactText: string;
  signText: string;
  symbolText: string;
  numberText: string;
  integerText: string;
  fractionText: string;
  suffixText: string;
  hasSubCentPrecision: boolean;
  isZero: boolean;
  isNegative: boolean;
  isEmpty: boolean;
  tooltipText: string | undefined;
  copyValue: string | undefined;
}

const VISUAL_MINUS = "\u2212";

function stripLeadingZeros(digits: string): string {
  return digits.replace(/^0+(?=\d)/u, "") || "0";
}

function groupDigits(digits: string): string {
  return stripLeadingZeros(digits).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

function expandScientificNotation(raw: string): string {
  const match = SCIENTIFIC_PATTERN.exec(raw);
  if (!match) return raw;
  const [, sign, intPart, fracPart = "", expRaw] = match;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 64) return raw;
  const digits = `${intPart}${fracPart}`;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

function normalizeRawValue(raw: string | number | bigint | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "bigint") return raw.toString();
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return "";
    return expandScientificNotation(String(raw));
  }
  return expandScientificNotation(raw.trim().replaceAll(",", ""));
}

function makeEmptyView(emptyText: string): JgAmountView {
  return {
    displayText: emptyText,
    exactText: emptyText,
    signText: "",
    symbolText: "",
    numberText: emptyText,
    integerText: emptyText,
    fractionText: "",
    suffixText: "",
    hasSubCentPrecision: false,
    isZero: false,
    isNegative: false,
    isEmpty: true,
    tooltipText: undefined,
    copyValue: undefined
  };
}

function makeRawFallbackView(raw: string): JgAmountView {
  return {
    displayText: raw,
    exactText: raw,
    signText: "",
    symbolText: "",
    numberText: raw,
    integerText: raw,
    fractionText: "",
    suffixText: "",
    hasSubCentPrecision: false,
    isZero: false,
    isNegative: false,
    isEmpty: false,
    tooltipText: undefined,
    copyValue: raw
  };
}

function formatCentsString(raw: string, symbol: string, emptyText: string): JgAmountView {
  if (!raw) return makeEmptyView(emptyText);
  const match = CENTS_PATTERN.exec(raw);
  if (!match) {
    return makeRawFallbackView(raw);
  }
  const [, rawSign, rawDigits] = match;
  const normalized = stripLeadingZeros(rawDigits);
  const isZero = normalized === "0";
  const isNegative = rawSign === "-" && !isZero;
  const padded = normalized.padStart(3, "0");
  const intPart = stripLeadingZeros(padded.slice(0, -2));
  const fracPart = padded.slice(-2);
  const visualSign = isNegative ? VISUAL_MINUS : "";
  const asciiSign = isNegative ? "-" : "";
  const integerText = groupDigits(intPart);
  const fractionText = `.${fracPart}`;
  const numberText = `${integerText}${fractionText}`;
  const displayText = `${visualSign}${symbol}${numberText}`;
  return {
    displayText,
    exactText: displayText,
    signText: visualSign,
    symbolText: symbol,
    numberText,
    integerText,
    fractionText,
    suffixText: "",
    hasSubCentPrecision: false,
    isZero,
    isNegative,
    isEmpty: false,
    tooltipText: undefined,
    copyValue: `${asciiSign}${intPart}.${fracPart}`
  };
}

function formatWanFromYuanString(
  raw: string,
  exactPrefix: string,
  symbol: string,
  emptyText: string
): JgAmountView {
  if (!raw) return makeEmptyView(emptyText);
  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    return makeRawFallbackView(raw);
  }

  const [, rawSign, rawInteger, rawFraction = ""] = match;
  const normalizedInteger = stripLeadingZeros(rawInteger);
  const isZero = normalizedInteger === "0" && /^0*$/u.test(rawFraction);
  const isNegative = rawSign === "-" && !isZero;
  const visualSign = isNegative ? VISUAL_MINUS : "";
  const asciiSign = isNegative ? "-" : "";

  const hasSubCent = rawFraction.length > 2 && !/^0+$/u.test(rawFraction.slice(2));
  const exactFrac = hasSubCent
    ? (rawFraction.length < 4 ? rawFraction.padEnd(4, "0") : rawFraction)
    : (rawFraction.length <= 2 ? rawFraction.padEnd(2, "0") : rawFraction.slice(0, 2));
  const exactText = `${visualSign}${exactPrefix}${groupDigits(normalizedInteger)}.${exactFrac}`;

  // 1 万 = 10,000 元，保留 2 位小数即按 100 元（0.01 万）做纯 BigInt 四舍五入，零浮点误差
  const unscaled = BigInt(`${normalizedInteger}${rawFraction}`);
  const divisor = 100n * (10n ** BigInt(rawFraction.length));
  const quotient = unscaled / divisor;
  const remainder = unscaled % divisor;
  const roundedHundredths = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const roundedStr = roundedHundredths.toString().padStart(3, "0");
  const roundedInt = stripLeadingZeros(roundedStr.slice(0, -2));
  const roundedFrac = roundedStr.slice(-2);
  const displaySign = roundedHundredths === 0n ? "" : visualSign;
  const integerText = groupDigits(roundedInt);
  const fractionText = `.${roundedFrac}`;
  const suffixText = "万";
  const numberText = `${integerText}${fractionText}`;
  const displayText = `${displaySign}${symbol}${numberText}${suffixText}`;

  return {
    displayText,
    exactText,
    signText: displaySign,
    symbolText: symbol,
    numberText,
    integerText,
    fractionText,
    suffixText,
    hasSubCentPrecision: false,
    isZero,
    isNegative,
    isEmpty: false,
    tooltipText: isZero ? undefined : `精确金额：${exactText}`,
    copyValue: `${asciiSign}${normalizedInteger}.${exactFrac}`
  };
}

function formatWanFromCentsString(
  raw: string,
  exactPrefix: string,
  symbol: string,
  emptyText: string
): JgAmountView {
  if (!raw) return makeEmptyView(emptyText);
  const match = CENTS_PATTERN.exec(raw);
  if (!match) {
    return makeRawFallbackView(raw);
  }
  const [, rawSign, rawDigits] = match;
  const normalized = stripLeadingZeros(rawDigits);
  const isZero = normalized === "0";
  const isNegative = rawSign === "-" && !isZero;
  const padded = normalized.padStart(3, "0");
  const yuanInt = stripLeadingZeros(padded.slice(0, -2));
  const yuanFrac = padded.slice(-2);
  return formatWanFromYuanString(
    `${isNegative ? "-" : ""}${yuanInt}.${yuanFrac}`,
    exactPrefix,
    symbol,
    emptyText
  );
}

/**
 * 纯 BigInt/字符串格式化金额视图：
 * - 尾零统一收口为 2 位千分位（如 `¥1,320,000.00`）；
 * - 若第 3/4 位含非零厘/毫，展示四舍五入后的 2 位值并标记 `hasSubCentPrecision: true`（由 UI 加 `≈` 微标 + tooltip 展示完整精度）；
 * - 支持 `unit="wan"` 纯 BigInt 万元 2 位小数格式化（如 `1320000` -> `132.00万`）与 `hideSymbol` 隐藏货币符号；
 * - 零值强制 `isZero: true`，负零统一归一化为正零 `¥0.00`。
 */
export function resolveJgAmountView(options: JgAmountFormatOptions): JgAmountView {
  const prefix = options.prefix ?? "¥";
  const symbol = options.hideSymbol ? "" : prefix;
  const emptyText = options.emptyText ?? "—";
  const hasCentsProp = options.cents !== undefined;
  const raw = normalizeRawValue(hasCentsProp ? options.cents : options.value);

  if (!raw) return makeEmptyView(emptyText);

  if (options.unit === "wan") {
    return hasCentsProp
      ? formatWanFromCentsString(raw, prefix, symbol, emptyText)
      : formatWanFromYuanString(raw, prefix, symbol, emptyText);
  }

  const unit: JgAmountUnit = hasCentsProp ? "cents" : (options.unit ?? "yuan");

  if (unit === "cents") {
    return formatCentsString(raw, symbol, emptyText);
  }

  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    return makeRawFallbackView(raw);
  }

  const [, rawSign, rawInteger, rawFraction = ""] = match;
  const normalizedInteger = stripLeadingZeros(rawInteger);
  const isZero = normalizedInteger === "0" && /^0*$/u.test(rawFraction);
  const isNegative = rawSign === "-" && !isZero;
  const visualSign = isNegative ? VISUAL_MINUS : "";
  const asciiSign = isNegative ? "-" : "";

  const hasSubCentPrecision = rawFraction.length > 2 && !/^0+$/u.test(rawFraction.slice(2));

  if (!hasSubCentPrecision) {
    const frac2 = rawFraction.length <= 2 ? rawFraction.padEnd(2, "0") : rawFraction.slice(0, 2);
    const integerText = groupDigits(normalizedInteger);
    const fractionText = `.${frac2}`;
    const numberText = `${integerText}${fractionText}`;
    const displayText = `${visualSign}${symbol}${numberText}`;
    return {
      displayText,
      exactText: displayText,
      signText: visualSign,
      symbolText: symbol,
      numberText,
      integerText,
      fractionText,
      suffixText: "",
      hasSubCentPrecision: false,
      isZero,
      isNegative,
      isEmpty: false,
      tooltipText: undefined,
      copyValue: `${asciiSign}${normalizedInteger}.${frac2}`
    };
  }

  const exactFrac = rawFraction.length < 4 ? rawFraction.padEnd(4, "0") : rawFraction;
  const exactText = `${visualSign}${symbol}${groupDigits(normalizedInteger)}.${exactFrac}`;

  const unscaled = BigInt(`${normalizedInteger}${exactFrac}`);
  const divisor = 10n ** BigInt(exactFrac.length - 2);
  const quotient = unscaled / divisor;
  const remainder = unscaled % divisor;
  const roundedCents = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const roundedStr = roundedCents.toString().padStart(3, "0");
  const roundedInt = stripLeadingZeros(roundedStr.slice(0, -2));
  const roundedFrac = roundedStr.slice(-2);
  const displaySign = roundedCents === 0n ? "" : visualSign;
  const integerText = groupDigits(roundedInt);
  const fractionText = `.${roundedFrac}`;
  const numberText = `${integerText}${fractionText}`;
  const displayText = `${displaySign}${symbol}${numberText}`;

  return {
    displayText,
    exactText,
    signText: displaySign,
    symbolText: symbol,
    numberText,
    integerText,
    fractionText,
    suffixText: "",
    hasSubCentPrecision: true,
    isZero: false,
    isNegative,
    isEmpty: false,
    tooltipText: `精确金额：${exactText}`,
    copyValue: `${asciiSign}${normalizedInteger}.${exactFrac}`
  };
}

export function resolveJgAmountSizeClass(size?: JgAmountSize): string | undefined {
  if (!size) return undefined;
  return `jg-amount--size-${size}`;
}

export function resolveJgAmountToneClass(
  view: JgAmountView,
  tone: JgAmountTone = "neutral"
): string {
  if (view.isEmpty || view.isZero) {
    return "jg-amount--zero";
  }
  if (tone === "risk") return "jg-amount--risk";
  if (tone === "inflow") return "jg-amount--inflow";
  if (tone === "outflow") return "jg-amount--outflow";
  if (tone === "auto") {
    return view.isNegative ? "jg-amount--risk" : "jg-amount--neutral";
  }
  return "jg-amount--neutral";
}
