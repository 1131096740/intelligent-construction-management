import type { TableSort } from "tdesign-vue-next";
import type { ActiveSessionItem } from "../../api/auth-sessions.api";
import type { DraftRetentionPreviewReadModel } from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export type DraftRetentionCategoryRow = DraftRetentionPreviewReadModel["categories"][number];

export const DEFAULT_RETENTION_PREVIEW_SORT: PersonalTableSort = {
  key: "candidateCount",
  direction: "desc"
};

export const SETTINGS_RETENTION_COLUMNS: JgLedgerColumnDefinition<DraftRetentionCategoryRow>[] = [
  {
    key: "label",
    label: "候选类别",
    required: true,
    fixed: "left",
    defaultWidth: 180,
    minWidth: 150,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "retentionDays",
    label: "保留天数",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "candidateCount",
    label: "候选数量",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "oldestCandidateAt",
    label: "最早候选时间",
    defaultWidth: 180,
    minWidth: 164,
    cellRole: "time",
    sortable: true
  },
  {
    key: "rule",
    label: "清理条件说明",
    defaultWidth: 300,
    minWidth: 220,
    cellRole: "summary"
  }
];

export const DEFAULT_ACTIVE_SESSIONS_SORT: PersonalTableSort = {
  key: "loginAt",
  direction: "desc"
};

export const ACTIVE_SESSION_COLUMNS: JgLedgerColumnDefinition<ActiveSessionItem>[] = [
  {
    key: "device",
    label: "登录设备",
    required: true,
    fixed: "left",
    defaultWidth: 160,
    minWidth: 140,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "ipAddress",
    label: "登录 IP",
    defaultWidth: 124,
    minWidth: 112,
    cellRole: "code",
    sortable: true
  },
  {
    key: "loginAt",
    label: "登录时间",
    defaultWidth: 148,
    minWidth: 144,
    cellRole: "time",
    sortable: true
  },
  {
    key: "lastActiveAt",
    label: "最近活跃",
    defaultWidth: 148,
    minWidth: 144,
    cellRole: "time",
    sortable: true
  },
  {
    key: "action",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 88,
    minWidth: 84,
    align: "right",
    cellRole: "actions",
    resizable: false
  }
];

export function formatRetentionDays(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return String(value);
}

export function parseSettingsTableSortContext(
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

export function resolveNextSettingsTableSort(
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

export function sortDraftRetentionCategories(
  rows: readonly DraftRetentionCategoryRow[],
  sort: PersonalTableSort | null
): DraftRetentionCategoryRow[] {
  const effective = sort ?? DEFAULT_RETENTION_PREVIEW_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "label") {
      diff = a.label.localeCompare(b.label, "zh-CN");
    } else if (effective.key === "retentionDays") {
      const left = typeof a.retentionDays === "number" && Number.isFinite(a.retentionDays) ? a.retentionDays : -1;
      const right = typeof b.retentionDays === "number" && Number.isFinite(b.retentionDays) ? b.retentionDays : -1;
      diff = left - right;
    } else if (effective.key === "oldestCandidateAt") {
      diff = toTimestamp(a.oldestCandidateAt) - toTimestamp(b.oldestCandidateAt);
    } else {
      diff = a.candidateCount - b.candidateCount;
    }
    if (diff !== 0) return diff * factor;
    return a.label.localeCompare(b.label, "zh-CN");
  });
}

export function sortActiveSessions(
  rows: readonly ActiveSessionItem[],
  sort: PersonalTableSort | null
): ActiveSessionItem[] {
  const effective = sort ?? DEFAULT_ACTIVE_SESSIONS_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "device") {
      diff = a.deviceLabel.localeCompare(b.deviceLabel, "zh-CN");
    } else if (effective.key === "ipAddress") {
      diff = a.ipAddress.localeCompare(b.ipAddress, "zh-CN");
    } else if (effective.key === "lastActiveAt") {
      diff = toTimestamp(a.lastActiveAt) - toTimestamp(b.lastActiveAt);
    } else {
      diff = toTimestamp(a.loginAt) - toTimestamp(b.loginAt);
    }
    if (diff !== 0) return diff * factor;
    return toTimestamp(b.loginAt) - toTimestamp(a.loginAt);
  });
}
