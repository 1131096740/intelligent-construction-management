import type {
  SettlementSourceLineReadModel,
  SettlementWorkbenchView
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  SettlementWorkbenchArchiveStatusFilter,
  SettlementWorkbenchStatusFilter,
  SettlementWorkbenchUnifiedDirectionFilter,
  SettlementWorkbenchUnifiedRow,
  SettlementWorkbenchUnifiedStageFilter
} from "../../api/settlement-core.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import type { JgFilterChip } from "../../components/JgFilterBar.vue";
import { formatCentsDisplay } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  formatLedgerStatusToken
} from "../../lib/ledger-plain-text";

export type SettlementTone = "default" | "primary" | "warning" | "danger" | "success";

export interface SettlementLedgerFilters {
  projectId: string;
  status: "" | SettlementWorkbenchStatusFilter;
  archiveStatus: "" | SettlementWorkbenchArchiveStatusFilter;
  keyword: string;
}

export type SettlementFilterKey = keyof SettlementLedgerFilters;

export interface SettlementLedgerRow {
  [key: string]: unknown;
  contractRelationshipLabel?: string;
  id: string;
  projectId?: string;
  settlementId?: string;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  status?: string;
  settlementNo: string;
  contractNo: string;
  contractName?: string;
  counterparty?: string;
  initiatorName?: string;
  project: string;
  period: string;
  amount: string;
  paymentTermsVersion: string;
  currentNode: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  nodeTone: SettlementTone;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  abandonReason?: string | null;
  nextAction: string;
  createdAt?: string;
  updatedAt: string;
}

export const SETTLEMENT_WORKBENCH_STATUS_VALUES: readonly SettlementWorkbenchStatusFilter[] = [
  "draft",
  "in_approval",
  "approval_pending",
  "approval_rejected",
  "rejected",
  "withdrawn",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm",
  "effective",
  "partially_paid",
  "paid",
  "voided",
  "abandoned"
];

export const SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES: readonly SettlementWorkbenchArchiveStatusFilter[] =
  ["not_started", "pending_archive", "archived"];

export const settlementStatusFilterOptions: Array<{
  label: string;
  value: "" | SettlementWorkbenchStatusFilter;
}> = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "审批中", value: "in_approval" },
  { label: "待审批", value: "approval_pending" },
  { label: "审批驳回", value: "approval_rejected" },
  { label: "已撤回", value: "withdrawn" },
  { label: "待生成签章版", value: "pending_generation" },
  { label: "待上传归档件", value: "approved_pending_archive" },
  { label: "待归档确认", value: "pending_archive_confirm" },
  { label: "已生效", value: "effective" },
  { label: "部分付款", value: "partially_paid" },
  { label: "已结清", value: "paid" },
  { label: "已作废", value: "voided" },
  { label: "已放弃", value: "abandoned" }
];

export const settlementArchiveStatusFilterOptions: Array<{
  label: string;
  value: "" | SettlementWorkbenchArchiveStatusFilter;
}> = [
  { label: "全部归档状态", value: "" },
  { label: "未进入归档", value: "not_started" },
  { label: "待归档确认", value: "pending_archive" },
  { label: "已归档生效", value: "archived" }
];

/**
 * 结算工作台默认排序：按提交时间倒序。
 */
export const DEFAULT_SETTLEMENT_LEDGER_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

/**
 * 结算工作台列定义（接入 JgLedgerTable + useTablePreferences）：
 * 默认展示关键业务决策列（编号、项目全名、合同名称、乙方单位、结算期间、结算金额、当前状态、经办人、提交时间、操作），
 * 全部列关闭 ellipsis 截断，短列防断字、名称列自然折行、事由/退回原因支持 3 行展开。
 */
export const SETTLEMENT_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<SettlementLedgerRow>[] =
  [
    {
      key: "settlementNo",
      label: "结算编号",
      required: true,
      cellRole: "code",
      defaultWidth: 184,
      minWidth: 148,
      sortable: true
    },
    {
      key: "project",
      label: "所属项目",
      cellRole: "full-name",
      defaultWidth: 220,
      minWidth: 160
    },
    {
      key: "contractName",
      label: "合同名称",
      cellRole: "full-name",
      defaultWidth: 220,
      minWidth: 160
    },
    {
      key: "counterparty",
      label: "乙方单位",
      cellRole: "full-name",
      defaultWidth: 196,
      minWidth: 150
    },
    {
      key: "period",
      label: "结算期间",
      cellRole: "short",
      defaultWidth: 120,
      minWidth: 96
    },
    {
      key: "amount",
      label: "结算金额",
      cellRole: "money",
      defaultWidth: 144,
      minWidth: 120,
      align: "right",
      sortable: true
    },
    {
      key: "currentNode",
      label: "当前状态",
      cellRole: "short",
      defaultWidth: 156,
      minWidth: 144
    },
    {
      key: "pendingOwner",
      label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
      cellRole: "full-name",
      defaultWidth: 168,
      minWidth: 124
    },
    {
      key: "initiatorName",
      label: "经办人",
      cellRole: "short",
      defaultWidth: 112,
      minWidth: 88
    },
    {
      key: "createdAt",
      label: "提交时间",
      cellRole: "time",
      defaultWidth: 156,
      minWidth: 140,
      sortable: true
    },
    {
      key: "contractNo",
      label: "关联合同",
      defaultVisible: false,
      cellRole: "code",
      defaultWidth: 184,
      minWidth: 148
    },
    {
      key: "contractRelationshipLabel",
      label: "合同分类",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 152,
      minWidth: 120
    },
    {
      key: "updatedAt",
      label: "更新时间",
      defaultVisible: false,
      cellRole: "time",
      defaultWidth: 156,
      minWidth: 140,
      sortable: true
    },
    {
      key: "stalledFor",
      label: "停留时长",
      defaultVisible: false,
      cellRole: "time",
      defaultWidth: 96,
      minWidth: 84
    },
    {
      key: "returnReason",
      label: "退回原因",
      defaultVisible: false,
      cellRole: "summary",
      defaultWidth: 220,
      minWidth: 160
    },
    {
      key: "nextAction",
      label: "下一步动作",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 128,
      minWidth: 104
    },
    {
      key: "operation",
      label: "操作",
      required: true,
      fixed: "right",
      cellRole: "actions",
      defaultWidth: 100,
      minWidth: 92,
      resizable: false
    }
  ];

export const DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS = [
  "settlementNo",
  "project",
  "contractName",
  "counterparty",
  "period",
  "amount",
  "currentNode",
  "pendingOwner",
  "initiatorName",
  "createdAt"
] as const;

export const settlementLedgerColumns: PrimaryTableCol<SettlementLedgerRow>[] =
  SETTLEMENT_LEDGER_COLUMN_DEFINITIONS.map((column) => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    align: column.align,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

export function resolveNextSettlementTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = DEFAULT_SETTLEMENT_LEDGER_SORT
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

export function toSettlementSortQueryParam(sort: PersonalTableSort | null): string | undefined {
  if (!sort) return undefined;
  const fieldMap: Record<string, string> = {
    createdAt: "createdAt",
    updatedAt: "updatedAt",
    amount: "settlementAmount",
    settlementNo: "code"
  };
  const backendField = fieldMap[sort.key];
  if (!backendField) return undefined;
  return `${backendField}:${sort.direction}`;
}

export interface SettlementSourceLinePreviewRow extends SettlementSourceLineReadModel {
  contractAmount: string;
  settledAmount: string;
  remainingAmount: string;
  statusText: string;
}

export const settlementSourceLineColumns: PrimaryTableCol<SettlementSourceLinePreviewRow>[] = [
  { colKey: "billName", title: "清单", width: 120 },
  { colKey: "itemCode", title: "编码", width: 92 },
  { colKey: "itemName", title: "合同清单项", minWidth: 180 },
  { colKey: "unit", title: "单位", width: 68 },
  { colKey: "quantity", title: "合同数量", width: 110, align: "right" },
  { colKey: "contractAmount", title: "合同金额", width: 126, align: "right" },
  { colKey: "settledAmount", title: "已占用", width: 126, align: "right" },
  { colKey: "remainingAmount", title: "剩余", width: 126, align: "right" },
  { colKey: "statusText", title: "核对结果", minWidth: 180 }
];

export function toSettlementSourceLinePreviewRows(
  rows: readonly SettlementSourceLineReadModel[]
): SettlementSourceLinePreviewRow[] {
  return rows.map((row) => ({
    ...row,
    itemCode: row.itemCode ?? "-",
    contractAmount: formatCentsDisplay(row.contractAmountCents),
    settledAmount: formatCentsDisplay(row.settledAmountCents),
    remainingAmount: formatCentsDisplay(row.remainingAmountCents),
    statusText: row.exception?.message ?? (row.provisional ? "暂估项，结算时需重点核对" : "可用")
  }));
}

export const settlementRules = [
  "只能从已生效合同版本创建结算",
  "结算单签字盖章并归档确认后才生效",
  "结算未生效前不可创建付款申请",
  "历史结算沿用当时绑定的合同版本与付款约定"
];

export const settlementPaginationBlockReason =
  "台账按系统分页与条件检索展示；页签计数反映当前账号可见范围，筛选条件作用于全部可见结算记录。";

export function emptySettlementLedgerFilters(): SettlementLedgerFilters {
  return {
    projectId: "",
    status: "",
    archiveStatus: "",
    keyword: ""
  };
}

export function settlementStatusLabel(status: string): string {
  const matched = settlementStatusFilterOptions.find((option) => option.value === status);
  if (matched && matched.value) return matched.label;
  if (status === "rejected") return "已驳回";
  if (status === "archive_pending") return "待上传归档件";
  return formatLedgerStatusToken(status, "已选状态");
}

export function settlementArchiveStatusLabel(archiveStatus: string): string {
  const matched = settlementArchiveStatusFilterOptions.find(
    (option) => option.value === archiveStatus
  );
  return matched && matched.value ? matched.label : formatLedgerStatusToken(archiveStatus, "已选归档状态");
}

export function buildSettlementFilterChips(
  filters: SettlementLedgerFilters,
  projectLabels: ReadonlyMap<string, string>
): JgFilterChip[] {
  const chips: JgFilterChip[] = [];
  const keyword = filters.keyword.trim();
  if (keyword) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: keyword });
  }
  if (filters.projectId) {
    chips.push({
      key: "projectId",
      label: "所属项目",
      valueLabel: projectLabels.get(filters.projectId) ?? "已选项目"
    });
  }
  if (filters.status) {
    chips.push({
      key: "status",
      label: "结算状态",
      valueLabel: settlementStatusLabel(filters.status)
    });
  }
  if (filters.archiveStatus) {
    chips.push({
      key: "archiveStatus",
      label: "归档状态",
      valueLabel: settlementArchiveStatusLabel(filters.archiveStatus)
    });
  }
  return chips;
}

export function settlementRowOperationLabel(
  row: Pick<SettlementLedgerRow, "lifecycleKind">,
  activeView: SettlementWorkbenchView
): string {
  if (row.lifecycleKind !== "formal_record") return "查看历史";
  return activeView === "pending_action" ? "去办理" : "查看详情";
}

export function formatSettlementUpdatedAt(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  return formatBeijingDateTime(trimmed);
}

export function hasMeaningfulReturnReason(
  row: Pick<SettlementLedgerRow, "returnReason" | "abandonReason">
): boolean {
  const reason = (row.abandonReason || row.returnReason || "").trim();
  return Boolean(reason && reason !== "-" && reason !== "—");
}

export const SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const settlementWorkbenchStageFilterOptions: ReadonlyArray<{
  value: "" | Exclude<SettlementWorkbenchUnifiedStageFilter, "returned_for_revision">;
  label: string;
}> = [
  { value: "", label: "全部阶段" },
  { value: "pending_review", label: "待合同主管复核" },
  { value: "pending_confirm", label: "表外/对上/业主待确认" },
  { value: "legacy_in_progress", label: "旧流程在办" }
];

export const settlementWorkbenchDirectionFilterOptions: ReadonlyArray<{
  value: "" | SettlementWorkbenchUnifiedDirectionFilter;
  label: string;
}> = [
  { value: "", label: "全部结算方向" },
  { value: "positive", label: "正数结算" },
  { value: "negative", label: "负数冲减" }
];

export const settlementWorkbenchSortOptions: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "最近更新倒序（默认）" },
  { value: "updatedAt:asc", label: "最近更新正序" },
  { value: "createdAt:desc", label: "创建时间倒序" },
  { value: "createdAt:asc", label: "创建时间正序" },
  { value: "amount:desc", label: "结算金额从高到低" },
  { value: "amount:asc", label: "结算金额从低到高" },
  { value: "projectName:asc", label: "所属项目正序" },
  { value: "projectName:desc", label: "所属项目倒序" },
  { value: "code:asc", label: "结算编号正序" },
  { value: "code:desc", label: "结算编号倒序" }
];

export const settlementWorkbenchUnifiedColumnDefs: readonly JgLedgerColumnDefinition<SettlementWorkbenchUnifiedRow>[] =
  [
    { key: "relationship", label: "合同分类", defaultWidth: 108, minWidth: 96, cellRole: "short" },
    {
      key: "matterSummary",
      label: "结算事项与归属",
      required: true,
      defaultWidth: 268,
      minWidth: 220,
      cellRole: "full-name"
    },
    {
      key: "parties",
      label: "甲方 / 乙方",
      defaultWidth: 216,
      minWidth: 180,
      cellRole: "full-name"
    },
    {
      key: "amountDisplay",
      label: "结算金额（元）",
      defaultWidth: 168,
      minWidth: 148,
      align: "right",
      cellRole: "money",
      sortable: true
    },
    {
      key: "statusLabel",
      label: "状态与待办",
      defaultWidth: 176,
      minWidth: 152,
      cellRole: "full-name"
    },
    {
      key: "ownerName",
      label: "经办与创建时间",
      defaultWidth: 136,
      minWidth: 116,
      cellRole: "short",
      sortable: true
    },
    {
      key: "sourceMode",
      label: "来源类型",
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 100,
      cellRole: "short"
    },
    {
      key: "period",
      label: "结算期间",
      defaultVisible: false,
      defaultWidth: 116,
      minWidth: 96,
      cellRole: "short"
    },
    {
      key: "projectName",
      label: "所属项目",
      defaultVisible: false,
      defaultWidth: 196,
      minWidth: 156,
      cellRole: "full-name",
      sortable: true
    },
    {
      key: "returnReason",
      label: "退回/作废原因",
      defaultVisible: false,
      defaultWidth: 208,
      minWidth: 156,
      cellRole: "summary"
    },
    {
      key: "updatedAt",
      label: "最近更新",
      defaultVisible: false,
      defaultWidth: 156,
      minWidth: 140,
      cellRole: "time",
      sortable: true
    },
    {
      key: "operation",
      label: "操作",
      required: true,
      fixed: "right",
      defaultWidth: 128,
      minWidth: 108,
      cellRole: "actions",
      resizable: false
    }
  ];

const UNIFIED_SORT_COLUMN_TO_SERVER: Record<string, string> = {
  updatedAt: "updatedAt",
  ownerName: "createdAt",
  createdAt: "createdAt",
  amountDisplay: "amount",
  projectName: "projectName",
  code: "code"
};

const SERVER_TO_UNIFIED_SORT_COLUMN: Record<string, string> = {
  updatedAt: "updatedAt",
  createdAt: "ownerName",
  amount: "amountDisplay",
  projectName: "projectName",
  project: "projectName",
  code: "code"
};

export function mapSettlementWorkbenchSortToServerParam(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const field = UNIFIED_SORT_COLUMN_TO_SERVER[sort.key];
  if (!field) return "";
  if (field === "updatedAt" && sort.direction === "desc") return "";
  return `${field}:${sort.direction}`;
}

export function parseServerSortToSettlementWorkbenchSort(rawSort: string): PersonalTableSort {
  const trimmed = rawSort.trim();
  if (!trimmed) return { ...SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT };
  const [rawField, rawDirection] = trimmed.split(":");
  const key = SERVER_TO_UNIFIED_SORT_COLUMN[rawField];
  if (!key) return { ...SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT };
  return { key, direction: rawDirection === "asc" ? "asc" : "desc" };
}

export function expandSettlementWorkbenchExportColumnKeys(
  visibleColumnKeys: readonly string[]
): string[] {
  const expanded: string[] = [];
  const pushUnique = (key: string) => {
    if (!expanded.includes(key)) expanded.push(key);
  };
  for (const key of visibleColumnKeys) {
    if (key === "operation") continue;
    if (key === "relationship") {
      pushUnique("relationshipLabel");
      continue;
    }
    if (key === "sourceMode") {
      pushUnique("sourceModeLabel");
      continue;
    }
    if (key === "matterSummary") {
      pushUnique("code");
      pushUnique("title");
      pushUnique("period");
      pushUnique("projectName");
      pushUnique("contractNo");
      pushUnique("contractName");
      continue;
    }
    if (key === "parties") {
      pushUnique("signingParty");
      pushUnique("counterparty");
      continue;
    }
    if (key === "amountDisplay") {
      pushUnique("directionLabel");
      pushUnique("amountNumeric");
      pushUnique("amountDisplay");
      continue;
    }
    if (key === "statusLabel") {
      pushUnique("statusLabel");
      pushUnique("stageLabel");
      pushUnique("currentHandlerLabel");
      continue;
    }
    if (key === "ownerName") {
      pushUnique("ownerName");
      pushUnique("createdAt");
      continue;
    }
    pushUnique(key);
  }
  return expanded;
}
