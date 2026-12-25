import { getActiveStoreRegistry } from "../../stores/reactive-store";
import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useAuthStore } from "../../auth/auth.store";

export function resolveOptionalAuthUserId(): string | null {
  if (!getActiveStoreRegistry()) return null;
  try {
    return useAuthStore().user?.id ?? null;
  } catch {
    return null;
  }
}

export function parseTableSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const candidate = Array.isArray(context) ? context[0] : context;
  if (!candidate || typeof candidate !== "object" || !("sortBy" in candidate)) {
    return null;
  }
  if (typeof candidate.sortBy !== "string" || !candidate.sortBy) {
    return null;
  }
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

/**
 * 处理 TDesign 默认倒序表头点击 `desc -> undefined -> asc` 循环：
 * 当当前排序就是默认倒序列且 TDesign 发出清空（undefined/null）时，切到同列 asc；
 * 否则在清空时回落到 defaultSort。
 */
export function resolveNextDefaultDescSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (prev.key === defaultSort.key && prev.direction === "desc") {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function compareIsoTimestamp(
  left: string | null | undefined,
  right: string | null | undefined
): number {
  const leftMs = left ? Date.parse(left) : Number.NaN;
  const rightMs = right ? Date.parse(right) : Number.NaN;
  const leftValid = Number.isFinite(leftMs);
  const rightValid = Number.isFinite(rightMs);
  if (leftValid && rightValid) {
    return leftMs - rightMs;
  }
  if (leftValid) return 1;
  if (rightValid) return -1;
  return (left ?? "").localeCompare(right ?? "");
}

export function compareBigIntCents(
  left: string | null | undefined,
  right: string | null | undefined
): number {
  try {
    const a = BigInt((left ?? "0").trim() || "0");
    const b = BigInt((right ?? "0").trim() || "0");
    return a < b ? -1 : a > b ? 1 : 0;
  } catch {
    return (left ?? "").localeCompare(right ?? "");
  }
}

export function compareYuanText(
  left: string | null | undefined,
  right: string | null | undefined
): number {
  const a = Number(left ?? 0);
  const b = Number(right ?? 0);
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return a - b;
  }
  return (left ?? "").localeCompare(right ?? "");
}
