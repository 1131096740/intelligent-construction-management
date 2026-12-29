import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  ContractWorkbenchUnifiedRow,
  ContractWorkbenchUnifiedSourceMode,
  ContractWorkbenchUnifiedStageFilter
} from "../../api/contract-core.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../lib/ledger-plain-text";

export type ContractStatusTone = "default" | "primary" | "warning" | "danger" | "success";

export interface ContractLedgerFilters {
  project: string;
  contractStatus: string;
  archiveStatus: string;
  keyword: string;
}

export type ContractFilterKey = keyof ContractLedgerFilters;

export interface ContractFilterField {
  key: ContractFilterKey;
  label: string;
  placeholder: string;
  type: "select" | "keyword";
}

export interface ContractSummaryItem {
  label: string;
  value: string;
  tone: ContractStatusTone;
}

export interface ContractLedgerRow {
  contractRelationshipLabel?: string;
  id: string;
  contractId?: string;
  projectId?: string;
  source?: "system" | "historical_takeover";
  changeType?: string | null;
  historicalTakeoverFlow?: boolean;
  takeoverId?: string | null;
  takeoverStatus?: string | null;
  takeoverReadable?: boolean;
  takeoverRelationMismatch?: boolean;
  contractNo: string;
  name: string;
  project: string;
  signingParty?: string;
  partyA?: string;
  partyB?: string;
  counterparty: string;
  initiatorName?: string;
  typePricing?: string;
  amount: string;
  version: string;
  currentNode: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  nodeTone: ContractStatusTone;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  nextAction: string;
  createdAt?: string;
  updatedAt: string;
  paymentTermsVersion?: string;
  canCreatePayment?: boolean;
}

export function contractWorkbenchRouteContractId(
  row: Pick<ContractLedgerRow, "id" | "contractId">
) {
  return row.contractId?.trim() || row.id;
}

export function isHistoricalTakeoverLedgerRow(
  row: Pick<ContractLedgerRow, "source" | "changeType" | "historicalTakeoverFlow">
) {
  if (typeof row.historicalTakeoverFlow === "boolean") {
    return row.historicalTakeoverFlow;
  }
  if (row.changeType) {
    if (row.changeType === "historical_takeover") return true;
    return row.source === "historical_takeover" && row.changeType === "original";
  }
  return row.source === "historical_takeover";
}

export function historicalTakeoverRouteForContractLedgerRow(
  row: Pick<
    ContractLedgerRow,
    "projectId" | "source" | "changeType" | "historicalTakeoverFlow" |
    "takeoverId" | "takeoverStatus" | "takeoverRelationMismatch"
  >
) {
  if (!isHistoricalTakeoverLedgerRow(row)) return null;
  if (row.takeoverRelationMismatch === true) return null;
  if (row.takeoverStatus === "abandoned") return null;
  const projectId = row.projectId?.trim();
  const takeoverId = row.takeoverId?.trim();
  if (!projectId || !takeoverId) return null;
  return {
    path: "/历史合同接管",
    query: { projectId, takeoverId }
  };
}

export function historicalTakeoverOperationLabel(
  row: Pick<ContractLedgerRow, "takeoverStatus" | "takeoverRelationMismatch">
) {
  if (row.takeoverRelationMismatch === true) return "检查关联";
  if (row.takeoverStatus === "abandoned") return "查看详情";
  if (row.takeoverStatus === "pending_cashier") return "出纳填报";
  if (row.takeoverStatus === "pending_finance_review") return "财务复核";
  if (row.takeoverStatus === "pending_finance") return "财务核对";
  if (row.takeoverStatus === "pending_review") return "主管复核";
  return row.takeoverStatus === "confirmed" || row.takeoverStatus === "voided"
    ? "查看接管"
    : "继续接管";
}

export function historicalTakeoverReturnTargetFromError(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const projectId = "projectId" in error && typeof error.projectId === "string"
    ? error.projectId.trim()
    : "";
  const takeoverId = "takeoverId" in error && typeof error.takeoverId === "string"
    ? error.takeoverId.trim()
    : "";
  return projectId && takeoverId ? { projectId, takeoverId } : null;
}

export const contractFilterFields: ContractFilterField[] = [
  {
    key: "project",
    label: "项目",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "contractStatus",
    label: "合同状态",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "archiveStatus",
    label: "归档状态",
    placeholder: "全部",
    type: "select"
  },
  {
    key: "keyword",
    label: "关键词",
    placeholder: "编号/名称/相对方",
    type: "keyword"
  }
];

export const contractStatusFilterOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "审批中", value: "in_approval" },
  { label: "待盖章", value: "approved_pending_seal" },
  { label: "用章中", value: "in_seal" },
  { label: "待上传双签件", value: "seal_approved_pending_archive" },
  { label: "待归档确认", value: "pending_archive_confirm" },
  { label: "已生效", value: "effective" },
  { label: "已驳回", value: "approval_rejected" },
  { label: "已放弃", value: "abandoned" },
  { label: "已作废", value: "voided" }
] as const;

export function contractPostApprovalActionLabel(input: {
  status?: string | null;
  currentNode?: string | null;
  nextAction?: string | null;
}): string {
  const status = (input.status ?? "").trim();
  if (status === "approved_pending_seal" || status === "pending_seal" || status === "in_seal") {
    return "去确认盖章";
  }
  if (status === "seal_approved_pending_archive") {
    return "去上传双签件";
  }
  if (status === "pending_archive_confirm") {
    return "去归档确认";
  }
  const combined = `${input.currentNode ?? ""} ${input.nextAction ?? ""}`;
  if (/待归档确认|待确认归档|归档确认/.test(combined)) {
    return "去归档确认";
  }
  if (/待上传双签件|待上传归档|待上传签章原件|上传双方签章|上传签章/.test(combined)) {
    return "去上传双签件";
  }
  if (/待盖章|待用章|已批待用印|确认盖章|用章/.test(combined)) {
    return "去确认盖章";
  }
  return "查看详情";
}

export const contractSummaryItems: ContractSummaryItem[] = [
  { label: "正式台账", value: "0", tone: "primary" },
  { label: "我的草稿", value: "0", tone: "primary" },
  { label: "退回待修改", value: "0", tone: "warning" },
  { label: "已结束", value: "0", tone: "default" }
];

export const CONTRACT_LEDGER_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const contractLedgerColumnDefs: JgLedgerColumnDefinition<ContractLedgerRow>[] = [
  {
    key: "contractNo",
    label: "合同编号",
    required: true,
    defaultVisible: true,
    defaultWidth: 184,
    minWidth: 176,
    cellRole: "code",
    sortable: true
  },
  {
    key: "name",
    label: "合同名称",
    required: true,
    defaultVisible: true,
    defaultWidth: 230,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "project",
    label: "项目",
    defaultVisible: true,
    defaultWidth: 220,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "partyA",
    label: "甲方",
    defaultVisible: true,
    defaultWidth: 184,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "partyB",
    label: "乙方",
    defaultVisible: true,
    defaultWidth: 184,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "contractRelationshipLabel",
    label: "合同分类",
    defaultVisible: true,
    defaultWidth: 120,
    minWidth: 112,
    cellRole: "short"
  },
  {
    key: "amount",
    label: "金额/控制金额",
    defaultVisible: true,
    defaultWidth: 164,
    minWidth: 164,
    align: "right",
    cellRole: "money",
    sortable: true
  },
  {
    key: "initiatorName",
    label: "经办人",
    defaultVisible: true,
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "currentNode",
    label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
    defaultVisible: true,
    defaultWidth: 168,
    minWidth: 132,
    cellRole: "full-name"
  },
  {
    key: "createdAt",
    label: "提交时间",
    defaultVisible: true,
    defaultWidth: 156,
    minWidth: 148,
    cellRole: "time",
    sortable: true
  },
  {
    key: "typePricing",
    label: "类型/计价方式",
    defaultVisible: false,
    defaultWidth: 164,
    minWidth: 140,
    cellRole: "full-name"
  },
  {
    key: "version",
    label: "版本",
    defaultVisible: false,
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "pendingOwner",
    label: "待办人",
    defaultVisible: false,
    defaultWidth: 120,
    minWidth: 100,
    cellRole: "short"
  },
  {
    key: "stalledFor",
    label: "停留时长",
    defaultVisible: false,
    defaultWidth: 104,
    minWidth: 92,
    cellRole: "time"
  },
  {
    key: "returnReason",
    label: "退回原因",
    defaultVisible: false,
    defaultWidth: 220,
    minWidth: 160,
    cellRole: "summary"
  },
  {
    key: "nextAction",
    label: "下一步动作",
    defaultVisible: false,
    defaultWidth: 124,
    minWidth: 112,
    cellRole: "short"
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultVisible: false,
    defaultWidth: 156,
    minWidth: 148,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 180,
    minWidth: 168,
    cellRole: "actions",
    resizable: false
  }
];

export const defaultContractLedgerColumnKeys = contractLedgerColumnDefs
  .filter((column) => column.key !== "operation" && (column.required || column.defaultVisible !== false))
  .map((column) => column.key);

export const contractLedgerColumns: PrimaryTableCol<ContractLedgerRow>[] = contractLedgerColumnDefs.map(
  (column) => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    align: column.align,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  })
);

const CONTRACT_SORT_COLUMN_TO_SERVER: Record<string, string> = {
  createdAt: "createdAt",
  updatedAt: "updatedAt",
  amount: "amountYuan",
  contractNo: "contractNo"
};

const CONTRACT_SERVER_TO_SORT_COLUMN: Record<string, string> = {
  createdAt: "createdAt",
  updatedAt: "updatedAt",
  amountYuan: "amount",
  contractNo: "contractNo"
};

export function mapContractSortToServerParam(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const serverField = CONTRACT_SORT_COLUMN_TO_SERVER[sort.key];
  if (!serverField) return "";
  if (serverField === "createdAt" && sort.direction === "desc") {
    return "";
  }
  return `${serverField}:${sort.direction}`;
}

export function parseServerSortToContractSort(rawSort: string): PersonalTableSort | null {
  const trimmed = rawSort.trim();
  if (!trimmed) {
    return { ...CONTRACT_LEDGER_DEFAULT_SORT };
  }
  const [rawField, rawDirection] = trimmed.split(":");
  const columnKey = CONTRACT_SERVER_TO_SORT_COLUMN[rawField];
  if (!columnKey) {
    return null;
  }
  return {
    key: columnKey,
    direction: rawDirection === "asc" ? "asc" : "desc"
  };
}

/**
 * 修正 TDesign `<t-table>` 默认降序（如 `createdAt:desc`）时的表头点击循环：
 * 首次点击当前降序默认列会触发 `undefined`；此时应顺滑切换为该列 `asc`，而非立刻弹回 `desc` 卡死。
 * 取消其他列排序（`undefined`）时恢复默认降序。
 */
export function resolveNextDefaultDescTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = CONTRACT_LEDGER_DEFAULT_SORT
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

export const contractLedgerRows: ContractLedgerRow[] = [];

export const contractPaginationBlockReason =
  "当前视图按系统分页并统计全部可见记录；切换视图或页码会重新读取。";

export function contractLedgerFilterOptions(rows: readonly ContractLedgerRow[]) {
  return {
    project: ledgerSelectOptions(rows.map((row) => row.project), "全部项目"),
    contractStatus: ledgerSelectOptions(rows.map((row) => row.currentNode), "全部合同状态"),
    archiveStatus: ledgerSelectOptions(rows.map(contractArchiveStatus), "全部归档状态")
  };
}

export function emptyContractLedgerFilters(): ContractLedgerFilters {
  return {
    project: "",
    contractStatus: "",
    archiveStatus: "",
    keyword: ""
  };
}

export function filterContractLedgerRows<Row extends ContractLedgerRow>(
  rows: readonly Row[],
  filters: ContractLedgerFilters
): Row[] {
  return rows.filter((row) => {
    const statusText = `${row.currentNode} ${row.nextAction} ${row.returnReason}`;
    const keywordText = [
      row.contractNo,
      row.name,
      row.project,
      row.partyA ?? row.signingParty ?? "",
      row.partyB ?? row.counterparty,
      row.counterparty,
      row.initiatorName ?? "",
      row.currentNode,
      row.pendingOwner,
      row.nextAction
    ].join(" ");

    return (
      includesText(row.project, filters.project) &&
      includesText(statusText, filters.contractStatus) &&
      includesText(contractArchiveStatus(row), filters.archiveStatus) &&
      includesText(keywordText, filters.keyword)
    );
  });
}

function contractArchiveStatus(row: ContractLedgerRow) {
  const statusText = `${row.currentNode} ${row.nextAction}`;
  if (/已生效|发起结算/.test(statusText)) return "已生效";
  if (/归档/.test(statusText)) return "待归档确认";
  return "未进入归档";
}

function includesText(value: string, query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) {
    return true;
  }

  return value.toLocaleLowerCase().includes(normalized);
}

function ledgerSelectOptions(values: readonly string[], allLabel: string) {
  const unique = [...new Set(values.filter(Boolean))].sort((left, right) =>
    left.localeCompare(right, "zh-CN")
  );
  return [{ label: allLabel, value: "" }, ...unique.map((value) => ({ label: value, value }))];
}

export const CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const contractWorkbenchStageFilterOptions: ReadonlyArray<{
  label: string;
  value: "" | ContractWorkbenchUnifiedStageFilter;
}> = [
  { label: "全部阶段", value: "" },
  { label: "审批中", value: "in_approval" },
  { label: "待盖章", value: "pending_seal" },
  { label: "待传双签件", value: "pending_archive_upload" },
  { label: "待归档/待确认", value: "pending_archive_confirm_or_confirm" }
];

export const contractWorkbenchSourceModeOptions: ReadonlyArray<{
  label: string;
  value: "" | ContractWorkbenchUnifiedSourceMode;
}> = [
  { label: "全部来源", value: "" },
  { label: "新签送审", value: "new_approval" },
  { label: "已签补录", value: "signed_record" },
  { label: "历史接管", value: "legacy_takeover" },
  { label: "补充变更", value: "supplement_change" }
];

export const contractWorkbenchSortOptions = [
  { label: "最近更新优先（默认）", value: "" },
  { label: "创建时间倒序", value: "createdAt:desc" },
  { label: "创建时间正序", value: "createdAt:asc" },
  { label: "合同编号顺序", value: "code:asc" },
  { label: "金额从高到低", value: "amountYuan:desc" },
  { label: "金额从低到高", value: "amountYuan:asc" }
] as const;

export const contractWorkbenchUnifiedColumnDefs: JgLedgerColumnDefinition<ContractWorkbenchUnifiedRow>[] = [
  {
    key: "relationship",
    label: "合同分类",
    defaultVisible: true,
    defaultWidth: 112,
    minWidth: 100,
    cellRole: "short"
  },
  {
    key: "sourceMode",
    label: "入账来源",
    defaultVisible: true,
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "code",
    label: "合同编号",
    required: true,
    defaultVisible: true,
    defaultWidth: 184,
    minWidth: 176,
    cellRole: "code",
    sortable: true
  },
  {
    key: "name",
    label: "合同名称",
    required: true,
    defaultVisible: true,
    defaultWidth: 230,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "projectName",
    label: "所属项目",
    defaultVisible: true,
    defaultWidth: 200,
    minWidth: 164,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "partyAName",
    label: "甲方",
    defaultVisible: true,
    defaultWidth: 180,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "partyBName",
    label: "乙方",
    defaultVisible: true,
    defaultWidth: 180,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "amountDisplay",
    label: "合同金额",
    defaultVisible: true,
    defaultWidth: 164,
    minWidth: 152,
    align: "right",
    cellRole: "money",
    sortable: true
  },
  {
    key: "statusLabel",
    label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
    defaultVisible: true,
    defaultWidth: 184,
    minWidth: 152,
    cellRole: "full-name"
  },
  {
    key: "ownerName",
    label: "经办人",
    defaultVisible: true,
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "returnReason",
    label: "退回原因",
    defaultVisible: false,
    defaultWidth: 220,
    minWidth: 160,
    cellRole: "summary"
  },
  {
    key: "updatedAt",
    label: "最近更新",
    defaultVisible: true,
    defaultWidth: 156,
    minWidth: 148,
    cellRole: "time",
    sortable: true
  },
  {
    key: "createdAt",
    label: "创建时间",
    defaultVisible: false,
    defaultWidth: 156,
    minWidth: 148,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 168,
    minWidth: 156,
    cellRole: "actions",
    resizable: false
  }
];

const WORKBENCH_SORT_COLUMN_TO_SERVER: Record<string, string> = {
  updatedAt: "updatedAt",
  createdAt: "createdAt",
  amountDisplay: "amountYuan",
  code: "code",
  projectName: "projectName"
};

const WORKBENCH_SERVER_TO_SORT_COLUMN: Record<string, string> = {
  updatedAt: "updatedAt",
  createdAt: "createdAt",
  amountYuan: "amountDisplay",
  code: "code",
  projectName: "projectName"
};

export function mapWorkbenchUnifiedSortToServerParam(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const serverField = WORKBENCH_SORT_COLUMN_TO_SERVER[sort.key];
  if (!serverField) return "";
  if (serverField === "updatedAt" && sort.direction === "desc") {
    return "";
  }
  return `${serverField}:${sort.direction}`;
}

export function parseServerSortToWorkbenchUnifiedSort(rawSort: string): PersonalTableSort | null {
  const trimmed = rawSort.trim();
  if (!trimmed) {
    return { ...CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT };
  }
  const [rawField, rawDirection] = trimmed.split(":");
  const columnKey = WORKBENCH_SERVER_TO_SORT_COLUMN[rawField];
  if (!columnKey) {
    return null;
  }
  return {
    key: columnKey,
    direction: rawDirection === "asc" ? "asc" : "desc"
  };
}
