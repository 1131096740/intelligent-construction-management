import type { PrimaryTableCol } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export type AuditTone = "default" | "primary" | "warning" | "danger" | "success";

export interface AuditFilterField {
  key: string;
  label: string;
  placeholder: string;
  type: "select" | "dateRange" | "keyword";
}

export interface AuditSummaryItem {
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
  actor?: string;
  action: string;
  businessType: string;
  dateFrom?: string;
  dateTo?: string;
  keyword: string;
}

export interface FileDownloadAuditFilters {
  actor: string;
  fileName: string;
  downloadReason: string;
  dateFrom?: string;
  dateTo?: string;
  keyword: string;
}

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
  { label: "全部日志", value: "0", tone: "default" },
  { label: "登录日志", value: "0", tone: "primary" },
  { label: "审批动作", value: "0", tone: "success" },
  { label: "文件操作", value: "0", tone: "warning" },
  { label: "权限/安全", value: "0", tone: "danger" }
];

export const AUDIT_LEDGER_DEFAULT_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

export const AUDIT_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<AuditLogRow>[] = [
  {
    key: "occurredAt",
    label: "发生时间（北京时间 UTC+8）",
    required: true,
    defaultWidth: 184,
    minWidth: 168,
    cellRole: "time",
    sortable: true
  },
  {
    key: "actor",
    label: "操作人",
    defaultWidth: 132,
    minWidth: 108,
    cellRole: "short",
    sortable: true
  },
  {
    key: "action",
    label: "动作类型",
    defaultWidth: 132,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "businessType",
    label: "业务类型",
    defaultWidth: 132,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "businessTarget",
    label: "业务对象",
    defaultWidth: 200,
    minWidth: 164,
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
    key: "resultRisk",
    label: "结果/风险",
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "trace",
    label: "追溯信息",
    defaultWidth: 260,
    minWidth: 200,
    cellRole: "summary"
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 104,
    minWidth: 96,
    cellRole: "actions",
    resizable: false
  }
];

export const FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<FileDownloadAuditRow>[] = [
  {
    key: "occurredAt",
    label: "发生时间（北京时间 UTC+8）",
    required: true,
    defaultWidth: 184,
    minWidth: 168,
    cellRole: "time",
    sortable: true
  },
  {
    key: "actor",
    label: "操作人",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "action",
    label: "动作",
    defaultWidth: 116,
    minWidth: 100,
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
    defaultWidth: 176,
    minWidth: 144,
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
    actor: "",
    action: "",
    businessType: "",
    dateFrom: "",
    dateTo: "",
    keyword: ""
  };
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
