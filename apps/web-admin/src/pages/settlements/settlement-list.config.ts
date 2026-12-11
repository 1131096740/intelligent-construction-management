import type {
  SettlementSourceLineReadModel,
  SettlementWorkbenchView
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  SettlementWorkbenchArchiveStatusFilter,
  SettlementWorkbenchStatusFilter
} from "../../api/settlement-core.api";
import type { JgFilterChip } from "../../components/JgFilterBar.vue";
import { centsTextToYuanText } from "../../lib/money";

export type SettlementTone = "default" | "primary" | "warning" | "danger" | "success";

export interface SettlementLedgerFilters {
  projectId: string;
  status: "" | SettlementWorkbenchStatusFilter;
  archiveStatus: "" | SettlementWorkbenchArchiveStatusFilter;
  keyword: string;
}

export type SettlementFilterKey = keyof SettlementLedgerFilters;

export interface SettlementLedgerRow {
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
  nodeTone: SettlementTone;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  abandonReason?: string | null;
  nextAction: string;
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
  { label: "已退回", value: "approval_rejected" },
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
 * 结算工作台默认 8 核心决策列（7 可配置列 + 1 固定右操作列，总宽 1164px，1440px 首屏零横向溢出）。
 */
export const DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS = [
  "settlementNo",
  "project",
  "contractNo",
  "counterparty",
  "amount",
  "currentNode",
  "updatedAt"
] as const;

export const settlementLedgerColumns: PrimaryTableCol<SettlementLedgerRow>[] = [
  { colKey: "settlementNo", title: "结算编号", width: 176, ellipsis: true },
  { colKey: "project", title: "所属项目", minWidth: 160, ellipsis: true },
  { colKey: "contractNo", title: "关联合同", width: 184, ellipsis: true },
  { colKey: "counterparty", title: "乙方单位", minWidth: 152, ellipsis: true },
  { colKey: "amount", title: "结算金额", width: 136, align: "right" },
  { colKey: "currentNode", title: "当前状态", width: 112 },
  { colKey: "updatedAt", title: "更新时间", width: 144, ellipsis: true },
  { colKey: "contractName", title: "合同名称", width: 180, ellipsis: true },
  { colKey: "contractRelationshipLabel", title: "合同分类", width: 156, ellipsis: true },
  { colKey: "period", title: "结算期间", width: 120, ellipsis: true },
  { colKey: "initiatorName", title: "经办人 / 提交人", width: 124, ellipsis: true },
  { colKey: "pendingOwner", title: "当前处理人", width: 112, ellipsis: true },
  { colKey: "stalledFor", title: "停留时长", width: 96, ellipsis: true },
  { colKey: "returnReason", title: "退回原因", width: 160, ellipsis: true },
  { colKey: "nextAction", title: "下一步动作", width: 128, ellipsis: true },
  { colKey: "operation", title: "操作", width: 100, fixed: "right" }
];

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
    contractAmount:
      row.contractAmountCents === null
        ? "—"
        : `¥${centsTextToYuanText(row.contractAmountCents)}`,
    settledAmount: `¥${centsTextToYuanText(row.settledAmountCents)}`,
    remainingAmount:
      row.remainingAmountCents === null
        ? "—"
        : `¥${centsTextToYuanText(row.remainingAmountCents)}`,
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
  "台账按服务端分页与条件检索展示；页签计数反映当前账号可见范围，筛选条件作用于全部可见结算记录。";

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
  return status;
}

export function settlementArchiveStatusLabel(archiveStatus: string): string {
  const matched = settlementArchiveStatusFilterOptions.find(
    (option) => option.value === archiveStatus
  );
  return matched && matched.value ? matched.label : archiveStatus;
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
      valueLabel: projectLabels.get(filters.projectId) ?? filters.projectId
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
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 16);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) {
    return `${trimmed.slice(0, 10)} ${trimmed.slice(11, 16)}`;
  }
  return trimmed;
}

export function hasMeaningfulReturnReason(
  row: Pick<SettlementLedgerRow, "returnReason" | "abandonReason">
): boolean {
  const reason = (row.abandonReason || row.returnReason || "").trim();
  return Boolean(reason && reason !== "-" && reason !== "—");
}
