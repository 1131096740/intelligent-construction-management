import { centsTextToYuanText } from "./money";

/** 独立全页台账视口内统一滚动默认最大高度（单滚动容器 + 原生 CSS sticky 表头） */
export const LEDGER_VIEWPORT_MAX_HEIGHT = "clamp(380px, calc(100vh - 280px), 760px)" as const;

/** 顶栏 52px 下方的表头吸顶配置（历史兼容导出；新台账请优先使用 JgLedgerTable scrollMode="viewport"）。 */
export const LEDGER_STICKY_HEADER_AFFIX = Object.freeze({
  offsetTop: 52,
  zIndex: 8
});

export const VIRTUAL_SCROLL_THRESHOLD = 60;

/**
 * 在同时启用虚拟滚动 (max-height + threshold: 60) 的表格上，
 * 达到虚拟滚动阈值时由 TDesign 内部固定表头接管；未达阈值时使用页面级 headerAffixedTop 吸顶。
 */
export function resolveStickyHeaderAffix(rowCount: number, hasVirtualScroll = false) {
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
 * 将展示金额文本（如 "¥12,345.67"、"12,345.67 元"、"-¥500.00"）精确解析为整数分 BigInt。
 * 非法、待定、无固定总价或占位文本返回 null。
 */
export function parseDisplayAmountToCents(text: string | null | undefined): bigint | null {
  if (typeof text !== "string") return null;
  const cleaned = text
    .trim()
    .replace(/[,，\s]/gu, "")
    .replace(/([+-]?)[¥￥]/u, "$1")
    .replace(/元$/u, "");
  if (!cleaned) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/u.exec(cleaned);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const yuan = BigInt(match[2]);
  const fen = BigInt((match[3] ?? "").padEnd(2, "0"));
  return sign * (yuan * 100n + fen);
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
