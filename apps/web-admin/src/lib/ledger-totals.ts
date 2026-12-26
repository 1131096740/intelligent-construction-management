import { centsTextToYuanText, formatYuanDisplay } from "./money";

/** 独立全页台账视口内统一滚动默认最大高度（单滚动容器 + 原生 CSS sticky 表头，移动端随 --jg-visible-height 自适应） */
export const LEDGER_VIEWPORT_MAX_HEIGHT =
  "clamp(260px, calc(var(--jg-visible-height, 100dvh) - 280px), 760px)" as const;

/** 桌面顶栏 52px 下方的表头吸顶配置（历史兼容导出；新台账请优先使用 JgLedgerTable scrollMode="viewport"）。 */
export const LEDGER_STICKY_HEADER_AFFIX = Object.freeze({
  offsetTop: 52,
  zIndex: 8
});

/** 移动端顶栏 56px 对应的表头吸顶配置（仅用于需要显式吸顶的场景）。 */
export const LEDGER_STICKY_HEADER_AFFIX_MOBILE = Object.freeze({
  offsetTop: 56,
  zIndex: 8
});

export const VIRTUAL_SCROLL_THRESHOLD = 60;

/**
 * 在同时启用虚拟滚动 (max-height + threshold: 60) 的表格上，
 * 达到虚拟滚动阈值时由 TDesign 内部固定表头接管；未达阈值时使用页面级 headerAffixedTop 吸顶。
 * 移动端（isCompact = true）下页面滚动容器在 .content 内，默认关闭窗口级吸顶以避免偏移错位。
 */
export function resolveStickyHeaderAffix(
  rowCount: number,
  hasVirtualScroll = false,
  isCompact = false
) {
  if (isCompact) {
    return false as const;
  }
  if (hasVirtualScroll && rowCount >= VIRTUAL_SCROLL_THRESHOLD) {
    return false as const;
  }
  return LEDGER_STICKY_HEADER_AFFIX;
}

/**
 * 将整数分字符串安全解析为 BigInt（无效值返回 null，不参与加总）。
 */
export function parseCentsString(value: string | number | bigint | null | undefined): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? BigInt(value) : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^-?\d+$/u.test(trimmed)) return null;
  try {
    return BigInt(trimmed);
  } catch {
    return null;
  }
}

/**
 * 将展示金额文本（如 "¥12,345.67"、"12,345.6789 元"、"-¥500.00"、"−¥500.00"）精确解析为万分之一元整数 BigInt。
 * 支持最多 4 位小数，严禁经过浮点数；非法、待定、无固定总价或占位文本返回 null。
 *
 * NUM-03 精度红线：对前导近似符 `≈`/`~` 的剥离仅作展示文本容错解析，
 * 严禁用已舍入为 2 位小数的 `≈` 展示文本反算正式业务合计；正式财务合计必须直接聚合原始分值或 4 位原值。
 */
export function parseDisplayAmountToTenThousandths(
  text: string | null | undefined
): bigint | null {
  if (typeof text !== "string") return null;
  const cleaned = text
    .trim()
    .replace(/^[≈~]\s*/u, "")
    .replace(/\u2212/gu, "-")
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1")
    .replace(/元$/u, "");
  if (!cleaned) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d{1,4}))?$/u.exec(cleaned);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const yuan = BigInt(match[2]);
  const frac4 = BigInt((match[3] ?? "").padEnd(4, "0"));
  return sign * (yuan * 10000n + frac4);
}

/**
 * 将展示金额文本（如 "¥12,345.67"、"12,345.67 元"、"-¥500.00"）精确解析为整数分 BigInt。
 * 若包含非零第 3~4 位小数无法精确表示为整数分时返回 null；非法、待定、无固定总价或占位文本返回 null。
 */
export function parseDisplayAmountToCents(text: string | null | undefined): bigint | null {
  const scaled = parseDisplayAmountToTenThousandths(text);
  if (scaled === null || scaled % 100n !== 0n) return null;
  return scaled / 100n;
}

/**
 * 汇总一组整数分字符串，返回精确 BigInt 分值与已计入条数。
 */
export function sumCentsValues(
  values: ReadonlyArray<string | number | bigint | null | undefined>
): { totalCents: bigint; count: number } {
  let totalCents = 0n;
  let count = 0;
  for (const value of values) {
    const parsed = parseCentsString(value);
    if (parsed !== null) {
      totalCents += parsed;
      count += 1;
    }
  }
  return { totalCents, count };
}

/**
 * 汇总一组展示金额文本（最多支持 4 位小数），返回精确 BigInt 万分之一元与已计入条数。
 */
export function sumDisplayAmountsScaled(
  values: ReadonlyArray<string | null | undefined>
): { totalTenThousandths: bigint; count: number } {
  let totalTenThousandths = 0n;
  let count = 0;
  for (const value of values) {
    const parsed = parseDisplayAmountToTenThousandths(value);
    if (parsed !== null) {
      totalTenThousandths += parsed;
      count += 1;
    }
  }
  return { totalTenThousandths, count };
}

/**
 * 汇总一组展示金额文本，返回精确 BigInt 分值与已计入条数。
 */
export function sumDisplayAmounts(
  values: ReadonlyArray<string | null | undefined>
): { totalCents: bigint; count: number } {
  let totalCents = 0n;
  let count = 0;
  for (const value of values) {
    const parsed = parseDisplayAmountToCents(value);
    if (parsed !== null) {
      totalCents += parsed;
      count += 1;
    }
  }
  return { totalCents, count };
}

/**
 * 格式化整数分 BigInt 为标准人民币展示文本（如 "¥12,345.67" 或 "-¥500.00"）。
 */
export function formatCentsBigIntYuan(cents: bigint, prefix = "¥"): string {
  const negative = cents < 0n;
  const absText = (negative ? -cents : cents).toString();
  const formatted = centsTextToYuanText(absText);
  return negative ? `-${prefix}${formatted}` : `${prefix}${formatted}`;
}

/**
 * 格式化万分之一元 BigInt 为人民币展示文本。
 * 复用 `formatYuanDisplay` 的 summary 规则：仅当第 3~4 位全为 0 时收口为 2 位，否则完整保留 4 位。
 */
export function formatTenThousandthsBigIntYuan(units: bigint, prefix = "¥"): string {
  const negative = units < 0n;
  const absDigits = (negative ? -units : units).toString().padStart(5, "0");
  const integerPart = absDigits.slice(0, -4);
  const fracPart = absDigits.slice(-4);
  const decimalText = `${negative && units !== 0n ? "-" : ""}${integerPart}.${fracPart}`;
  return formatYuanDisplay(decimalText, { mode: "summary", currencyPrefix: prefix });
}
