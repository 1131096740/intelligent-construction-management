import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type {
  ClearingCaseReadModel,
  ClearingEventReadModel
} from "../../api/clearing.api";

export const DEFAULT_CLEARING_CASE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const DEFAULT_CLEARING_EVENT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const DEFAULT_CLEARING_TIMELINE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const DEFAULT_GLOBAL_INVOICE_SORT: PersonalTableSort = {
  key: "issueDate",
  direction: "desc"
};

export const DEFAULT_GLOBAL_INVOICE_IMPACT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export function resolveNextSmoothSort(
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

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseCentsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

export function resolveClearingCaseCreatedAt(
  row: Pick<ClearingCaseReadModel, "createdAt" | "updatedAt">
): string | null {
  const explicit = typeof row.createdAt === "string" ? row.createdAt.trim() : "";
  if (explicit) return explicit;
  const fallback = typeof row.updatedAt === "string" ? row.updatedAt.trim() : "";
  return fallback || null;
}

export function resolveClearingEventBusinessReason(
  event: Pick<ClearingEventReadModel, "businessReason" | "currentVersionNo" | "versions">
): string {
  const direct = typeof event.businessReason === "string" ? event.businessReason.trim() : "";
  if (direct) return direct;
  const current =
    event.versions.find((version) => version.versionNo === event.currentVersionNo) ??
    event.versions.at(-1);
  const fromPayload = current?.payloadSnapshot?.businessReason;
  return typeof fromPayload === "string" ? fromPayload.trim() : "";
}

export function resolveClearingEventAmountCents(
  event: Pick<ClearingEventReadModel, "currentVersionNo" | "versions">
): string {
  const current =
    event.versions.find((version) => version.versionNo === event.currentVersionNo) ??
    event.versions.at(-1);
  return current?.amountCents ?? "0";
}

export function sortClearingCases(
  rows: readonly ClearingCaseReadModel[],
  sort: PersonalTableSort | null | undefined
): ClearingCaseReadModel[] {
  const effective = sort ?? DEFAULT_CLEARING_CASE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "authoritativeGrossCapCents") {
      const left = parseCentsBigInt(a.authoritativeGrossCapCents);
      const right = parseCentsBigInt(b.authoritativeGrossCapCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "updatedAt") {
      diff = parseTimestamp(a.updatedAt) - parseTimestamp(b.updatedAt);
    } else if (effective.key === "revision") {
      diff = a.revision - b.revision;
    } else {
      diff =
        parseTimestamp(resolveClearingCaseCreatedAt(a)) -
        parseTimestamp(resolveClearingCaseCreatedAt(b));
    }
    if (diff !== 0) return diff * factor;
    const fallbackDiff =
      parseTimestamp(resolveClearingCaseCreatedAt(b)) -
      parseTimestamp(resolveClearingCaseCreatedAt(a));
    if (fallbackDiff !== 0) return fallbackDiff;
    return b.id.localeCompare(a.id);
  });
}

export function sortClearingEvents(
  rows: readonly ClearingEventReadModel[],
  sort: PersonalTableSort | null | undefined
): ClearingEventReadModel[] {
  const effective = sort ?? DEFAULT_CLEARING_EVENT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amount") {
      const left = parseCentsBigInt(resolveClearingEventAmountCents(a));
      const right = parseCentsBigInt(resolveClearingEventAmountCents(b));
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "revision") {
      diff = a.revision - b.revision;
    } else {
      diff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallbackDiff = parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt);
    if (fallbackDiff !== 0) return fallbackDiff;
    return b.id.localeCompare(a.id);
  });
}

export interface ClearingTimelineSortableRow {
  key: string;
  amountCents: string;
  createdAt: string;
  confirmedAt: string | null;
  versionNo: number;
}

export function sortClearingTimeline<TRow extends ClearingTimelineSortableRow>(
  rows: readonly TRow[],
  sort: PersonalTableSort | null | undefined
): TRow[] {
  const effective = sort ?? DEFAULT_CLEARING_TIMELINE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseCentsBigInt(a.amountCents);
      const right = parseCentsBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "confirmedAt") {
      diff = parseTimestamp(a.confirmedAt) - parseTimestamp(b.confirmedAt);
    } else if (effective.key === "versionNo") {
      diff = a.versionNo - b.versionNo;
    } else {
      diff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallbackDiff = parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt);
    if (fallbackDiff !== 0) return fallbackDiff;
    return b.key.localeCompare(a.key);
  });
}

export interface GlobalInvoiceTableRow {
  id: string;
  sellerName: string;
  identifier: string;
  issueDate: string;
  directionLabel: string;
  totalAmountCents: string;
  amountText: string;
  statusLabel: string;
  allocationCountNumber: number;
  allocationCount: string;
}

export function sortGlobalInvoiceRows(
  rows: readonly GlobalInvoiceTableRow[],
  sort: PersonalTableSort | null | undefined
): GlobalInvoiceTableRow[] {
  const effective = sort ?? DEFAULT_GLOBAL_INVOICE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountText") {
      const left = parseCentsBigInt(a.totalAmountCents);
      const right = parseCentsBigInt(b.totalAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "allocationCount") {
      diff = a.allocationCountNumber - b.allocationCountNumber;
    } else if (effective.key === "sellerName") {
      diff = a.sellerName.localeCompare(b.sellerName, "zh-CN");
    } else {
      diff = parseTimestamp(a.issueDate) - parseTimestamp(b.issueDate);
    }
    if (diff !== 0) return diff * factor;
    const fallbackDiff = parseTimestamp(b.issueDate) - parseTimestamp(a.issueDate);
    if (fallbackDiff !== 0) return fallbackDiff;
    return b.id.localeCompare(a.id);
  });
}

export interface GlobalInvoiceImpactTableRow {
  id: string;
  sellerName: string;
  identifier: string;
  invalidatedAmountCents: string;
  invalidatedAmountText: string;
  reasonLabel: string;
  resolutionStatus: string;
  createdAt: string;
}

export function sortGlobalInvoiceImpactRows(
  rows: readonly GlobalInvoiceImpactTableRow[],
  sort: PersonalTableSort | null | undefined
): GlobalInvoiceImpactTableRow[] {
  const effective = sort ?? DEFAULT_GLOBAL_INVOICE_IMPACT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "invalidatedAmountText") {
      const left = parseCentsBigInt(a.invalidatedAmountCents);
      const right = parseCentsBigInt(b.invalidatedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "sellerName") {
      diff = a.sellerName.localeCompare(b.sellerName, "zh-CN");
    } else {
      diff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallbackDiff = parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt);
    if (fallbackDiff !== 0) return fallbackDiff;
    return b.id.localeCompare(a.id);
  });
}
