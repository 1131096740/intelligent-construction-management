import { isApprovalOverdue } from "@jiangkong/shared-domain";
import type {
  ApprovalProgress,
  ApprovalProgressQueueStage
} from "../../api/approval-progress.api";
import type { WorkItemReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { resolveApprovalPartyLabels } from "../../lib/approval-party-labels";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import { formatBeijingDateTime } from "../../lib/date-display";
import { formatCentsDisplay } from "../../lib/money";
import {
  isSummaryRiskTag,
  normalizeApprovalAmount,
  normalizeSummaryTags,
  resolveApprovalPeopleSummary,
  resolveApprovalScopeDisplayText,
  resolveVisibleSummaryTags,
  type ApprovalPeopleSummary,
  type ApprovalPeopleSummaryInput
} from "../../lib/document-summary-display";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";

export {
  isSummaryRiskTag,
  normalizeApprovalAmount,
  normalizeSummaryTags,
  resolveApprovalPartyLabels,
  resolveApprovalPeopleSummary,
  resolveApprovalScopeDisplayText,
  resolveVisibleSummaryTags,
  type ApprovalPeopleSummary,
  type ApprovalPeopleSummaryInput
};

export type ApprovalCenterTabKey =
  | "pendingApproval"
  | "upcomingApproval"
  | "startedByMe"
  | "allActive";
export type ApprovalCenterLegacyTabKey = "participated" | "viewable";
export type ApprovalCenterAnyTabKey = ApprovalCenterTabKey | ApprovalCenterLegacyTabKey;
export type ApprovalActionGroupFilter = "all" | "approval" | "review";
export type ApprovalAllActiveStageFilter = "all" | "approved_by_me" | "viewer";
export type ApprovalStatusTheme = "default" | "primary" | "warning" | "danger" | "success";

export interface ApprovalCenterTab {
  key: ApprovalCenterTabKey;
  label: string;
  emptyText: string;
}

/** 方案 A 四大在途视图：待我审批 / 即将到我 / 我发起的 / 全部在途（已办结单据统一归口至审批归档）。 */
export const approvalCenterTabs: ApprovalCenterTab[] = [
  { key: "pendingApproval", label: "待我审批", emptyText: "当前没有需要你处理的审批。" },
  { key: "upcomingApproval", label: "即将到我", emptyText: "当前没有排队即将流转到你的在途审批。" },
  { key: "startedByMe", label: "我发起的", emptyText: "当前没有由你发起且仍在办理中的审批。" },
  { key: "allActive", label: "全部在途", emptyText: "当前没有进行中的在途审批流程。" }
];

export const approvalActionGroupFilterOptions: ReadonlyArray<{
  value: ApprovalActionGroupFilter;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "approval", label: "待审批" },
  { value: "review", label: "待复核确认" }
];

export const approvalAllActiveStageFilterOptions: ReadonlyArray<{
  value: ApprovalAllActiveStageFilter;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "approved_by_me", label: "我已批·等下游" },
  { value: "viewer", label: "仅查看" }
];

export const APPROVAL_CENTER_DEFAULT_PAGE_SIZE = 20;
export const APPROVAL_CENTER_PAGE_SIZE_OPTIONS = [20, 30, 50, 100];

export interface ApprovalCenterFilters {
  keyword: string;
  projectId?: string;
  projectName: string;
  businessType: string;
  applicantName: string;
  status: string;
  overdueOnly: boolean;
  actionGroup: ApprovalActionGroupFilter;
  allActiveStage?: ApprovalAllActiveStageFilter;
}

export const emptyApprovalCenterFilters: ApprovalCenterFilters = {
  keyword: "",
  projectId: "",
  projectName: "",
  businessType: "",
  applicantName: "",
  status: "",
  overdueOnly: false,
  actionGroup: "all",
  allActiveStage: "all"
};

function queryValue(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
}

/** 兼容旧链接 `?view=participated` / `?view=viewable`，统一路由至 `allActive`；未知视图回落到 `pendingApproval`。 */
export function normalizeApprovalCenterTabKey(rawView: string): ApprovalCenterTabKey {
  if (rawView === "participated" || rawView === "viewable") {
    return "allActive";
  }
  return approvalCenterTabs.some(tab => tab.key === rawView)
    ? (rawView as ApprovalCenterTabKey)
    : "pendingApproval";
}

/** 分组深链（G8）把视图与筛选带进审批中心；旧参与/查看视图兼容映射至全部在途，未知视图回落到待我审批。 */
export function readApprovalCenterQuery(query: Record<string, unknown>): {
  view: ApprovalCenterTabKey;
  filters: ApprovalCenterFilters;
} {
  const view = queryValue(query.view);
  const rawActionGroup = queryValue(query.actionGroup);
  const actionGroup: ApprovalActionGroupFilter =
    rawActionGroup === "approval" || rawActionGroup === "review" ? rawActionGroup : "all";
  const rawStage = queryValue(query.stage);
  const allActiveStage: ApprovalAllActiveStageFilter =
    rawStage === "approved_by_me"
      ? "approved_by_me"
      : rawStage === "viewer" || rawStage === "viewer_only"
        ? "viewer"
        : "all";
  return {
    view: normalizeApprovalCenterTabKey(view),
    filters: {
      keyword: queryValue(query.keyword),
      projectId: queryValue(query.projectId),
      projectName: queryValue(query.project),
      businessType: queryValue(query.businessType),
      applicantName: queryValue(query.applicant),
      status: queryValue(query.status),
      overdueOnly: queryValue(query.overdue) === "1",
      actionGroup,
      allActiveStage
    }
  };
}

export function resolveApprovalWorkItemTargetPath(
  item: Pick<WorkItemReadModel, "targetPath" | "businessType" | "businessId">
): string {
  const direct = item.targetPath?.trim();
  if (direct) return direct;
  const businessId = item.businessId?.trim();
  if (!businessId) return "";
  const encodedId = encodeURIComponent(businessId);
  switch (item.businessType) {
    case "project_fund_plan":
      return `/项目资金计划/${encodedId}`;
    case "outbound_loan":
      return `/借款总台账/对外出借/${encodedId}`;
    case "outbound_loan_write_off":
      return `/借款总台账/坏账核销/${encodedId}`;
    case "outbound_loan_backfill":
      return `/借款总台账/补录已出借/${encodedId}`;
    case "outbound_loan_repayment":
      return `/借款总台账/收回本金/${encodedId}`;
    case "loan_bilateral_offset":
      return `/借款总台账/双向互抵/${encodedId}`;
    default:
      return "";
  }
}

export const approvalStatusLabels: Record<string, string> = {
  in_progress: "审批中",
  approval_pending: "审批中",
  approved_pending_disbursement: "已批待放款",
  partially_disbursed: "部分已放款",
  disbursed: "已放款",
  confirmed: "已生效",
  reversed: "已冲销",
  pending_review: "待复核",
  pending_confirm: "待确认",
  pending_finance: "待财务复核",
  pending_finance_review: "待财务复核",
  pending_cashier: "待出纳办理",
  pending_receipt: "待确认收款",
  pending_contract_confirmation: "待合同确认",
  pending_archive_confirm: "待归档确认",
  approved_pending_archive: "已审批待归档",
  archive_pending: "待归档",
  approved_pending_seal: "待用印",
  seal_approved_pending_archive: "已批用章待归档",
  attested: "已核实待复核",
  drafts_generated: "已生成草稿待确认",
  partially_activated: "部分生效待复核",
  pending: "待审核",
  chairman_review: "待董事长审核",
  submitted: "待复核",
  requested: "待确认",
  under_review: "待复核",
  approved: "已通过",
  completed: "已通过",
  effective: "已通过",
  rejected: "已驳回",
  rejected_held: "已驳回待处理",
  returned: "已退回",
  returned_to_applicant: "已退回",
  returned_for_revision: "已退回待修改",
  needs_supplement: "待补充材料",
  approval_rejected: "已退回",
  withdrawn: "已撤回",
  draft: "草稿",
  abandoned: "已放弃",
  voided: "已作废",
  cancelled: "已作废",
  canceled: "已作废",
  terminated: "已终止"
};

export const approvalBusinessTypeLabels: Record<string, string> = {
  contract_version: "合同审批",
  contract: "合同审批",
  settlement: "结算审批",
  payment_request: "付款审批",
  payment: "付款审批",
  project_fund_plan: "项目资金计划审批",
  expense_claim: "费用审批",
  project_expense_request: "项目支出审批",
  spot_procurement_version: "零采申请审批",
  spot_procurement: "零采申请审批",
  spot_procurement_payment: "零采付款审批",
  spot_payment: "零采付款审批",
  project_financing_quota: "垫资额度审批",
  project_settlement_exception_quota: "结算例外额度审批",
  general_procurement: "综合采购审批",
  company_transfer: "公司互转审批",
  fund_execution_case: "资金执行审批",
  contract_work_completion: "履约确认审批",
  temporary_contract_advance: "待补合同暂付款",
  temporary_contract_advance_expense_conversion: "暂付款转费用",
  external_contract_application: "表外/对上合同",
  fund_account_balance_registration: "资金余额复核",
  registered_principal_return: "垫资本金归还",
  outbound_loan: "对外出借审批",
  outbound_loan_write_off: "坏账核销审批",
  outbound_loan_backfill: "补录已出借",
  outbound_loan_repayment: "收回出借本金",
  loan_bilateral_offset: "双向显式互抵",
  actual_purchase_batch_correction: "采购成本更正",
  contract_takeover: "合同接管复核",
  archive: "归档复核"
};

const REJECTED_STATUSES = new Set([
  "rejected",
  "rejected_held",
  "returned",
  "returned_to_applicant",
  "returned_for_revision",
  "needs_supplement",
  "approval_rejected"
]);
const APPROVED_STATUSES = new Set(["approved", "completed", "effective"]);
const MUTED_STATUSES = new Set(["draft", "withdrawn", "abandoned", "voided", "cancelled", "canceled", "terminated"]);
const WARNING_STATUSES = new Set([
  "pending_review",
  "pending_confirm",
  "pending_finance",
  "pending_finance_review",
  "pending_cashier",
  "pending_receipt",
  "pending_contract_confirmation",
  "pending_archive_confirm",
  "approved_pending_archive",
  "archive_pending",
  "approved_pending_seal",
  "seal_approved_pending_archive",
  "attested",
  "drafts_generated",
  "partially_activated",
  "pending",
  "chairman_review",
  "submitted",
  "requested",
  "under_review"
]);

const GENERIC_ENDED_NODE_LABELS = new Set(["", "流程已结束", "已结束", "审批已结束"]);
const ENDED_APPROVAL_STATUS_LABELS = new Set([
  "已通过",
  "已驳回",
  "已退回",
  "已撤回",
  "已作废",
  "已终止"
]);
const GENERIC_APPROVAL_TITLES = new Set<string>([
  ...Object.values(approvalBusinessTypeLabels),
  "业务审批",
  "审批事项"
]);



function cleanText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isRejectedWorkItem(item: WorkItemReadModel): boolean {
  return Boolean(item.businessStatus && REJECTED_STATUSES.has(item.businessStatus));
}

export function resolveApprovalActionGroup(
  item: Pick<WorkItemReadModel, "actionGroup" | "type">
): "approval" | "review" {
  if (item.actionGroup === "review") return "review";
  if (item.actionGroup === "approval") return "approval";
  return item.type === "archive" ? "review" : "approval";
}

export function approvalActionGroupTag(
  item: Pick<WorkItemReadModel, "actionGroup" | "type">
): { label: string; theme: "primary" | "warning" } {
  return resolveApprovalActionGroup(item) === "review"
    ? { label: "待复核确认", theme: "warning" }
    : { label: "待审批", theme: "primary" };
}

export function countApprovalActionGroups(
  items: readonly WorkItemReadModel[]
): Record<ApprovalActionGroupFilter, number> {
  let approval = 0;
  let review = 0;
  for (const item of items) {
    if (resolveApprovalActionGroup(item) === "review") {
      review += 1;
    } else {
      approval += 1;
    }
  }
  return {
    all: items.length,
    approval,
    review
  };
}

export function approvalCenterTabCount(
  workItems: WorkItemsReadModel | null | undefined,
  tabKey: ApprovalCenterAnyTabKey
): number | undefined {
  if (tabKey === "pendingApproval") {
    return workItems?.approvalCenterMeta?.pendingApprovalTotal ?? workItems?.approvalCenter?.pendingApproval?.length ?? 0;
  }
  if (tabKey === "upcomingApproval") {
    return workItems?.approvalCenterMeta?.upcomingApprovalTotal ?? workItems?.approvalCenter?.upcomingApproval?.length ?? 0;
  }
  if (tabKey === "startedByMe") {
    return workItems?.approvalCenterMeta?.startedByMeTotal ?? workItems?.approvalCenter?.startedByMe?.length ?? 0;
  }
  return undefined;
}

export function upcomingQueueBadgeText(
  row: Pick<ApprovalCenterRow, "nodesAheadCount">
): string {
  if (typeof row.nodesAheadCount === "number" && row.nodesAheadCount > 0) {
    return `排队待到你 · 前方还差 ${row.nodesAheadCount} 棒`;
  }
  return "排队待到你";
}

export function upcomingTurnSubtitle(
  row: Pick<ApprovalCenterRow, "myUpcomingNodeName">
): string {
  const name = cleanText(row.myUpcomingNodeName);
  return name ? `轮到你：${name}` : "";
}

export function allActiveStageLabel(
  row: Pick<ApprovalCenterRow, "myQueueStage" | "viewerOnly">
): string {
  if (row.myQueueStage === "approved_by_me") return "我已批·等下游";
  if (row.myQueueStage === "upcoming_me") return "即将到我";
  if (row.myQueueStage === "pending_me") return "待我审批";
  if (row.myQueueStage === "initiated_by_me") return "我发起的";
  if (row.myQueueStage === "viewer" || row.viewerOnly) return "仅查看";
  return "";
}

export function overdueBadgeText(item: Pick<WorkItemReadModel, "overdue" | "stayedText">): string {
  if (item.overdue !== true) return "";
  const stayed = item.stayedText?.trim();
  return stayed ? `已逾期 · ${stayed}` : "已逾期";
}

export function approvalStatusLabel(status?: string): string {
  return status ? approvalStatusLabels[status] ?? "审批中" : "审批中";
}

export function approvalResultLabel(
  status?: string | null,
  resultLabel?: string | null
): string {
  const explicit = cleanText(resultLabel);
  if (explicit && !GENERIC_ENDED_NODE_LABELS.has(explicit)) {
    return explicit;
  }
  const normalized = cleanText(status);
  if (!normalized) return "审批中";
  return approvalStatusLabels[normalized] ?? "审批中";
}

export function approvalStatusTheme(
  status?: string | null,
  resultLabel?: string | null
): ApprovalStatusTheme {
  const normalized = cleanText(status);
  const label = approvalResultLabel(status, resultLabel);
  if (REJECTED_STATUSES.has(normalized) || label.includes("驳回") || label.includes("退回")) {
    return "danger";
  }
  if (APPROVED_STATUSES.has(normalized) || label.includes("通过")) {
    return "success";
  }
  if (MUTED_STATUSES.has(normalized) || label.includes("撤回") || label.includes("作废") || label.includes("终止")) {
    return "default";
  }
  if (WARNING_STATUSES.has(normalized) || label.startsWith("待")) {
    return "warning";
  }
  return "primary";
}

export function isEndedApprovalStatus(
  status?: string | null,
  statusLabel?: string | null
): boolean {
  const normalizedStatus = cleanText(status);
  if (
    APPROVED_STATUSES.has(normalizedStatus) ||
    REJECTED_STATUSES.has(normalizedStatus) ||
    MUTED_STATUSES.has(normalizedStatus)
  ) {
    return true;
  }
  const normalizedLabel = cleanText(statusLabel);
  return ENDED_APPROVAL_STATUS_LABELS.has(normalizedLabel);
}

export function resolveApprovalCurrentNode(
  currentNodeName?: string | null,
  statusLabel = "审批中"
): string {
  const node = cleanText(currentNodeName);
  if (!node || GENERIC_ENDED_NODE_LABELS.has(node) || ENDED_APPROVAL_STATUS_LABELS.has(node)) {
    return ENDED_APPROVAL_STATUS_LABELS.has(cleanText(statusLabel)) ? "—" : statusLabel;
  }
  const sanitized = sanitizeLedgerDisplayText(node, statusLabel);
  return ENDED_APPROVAL_STATUS_LABELS.has(sanitized) ? "—" : sanitized;
}

export function approvalBusinessTypeLabel(
  businessType?: string | null,
  explicitLabel?: string | null,
  title?: string | null,
  workItemType?: WorkItemReadModel["type"]
): string {
  const explicit = cleanText(explicitLabel);
  if (explicit) return explicit;
  const key = cleanText(businessType);
  if (key && approvalBusinessTypeLabels[key]) {
    return approvalBusinessTypeLabels[key];
  }
  const normalizedTitle = cleanText(title);
  if (normalizedTitle) {
    const colonIdx = normalizedTitle.search(/[：:]/u);
    if (colonIdx > 0 && colonIdx <= 12) {
      return normalizedTitle.slice(0, colonIdx).trim();
    }
    for (const label of Object.values(approvalBusinessTypeLabels)) {
      if (normalizedTitle === label || normalizedTitle.startsWith(label)) {
        return label;
      }
    }
  }
  if (workItemType === "archive") return "归档复核";
  if (workItemType === "contract_takeover") return "合同接管复核";
  if (workItemType === "payment_execution") return "付款执行";
  if (workItemType === "procurement") return "采购审批";
  return "业务审批";
}

export function resolveApprovalSummary(input: {
  summary?: string | null;
  title?: string | null;
  businessTypeLabel: string;
  projectName?: string | null;
  businessCode?: string | null;
}): string {
  const explicitSummary = cleanText(input.summary);
  if (explicitSummary) return explicitSummary;
  const title = cleanText(input.title);
  if (title && title !== input.businessTypeLabel && !GENERIC_APPROVAL_TITLES.has(title)) {
    return title;
  }
  const context = [cleanText(input.projectName), cleanText(input.businessCode)].filter(Boolean).join(" · ");
  if (context) {
    return title ? `${title}（${context}）` : context;
  }
  return title || input.businessTypeLabel || "—";
}

export function resolveHandlerAndProxy(
  rawHandlerName?: string | null,
  rawApplicantName?: string | null
): {
  handlerName: string;
  applicantName: string;
  proxyApplicantSubtitle: string;
} {
  const handler = cleanText(rawHandlerName);
  const applicant = cleanText(rawApplicantName);
  const proxyApplicantSubtitle =
    applicant && handler && applicant !== handler ? `申请人：${applicant}` : "";
  return {
    handlerName: handler || applicant || "—",
    applicantName: applicant || handler || "—",
    proxyApplicantSubtitle
  };
}

export function shouldShowParallelCompletionText(
  row: Pick<ApprovalCenterRow, "parallelCompletionText" | "currentHandlerSubtitle">
): boolean {
  const text = cleanText(row.parallelCompletionText);
  if (!text) return false;
  const sanitizedSubtitle = sanitizeLedgerDisplayText(row.currentHandlerSubtitle, "");
  if (!sanitizedSubtitle) return true;
  return !sanitizedSubtitle.includes(text) && !/已批\s*\d+\s*\/\s*\d+/u.test(sanitizedSubtitle);
}

export function formatCentsToYuanText(amountCents?: number | string | bigint | null): string {
  if (amountCents === null || amountCents === undefined || amountCents === "") return "";
  if (typeof amountCents === "number") {
    if (!Number.isFinite(amountCents)) return "";
    return formatCentsDisplay(String(Math.round(amountCents)), { emptyText: "" });
  }
  return formatCentsDisplay(amountCents, { emptyText: "" });
}

export function parseApprovalAmountSortValue(
  amountCents?: number | string | null,
  amountText?: string | null
): number | null {
  if (amountCents !== null && amountCents !== undefined && amountCents !== "") {
    const numeric = typeof amountCents === "number" ? amountCents : Number(String(amountCents).trim());
    if (Number.isFinite(numeric)) return numeric / 100;
  }
  const text = cleanText(amountText);
  if (!text) return null;
  const cleaned = text.replaceAll(",", "");
  // 仅解析含货币符号（¥/￥）、货币单位（元/万元）或纯货币数字的文本，不把「共 15 条」「第 2 次修订」解析为金额。
  const symbolMatch = /([+-]?)\s*[¥￥]\s*([+-]?\d+(?:\.\d+)?)\s*(万(?:元)?)?/u.exec(cleaned);
  if (symbolMatch) {
    const signPrefix = symbolMatch[1] === "-" && !symbolMatch[2].startsWith("-") ? -1 : 1;
    const base = Number(symbolMatch[2]);
    if (!Number.isFinite(base)) return null;
    return signPrefix * base * (symbolMatch[3] ? 10000 : 1);
  }
  const unitMatch = /([+-]?\d+(?:\.\d+)?)\s*(万元|万|元)/u.exec(cleaned);
  if (unitMatch) {
    const base = Number(unitMatch[1]);
    if (!Number.isFinite(base)) return null;
    return base * (unitMatch[2].startsWith("万") ? 10000 : 1);
  }
  if (/^[+-]?\d+(?:\.\d{1,4})?$/u.test(cleaned)) {
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseTimestampMs(value?: string | null): number | null {
  const text = cleanText(value);
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function formatActiveProgressStayedText(updatedAtMs: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - updatedAtMs);
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return "";
  if (hours < 24) return `已停留 ${hours} 小时`;
  return `已停留 ${Math.floor(hours / 24)} 天`;
}

function resolveProgressTargetPath(item: ApprovalProgress): string | null {
  const explicit = cleanText(item.targetPath);
  if (explicit) return explicit;
  const resolved = resolveBusinessRecordRoute(item.businessType, item.businessId);
  if (typeof resolved === "string") return resolved;
  if (resolved && typeof resolved === "object" && "path" in resolved && typeof resolved.path === "string") {
    const query = "query" in resolved && resolved.query && typeof resolved.query === "object"
      ? new URLSearchParams(
        Object.entries(resolved.query as Record<string, unknown>)
          .filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[1]))
      ).toString()
      : "";
    return query ? `${resolved.path}?${query}` : resolved.path;
  }
  const fallback = resolveApprovalWorkItemTargetPath({
    targetPath: item.targetPath ?? "",
    businessType: item.businessType,
    businessId: item.businessId
  });
  return fallback || null;
}

export interface ApprovalCenterRow extends Record<string, unknown> {
  id: string;
  source: "work_item" | "progress";
  progressInstanceId?: string;
  progressBusinessType?: string;
  progressBusinessId?: string;
  businessType: string;
  businessId?: string;
  businessTypeLabel: string;
  statusKey: string;
  statusLabel: string;
  statusTheme: ApprovalStatusTheme;
  summary: string;
  summaryTags: string[];
  title: string;
  projectId?: string;
  projectName: string;
  scopeDisplayText: string;
  payerName: string;
  payerLabel: string;
  payeeName: string;
  payeeLabel: string;
  handlerName: string;
  applicantName: string;
  purchaserName: string;
  peoplePrimaryText: string;
  peopleSubText: string;
  applicantRoleLabel: string;
  proxyApplicantSubtitle: string;
  amountText: string;
  amountSortValue: number | null;
  businessCode: string;
  targetPath: string | null;
  submittedAt: string | null;
  submittedAtText: string;
  submittedAtMs: number | null;
  updatedAt: string | null;
  updatedAtText: string;
  updatedAtMs: number | null;
  currentNode: string;
  currentNodeIndex?: number;
  totalNodeCount?: number;
  myQueueStage?: ApprovalProgressQueueStage;
  myUpcomingNodeIndex?: number | null;
  myUpcomingNodeName?: string | null;
  nodesAheadCount?: number | null;
  canRemind?: boolean;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  stayedText: string;
  nextAction: string;
  overdue: boolean;
  overdueText: string;
  canHandle: boolean;
  canWithdraw?: boolean;
  withdrawHint?: string | null;
  viewerOnly: boolean;
  actionGroup?: "approval" | "review";
  parallelCompletion?: { completed: number; total: number };
  parallelCompletionText: string;
  isRejected: boolean;
  latestInAppReminder?: {
    id: string;
    actorName: string;
    remindedAt: string;
    note: string | null;
  } | null;
  workItem?: WorkItemReadModel;
  progressItem?: ApprovalProgress;
}

export function workItemToApprovalCenterRow(item: WorkItemReadModel): ApprovalCenterRow {
  const businessTypeLabel = approvalBusinessTypeLabel(
    item.businessType,
    item.businessTypeLabel,
    item.title,
    item.type
  );
  const statusKey = cleanText(item.businessStatus) || "in_progress";
  const statusLabel = approvalResultLabel(statusKey);
  const statusTheme = approvalStatusTheme(statusKey);
  const summary = resolveApprovalSummary({
    summary: item.summary,
    title: item.title,
    businessTypeLabel,
    projectName: item.projectName,
    businessCode: item.businessCode
  });
  const summaryTags = normalizeSummaryTags(item.summaryTags);
  const legacyPeople = resolveHandlerAndProxy(item.handlerName, item.applicantName);
  const people = resolveApprovalPeopleSummary({
    handlerName: item.handlerName,
    applicantName: item.applicantName,
    purchaserName: item.purchaserName,
    businessType: item.businessType,
    businessTypeLabel
  });
  const scopeDisplayText = resolveApprovalScopeDisplayText(
    item.projectName,
    summaryTags,
    item.businessType
  );
  const amountText = cleanText(item.amountText) || "—";
  const submittedAt = cleanText(item.submittedAt) || null;
  const submittedAtMs = parseTimestampMs(submittedAt);
  const stayedText = cleanText(item.stayedText);
  const submittedAtText = submittedAt
    ? formatBeijingDateTime(submittedAt)
    : (stayedText || "—");
  const targetPath = resolveApprovalWorkItemTargetPath(item) || null;
  const progressInstanceId =
    cleanText(item.progressInstanceId) ||
    cleanText(item.approvalInstanceId) ||
    (item.id.startsWith("approval:")
      ? item.id.slice("approval:".length)
      : item.id.startsWith("started:approval:")
        ? item.id.slice("started:approval:".length)
        : undefined);
  const rawProgressBusinessType = cleanText(item.progressBusinessType);
  const resolvedProgressBusinessType = resolveWorkItemProgressBusinessType({
    id: item.id,
    businessType: cleanText(item.businessType),
    progressBusinessType: rawProgressBusinessType || undefined,
    currentNode: cleanText(item.currentNode)
  });

  const rawProgressBusinessId = cleanText(item.progressBusinessId);
  const businessType = cleanText(item.businessType);
  const partyLabels = resolveApprovalPartyLabels(
    businessType || (item.type === "archive" || item.type === "contract_takeover" ? item.type : "")
  );
  const hasUpcomingMeta =
    typeof item.myUpcomingNodeIndex === "number" && item.canHandle !== true;
  const myQueueStage: ApprovalProgressQueueStage | undefined = hasUpcomingMeta
    ? "upcoming_me"
    : undefined;

  return {
    id: item.id,
    source: "work_item",
    progressInstanceId,
    progressBusinessType: resolvedProgressBusinessType || undefined,
    progressBusinessId: rawProgressBusinessId || undefined,
    businessType,
    businessId: cleanText(item.businessId) || undefined,
    businessTypeLabel,
    statusKey,
    statusLabel,
    statusTheme,
    summary,
    summaryTags,
    title: cleanText(item.title) || summary,
    projectId: cleanText(item.projectId) || undefined,
    projectName: cleanText(item.projectName) || "—",
    scopeDisplayText,
    payerName: cleanText(item.payerName) || cleanText(item.signingParty) || "—",
    payerLabel: partyLabels.payerLabel,
    payeeName: cleanText(item.payeeName) || "—",
    payeeLabel: partyLabels.payeeLabel,
    handlerName: people.handlerName,
    applicantName: people.applicantName,
    purchaserName: people.purchaserName,
    peoplePrimaryText: people.peoplePrimaryText,
    peopleSubText: people.peopleSubText,
    applicantRoleLabel: people.applicantRoleLabel,
    proxyApplicantSubtitle: legacyPeople.proxyApplicantSubtitle,
    amountText,
    amountSortValue: parseApprovalAmountSortValue(undefined, item.amountText),
    businessCode: cleanText(item.businessCode) || "—",
    targetPath,
    submittedAt,
    submittedAtText,
    submittedAtMs,
    updatedAt: null,
    updatedAtText: "—",
    updatedAtMs: null,
    currentNode: resolveApprovalCurrentNode(item.currentNode, statusLabel),
    currentNodeIndex: typeof item.currentNodeIndex === "number" ? item.currentNodeIndex : undefined,
    totalNodeCount: typeof item.totalNodeCount === "number" ? item.totalNodeCount : undefined,
    myQueueStage,
    myUpcomingNodeIndex: typeof item.myUpcomingNodeIndex === "number" ? item.myUpcomingNodeIndex : null,
    myUpcomingNodeName: cleanText(item.myUpcomingNodeName) || null,
    nodesAheadCount: typeof item.nodesAheadCount === "number" ? item.nodesAheadCount : null,
    canRemind: typeof item.canRemind === "boolean" ? item.canRemind : undefined,
    currentHandlerNames: item.currentHandlerNames,
    currentHandlerMode: item.currentHandlerMode,
    currentHandlerSubtitle: item.currentHandlerSubtitle ?? null,
    stayedText,
    nextAction: cleanText(item.nextAction),
    overdue: item.overdue === true,
    overdueText: overdueBadgeText(item),
    canHandle: hasUpcomingMeta ? false : Boolean(item.canHandle),
    canWithdraw: typeof item.canWithdraw === "boolean" ? item.canWithdraw : undefined,
    withdrawHint: cleanText(item.withdrawHint) || null,
    viewerOnly: false,
    actionGroup: resolveApprovalActionGroup(item),
    parallelCompletion: item.parallelCompletion,
    parallelCompletionText: parallelCompletionText(item),
    isRejected: isRejectedWorkItem(item),
    latestInAppReminder: item.latestInAppReminder ?? null,
    workItem: item
  };
}

export function approvalProgressToApprovalCenterRow(item: ApprovalProgress): ApprovalCenterRow {
  const businessTypeLabel = approvalBusinessTypeLabel(
    item.businessType,
    item.businessTypeLabel,
    item.title
  );
  const statusKey = cleanText(item.status) || "in_progress";
  const statusLabel = approvalResultLabel(statusKey, item.resultLabel);
  const statusTheme = approvalStatusTheme(statusKey, item.resultLabel);
  const summary = resolveApprovalSummary({
    summary: item.summary,
    title: item.title,
    businessTypeLabel,
    projectName: item.projectName,
    businessCode: item.businessCode
  });
  const summaryTags = normalizeSummaryTags(item.summaryTags);
  const legacyPeople = resolveHandlerAndProxy(
    item.handlerName,
    item.applicantName ?? item.applicant?.name
  );
  const people = resolveApprovalPeopleSummary({
    handlerName: item.handlerName,
    applicantName: item.applicantName ?? item.applicant?.name,
    purchaserName: item.purchaserName,
    businessType: item.businessType,
    businessTypeLabel
  });
  const scopeDisplayText = resolveApprovalScopeDisplayText(
    item.projectName,
    summaryTags,
    item.businessType
  );
  const formattedAmount = cleanText(item.amountText) || formatCentsToYuanText(item.amountCents);
  const submittedAt = cleanText(item.submittedAt) || cleanText(item.createdAt) || null;
  const submittedAtMs = parseTimestampMs(submittedAt);
  const updatedAt = cleanText(item.updatedAt) || cleanText(item.createdAt) || null;
  const updatedAtMs = parseTimestampMs(updatedAt);

  const isCompletedOrMuted =
    APPROVED_STATUSES.has(statusKey) ||
    MUTED_STATUSES.has(statusKey) ||
    REJECTED_STATUSES.has(statusKey);
  const currentNode = isCompletedOrMuted
    ? "—"
    : resolveApprovalCurrentNode(item.currentNodeName, statusLabel);
  const hasBackendHandlerInfo =
    item.currentHandlerNames !== undefined ||
    item.currentHandlerMode !== undefined ||
    Boolean(cleanText(item.currentHandlerSubtitle));
  const activeNode =
    item.nodes?.find(
      (node) =>
        node.status === "处理中" ||
        node.status === "pending" ||
        node.status === "in_progress"
    ) ??
    (Number.isInteger(item.currentNodeIndex) ? item.nodes?.[item.currentNodeIndex] : undefined);
  const progressHandlerNames = isCompletedOrMuted
    ? []
    : hasBackendHandlerInfo
      ? (item.currentHandlerNames ?? []).map((name) => cleanText(name)).filter(Boolean)
      : (
          item.pendingRecipients?.length
            ? item.pendingRecipients
            : (activeNode?.pending ?? [])
        )
          .map((person) => cleanText(person.name))
          .filter(Boolean);
  const progressHandlerMode: "single" | "any" | "all" | undefined = isCompletedOrMuted
    ? undefined
    : (item.currentHandlerMode ??
      (progressHandlerNames.length > 0
        ? item.parallelCompletion || activeNode?.mode === "会签" || activeNode?.mode === "all"
          ? "all"
          : activeNode?.mode === "或签" || activeNode?.mode === "any" || activeNode?.mode === "or"
            ? "any"
            : "single"
        : undefined));
  const backendHandlerSubtitle = isCompletedOrMuted ? "" : cleanText(item.currentHandlerSubtitle);
  const fallbackHandlerSubtitle =
    !isCompletedOrMuted && progressHandlerNames.length > 0 && item.parallelCompletion
      ? `多人审批（已批 ${item.parallelCompletion.completed}/${item.parallelCompletion.total}）`
      : !isCompletedOrMuted && progressHandlerNames.length > 0 && currentNode && currentNode !== statusLabel && currentNode !== "—"
        ? currentNode
        : null;
  const progressHandlerSubtitle = backendHandlerSubtitle || fallbackHandlerSubtitle;

  const businessType = cleanText(item.businessType);
  const partyLabels = resolveApprovalPartyLabels(businessType);

  const isActiveProgress = !isCompletedOrMuted;
  const activeActivityMs = updatedAtMs ?? submittedAtMs;
  const progressStayedText =
    isActiveProgress && activeActivityMs !== null
      ? formatActiveProgressStayedText(activeActivityMs)
      : "";
  const progressOverdue =
    isActiveProgress && activeActivityMs !== null
      ? isApprovalOverdue(new Date(activeActivityMs), new Date())
      : false;
  const progressOverdueText = progressOverdue
    ? (progressStayedText ? `已逾期 · ${progressStayedText}` : "已逾期")
    : "";

  return {
    id: item.id,
    source: "progress",
    progressInstanceId: item.id,
    businessType,
    businessId: cleanText(item.businessId) || undefined,
    businessTypeLabel,
    statusKey,
    statusLabel,
    statusTheme,
    summary,
    summaryTags,
    title: cleanText(item.title) || summary,
    projectId: cleanText(item.projectId) || undefined,
    projectName: cleanText(item.projectName) || "—",
    scopeDisplayText,
    payerName: cleanText(item.payerName) || "—",
    payerLabel: partyLabels.payerLabel,
    payeeName: cleanText(item.payeeName) || "—",
    payeeLabel: partyLabels.payeeLabel,
    handlerName: people.handlerName,
    applicantName: people.applicantName,
    purchaserName: people.purchaserName,
    peoplePrimaryText: people.peoplePrimaryText,
    peopleSubText: people.peopleSubText,
    applicantRoleLabel: people.applicantRoleLabel,
    proxyApplicantSubtitle: legacyPeople.proxyApplicantSubtitle,
    amountText: formattedAmount || "—",
    amountSortValue: parseApprovalAmountSortValue(item.amountCents, formattedAmount),
    businessCode: cleanText(item.businessCode) || "—",
    targetPath: resolveProgressTargetPath(item),
    submittedAt,
    submittedAtText: submittedAt ? formatBeijingDateTime(submittedAt) : "—",
    submittedAtMs,
    updatedAt,
    updatedAtText: updatedAt ? formatBeijingDateTime(updatedAt) : "—",
    updatedAtMs,
    currentNode,
    currentNodeIndex: typeof item.currentNodeIndex === "number" ? item.currentNodeIndex : undefined,
    totalNodeCount:
      typeof item.totalNodeCount === "number"
        ? item.totalNodeCount
        : item.nodes?.length,
    myQueueStage: item.myQueueStage,
    myUpcomingNodeIndex:
      typeof item.myUpcomingNodeIndex === "number" ? item.myUpcomingNodeIndex : null,
    myUpcomingNodeName: cleanText(item.myUpcomingNodeName) || null,
    nodesAheadCount:
      typeof item.nodesAheadCount === "number" ? item.nodesAheadCount : null,
    canRemind: Boolean(item.canRemind),
    currentHandlerNames: progressHandlerNames.length > 0 ? progressHandlerNames : undefined,
    currentHandlerMode: progressHandlerMode,
    currentHandlerSubtitle: progressHandlerSubtitle,
    stayedText: progressStayedText,
    nextAction: "",
    overdue: progressOverdue,
    overdueText: progressOverdueText,
    canHandle: Boolean(item.canHandle) && !item.viewerOnly && item.myQueueStage !== "upcoming_me",
    canWithdraw: item.canWithdraw === true,
    withdrawHint: cleanText(item.withdrawHint) || null,
    viewerOnly: Boolean(item.viewerOnly),
    parallelCompletion: item.parallelCompletion,
    parallelCompletionText: item.parallelCompletion
      ? `已批 ${item.parallelCompletion.completed}/${item.parallelCompletion.total}`
      : "",
    isRejected: REJECTED_STATUSES.has(statusKey),
    progressItem: item
  };
}

/**
 * 将「我发起的」工作项行与审批进度流合并，补齐权威的 canWithdraw / withdrawHint 与 progressInstanceId。
 */
export function enrichStartedByMeRowsWithWithdraw(
  rows: readonly ApprovalCenterRow[],
  progressItems: readonly ApprovalProgress[]
): ApprovalCenterRow[] {
  if (!rows.length || !progressItems.length) return [...rows];
  const byInstanceId = new Map<string, ApprovalProgress>();
  const byBusinessKey = new Map<string, ApprovalProgress>();
  for (const item of progressItems) {
    byInstanceId.set(item.id, item);
    if (item.businessType && item.businessId) {
      const key = `${item.businessType}:${item.businessId}`;
      const existing = byBusinessKey.get(key);
      if (!existing || (!existing.canWithdraw && item.canWithdraw)) {
        byBusinessKey.set(key, item);
      }
    }
  }
  return rows.map((row) => {
    const effectiveType = row.progressBusinessType || row.businessType;
    const matched =
      (row.progressInstanceId ? byInstanceId.get(row.progressInstanceId) : undefined) ??
      (effectiveType && row.businessId
        ? byBusinessKey.get(`${effectiveType}:${row.businessId}`)
        : undefined) ??
      (row.businessType && row.businessId
        ? byBusinessKey.get(`${row.businessType}:${row.businessId}`)
        : undefined);
    if (!matched) return row;
    const matchedPayerName = cleanText(matched.payerName);
    const matchedPayeeName = cleanText(matched.payeeName);
    const explicitWorkItemTypeLabel = cleanText(row.workItem?.businessTypeLabel);
    const matchedTypeLabel = cleanText(matched.businessTypeLabel);
    const nextBusinessTypeLabel = explicitWorkItemTypeLabel || matchedTypeLabel || row.businessTypeLabel;
    const matchedSummaryTags = normalizeSummaryTags(matched.summaryTags);
    const nextSummaryTags = row.summaryTags.length > 0 ? row.summaryTags : matchedSummaryTags;
    const matchedPurchaserName = cleanText(matched.purchaserName);
    const nextPurchaserName = row.purchaserName || matchedPurchaserName;
    const nextHandlerRaw = row.handlerName !== "—" ? row.handlerName : cleanText(matched.handlerName);
    const nextApplicantRaw =
      row.applicantName !== "—"
        ? row.applicantName
        : cleanText(matched.applicantName ?? matched.applicant?.name);
    const nextPeople = resolveApprovalPeopleSummary({
      handlerName: nextHandlerRaw,
      applicantName: nextApplicantRaw,
      purchaserName: nextPurchaserName,
      businessType: row.businessType || matched.businessType,
      businessTypeLabel: nextBusinessTypeLabel
    });
    const nextProjectName =
      row.projectName !== "—"
        ? row.projectName
        : (cleanText(matched.projectName) || "—");
    const nextScopeDisplayText = resolveApprovalScopeDisplayText(
      nextProjectName,
      nextSummaryTags,
      row.businessType || matched.businessType
    );
    return {
      ...row,
      progressInstanceId: row.progressInstanceId ?? matched.id,
      businessTypeLabel: nextBusinessTypeLabel,
      summaryTags: nextSummaryTags,
      projectName: nextProjectName,
      scopeDisplayText: nextScopeDisplayText,
      payerName: row.payerName !== "—" ? row.payerName : (matchedPayerName || row.payerName),
      payeeName: row.payeeName !== "—" ? row.payeeName : (matchedPayeeName || row.payeeName),
      handlerName: nextPeople.handlerName,
      applicantName: nextPeople.applicantName,
      purchaserName: nextPeople.purchaserName,
      peoplePrimaryText: nextPeople.peoplePrimaryText,
      peopleSubText: nextPeople.peopleSubText,
      applicantRoleLabel: nextPeople.applicantRoleLabel,
      canWithdraw:
        typeof row.workItem?.canWithdraw === "boolean"
          ? row.workItem.canWithdraw
          : typeof row.canWithdraw === "boolean"
            ? row.canWithdraw
            : matched.canWithdraw === true,
      withdrawHint: row.withdrawHint ?? (cleanText(matched.withdrawHint) || null),
      progressItem: row.progressItem ?? matched
    };
  });
}

/**
 * 判断「我发起的」工作项中是否仍有需要从审批进度流回退补齐 canWithdraw / progressInstanceId 的记录。
 * 当 GET /me/work-items 已直接返回布尔 canWithdraw 且可撤回项已有 progressInstanceId 时返回 false，避免多余翻页。
 */
export function hasUnresolvedStartedByMeWithdrawRows(
  rows: readonly ApprovalCenterRow[],
  progressItems: readonly ApprovalProgress[]
): boolean {
  if (!rows.length) return false;
  const matchedInstanceIds = new Set<string>();
  const matchedBusinessKeys = new Set<string>();
  for (const item of progressItems) {
    matchedInstanceIds.add(item.id);
    if (item.businessType && item.businessId) {
      matchedBusinessKeys.add(`${item.businessType}:${item.businessId}`);
    }
  }
  return rows.some((row) => {
    const hasAuthoritativeWithdraw = typeof row.workItem?.canWithdraw === "boolean";
    const needsProgressInstanceId =
      row.workItem?.canWithdraw === true && !row.progressInstanceId;
    if (hasAuthoritativeWithdraw && !needsProgressInstanceId) {
      return false;
    }
    const effectiveType = row.progressBusinessType || row.businessType;
    const hasMatchKey = Boolean(
      row.progressInstanceId ||
      (effectiveType && row.businessId) ||
      (row.businessType && row.businessId)
    );
    if (!hasMatchKey) return false;
    if (row.progressInstanceId && matchedInstanceIds.has(row.progressInstanceId)) {
      return false;
    }
    if (effectiveType && row.businessId && matchedBusinessKeys.has(`${effectiveType}:${row.businessId}`)) {
      return false;
    }
    if (row.businessType && row.businessId && matchedBusinessKeys.has(`${row.businessType}:${row.businessId}`)) {
      return false;
    }
    return true;
  });
}

export const APPROVAL_CENTER_COLUMNS: readonly JgLedgerColumnDefinition<ApprovalCenterRow>[] = [
  { key: "status", label: "状态", defaultWidth: 108, minWidth: 92, cellRole: "short" },
  { key: "businessTypeLabel", label: "业务类型", defaultWidth: 136, minWidth: 112, cellRole: "short" },
  { key: "summary", label: "事由 / 具体事项", defaultWidth: 280, minWidth: 200, cellRole: "summary" },
  { key: "projectName", label: "项目", defaultWidth: 230, minWidth: 180, cellRole: "full-name" },
  { key: "parties", label: "交易双方", defaultWidth: 224, minWidth: 188, cellRole: "full-name" },
  { key: "payerName", label: "甲方 / 付款方", defaultVisible: false, defaultWidth: 180, minWidth: 140, cellRole: "full-name" },
  { key: "payeeName", label: "乙方 / 收款方", defaultWidth: 180, minWidth: 140, cellRole: "full-name" },
  { key: "handlerName", label: "经办人", defaultWidth: 136, minWidth: 108, cellRole: "short" },
  { key: "purchaserName", label: "采购人", defaultVisible: false, defaultWidth: 120, minWidth: 96, cellRole: "short" },
  { key: "amountText", label: "金额", defaultWidth: 140, minWidth: 120, cellRole: "money", align: "right", sortable: true },
  { key: "businessCode", label: "业务编号", defaultWidth: 184, minWidth: 152, cellRole: "code" },
  { key: "submittedAt", label: "提交时间", defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "currentNode", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 168, minWidth: 132, cellRole: "full-name" },
  { key: "applicantName", label: "申请人 / 报销人", defaultVisible: false, defaultWidth: 128, minWidth: 104, cellRole: "short" },
  { key: "updatedAt", label: "最近更新时间", defaultVisible: false, defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 228, minWidth: 216, cellRole: "actions", align: "right", resizable: false }
];

export function defaultApprovalCenterSort(tab: ApprovalCenterAnyTabKey): PersonalTableSort {
  const normalizedTab = normalizeApprovalCenterTabKey(tab);
  return {
    key: "submittedAt",
    direction: normalizedTab === "pendingApproval" || normalizedTab === "upcomingApproval" ? "asc" : "desc"
  };
}

/**
 * 将 TDesign 表头 sort-change 转换为审批中心当前 Tab 的排序覆盖值（null 表示回到该 Tab 默认排序）。
 * TDesign 表头排序循环为 asc -> desc -> none (undefined)；
 * 对于默认按 submittedAt 倒序的视图（我发起的/全部在途），处于 desc 时点击表头会触发 none，
 * 此时直接顺滑切到 submittedAt 升序，避免回落默认 desc 导致无法通过表头切到正序。
 */
export function resolveNextApprovalCenterTabSort(
  sortValue:
    | { sortBy?: string; descending?: boolean }
    | Array<{ sortBy?: string; descending?: boolean }>
    | PersonalTableSort
    | null
    | undefined,
  tab: ApprovalCenterAnyTabKey,
  previousSort?: PersonalTableSort | null
): PersonalTableSort | null {
  const defaultSort = defaultApprovalCenterSort(tab);
  const current = previousSort ?? defaultSort;
  const candidate = Array.isArray(sortValue) ? sortValue[0] : sortValue;

  if (!candidate || typeof candidate !== "object") {
    if (
      current.key === defaultSort.key &&
      current.direction === "desc" &&
      defaultSort.direction === "desc"
    ) {
      return { key: defaultSort.key, direction: "asc" };
    }
    return null;
  }

  let next: PersonalTableSort | null = null;
  if ("sortBy" in candidate && typeof candidate.sortBy === "string") {
    next = {
      key: candidate.sortBy,
      direction: candidate.descending ? "desc" : "asc"
    };
  } else if (
    "key" in candidate &&
    typeof candidate.key === "string" &&
    (candidate.direction === "asc" || candidate.direction === "desc")
  ) {
    next = {
      key: candidate.key,
      direction: candidate.direction
    };
  }

  if (!next) return null;
  if (next.key === defaultSort.key && next.direction === defaultSort.direction) {
    return null;
  }
  return next;
}

function compareNullableNumbers(
  left: number | null,
  right: number | null,
  direction: "asc" | "desc"
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return direction === "asc" ? left - right : right - left;
}

export function sortApprovalCenterRows(
  rows: readonly ApprovalCenterRow[],
  sort: PersonalTableSort | null,
  tab: ApprovalCenterAnyTabKey
): ApprovalCenterRow[] {
  const normalizedTab = normalizeApprovalCenterTabKey(tab);
  const activeSort = sort ?? defaultApprovalCenterSort(normalizedTab);
  const prioritizeOverdue =
    (normalizedTab === "pendingApproval" || normalizedTab === "upcomingApproval") &&
    (sort === null || (activeSort.key === "submittedAt" && activeSort.direction === "asc"));
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      if (prioritizeOverdue && left.row.overdue !== right.row.overdue) {
        return left.row.overdue ? -1 : 1;
      }
      let diff = 0;
      if (activeSort.key === "submittedAt") {
        diff = compareNullableNumbers(left.row.submittedAtMs, right.row.submittedAtMs, activeSort.direction);
      } else if (activeSort.key === "updatedAt") {
        diff = compareNullableNumbers(left.row.updatedAtMs, right.row.updatedAtMs, activeSort.direction);
      } else if (activeSort.key === "amountText") {
        diff = compareNullableNumbers(left.row.amountSortValue, right.row.amountSortValue, activeSort.direction);
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map((entry) => entry.row);
}

export function filterAndSortApprovalCenterRows(
  rows: readonly ApprovalCenterRow[],
  filters: ApprovalCenterFilters,
  sort: PersonalTableSort | null,
  tab: ApprovalCenterAnyTabKey
): ApprovalCenterRow[] {
  const normalizedTab = normalizeApprovalCenterTabKey(tab);
  const keyword = filters.keyword.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (normalizedTab === "pendingApproval" && filters.actionGroup && filters.actionGroup !== "all") {
      if (row.actionGroup !== filters.actionGroup) return false;
    }
    if (normalizedTab === "allActive" && filters.allActiveStage && filters.allActiveStage !== "all") {
      if (filters.allActiveStage === "approved_by_me" && row.myQueueStage !== "approved_by_me") {
        return false;
      }
      if (
        filters.allActiveStage === "viewer" &&
        row.myQueueStage !== "viewer" &&
        !(row.myQueueStage === undefined && row.viewerOnly)
      ) {
        return false;
      }
    }
    if (filters.overdueOnly && !row.overdue) return false;
    if (filters.projectId && row.projectId !== filters.projectId) return false;
    if (filters.projectName && row.projectName !== filters.projectName) return false;
    if (
      filters.businessType &&
      row.businessTypeLabel !== filters.businessType &&
      row.businessType !== filters.businessType
    ) {
      return false;
    }
    if (
      filters.applicantName &&
      row.handlerName !== filters.applicantName &&
      row.applicantName !== filters.applicantName &&
      row.purchaserName !== filters.applicantName
    ) {
      return false;
    }
    if (
      filters.status &&
      row.statusLabel !== filters.status &&
      row.statusKey !== filters.status
    ) {
      return false;
    }
    if (!keyword) return true;
    return [
      row.summary,
      ...row.summaryTags,
      row.title,
      row.businessCode,
      row.projectName,
      row.scopeDisplayText,
      row.payerName,
      row.payeeName,
      row.handlerName,
      row.applicantName,
      row.purchaserName,
      row.businessTypeLabel,
      row.amountText,
      row.statusLabel,
      row.currentNode,
      row.myUpcomingNodeName ?? "",
      ...(row.currentHandlerNames ?? []),
      row.currentHandlerSubtitle ?? ""
    ].some((value) => (value ?? "").toLowerCase().includes(keyword));
  });

  return sortApprovalCenterRows(filtered, sort, normalizedTab);
}

export function approvalCenterRowFilterOptions(rows: readonly ApprovalCenterRow[]) {
  const uniqueText = (values: Array<string | undefined>) =>
    Array.from(
      new Set(
        values
          .map((value) => (value ?? "").trim())
          .filter((value) => Boolean(value) && value !== "—")
      )
    );
  const statuses = uniqueText(rows.map((row) => row.statusLabel)).map((label) => ({
    label,
    value: label
  }));
  return {
    projects: uniqueText(rows.map((row) => row.projectName)),
    businessTypes: uniqueText(rows.map((row) => row.businessTypeLabel)),
    applicants: uniqueText(rows.flatMap((row) => [row.handlerName, row.applicantName, row.purchaserName])),
    statuses
  };
}

const WORK_ITEM_PROGRESS_BUSINESS_TYPE_ALIASES: Record<string, string> = {
  contract_takeover: "takeover_review",
  operating_cost_attribution_confirmation: "operating_cost_attribution",
  project_upstream_fund_fact: "upstream_fund",
  project_affiliate_contract_fact: "affiliate_contract",
  project_affiliate_settlement_fact: "affiliate_settlement",
  project_affiliate_payment_fact: "affiliate_payment",
  project_affiliate_company_contract: "affiliate_company_contract",
  project_upstream_settlement: "upstream_settlement",
  project_owner_contract: "owner_contract",
  project_owner_contract_supplement: "owner_contract_supplement",
  project_close_decision_submission: "project_close_profit",
  contract_tax_fact_revision: "tax_fact_review",
  contract_takeover_batch: "takeover_batch_review",
  contract_takeover_contract_facts: "takeover_contract_confirmation",
  contract_takeover_finance_facts: "takeover_finance_confirmation",
  contract_takeover_correction: "takeover_correction",
  spot_procurement_abnormal_termination: "abnormal_termination",
  contract_layout_template: "layout_template"
};

export function resolveWorkItemProgressBusinessType(input: {
  id?: string | null;
  businessType?: string | null;
  progressBusinessType?: string | null;
  currentNode?: string | null;
}): string {
  const explicit = cleanText(input.progressBusinessType);
  if (explicit) return explicit;
  const rawId = cleanText(input.id).replace(/^started:/u, "");
  const currentNode = cleanText(input.currentNode);
  if (rawId.startsWith("contract-v2-seal:")) {
    return "contract_seal";
  }
  if (rawId.startsWith("contract-archive:")) {
    return currentNode.includes("用章") || currentNode.includes("盖章")
      ? "contract_seal"
      : "contract_archive";
  }
  if (rawId.startsWith("settlement-archive:")) {
    return "settlement_archive";
  }
  if (rawId.startsWith("external-contract-seal:")) {
    return "external_contract_seal";
  }
  if (
    rawId.startsWith("external-contract-archive-upload:") ||
    rawId.startsWith("external-contract-archive-confirm:")
  ) {
    return "external_contract_archive";
  }
  if (rawId.startsWith("project-construction-payment-correction:upstream:")) {
    return "upstream_fund";
  }
  if (rawId.startsWith("project-construction-payment-correction:affiliate:")) {
    return "affiliate_payment";
  }
  if (rawId.startsWith("company_transfer_correction:")) {
    return "company_transfer_original_debt_correction";
  }
  const businessType = cleanText(input.businessType);
  return WORK_ITEM_PROGRESS_BUSINESS_TYPE_ALIASES[businessType] ?? businessType;
}

export function resolveApprovalProgressDrawerTarget(row: ApprovalCenterRow | null): {
  hasTarget: boolean;
  instanceId?: string;
  businessType?: string;
  businessId?: string;
} {
  if (!row) return { hasTarget: false };
  if (row.progressInstanceId) {
    return { hasTarget: true, instanceId: row.progressInstanceId };
  }
  const resolvedBusinessType = resolveWorkItemProgressBusinessType({
    id: row.id,
    businessType: row.businessType,
    progressBusinessType:
      row.progressBusinessType ??
      (row.workItem as (WorkItemReadModel & { progressBusinessType?: string | null }) | undefined)
        ?.progressBusinessType,
    currentNode: row.currentNode
  });
  const resolvedBusinessId =
    cleanText(row.progressBusinessId) ||
    cleanText(
      (row.workItem as (WorkItemReadModel & { progressBusinessId?: string | null }) | undefined)
        ?.progressBusinessId
    ) ||
    cleanText(row.businessId);
  if (resolvedBusinessType && resolvedBusinessId) {
    return { hasTarget: true, businessType: resolvedBusinessType, businessId: resolvedBusinessId };
  }
  return { hasTarget: false };
}

function workItemAttentionPriority(item: WorkItemReadModel): number {
  if (isRejectedWorkItem(item)) return 0;
  if (item.overdue === true) return 1;
  return 2;
}

export function filterApprovalItems(
  items: readonly WorkItemReadModel[],
  filters: ApprovalCenterFilters
): WorkItemReadModel[] {
  const keyword = filters.keyword.trim().toLowerCase();
  return items
    .filter(item => {
      if (filters.actionGroup && filters.actionGroup !== "all") {
        if (resolveApprovalActionGroup(item) !== filters.actionGroup) return false;
      }
      if (filters.overdueOnly && item.overdue !== true) return false;
      if (filters.projectId && item.projectId !== filters.projectId) return false;
      if (filters.projectName && item.projectName !== filters.projectName) return false;
      if (filters.businessType) {
        const label = approvalBusinessTypeLabel(item.businessType, item.businessTypeLabel, item.title, item.type);
        if (label !== filters.businessType && item.businessType !== filters.businessType) return false;
      }
      if (
        filters.applicantName &&
        item.applicantName !== filters.applicantName &&
        item.handlerName !== filters.applicantName &&
        item.purchaserName !== filters.applicantName
      ) {
        return false;
      }
      if (
        filters.status &&
        item.businessStatus !== filters.status &&
        approvalStatusLabel(item.businessStatus) !== filters.status
      ) {
        return false;
      }
      if (!keyword) return true;
      return [
        item.summary,
        ...(item.summaryTags ?? []),
        item.title,
        item.businessCode,
        item.projectName,
        item.payerName,
        item.signingParty,
        item.payeeName,
        item.handlerName,
        item.applicantName,
        item.purchaserName,
        item.amountText,
        approvalBusinessTypeLabel(item.businessType, item.businessTypeLabel),
        approvalStatusLabel(item.businessStatus)
      ].some(value => (value ?? "").toLowerCase().includes(keyword));
    })
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const priorityDiff = workItemAttentionPriority(left.item) - workItemAttentionPriority(right.item);
      return priorityDiff !== 0 ? priorityDiff : left.index - right.index;
    })
    .map(entry => entry.item);
}

export function paginateApprovalItems<T>(
  items: readonly T[],
  currentPage: number,
  pageSize: number
): { page: number; totalPages: number; items: T[] } {
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0
    ? pageSize
    : APPROVAL_CENTER_DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(items.length / safePageSize));
  const safePage = Number.isSafeInteger(currentPage) && currentPage >= 1
    ? Math.min(currentPage, totalPages)
    : 1;
  const start = (safePage - 1) * safePageSize;
  return {
    page: safePage,
    totalPages,
    items: items.slice(start, start + safePageSize)
  };
}

export function approvalFilterOptions(items: readonly WorkItemReadModel[]) {
  const unique = (values: Array<string | null | undefined>) =>
    Array.from(new Set(values.filter((value): value is string => Boolean(value && value.trim()))));
  return {
    projects: unique(items.map(item => item.projectName)),
    applicants: unique(items.flatMap(item => [item.handlerName, item.applicantName, item.purchaserName])),
    statuses: unique(items.map(item => item.businessStatus))
      .map(status => ({ label: approvalStatusLabel(status), value: status }))
  };
}

export function parallelCompletionText(item: Pick<WorkItemReadModel, "parallelCompletion">): string {
  return item.parallelCompletion ? `已批 ${item.parallelCompletion.completed}/${item.parallelCompletion.total}` : "";
}

/** 待审批卡片展示本次要处理的主要事项与对象、金额。 */
export function approvalItemSummary(item: WorkItemReadModel) {
  return {
    title: item.title,
    object: [item.projectName, item.businessCode].filter(Boolean).join(" · "),
    amount: item.amountText,
    current: item.currentNode
  };
}
