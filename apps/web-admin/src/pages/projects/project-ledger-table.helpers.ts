import type { TableSort } from "tdesign-vue-next";
import type { RouteLocationRaw } from "vue-router";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";

export function resolveNextProjectTableSort(
  nextSort: TableSort | null | undefined,
  previousSort: PersonalTableSort | null | undefined,
  defaultSort: PersonalTableSort
): PersonalTableSort {
  const candidate = Array.isArray(nextSort) ? nextSort[0] : nextSort;
  if (!candidate || typeof candidate.sortBy !== "string") {
    if (
      previousSort?.key === defaultSort.key &&
      previousSort.direction === "desc" &&
      defaultSort.direction === "desc"
    ) {
      return { key: defaultSort.key, direction: "asc" };
    }
    return { ...defaultSort };
  }
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

export function normalizeSafeInternalPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  return trimmed;
}

export function parseSortableTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseSortableBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

export function parseSortableNumber(value: string | number | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const normalized = value.replaceAll(",", "").trim();
  if (!normalized) return 0;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function compareSortableStrings(a: string | null | undefined, b: string | null | undefined): number {
  return (a ?? "").localeCompare(b ?? "", "zh-CN");
}

export function resolveFinancingQuotaUsageTarget(
  usage: {
    targetPath?: string | null;
    businessType?: string | null;
    businessId?: string | null;
  },
  projectId?: string | null
): RouteLocationRaw | null {
  const explicit = normalizeSafeInternalPath(usage.targetPath);
  if (explicit) return explicit;
  return resolveBusinessRecordRoute(usage.businessType, usage.businessId, {
    projectId: projectId ?? undefined
  });
}

export function resolveCostAttributionRecordTarget(
  record: {
    targetPath?: string | null;
    sourceType?: string | null;
    sourceBusinessId?: string | null;
  },
  projectId?: string | null
): RouteLocationRaw | null {
  const explicit = normalizeSafeInternalPath(record.targetPath);
  if (explicit) return explicit;
  if (!record.sourceType || !record.sourceBusinessId) return null;
  return resolveBusinessRecordRoute(record.sourceType, record.sourceBusinessId, {
    projectId: projectId ?? undefined
  });
}

export function resolveHistoryExpenseRowTarget(
  row: {
    targetPath?: string | null;
    generatedFactId?: string | null;
  },
  scope: {
    scopeKind: "project" | "company";
    projectId?: string | null;
    companyEntityId?: string | null;
  }
): RouteLocationRaw | null {
  const explicit = normalizeSafeInternalPath(row.targetPath);
  if (explicit) return explicit;
  if (!row.generatedFactId) return null;
  if (scope.scopeKind === "company" && scope.companyEntityId?.trim()) {
    return {
      path: "/资金账户",
      query: {
        tab: "company",
        account: `company:${scope.companyEntityId.trim()}`
      }
    };
  }
  if (scope.projectId?.trim()) {
    return {
      path: "/项目经营",
      query: {
        projectId: scope.projectId.trim(),
        tab: "overview"
      }
    };
  }
  return null;
}
