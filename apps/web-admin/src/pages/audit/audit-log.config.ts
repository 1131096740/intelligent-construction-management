import type { PrimaryTableCol } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export type AuditTone = "default" | "primary" | "warning" | "danger" | "success";
export type AuditActionCategory = "all" | "login" | "approval" | "file" | "security";

export interface AuditFilterField {
  key: string;
  label: string;
  placeholder: string;
  type: "select" | "dateRange" | "keyword";
}

export interface AuditSummaryItem {
  key: AuditActionCategory;
  label: string;
  value: string;
  tone: AuditTone;
}

export interface AuditLogRow {
  id: string;
  occurredAt: string;
  actor: string;
  action: string;
  actionTone: AuditTone;
  businessType: string;
  businessTypeKey?: string;
  businessId?: string;
  businessTarget: string;
  targetPath?: string | null;
  ipAddress: string;
  deviceLabel?: string;
  resultRisk: string;
  riskTone: AuditTone;
  summary?: string;
  trace: string;
}

export interface FileDownloadAuditRow {
  id: string;
  occurredAt: string;
  actor: string;
  action: string;
  actionKind: "ticket" | "download" | "other";
  fileName: string;
  businessType: string;
  businessTypeKey?: string;
  businessId?: string;
  businessTarget: string;
  targetPath?: string | null;
  downloadReason: string;
  ipAddress: string;
  deviceLabel?: string;
  summary?: string;
  auditNote: string;
}

export interface AuditLogClientFilters {
  projectId: string;
  actionCategory: AuditActionCategory;
  actor?: string;
  action: string;
  businessType: string;
  dateFrom?: string;
  dateTo?: string;
  keyword: string;
}

export interface FileDownloadAuditFilters {
  projectId: string;
  actor: string;
  fileName: string;
  downloadReason: string;
  dateFrom?: string;
  dateTo?: string;
  keyword: string;
}

export const auditActionCategoryOptions: Array<{ label: string; value: AuditActionCategory }> = [
  { label: "全部类别", value: "all" },
  { label: "登录与账号", value: "login" },
  { label: "审批动作", value: "approval" },
  { label: "文件操作", value: "file" },
  { label: "权限与安全", value: "security" }
];

export const auditFilterFields: AuditFilterField[] = [
  {
    key: "actor",
    label: "操作人",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "action",
    label: "动作类型",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "businessType",
    label: "业务类型",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "dateRange",
    label: "时间范围",
    placeholder: "最近30天",
    type: "dateRange"
  },
  {
    key: "keyword",
    label: "关键词",
    placeholder: "业务编号/IP/操作说明",
    type: "keyword"
  }
];

export const auditSummaryItems: AuditSummaryItem[] = [
  { key: "all", label: "全部日志", value: "0", tone: "default" },
  { key: "login", label: "登录日志", value: "0", tone: "primary" },
  { key: "approval", label: "审批动作", value: "0", tone: "success" },
  { key: "file", label: "文件操作", value: "0", tone: "warning" },
  { key: "security", label: "权限/安全", value: "0", tone: "danger" }
];

export const AUDIT_LEDGER_DEFAULT_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

export const AUDIT_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<AuditLogRow>[] = [
  {
    key: "occurredAt",
    label: "操作时间（北京时间）",
    required: true,
    defaultWidth: 148,
    minWidth: 136,
    cellRole: "time",
    sortable: true
  },
  {
    key: "summary",
    label: "操作摘要",
    required: true,
    defaultWidth: 244,
    minWidth: 180,
    cellRole: "summary"
  },
  {
    key: "action",
    label: "动作类型",
    defaultWidth: 124,
    minWidth: 104,
    cellRole: "short",
    sortable: true
  },
  {
    key: "actor",
    label: "操作人",
    defaultWidth: 96,
    minWidth: 84,
    cellRole: "short",
    sortable: true
  },
  {
    key: "businessTarget",
    label: "业务对象",
    defaultWidth: 144,
    minWidth: 120,
    cellRole: "full-name"
  },
  {
    key: "resultRisk",
    label: "结果/风险",
    defaultWidth: 88,
    minWidth: 80,
    cellRole: "short"
  },
  {
    key: "businessType",
    label: "业务类型",
    defaultVisible: false,
    defaultWidth: 116,
    minWidth: 100,
    cellRole: "short",
    sortable: true
  },
  {
    key: "ipAddress",
    label: "IP地址",
    defaultWidth: 200,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 92,
    minWidth: 84,
    cellRole: "actions",
    resizable: false
  }
];

export const FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<FileDownloadAuditRow>[] = [
  {
    key: "occurredAt",
    label: "操作时间（北京时间）",
    required: true,
    defaultWidth: 176,
    minWidth: 164,
    cellRole: "time",
    sortable: true
  },
  {
    key: "actor",
    label: "操作人",
    defaultWidth: 108,
    minWidth: 92,
    cellRole: "short",
    sortable: true
  },
  {
    key: "action",
    label: "动作",
    defaultWidth: 132,
    minWidth: 108,
    cellRole: "short",
    sortable: true
  },
  {
    key: "fileName",
    label: "文件名",
    required: true,
    defaultWidth: 220,
    minWidth: 176,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "downloadReason",
    label: "下载原因",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name"
  },
  {
    key: "businessTarget",
    label: "业务对象",
    defaultWidth: 172,
    minWidth: 140,
    cellRole: "full-name"
  },
  {
    key: "ipAddress",
    label: "IP地址",
    defaultWidth: 212,
    minWidth: 184,
    cellRole: "full-name"
  },
  {
    key: "auditNote",
    label: "审计说明",
    defaultWidth: 260,
    minWidth: 200,
    cellRole: "summary"
  }
];

export const auditLedgerColumns: PrimaryTableCol<AuditLogRow>[] =
  AUDIT_LEDGER_COLUMN_DEFINITIONS.map((column): PrimaryTableCol<AuditLogRow> => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

export const fileDownloadAuditColumns: PrimaryTableCol<FileDownloadAuditRow>[] =
  FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS.map((column): PrimaryTableCol<FileDownloadAuditRow> => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

export const auditLogRows: AuditLogRow[] = [];

export const auditRequiredActions = [
  "登录、审批动作必须写入审计日志",
  "合同/结算归档上传与确认必须写入审计日志",
  "付款执行、付款凭证上传必须写入审计日志",
  "敏感文件下载、权限变更、单据作废必须写入审计日志"
];

export function emptyAuditLogClientFilters(): AuditLogClientFilters {
  return {
    projectId: "",
    actionCategory: "all",
    actor: "",
    action: "",
    businessType: "",
    dateFrom: "",
    dateTo: "",
    keyword: ""
  };
}

export function normalizeAuditActionCategoryQuery(raw: unknown): AuditActionCategory {
  if (raw === "login" || raw === "approval" || raw === "file" || raw === "security") {
    return raw;
  }
  return "all";
}

export function readRouteProjectFilter(query: Record<string, unknown>): string {
  const projectId = query.projectId;
  if (typeof projectId === "string" && projectId.trim()) return projectId.trim();
  const project = query.project;
  if (typeof project === "string" && project.trim()) return project.trim();
  return "";
}

export function filterAuditLogRows(
  rows: readonly AuditLogRow[],
  filters: AuditLogClientFilters
): AuditLogRow[] {
  const actor = (filters.actor ?? "").trim();
  const action = filters.action.trim();
  const businessType = filters.businessType.trim();
  const dateFrom = (filters.dateFrom ?? "").trim();
  const dateTo = (filters.dateTo ?? "").trim();
  const keyword = filters.keyword.trim().toLowerCase();
  return rows.filter((row) => {
    if (actor && row.actor !== actor) return false;
    if (action && row.action !== action) return false;
    if (businessType && row.businessType !== businessType) return false;
    const occurredMs = parseAuditTimestampMs(row.occurredAt);
    if (!matchesAuditDateFrom(occurredMs, dateFrom)) return false;
    if (!matchesAuditDateTo(occurredMs, dateTo)) return false;
    if (!keyword) return true;
    return [
      row.actor,
      row.action,
      row.businessType,
      row.businessTarget,
      row.ipAddress,
      row.deviceLabel,
      row.resultRisk,
      row.summary,
      row.trace
    ].some((value) => (value ?? "").toLowerCase().includes(keyword));
  });
}

export function emptyFileDownloadAuditFilters(): FileDownloadAuditFilters {
  return {
    projectId: "",
    actor: "",
    fileName: "",
    downloadReason: "",
    dateFrom: "",
    dateTo: "",
    keyword: ""
  };
}

export function filterFileDownloadAuditRows(
  rows: FileDownloadAuditRow[],
  filters: FileDownloadAuditFilters
): FileDownloadAuditRow[] {
  const dateFrom = (filters.dateFrom ?? "").trim();
  const dateTo = (filters.dateTo ?? "").trim();
  return rows.filter((row) => {
    const occurredMs = parseAuditTimestampMs(row.occurredAt);
    return (
      includesText(row.actor, filters.actor) &&
      includesText(row.fileName, filters.fileName) &&
      includesText(row.downloadReason, filters.downloadReason) &&
      matchesAuditDateFrom(occurredMs, dateFrom) &&
      matchesAuditDateTo(occurredMs, dateTo) &&
      includesAny(
        [
          row.action,
          row.businessType,
          row.businessTarget,
          row.ipAddress,
          row.deviceLabel ?? "",
          row.summary ?? "",
          row.auditNote
        ],
        filters.keyword
      )
    );
  });
}

export function resolveNextAuditTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = AUDIT_LEDGER_DEFAULT_SORT
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (
    prev.key === defaultSort.key &&
    prev.direction === "desc" &&
    defaultSort.direction === "desc"
  ) {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function sortAuditLogRows(
  rows: readonly AuditLogRow[],
  sort: PersonalTableSort | null
): AuditLogRow[] {
  const effectiveSort = sort ?? AUDIT_LEDGER_DEFAULT_SORT;
  const factor = effectiveSort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      let diff = 0;
      if (effectiveSort.key === "occurredAt") {
        const leftMs = parseAuditTimestampMs(left.row.occurredAt);
        const rightMs = parseAuditTimestampMs(right.row.occurredAt);
        if (leftMs === null && rightMs === null) diff = 0;
        else if (leftMs === null) diff = 1;
        else if (rightMs === null) diff = -1;
        else diff = (leftMs - rightMs) * factor;
      } else {
        const leftText = readAuditSortText(left.row, effectiveSort.key);
        const rightText = readAuditSortText(right.row, effectiveSort.key);
        diff = leftText.localeCompare(rightText, "zh-Hans-CN", { numeric: true }) * factor;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map(({ row }) => row);
}

export function sortFileDownloadAuditRows(
  rows: readonly FileDownloadAuditRow[],
  sort: PersonalTableSort | null
): FileDownloadAuditRow[] {
  const effectiveSort = sort ?? AUDIT_LEDGER_DEFAULT_SORT;
  const factor = effectiveSort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      let diff = 0;
      if (effectiveSort.key === "occurredAt") {
        const leftMs = parseAuditTimestampMs(left.row.occurredAt);
        const rightMs = parseAuditTimestampMs(right.row.occurredAt);
        if (leftMs === null && rightMs === null) diff = 0;
        else if (leftMs === null) diff = 1;
        else if (rightMs === null) diff = -1;
        else diff = (leftMs - rightMs) * factor;
      } else {
        const leftText = readDownloadAuditSortText(left.row, effectiveSort.key);
        const rightText = readDownloadAuditSortText(right.row, effectiveSort.key);
        diff = leftText.localeCompare(rightText, "zh-Hans-CN", { numeric: true }) * factor;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map(({ row }) => row);
}

function parseAuditTimestampMs(value: string | null | undefined): number | null {
  if (!value || !value.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function matchesAuditDateFrom(occurredMs: number | null, dateFrom: string): boolean {
  if (!dateFrom) return true;
  const boundary = Date.parse(`${dateFrom}T00:00:00+08:00`);
  if (!Number.isFinite(boundary) || occurredMs === null) return true;
  return occurredMs >= boundary;
}

function matchesAuditDateTo(occurredMs: number | null, dateTo: string): boolean {
  if (!dateTo) return true;
  const boundary = Date.parse(`${dateTo}T23:59:59.999+08:00`);
  if (!Number.isFinite(boundary) || occurredMs === null) return true;
  return occurredMs <= boundary;
}

function readAuditSortText(row: AuditLogRow, key: string): string {
  if (key === "actor") return row.actor ?? "";
  if (key === "action") return row.action ?? "";
  if (key === "businessType") return row.businessType ?? "";
  return "";
}

function readDownloadAuditSortText(row: FileDownloadAuditRow, key: string): string {
  if (key === "actor") return row.actor ?? "";
  if (key === "action") return row.action ?? "";
  if (key === "fileName") return row.fileName ?? "";
  return "";
}

function includesText(value: string, keyword: string): boolean {
  const query = keyword.trim().toLowerCase();
  return !query || value.toLowerCase().includes(query);
}

function includesAny(values: string[], keyword: string): boolean {
  return values.some((value) => includesText(value, keyword));
}
