import { chinaDateOnly } from "@jiangkong/shared-domain";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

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
 * 避免 `toISOString().slice(0, 10)` 在北京时间 00:00–07:59 期间误返回前一天。
 */
export function utcDateTimeToDateOnly(
  value: string | null | undefined
) {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (DATE_ONLY_PATTERN.test(trimmed)) {
    try {
      return chinaDateOnly(trimmed);
    } catch {
      return "";
    }
  }
  try {
    return chinaDateOnly(trimmed);
  } catch {
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? "" : chinaDateOnly(date);
  }
}
