import { chinaDateOnly } from "@jiangkong/shared-domain";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_DATE_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}/u;

export function dateOnlyToUtcMidnightIso(value: string) {
  if (!DATE_ONLY_PATTERN.test(value)) {
    throw new Error("日期格式不正确");
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error("日期格式不正确");
  }
  return `${value}T00:00:00.000Z`;
}

/**
 * 将后端返回的 ISO 时间戳或日期串按北京时间（Asia/Shanghai）转换为 `YYYY-MM-DD`，
 * 避免 `toISOString().slice(0, 10)` 在北京时间 00:00–07:59 期间误返回前一天，
 * 且严格拒收如 `2026-02-30` / `2026-02-30T00:00:00.000Z` 等非法 ISO 日期（不交给 V8 `new Date` 静默进位）。
 */
export function utcDateTimeToDateOnly(
  value: string | null | undefined
) {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return chinaDateOnly(trimmed);
  } catch {
    if (ISO_DATE_PREFIX_PATTERN.test(trimmed)) {
      // 兼容数据库可能返回的 >3 位小数微秒时间戳（如 `.123456Z`），仍经 chinaDateOnly 严格校验日期合法性
      const normalizedIso = trimmed.replace(
        /(\.\d{3})\d+(?=Z|[+-]\d{2}:?\d{2}$|$)/iu,
        "$1"
      );
      if (normalizedIso !== trimmed) {
        try {
          return chinaDateOnly(normalizedIso);
        } catch {
          return "";
        }
      }
      return "";
    }
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? "" : chinaDateOnly(date);
  }
}
