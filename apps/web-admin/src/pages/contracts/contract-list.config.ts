import type { PrimaryTableCol } from "tdesign-vue-next";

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
  nodeTone: ContractStatusTone;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  nextAction: string;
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
  { label: "已批待用印", value: "approved_pending_seal" },
  { label: "用印审批中", value: "in_seal" },
  { label: "待上传签章原件", value: "seal_approved_pending_archive" },
  { label: "待归档确认", value: "pending_archive_confirm" },
  { label: "已生效", value: "effective" },
  { label: "已驳回", value: "approval_rejected" },
  { label: "已放弃", value: "abandoned" },
  { label: "已作废", value: "voided" }
] as const;

export const contractSummaryItems: ContractSummaryItem[] = [
  { label: "正式台账", value: "0", tone: "primary" },
  { label: "我的草稿", value: "0", tone: "primary" },
  { label: "退回待修改", value: "0", tone: "warning" },
  { label: "已结束", value: "0", tone: "default" }
];

export const contractLedgerColumns: PrimaryTableCol<ContractLedgerRow>[] = [
  { colKey: "contractRelationshipLabel", title: "合同分类", minWidth: 120 },
  { colKey: "contractNo", title: "合同编号", width: 176, minWidth: 176, ellipsis: true },
  { colKey: "name", title: "合同名称", minWidth: 200, ellipsis: true },
  { colKey: "project", title: "项目", minWidth: 200, ellipsis: true },
  { colKey: "partyA", title: "甲方", minWidth: 148, ellipsis: true },
  { colKey: "partyB", title: "乙方", minWidth: 148, ellipsis: true },
  { colKey: "initiatorName", title: "经办人", width: 88 },
  { colKey: "typePricing", title: "类型/计价方式", minWidth: 152 },
  { colKey: "amount", title: "金额/控制金额", width: 164, minWidth: 164, align: "right" },
  { colKey: "version", title: "版本", width: 108 },
  { colKey: "currentNode", title: "当前节点", width: 112 },
  { colKey: "pendingOwner", title: "当前处理人", width: 104 },
  { colKey: "stalledFor", title: "停留时长", width: 88 },
  { colKey: "returnReason", title: "退回原因", minWidth: 136 },
  { colKey: "nextAction", title: "下一步动作", width: 112 },
  { colKey: "updatedAt", title: "更新时间", width: 148 },
  { colKey: "operation", title: "操作", width: 168, fixed: "right" }
];

export const contractLedgerRows: ContractLedgerRow[] = [];

export const contractPaginationBlockReason =
  "当前视图由服务端分页并统计全部可见记录；切换视图或页码会重新读取。";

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
