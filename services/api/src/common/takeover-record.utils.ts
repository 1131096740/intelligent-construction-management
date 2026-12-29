import { createHash } from "node:crypto";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";

export const HISTORICAL_EXPENSE_SCENE_KEY = "historical_expense" as const;

export function parseAmountCents(value: unknown): bigint {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error("金额必须是非负的元，最多保留两位小数");
    }
    value = String(value);
  }
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
    throw new Error("金额必须是非负的元，最多保留两位小数");
  }
  const [yuan, cents = ""] = value.trim().split(".");
  const amountCents = BigInt(yuan) * 100n + BigInt((cents + "00").slice(0, 2));
  if (!isWithinPostgresBigIntRange(amountCents)) throw new Error("金额超出系统可保存范围");
  return amountCents;
}

export function parseDateOnly(value: unknown): Date {
  const text = value instanceof Date
    ? value.toISOString().slice(0, 10)
    : typeof value === "string"
      ? value.trim()
      : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error("发生日期必须使用 YYYY-MM-DD");
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new Error("发生日期无效");
  }
  return date;
}

export function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

export function textValue(value: unknown): string | undefined {
  if (isBlank(value)) return undefined;
  return typeof value === "string" ? value.trim() : String(value).trim();
}

export function jsonValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalize(child)])
    );
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

export function fingerprint(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}

export function formatAmountCents(amountCents: bigint | number | string): string {
  const cents = typeof amountCents === "bigint" ? amountCents : BigInt(amountCents);
  const yuan = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, "0");
  return `${yuan}.${fraction}`;
}

export function isHistoricalExpenseTakeoverBatch(
  rows: ReadonlyArray<{ sceneKey?: unknown }> | undefined,
  sceneKeys: unknown
): boolean {
  if (Array.isArray(rows) && rows.length > 0) {
    const keys = rows
      .map((row) => (typeof row.sceneKey === "string" ? row.sceneKey : ""))
      .filter(Boolean);
    if (keys.length > 0) {
      return keys.every((key) => key === HISTORICAL_EXPENSE_SCENE_KEY);
    }
  }
  if (Array.isArray(sceneKeys) && sceneKeys.length > 0) {
    const keys = sceneKeys.filter((key): key is string => typeof key === "string");
    return keys.length > 0 && keys.every((key) => key === HISTORICAL_EXPENSE_SCENE_KEY);
  }
  return false;
}
