import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export interface BusinessPartyListRow {
  id: string;
  name?: string;
  unifiedSocialCreditCode?: string | null;
  categories?: string[];
  autoCreatedSource?: string | null;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
}

export interface BusinessPartyVersionRow {
  id: string;
  versionNo: number;
  snapshot: Record<string, unknown>;
  createdByName?: string;
  createdAt?: string;
}

export const DEFAULT_BUSINESS_PARTY_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const BUSINESS_PARTY_LEDGER_COLUMNS: JgLedgerColumnDefinition<BusinessPartyListRow>[] = [
  {
    key: "name",
    label: "单位名称",
    required: true,
    fixed: "left",
    defaultWidth: 240,
    minWidth: 180,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "categories",
    label: "合作分类",
    defaultWidth: 220,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "unifiedSocialCreditCode",
    label: "统一社会信用代码",
    defaultWidth: 210,
    minWidth: 180,
    cellRole: "code"
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 96,
    minWidth: 84,
    cellRole: "short",
    sortable: true
  },
  {
    key: "createdAt",
    label: "创建时间",
    defaultWidth: 168,
    minWidth: 156,
    cellRole: "time",
    sortable: true
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultWidth: 168,
    minWidth: 156,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "actions",
    resizable: false
  }
];

export const DEFAULT_BUSINESS_PARTY_VERSION_SORT: PersonalTableSort = {
  key: "versionNo",
  direction: "desc"
};

export const BUSINESS_PARTY_VERSION_COLUMNS: JgLedgerColumnDefinition<BusinessPartyVersionRow>[] = [
  {
    key: "versionNo",
    label: "版本",
    required: true,
    fixed: "left",
    defaultWidth: 128,
    minWidth: 108,
    cellRole: "short",
    sortable: true
  },
  {
    key: "summary",
    label: "历史档案",
    defaultWidth: 260,
    minWidth: 200,
    cellRole: "full-name"
  },
  {
    key: "attachments",
    label: "附件分类 / 有效期",
    defaultWidth: 280,
    minWidth: 220,
    cellRole: "full-name"
  },
  {
    key: "createdAt",
    label: "创建信息",
    defaultWidth: 200,
    minWidth: 176,
    cellRole: "time",
    sortable: true
  }
];

export function parseTableSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const entry = Array.isArray(context) ? context[0] : context;
  if (!entry || typeof entry.sortBy !== "string" || !entry.sortBy.trim()) {
    return null;
  }
  return {
    key: entry.sortBy,
    direction: entry.descending ? "desc" : "asc"
  };
}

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

function toTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortBusinessPartyRows<T extends BusinessPartyListRow>(
  rows: readonly T[],
  sort: PersonalTableSort | null
): T[] {
  const effective = sort ?? DEFAULT_BUSINESS_PARTY_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "name") {
      diff = (a.name ?? "").localeCompare(b.name ?? "", "zh-CN");
    } else if (effective.key === "status") {
      diff = (a.status === "active" ? 1 : 0) - (b.status === "active" ? 1 : 0);
    } else if (effective.key === "updatedAt") {
      diff = toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt);
    } else {
      diff = toTimestamp(a.createdAt) - toTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallbackTime = toTimestamp(b.createdAt) - toTimestamp(a.createdAt);
    if (fallbackTime !== 0) return fallbackTime;
    return (a.name ?? "").localeCompare(b.name ?? "", "zh-CN");
  });
}

export function sortBusinessPartyVersions<T extends BusinessPartyVersionRow>(
  rows: readonly T[],
  sort: PersonalTableSort | null
): T[] {
  const effective = sort ?? DEFAULT_BUSINESS_PARTY_VERSION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const diff =
      effective.key === "createdAt"
        ? toTimestamp(a.createdAt) - toTimestamp(b.createdAt)
        : a.versionNo - b.versionNo;
    if (diff !== 0) return diff * factor;
    return b.versionNo - a.versionNo;
  });
}
