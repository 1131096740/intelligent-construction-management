import { chinaDateOnly } from "@jiangkong/shared-domain";

const BEIJING_TIME_ZONE = "Asia/Shanghai";
const SLASH_DATE_PATTERN = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const OFFSET_FREE_DATETIME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?$/u;

export interface BeijingDateTimeParts {
  date: string;
  time: string;
  full: string;
  rawIso: string;
}

function parseInstant(value: string | Date): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (ISO_DATE_PATTERN.test(trimmed)) {
    const parsed = new Date(`${trimmed}T00:00:00.000+08:00`);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  const slashMatch = SLASH_DATE_PATTERN.exec(trimmed);
  if (slashMatch) {
    const year = slashMatch[1];
    const month = slashMatch[2].padStart(2, "0");
    const day = slashMatch[3].padStart(2, "0");
    const parsed = new Date(`${year}-${month}-${day}T00:00:00.000+08:00`);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  const offsetFree = OFFSET_FREE_DATETIME_PATTERN.exec(trimmed);
  if (offsetFree) {
    const [, day, hour, minute, second = "00", ms = ""] = offsetFree;
    const parsed = new Date(`${day}T${hour}:${minute}:${second}${ms}+08:00`);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function formatBeijingParts(date: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: BEIJING_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second
  };
}

/**
 * 将日期或时间戳统一格式化为北京时间日期 `YYYY-MM-DD`。
 * 严禁对 ISO UTC 串做 `.slice(0, 10)` 硬截，避免 `T16:00:00.000Z` 跨日少一天。
 */
export function formatBeijingDate(
  value: string | Date | null | undefined,
  emptyText = "—"
): string {
  if (value === null || value === undefined) return emptyText;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return emptyText;
    const slashMatch = SLASH_DATE_PATTERN.exec(trimmed);
    if (slashMatch) {
      const normalized = `${slashMatch[1]}-${slashMatch[2].padStart(2, "0")}-${slashMatch[3].padStart(2, "0")}`;
      try {
        return chinaDateOnly(normalized);
      } catch {
        return trimmed;
      }
    }
    try {
      return chinaDateOnly(trimmed);
    } catch {
      const instant = parseInstant(trimmed);
      if (!instant) return trimmed;
      const parts = formatBeijingParts(instant);
      return `${parts.year}-${parts.month}-${parts.day}`;
    }
  }

  if (!Number.isFinite(value.getTime())) return emptyText;
  return chinaDateOnly(value);
}

/**
 * 显式锁定 `Asia/Shanghai` 输出北京时间字符串，不依赖浏览器本地时区。
 */
export function formatBeijingDateTime(
  value: string | Date | null | undefined,
  options: { seconds?: boolean; emptyText?: string } = {}
): string {
  const { seconds = false, emptyText = "—" } = options;
  if (value === null || value === undefined) return emptyText;
  const raw = typeof value === "string" ? value.trim() : value;
  if (typeof raw === "string" && !raw) return emptyText;

  const instant = parseInstant(raw);
  if (!instant) return typeof raw === "string" ? raw : emptyText;

  const parts = formatBeijingParts(instant);
  const time = seconds
    ? `${parts.hour}:${parts.minute}:${parts.second}`
    : `${parts.hour}:${parts.minute}`;
  return `${parts.year}-${parts.month}-${parts.day} ${time}`;
}

/**
 * 获取当前北京时间日期 `YYYY-MM-DD`，避免 00:00-08:00 间 `toISOString().slice(0, 10)` 返回昨天。
 */
export function todayBeijingDate(now: Date = new Date()): string {
  return chinaDateOnly(now);
}

/**
 * 显式锁定 `Asia/Shanghai` 输出北京时间时分（或时分秒），不依赖浏览器本地时区。
 */
export function formatBeijingTime(
  value: string | Date | null | undefined,
  options: { seconds?: boolean; emptyText?: string } = {}
): string {
  const { seconds = false, emptyText = "—" } = options;
  if (value === null || value === undefined) return emptyText;
  const raw = typeof value === "string" ? value.trim() : value;
  if (typeof raw === "string" && !raw) return emptyText;

  const instant = parseInstant(raw);
  if (!instant) return typeof raw === "string" ? raw : emptyText;

  const parts = formatBeijingParts(instant);
  return seconds
    ? `${parts.hour}:${parts.minute}:${parts.second}`
    : `${parts.hour}:${parts.minute}`;
}

/**
 * 格式化审批流程图节点时间（按北京时间 Asia/Shanghai 与参照时刻比较）：
 * - 同日：`今天 HH:mm`
 * - 同年跨日：`MM-DD HH:mm`
 * - 跨年：`YYYY-MM-DD HH:mm`
 * 无效或空时间返回 `emptyText`（默认 `—`）。
 */
export function formatBeijingNodeTimestamp(
  value: string | Date | null | undefined,
  options: { now?: Date; emptyText?: string } = {}
): string {
  const { now = new Date(), emptyText = "—" } = options;
  if (value === null || value === undefined) return emptyText;
  const raw = typeof value === "string" ? value.trim() : value;
  if (typeof raw === "string" && !raw) return emptyText;

  const instant = parseInstant(raw);
  if (!instant) return emptyText;

  const targetParts = formatBeijingParts(instant);
  const nowInstant = Number.isFinite(now.getTime()) ? now : new Date();
  const nowParts = formatBeijingParts(nowInstant);
  const hm = `${targetParts.hour}:${targetParts.minute}`;

  if (
    targetParts.year === nowParts.year &&
    targetParts.month === nowParts.month &&
    targetParts.day === nowParts.day
  ) {
    return `今天 ${hm}`;
  }
  if (targetParts.year === nowParts.year) {
    return `${targetParts.month}-${targetParts.day} ${hm}`;
  }
  return `${targetParts.year}-${targetParts.month}-${targetParts.day} ${hm}`;
}

/**
 * 拆分北京时间的日期与时分秒，并保留原始 ISO UTC 字符串供审计 Tooltip / 追溯详情 / 导出对账。
 */
export function splitBeijingDateTime(
  value: string | Date | null | undefined
): BeijingDateTimeParts | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === "string" ? value.trim() : value;
  if (typeof raw === "string" && !raw) return null;

  const instant = parseInstant(raw);
  if (!instant) return null;

  const parts = formatBeijingParts(instant);
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const rawIso =
    typeof raw === "string" && /Z|[+-]\d{2}:?\d{2}$/iu.test(raw)
      ? raw
      : instant.toISOString();

  return {
    date,
    time,
    full: `${date} ${time}`,
    rawIso
  };
}
