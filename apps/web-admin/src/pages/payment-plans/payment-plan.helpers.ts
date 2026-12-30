import {
  PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES,
  PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES,
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_SOURCE_TYPE_LABELS,
  PAYMENT_PLAN_STATUS_LABELS,
  canonicalContractTypeLabel,
  isAllowedPaymentPlanSourceType,
  resolvePaymentPlanConditionalApprovalRoles,
  type ContractSettlementMode,
  type PaymentPlanAccountBalanceItem,
  type PaymentPlanAccountSubtotal,
  type PaymentPlanAffiliateCandidate,
  type PaymentPlanAffiliateFundsPreview,
  type PaymentPlanBalancePreview,
  type PaymentPlanBalanceVisibility,
  type PaymentPlanItemDetail,
  type PaymentPlanItemInput,
  type PaymentPlanOurCompanyCandidate,
  type PaymentPlanOurCompanySourceType,
  type PaymentPlanPayerAccountOption,
  type PaymentPlanPeriodType,
  type PaymentPlanSourceType,
  type PaymentPlanStatus,
  type PaymentPlanSubjectType
} from "@jiangkong/shared-domain";
import type { PaymentPlanListItemWithHandlers } from "../../api/payment-plan.api";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { todayBeijingDate } from "../../lib/date-display";
import { formatCentsDisplay } from "../../lib/money";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  formatLedgerRoleLabel,
  formatLedgerStatusToken
} from "../../lib/ledger-plain-text";

export type PaymentPlanTone = "default" | "primary" | "warning" | "danger" | "success";

export interface PaymentPlanEditableLine {
  localKey: string;
  paymentSubjectType: PaymentPlanSubjectType;
  sourceType: PaymentPlanSourceType;
  allowedSourceTypes: PaymentPlanSourceType[];
  contractId: string | null;
  contractVersionId: string | null;
  affiliateContractLedgerId: string | null;
  affiliateContractFactId: string | null;
  settlementId: string | null;
  signedSettlementId: string | null;
  affiliateSettlementFactId: string | null;
  contractTypeKey: string;
  contractCode: string;
  contractName: string;
  payeeName: string;
  plannedPayerAccountScopeKey: string | null;
  requestedAmountCents: string;
  paymentMatter: string;
  amountCalculationExplanation: string;
  remark: string;
  // 候选快照参考字段（纯展示与校验，不提交到后端）
  contractAmountCents: string | null;
  settledAmountCents: string | null;
  paidAmountCents: string | null;
  inTransitAmountCents: string | null;
  maxPayableCents: string | null;
  maxPayableBySourceType?: Partial<Record<PaymentPlanOurCompanySourceType, string | null>>;
  originalMaxPayableCents: string | null;
  advance30PercentLimitCents: string | null;
  paymentAgreementText: string | null;
  latestSettlementCode: string | null;
  latestSettlementConfirmedAt: string | null;
  isUncapped?: boolean;
  ineligibleReason: string | null;
}

export function resolveAffiliateCandidateKey(candidate: {
  candidateKey?: string | null;
  contractId?: string | null;
  affiliateContractLedgerId?: string | null;
}): string {
  if (candidate.candidateKey?.trim()) return candidate.candidateKey.trim();
  if (candidate.contractId?.trim()) return `contract:${candidate.contractId.trim()}`;
  if (candidate.affiliateContractLedgerId?.trim()) return candidate.affiliateContractLedgerId.trim();
  return "";
}

export function isUncappedDirectPaymentSource(
  isUncapped: boolean | undefined,
  sourceType: PaymentPlanSourceType
): boolean {
  return Boolean(
    isUncapped &&
      (sourceType === "contract_due" ||
        sourceType === "affiliate_direct_payment")
  );
}

export interface PaymentPlanAccountBalanceRow {
  scopeKey: string;
  accountName: string;
  kind: "company" | "public_cash";
  itemCount: number;
  plannedAmountCents: string;
  /** 实际参与扣减实时余额的本期尚待付额（已通过部分/全部实付或已作废计划避免二次扣减） */
  remainingPlannedAmountCents?: string;
  balanceStatus: "known" | "unknown";
  hasPendingReview: boolean;
  asOfDate: string | null;
  currentBalanceCents: string | null;
  existingApprovedPendingCents: string;
  otherInApprovalPlansCents: string;
  /** 口径一：仅扣本期计划预计剩余（余额未知时为 null，绝不当 0 减法） */
  afterCurrentPlanCents: string | null;
  /** 口径二：扣除本期 + 既有已批待付 + 他表在审后的综合净剩余 */
  comprehensiveNetCents: string | null;
  afterCurrentInsufficient: boolean;
  comprehensiveInsufficient: boolean;
  caliberNote: string | null;
}

export interface PaymentPlanAffiliateOverviewMetrics {
  constructionEnterpriseName: string | null;
  plannedAmountCents: string;
  remainingPlannedAmountCents?: string;
  itemCount: number;
  retainedFundsCents: string | null;
  frozenFundsCents: string;
  necessaryExpenseReserveCents: string;
  disputedFundsCents: string;
  existingApprovedPendingCents: string;
  otherInApprovalPlansCents: string;
  afterCurrentPlanCents: string | null;
  afterCurrentInsufficient: boolean;
  /** 仅扣施工企业主体口径（本期计划 + 施工企业冻结 + 表外既有已批待付 + 他表在审）后的预计余量 */
  comprehensiveAvailableCents: string | null;
  comprehensiveInsufficient: boolean;
  /** 项目级锁死资金（必要支出预留 + 项目争议），仅作风险提示、不直接混扣施工企业主体余额 */
  projectLockedFundsCents: string;
  isDataIncomplete: boolean;
  incompleteNotice: string | null;
}

export type PaymentPlanLineCapacityStatus =
  | "ineligible_or_zero"
  | "exceeds_max"
  | "capacity_increased"
  | "advance_over_30"
  | "ok";

export interface PaymentPlanLineCapacityCheck {
  status: PaymentPlanLineCapacityStatus;
  blocking: boolean;
  message: string;
  maxPayableCents: string | null;
}

export const PAYMENT_PLAN_LIST_COLUMNS: readonly JgLedgerColumnDefinition<PaymentPlanListItemWithHandlers>[] = [
  {
    key: "code",
    label: "计划编号",
    required: true,
    cellRole: "code",
    defaultWidth: 184,
    minWidth: 156
  },
  {
    key: "projectName",
    label: "所属项目",
    cellRole: "full-name",
    defaultWidth: 220,
    minWidth: 160
  },
  {
    key: "title",
    label: "计划标题 / 周期",
    cellRole: "summary",
    defaultWidth: 260,
    minWidth: 180
  },
  {
    key: "ourCompanyTotalCents",
    label: "表内拟付小计",
    cellRole: "money",
    align: "right",
    defaultWidth: 156,
    minWidth: 132
  },
  {
    key: "affiliateTotalCents",
    label: "表外拟付小计",
    cellRole: "money",
    align: "right",
    defaultWidth: 156,
    minWidth: 132
  },
  {
    key: "itemCount",
    label: "明细笔数",
    cellRole: "short",
    align: "right",
    defaultWidth: 96,
    minWidth: 84
  },
  {
    key: "status",
    label: "状态",
    cellRole: "short",
    defaultWidth: 108,
    minWidth: 88
  },
  {
    key: "currentHandler",
    label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
    cellRole: "short",
    defaultWidth: 176,
    minWidth: 148
  },
  {
    key: "createdByUserName",
    label: "编制人",
    cellRole: "short",
    defaultWidth: 112,
    minWidth: 92
  },
  {
    key: "updatedAt",
    label: "更新时间",
    cellRole: "time",
    defaultWidth: 164,
    minWidth: 136
  },
  {
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    cellRole: "actions",
    align: "right",
    resizable: false,
    defaultWidth: 152,
    minWidth: 124
  }
];

export function paymentPlanStatusLabel(status: string): string {
  return (PAYMENT_PLAN_STATUS_LABELS as Record<string, string>)[status] ?? formatLedgerStatusToken(status, "状态待核对");
}

export function paymentPlanStatusTone(status: string): PaymentPlanTone {
  switch (status as PaymentPlanStatus) {
    case "draft":
      return "default";
    case "in_approval":
      return "primary";
    case "approved":
      return "success";
    case "rejected":
      return "danger";
    case "withdrawn":
      return "warning";
    case "voided":
      return "default";
    default:
      return "default";
  }
}

export function paymentPlanPeriodLabel(periodType: string): string {
  return (PAYMENT_PLAN_PERIOD_TYPE_LABELS as Record<string, string>)[periodType] ?? formatLedgerStatusToken(periodType, "其他周期");
}

export function paymentPlanSourceLabel(sourceType: string): string {
  return (PAYMENT_PLAN_SOURCE_TYPE_LABELS as Record<string, string>)[sourceType] ?? formatLedgerStatusToken(sourceType, "其他来源");
}

export function paymentPlanContractTypeLabel(
  contractTypeKey: string | null | undefined,
  settlementMode?: ContractSettlementMode | null
): string {
  return canonicalContractTypeLabel(contractTypeKey, settlementMode, { fallback: "其他合同" });
}

export function paymentPlanSourceOptionsForSubject(
  subjectType: PaymentPlanSubjectType,
  allowedSourceTypes?: readonly PaymentPlanSourceType[]
): Array<{ value: PaymentPlanSourceType; label: string }> {
  const baseline: readonly PaymentPlanSourceType[] =
    subjectType === "our_company"
      ? PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES
      : PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES;

  const list =
    allowedSourceTypes && allowedSourceTypes.length > 0
      ? allowedSourceTypes.filter((item) => isAllowedPaymentPlanSourceType(subjectType, item))
      : baseline;

  return list.map((value) => ({
    value,
    label: paymentPlanSourceLabel(value)
  }));
}

export function requiresMatterAndExplanationForSource(sourceType: string): boolean {
  return (
    sourceType === "contract_advance" ||
    sourceType === "contract_due" ||
    sourceType === "affiliate_direct_payment"
  );
}

export function safeBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return 0n;
  try {
    return BigInt(trimmed);
  } catch {
    return 0n;
  }
}

export function formatPlanMoney(cents: string | null | undefined, emptyText = "—"): string {
  if (cents === null || cents === undefined || cents.trim() === "") return emptyText;
  if (!/^-?\d+$/.test(cents.trim())) return emptyText;
  return formatCentsDisplay(cents.trim(), { emptyText });
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateYmd(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function parseYmdUtc(ymd: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) {
    const fallback = todayBeijingDate();
    return parseYmdUtc(fallback);
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

/**
 * 按周期类型计算默认起止日期（默认本周周一至周日）。
 */
export function computePeriodDates(
  periodType: PaymentPlanPeriodType,
  anchorYmd: string = todayBeijingDate()
): { periodStartDate: string; periodEndDate: string } {
  const base = parseYmdUtc(anchorYmd);
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();

  if (periodType === "weekly") {
    const weekday = base.getUTCDay(); // 0=Sun..6=Sat
    const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
    const monday = new Date(Date.UTC(year, month, day + diffToMonday));
    const sunday = new Date(Date.UTC(year, month, day + diffToMonday + 6));
    return {
      periodStartDate: formatDateYmd(monday),
      periodEndDate: formatDateYmd(sunday)
    };
  }

  if (periodType === "biweekly") {
    if (day <= 15) {
      return {
        periodStartDate: `${year}-${pad2(month + 1)}-01`,
        periodEndDate: `${year}-${pad2(month + 1)}-15`
      };
    }
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return {
      periodStartDate: `${year}-${pad2(month + 1)}-16`,
      periodEndDate: `${year}-${pad2(month + 1)}-${pad2(lastDay)}`
    };
  }

  if (periodType === "monthly") {
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return {
      periodStartDate: `${year}-${pad2(month + 1)}-01`,
      periodEndDate: `${year}-${pad2(month + 1)}-${pad2(lastDay)}`
    };
  }

  return {
    periodStartDate: anchorYmd,
    periodEndDate: anchorYmd
  };
}

export function buildDefaultPaymentPlanTitle(
  projectName: string,
  periodType: PaymentPlanPeriodType,
  periodStartDate: string,
  periodEndDate: string
): string {
  const cleanProject = projectName.trim() || "项目";
  const periodRange =
    periodStartDate && periodEndDate
      ? periodStartDate === periodEndDate
        ? periodStartDate
        : `${periodStartDate}至${periodEndDate}`
      : paymentPlanPeriodLabel(periodType);
  return `${cleanProject} ${periodRange}资金计划`;
}

/**
 * 按拟出款账户汇总表内（our_company）小计；绝不把表外（affiliate）混入账户小计。
 */
export function computeOurCompanyAccountSubtotals(
  lines: ReadonlyArray<{
    paymentSubjectType: PaymentPlanSubjectType;
    plannedPayerAccountScopeKey: string | null;
    plannedPayerAccountNameSnapshot?: string | null;
    requestedAmountCents: string;
  }>,
  payerAccounts: readonly PaymentPlanPayerAccountOption[] = []
): PaymentPlanAccountSubtotal[] {
  const accountNameByScope = new Map<string, string>();
  for (const account of payerAccounts) {
    accountNameByScope.set(account.scopeKey, account.name);
  }

  const map = new Map<string, { scopeKey: string; accountName: string; itemCount: number; planned: bigint }>();
  for (const line of lines) {
    if (line.paymentSubjectType !== "our_company") continue;
    const scopeKey = line.plannedPayerAccountScopeKey?.trim() || "__unassigned__";
    const accountName =
      accountNameByScope.get(scopeKey) ??
      line.plannedPayerAccountNameSnapshot?.trim() ??
      (scopeKey === "__unassigned__" ? "待指定拟出款账户" : scopeKey);
    const amount = safeBigInt(line.requestedAmountCents);
    const current = map.get(scopeKey);
    if (current) {
      current.itemCount += 1;
      current.planned += amount;
    } else {
      map.set(scopeKey, {
        scopeKey,
        accountName,
        itemCount: 1,
        planned: amount
      });
    }
  }

  return Array.from(map.values()).map((entry) => ({
    scopeKey: entry.scopeKey,
    accountName: entry.accountName,
    itemCount: entry.itemCount,
    plannedAmountCents: entry.planned.toString()
  }));
}

export function sumSubjectAmountCents(
  lines: ReadonlyArray<{
    paymentSubjectType: PaymentPlanSubjectType;
    requestedAmountCents: string;
  }>,
  subjectType: PaymentPlanSubjectType
): string {
  let sum = 0n;
  for (const line of lines) {
    if (line.paymentSubjectType !== subjectType) continue;
    sum += safeBigInt(line.requestedAmountCents);
  }
  return sum.toString();
}

const TERMINAL_CHILD_PAYMENT_STATUSES = new Set([
  "paid",
  "approval_rejected",
  "rejected",
  "withdrawn",
  "voided",
  "abandoned"
]);

/**
 * 判断资金计划明细关联子付款单是否已结清、短结清或终态关闭（不再继续实付）。
 */
export function isPaymentPlanChildItemClosed(item: {
  paymentRequestStatus?: string | null;
  remainingWithdrawnCents?: string | null;
  remainingVoidedAt?: string | null;
}): boolean {
  const status = item.paymentRequestStatus ?? null;
  if (status && TERMINAL_CHILD_PAYMENT_STATUSES.has(status)) {
    return true;
  }
  if (item.remainingVoidedAt) {
    return true;
  }
  if (safeBigInt(item.remainingWithdrawnCents) > 0n) {
    return true;
  }
  return false;
}

/**
 * 计算资金计划单行尚未实付的剩余计划额（已付清/短结清/终态子单返回 0n）。
 */
export function computePaymentPlanItemRemainingUnpaidCents(item: {
  requestedAmountCents: string;
  paidAmountCents?: string | null;
  paymentRequestStatus?: string | null;
  remainingWithdrawnCents?: string | null;
  remainingVoidedAt?: string | null;
}): bigint {
  if (isPaymentPlanChildItemClosed(item)) {
    return 0n;
  }
  const requested = safeBigInt(item.requestedAmountCents);
  const paid = safeBigInt(item.paidAmountCents);
  return requested > paid ? requested - paid : 0n;
}

/**
 * 资金计划详情页（桌面/移动端）超限风险判定：
 * - 已作废计划、已结清/短结清/终态子单不再误标红「超限」；
 * - 部分实付行按「尚未实付余量（requested - paid）」对照实时 maxPayableCents。
 */
export function isPaymentPlanDetailItemOverMax(
  item: PaymentPlanItemDetail,
  planStatus?: PaymentPlanStatus | string | null
): boolean {
  if (planStatus === "voided") return false;
  if (item.maxPayableCents === null || item.maxPayableCents === undefined) return false;
  if (isPaymentPlanChildItemClosed(item)) return false;
  const remainingToPay = computePaymentPlanItemRemainingUnpaidCents(item);
  if (remainingToPay <= 0n) return false;
  return remainingToPay > safeBigInt(item.maxPayableCents);
}

/**
 * 统一格式化批后子付款单状态文案（覆盖全量状态 + #1009 余款作废/撤回短结清态）。
 */
export function formatPaymentPlanChildStatusLabel(item: {
  paymentRequestId?: string | null;
  paymentRequestStatus?: string | null;
  paidAmountCents?: string | null;
  remainingWithdrawnCents?: string | null;
  remainingVoidedAt?: string | null;
}): string {
  const status = item.paymentRequestStatus ?? null;
  const hasVoidedAt = Boolean(item.remainingVoidedAt);
  const withdrawnCents = safeBigInt(item.remainingWithdrawnCents);
  const paidCents = safeBigInt(item.paidAmountCents);

  if (
    (status === "approved_pending_payment" || status === "partially_paid") &&
    (hasVoidedAt || withdrawnCents > 0n)
  ) {
    if (hasVoidedAt) {
      return paidCents === 0n ? "已整单作废（未付）" : "已按实结清（余款已作废）";
    }
    return paidCents === 0n ? "已整单撤回（未付）" : "余款已撤回";
  }

  switch (status) {
    case "draft":
      return "草稿待提交";
    case "approval_pending":
    case "in_approval":
      return "审批中";
    case "approved_pending_payment":
      return "已批待付";
    case "partially_paid":
      return "部分实付";
    case "paid":
      return "已付清";
    case "approval_rejected":
    case "rejected":
      return "已驳回";
    case "withdrawn":
      return "已撤回";
    case "voided":
      return "已作废";
    case "abandoned":
      return "已放弃";
    default:
      return item.paymentRequestId ? "状态待核对" : "未生成";
  }
}

/**
 * 编制/编辑页按所选付款来源解析表内合同的实时最大可付上限，
 * 切换「结算 ↔ 合同预付款」时即时刷新。
 */
export function resolveOurCompanyLineMaxPayableCents(
  source:
    | {
        defaultSourceType?: PaymentPlanOurCompanySourceType;
        maxPayableCents?: string | null;
        maxPayableBySourceType?: Partial<Record<PaymentPlanOurCompanySourceType, string | null>>;
        contractAmountCents?: string | null;
        payableAmountCents?: string | null;
        settledAmountCents?: string | null;
        paidAmountCents?: string | null;
        inTransitAmountCents?: string | null;
        isUncapped?: boolean;
      }
    | null
    | undefined,
  sourceType: PaymentPlanSourceType
): string | null {
  if (!source) return null;
  const bySource = source.maxPayableBySourceType;
  if (bySource && Object.prototype.hasOwnProperty.call(bySource, sourceType)) {
    return bySource[sourceType as PaymentPlanOurCompanySourceType] ?? null;
  }
  if (source.defaultSourceType && sourceType === source.defaultSourceType) {
    return source.maxPayableCents ?? null;
  }
  const paid = safeBigInt(source.paidAmountCents);
  const inTransit = safeBigInt(source.inTransitAmountCents);
  if (sourceType === "contract_advance" || sourceType === "contract_due") {
    if (source.isUncapped) {
      return sourceType === "contract_due" ? "0" : null;
    }
    if (source.contractAmountCents !== null && source.contractAmountCents !== undefined) {
      const rem = safeBigInt(source.contractAmountCents) - paid - inTransit;
      return (rem > 0n ? rem : 0n).toString();
    }
  }
  if (sourceType === "signed_settlement" || sourceType === "settlement") {
    const base = source.payableAmountCents ?? source.settledAmountCents;
    if (base !== null && base !== undefined) {
      const rem = safeBigInt(base) - paid - inTransit;
      return (rem > 0n ? rem : 0n).toString();
    }
  }
  return source.maxPayableCents ?? null;
}

/**
 * 严格按 balanceVisibility === "full" 计算双口径账户余额测算。
 * - 若 balanceVisibility !== "full" 或 accountBalances 为 null，返回空数组（前端绝不虚构余额）。
 * - 若账户 balanceStatus === "unknown"，余额与两个预计剩余均为 null（绝不当作 0 参与减法）。
 * - 已作废计划不再扣减实时余额；已通过计划仅扣尚未实付的余量，避免已打款金额二次扣减。
 */
export function computeAccountBalanceRows(
  balancePreview: PaymentPlanBalancePreview | null | undefined,
  subtotals: readonly PaymentPlanAccountSubtotal[],
  options?: {
    planStatus?: PaymentPlanStatus | string | null;
    ourCompanyItems?: readonly PaymentPlanItemDetail[];
  }
): PaymentPlanAccountBalanceRow[] {
  if (!balancePreview || balancePreview.balanceVisibility !== "full" || !balancePreview.accountBalances) {
    return [];
  }

  const planStatus = options?.planStatus ?? null;
  const isVoidedPlan = planStatus === "voided";
  const isApprovedWithItems =
    planStatus === "approved" && Array.isArray(options?.ourCompanyItems);

  const remainingByScope = new Map<string, bigint>();
  if (isApprovedWithItems) {
    for (const item of options!.ourCompanyItems!) {
      if (item.paymentSubjectType !== "our_company") continue;
      const scopeKey = item.plannedPayerAccountScopeKey?.trim() || "__unassigned__";
      const rem = computePaymentPlanItemRemainingUnpaidCents(item);
      remainingByScope.set(scopeKey, (remainingByScope.get(scopeKey) ?? 0n) + rem);
    }
  }

  const balanceByScope = new Map<string, PaymentPlanAccountBalanceItem>();
  for (const item of balancePreview.accountBalances) {
    balanceByScope.set(item.scopeKey, item);
  }

  const involvedSubtotals = subtotals.filter((item) => item.scopeKey !== "__unassigned__");
  const scopeKeys = involvedSubtotals.length
    ? involvedSubtotals.map((item) => item.scopeKey)
    : balancePreview.accountBalances.map((item) => item.scopeKey);

  const subtotalByScope = new Map(involvedSubtotals.map((item) => [item.scopeKey, item]));
  const rows: PaymentPlanAccountBalanceRow[] = [];

  for (const scopeKey of scopeKeys) {
    const account = balanceByScope.get(scopeKey);
    const subtotal = subtotalByScope.get(scopeKey);
    const planned = safeBigInt(subtotal?.plannedAmountCents ?? "0");
    const effectiveDeduct = isVoidedPlan
      ? 0n
      : isApprovedWithItems
        ? (remainingByScope.get(scopeKey) ?? 0n)
        : planned;
    const itemCount = subtotal?.itemCount ?? 0;

    if (!account) {
      rows.push({
        scopeKey,
        accountName: subtotal?.accountName ?? scopeKey,
        kind: scopeKey === "public_cash" ? "public_cash" : "company",
        itemCount,
        plannedAmountCents: planned.toString(),
        remainingPlannedAmountCents: effectiveDeduct.toString(),
        balanceStatus: "unknown",
        hasPendingReview: false,
        asOfDate: null,
        currentBalanceCents: null,
        existingApprovedPendingCents: "0",
        otherInApprovalPlansCents: "0",
        afterCurrentPlanCents: null,
        comprehensiveNetCents: null,
        afterCurrentInsufficient: false,
        comprehensiveInsufficient: false,
        caliberNote: null
      });
      continue;
    }

    const isKnown = account.balanceStatus === "known" && account.currentBalanceCents !== null;
    if (!isKnown) {
      rows.push({
        scopeKey: account.scopeKey,
        accountName: account.accountName,
        kind: account.kind,
        itemCount,
        plannedAmountCents: planned.toString(),
        remainingPlannedAmountCents: effectiveDeduct.toString(),
        balanceStatus: "unknown",
        hasPendingReview: account.hasPendingReview,
        asOfDate: account.asOfDate,
        currentBalanceCents: null,
        existingApprovedPendingCents: account.existingApprovedPendingCents,
        otherInApprovalPlansCents: account.otherInApprovalPlansCents,
        afterCurrentPlanCents: null,
        comprehensiveNetCents: null,
        afterCurrentInsufficient: false,
        comprehensiveInsufficient: false,
        caliberNote: account.caliberNote
      });
      continue;
    }

    const currentBalance = safeBigInt(account.currentBalanceCents);
    const existingApproved = safeBigInt(account.existingApprovedPendingCents);
    const otherInApproval = safeBigInt(account.otherInApprovalPlansCents);
    const afterCurrent = isVoidedPlan ? null : currentBalance - effectiveDeduct;
    const comprehensiveNet = isVoidedPlan
      ? null
      : currentBalance - effectiveDeduct - existingApproved - otherInApproval;
    const shouldFlagInsufficient =
      !isVoidedPlan && (!isApprovedWithItems || effectiveDeduct > 0n);

    rows.push({
      scopeKey: account.scopeKey,
      accountName: account.accountName,
      kind: account.kind,
      itemCount,
      plannedAmountCents: planned.toString(),
      remainingPlannedAmountCents: effectiveDeduct.toString(),
      balanceStatus: "known",
      hasPendingReview: account.hasPendingReview,
      asOfDate: account.asOfDate,
      currentBalanceCents: currentBalance.toString(),
      existingApprovedPendingCents: existingApproved.toString(),
      otherInApprovalPlansCents: otherInApproval.toString(),
      afterCurrentPlanCents: afterCurrent !== null ? afterCurrent.toString() : null,
      comprehensiveNetCents: comprehensiveNet !== null ? comprehensiveNet.toString() : null,
      afterCurrentInsufficient:
        shouldFlagInsufficient && afterCurrent !== null && afterCurrent < 0n,
      comprehensiveInsufficient:
        shouldFlagInsufficient && comprehensiveNet !== null && comprehensiveNet < 0n,
      caliberNote: account.caliberNote
    });
  }

  return rows;
}

export function computeAffiliateOverviewMetrics(
  balancePreview: PaymentPlanBalancePreview | null | undefined,
  hideAffiliateSection: boolean,
  affiliateTotalCents: string,
  affiliateItemCount: number,
  options?: {
    planStatus?: PaymentPlanStatus | string | null;
    affiliateItems?: readonly PaymentPlanItemDetail[];
  }
): PaymentPlanAffiliateOverviewMetrics | null {
  if (hideAffiliateSection) return null;
  if (!balancePreview || balancePreview.balanceVisibility === "hidden") return null;
  const funds: PaymentPlanAffiliateFundsPreview | null = balancePreview.affiliateFunds;
  if (!funds) return null;

  const planStatus = options?.planStatus ?? null;
  const isVoidedPlan = planStatus === "voided";
  const isApprovedWithItems =
    planStatus === "approved" && Array.isArray(options?.affiliateItems);

  const planned = safeBigInt(affiliateTotalCents);
  const effectiveDeduct = isVoidedPlan
    ? 0n
    : isApprovedWithItems
      ? options!.affiliateItems!.reduce(
          (sum, item) => sum + computePaymentPlanItemRemainingUnpaidCents(item),
          0n
        )
      : planned;
  const retained = funds.retainedFundsCents !== null ? safeBigInt(funds.retainedFundsCents) : null;
  const frozen = safeBigInt(funds.frozenFundsCents);
  const reserve = safeBigInt(funds.necessaryExpenseReserveCents);
  const disputed = safeBigInt(funds.disputedFundsCents);
  const existingApproved = safeBigInt(funds.existingApprovedPendingCents);
  const otherInApproval = safeBigInt(funds.otherInApprovalPlansCents);
  const afterCurrent = isVoidedPlan || retained === null ? null : retained - effectiveDeduct;
  const comprehensiveAvailable =
    isVoidedPlan || retained === null
      ? null
      : retained - effectiveDeduct - frozen - existingApproved - otherInApproval;
  const shouldFlagInsufficient =
    !isVoidedPlan && (!isApprovedWithItems || effectiveDeduct > 0n);
  const projectLockedFunds = reserve + disputed;

  return {
    constructionEnterpriseName: funds.constructionEnterpriseName,
    plannedAmountCents: planned.toString(),
    remainingPlannedAmountCents: effectiveDeduct.toString(),
    itemCount: affiliateItemCount,
    retainedFundsCents: funds.retainedFundsCents,
    frozenFundsCents: funds.frozenFundsCents,
    necessaryExpenseReserveCents: funds.necessaryExpenseReserveCents,
    disputedFundsCents: funds.disputedFundsCents,
    existingApprovedPendingCents: funds.existingApprovedPendingCents,
    otherInApprovalPlansCents: funds.otherInApprovalPlansCents,
    afterCurrentPlanCents: afterCurrent !== null ? afterCurrent.toString() : null,
    afterCurrentInsufficient:
      shouldFlagInsufficient && afterCurrent !== null && afterCurrent < 0n,
    comprehensiveAvailableCents:
      comprehensiveAvailable !== null ? comprehensiveAvailable.toString() : null,
    comprehensiveInsufficient:
      shouldFlagInsufficient &&
      comprehensiveAvailable !== null &&
      comprehensiveAvailable < 0n,
    projectLockedFundsCents: projectLockedFunds.toString(),
    isDataIncomplete: funds.isDataIncomplete,
    incompleteNotice: funds.incompleteNotice
  };
}

export function createEditableLineFromOurCompanyCandidate(
  candidate: PaymentPlanOurCompanyCandidate,
  fallbackAccountScopeKey: string | null = null
): PaymentPlanEditableLine {
  const maxPayable = safeBigInt(candidate.maxPayableCents);
  const defaultSource = candidate.defaultSourceType;
  return {
    localKey: `our:${candidate.contractId}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    paymentSubjectType: "our_company",
    sourceType: defaultSource,
    allowedSourceTypes: candidate.allowedSourceTypes.length
      ? [...candidate.allowedSourceTypes]
      : [defaultSource],
    contractId: candidate.contractId,
    contractVersionId: candidate.contractVersionId,
    affiliateContractLedgerId: null,
    affiliateContractFactId: null,
    settlementId:
      defaultSource === "settlement" ? (candidate.latestSettlementSummary?.id ?? null) : null,
    signedSettlementId:
      defaultSource === "signed_settlement" ? (candidate.latestSettlementSummary?.id ?? null) : null,
    affiliateSettlementFactId: null,
    contractTypeKey: candidate.contractTypeKey,
    contractCode: candidate.code,
    contractName: candidate.name,
    payeeName: candidate.payeeName,
    plannedPayerAccountScopeKey: candidate.defaultPayerAccountScopeKey ?? fallbackAccountScopeKey,
    requestedAmountCents: maxPayable > 0n ? maxPayable.toString() : "",
    paymentMatter: "",
    amountCalculationExplanation: "",
    remark: "",
    contractAmountCents: candidate.contractAmountCents,
    settledAmountCents: candidate.settledAmountCents,
    paidAmountCents: candidate.paidAmountCents,
    inTransitAmountCents: candidate.inTransitAmountCents,
    maxPayableCents: candidate.maxPayableCents,
    maxPayableBySourceType: candidate.maxPayableBySourceType
      ? { ...candidate.maxPayableBySourceType }
      : undefined,
    originalMaxPayableCents: candidate.maxPayableCents,
    advance30PercentLimitCents: candidate.advance30PercentLimitCents,
    paymentAgreementText: candidate.paymentAgreementText,
    latestSettlementCode: candidate.latestSettlementSummary?.code ?? null,
    latestSettlementConfirmedAt: candidate.latestSettlementSummary?.confirmedAt ?? null,
    isUncapped: Boolean(candidate.isUncapped),
    ineligibleReason: candidate.ineligibleReason
  };
}

export function createEditableLineFromAffiliateCandidate(
  candidate: PaymentPlanAffiliateCandidate
): PaymentPlanEditableLine {
  const maxPayable = safeBigInt(candidate.maxPayableCents);
  const candidateKey = resolveAffiliateCandidateKey(candidate);
  const lockedSource = candidate.lockedSourceType;
  return {
    localKey: `aff:${candidateKey}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    paymentSubjectType: "affiliate",
    sourceType: lockedSource,
    allowedSourceTypes: [lockedSource],
    contractId: candidate.contractId ?? null,
    contractVersionId: candidate.contractVersionId ?? null,
    affiliateContractLedgerId: candidate.affiliateContractLedgerId ?? null,
    affiliateContractFactId: candidate.affiliateContractFactId ?? null,
    settlementId:
      lockedSource === "settlement"
        ? (candidate.settlementId ?? candidate.latestSettlementSummary?.id ?? null)
        : null,
    signedSettlementId:
      lockedSource === "signed_settlement" ? candidate.signedSettlementId : null,
    affiliateSettlementFactId:
      lockedSource === "affiliate_settlement_fact" ? candidate.affiliateSettlementFactId : null,
    contractTypeKey: candidate.contractTypeKey,
    contractCode: candidate.code,
    contractName: candidate.name,
    payeeName: candidate.payeeName,
    plannedPayerAccountScopeKey: null,
    requestedAmountCents: maxPayable > 0n ? maxPayable.toString() : "",
    paymentMatter: "",
    amountCalculationExplanation: "",
    remark: "",
    contractAmountCents: candidate.contractAmountCents,
    settledAmountCents: candidate.settledAmountCents,
    paidAmountCents: candidate.paidAmountCents,
    inTransitAmountCents: candidate.inTransitAmountCents,
    maxPayableCents: candidate.maxPayableCents,
    originalMaxPayableCents: candidate.maxPayableCents,
    advance30PercentLimitCents: null,
    paymentAgreementText: candidate.paymentAgreementText ?? null,
    latestSettlementCode: candidate.latestSettlementSummary?.code ?? null,
    latestSettlementConfirmedAt: candidate.latestSettlementSummary?.confirmedAt ?? null,
    isUncapped: Boolean(candidate.isUncapped),
    ineligibleReason: candidate.ineligibleReason
  };
}

export const MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON =
  "该合同当前不在本项目可付款候选范围内（可能为对上合同或已失效），请移出后再提交";

export function createEditableLineFromDetailItem(
  item: PaymentPlanItemDetail,
  ourCandidate?: PaymentPlanOurCompanyCandidate,
  affiliateCandidate?: PaymentPlanAffiliateCandidate
): PaymentPlanEditableLine {
  const matchedCandidate =
    item.paymentSubjectType === "our_company" ? ourCandidate : affiliateCandidate;
  const hasContractReference =
    item.paymentSubjectType === "our_company"
      ? Boolean(item.contractId?.trim())
      : Boolean(item.contractId?.trim() || item.affiliateContractLedgerId?.trim());
  const ineligibleReason = matchedCandidate
    ? matchedCandidate.ineligibleReason
    : hasContractReference
      ? MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON
      : null;

  const liveMaxPayable =
    item.paymentSubjectType === "our_company"
      ? (ourCandidate
          ? resolveOurCompanyLineMaxPayableCents(ourCandidate, item.sourceType)
          : item.maxPayableCents)
      : (affiliateCandidate?.maxPayableCents ?? item.maxPayableCents);

  const allowedSourceTypes: PaymentPlanSourceType[] =
    item.paymentSubjectType === "our_company"
      ? (ourCandidate?.allowedSourceTypes ?? [item.sourceType])
      : [
          isAllowedPaymentPlanSourceType("affiliate", item.sourceType)
            ? item.sourceType
            : (affiliateCandidate?.lockedSourceType ?? "affiliate_direct_payment")
        ];

  return {
    localKey: `detail:${item.id}`,
    paymentSubjectType: item.paymentSubjectType,
    sourceType: item.sourceType,
    allowedSourceTypes,
    contractId: item.contractId,
    contractVersionId:
      ourCandidate?.contractVersionId ??
      affiliateCandidate?.contractVersionId ??
      item.contractVersionId,
    affiliateContractLedgerId: item.affiliateContractLedgerId,
    affiliateContractFactId: affiliateCandidate?.affiliateContractFactId ?? item.affiliateContractFactId,
    settlementId:
      item.settlementId ??
      (item.sourceType === "settlement"
        ? (ourCandidate?.latestSettlementSummary?.id ??
          affiliateCandidate?.settlementId ??
          affiliateCandidate?.latestSettlementSummary?.id ??
          null)
        : null),
    signedSettlementId:
      item.sourceType === "signed_settlement"
        ? item.paymentSubjectType === "our_company"
          ? (item.signedSettlementId ?? ourCandidate?.latestSettlementSummary?.id ?? null)
          : (item.signedSettlementId ?? affiliateCandidate?.signedSettlementId ?? null)
        : item.signedSettlementId,
    affiliateSettlementFactId:
      item.affiliateSettlementFactId ?? affiliateCandidate?.affiliateSettlementFactId ?? null,
    contractTypeKey: item.contractTypeKeySnapshot,
    contractCode: ourCandidate?.code ?? affiliateCandidate?.code ?? "",
    contractName: item.contractNameSnapshot,
    payeeName: item.payeeNameSnapshot,
    plannedPayerAccountScopeKey:
      item.paymentSubjectType === "our_company" ? item.plannedPayerAccountScopeKey : null,
    requestedAmountCents: item.requestedAmountCents,
    paymentMatter: item.paymentMatter ?? "",
    amountCalculationExplanation: item.amountCalculationExplanation ?? "",
    remark: item.remark ?? "",
    contractAmountCents:
      ourCandidate?.contractAmountCents ?? affiliateCandidate?.contractAmountCents ?? null,
    settledAmountCents:
      ourCandidate?.settledAmountCents ?? affiliateCandidate?.settledAmountCents ?? null,
    paidAmountCents:
      ourCandidate?.paidAmountCents ?? affiliateCandidate?.paidAmountCents ?? item.paidAmountCents,
    inTransitAmountCents:
      ourCandidate?.inTransitAmountCents ?? affiliateCandidate?.inTransitAmountCents ?? null,
    maxPayableCents: liveMaxPayable,
    maxPayableBySourceType: ourCandidate?.maxPayableBySourceType
      ? { ...ourCandidate.maxPayableBySourceType }
      : undefined,
    originalMaxPayableCents: item.maxPayableCents,
    advance30PercentLimitCents: ourCandidate?.advance30PercentLimitCents ?? null,
    paymentAgreementText:
      ourCandidate?.paymentAgreementText ?? affiliateCandidate?.paymentAgreementText ?? null,
    latestSettlementCode:
      ourCandidate?.latestSettlementSummary?.code ??
      affiliateCandidate?.latestSettlementSummary?.code ??
      null,
    latestSettlementConfirmedAt:
      ourCandidate?.latestSettlementSummary?.confirmedAt ??
      affiliateCandidate?.latestSettlementSummary?.confirmedAt ??
      null,
    isUncapped: Boolean(ourCandidate?.isUncapped ?? affiliateCandidate?.isUncapped ?? false),
    ineligibleReason
  };
}

/**
 * 驳回/草稿修改逐行实时额度体检（4 态 + 预付款超 30% 预警）。
 */
export function evaluateEditableLineCapacity(
  line: PaymentPlanEditableLine
): PaymentPlanLineCapacityCheck {
  if (line.ineligibleReason) {
    return {
      status: "ineligible_or_zero",
      blocking: true,
      message: line.ineligibleReason.includes("请移出")
        ? `当前合同不可付款：${line.ineligibleReason}`
        : `当前合同不可付款：${line.ineligibleReason}，请移出本表`,
      maxPayableCents: line.maxPayableCents
    };
  }

  const uncappedDirect = isUncappedDirectPaymentSource(line.isUncapped, line.sourceType);
  const requested = safeBigInt(line.requestedAmountCents);
  const maxPayable = line.maxPayableCents !== null ? safeBigInt(line.maxPayableCents) : null;
  const originalMax =
    line.originalMaxPayableCents !== null ? safeBigInt(line.originalMaxPayableCents) : null;

  if (!uncappedDirect && maxPayable !== null && maxPayable <= 0n) {
    return {
      status: "ineligible_or_zero",
      blocking: true,
      message: "该合同当前实时可付余额已归零，请移出本表",
      maxPayableCents: "0"
    };
  }

  if (!uncappedDirect && maxPayable !== null && requested > maxPayable) {
    return {
      status: "exceeds_max",
      blocking: true,
      message: `本次申请 ${formatPlanMoney(requested.toString())} 超过实时最大可付 ${formatPlanMoney(maxPayable.toString())}`,
      maxPayableCents: maxPayable.toString()
    };
  }

  if (
    line.paymentSubjectType === "our_company" &&
    line.sourceType === "contract_advance" &&
    line.advance30PercentLimitCents !== null &&
    requested > safeBigInt(line.advance30PercentLimitCents)
  ) {
    return {
      status: "advance_over_30",
      blocking: false,
      message: `预付款超过合同总额 30% 重点关注线（${formatPlanMoney(line.advance30PercentLimitCents)}），审批将重点提示`,
      maxPayableCents: line.maxPayableCents
    };
  }

  if (maxPayable !== null && originalMax !== null && maxPayable > originalMax) {
    return {
      status: "capacity_increased",
      blocking: false,
      message: `实时可付余额已增加至 ${formatPlanMoney(maxPayable.toString())}（原 ${formatPlanMoney(originalMax.toString())}），可按需调增`,
      maxPayableCents: maxPayable.toString()
    };
  }

  return {
    status: "ok",
    blocking: false,
    message: "",
    maxPayableCents: line.maxPayableCents
  };
}

export function toPaymentPlanItemInput(line: PaymentPlanEditableLine): PaymentPlanItemInput {
  const needsMatter = requiresMatterAndExplanationForSource(line.sourceType);
  return {
    paymentSubjectType: line.paymentSubjectType,
    sourceType: line.sourceType,
    contractId: line.contractId,
    contractVersionId: line.contractVersionId,
    affiliateContractLedgerId:
      line.paymentSubjectType === "affiliate" ? line.affiliateContractLedgerId : null,
    affiliateContractFactId:
      line.paymentSubjectType === "affiliate" ? line.affiliateContractFactId : null,
    settlementId: line.sourceType === "settlement" ? line.settlementId : null,
    signedSettlementId: line.sourceType === "signed_settlement" ? line.signedSettlementId : null,
    affiliateSettlementFactId:
      line.sourceType === "affiliate_settlement_fact" ? line.affiliateSettlementFactId : null,
    plannedPayerAccountScopeKey:
      line.paymentSubjectType === "our_company" ? line.plannedPayerAccountScopeKey : null,
    requestedAmountCents: line.requestedAmountCents.trim(),
    paymentMatter: needsMatter ? line.paymentMatter.trim() || null : line.paymentMatter.trim() || null,
    amountCalculationExplanation: needsMatter
      ? line.amountCalculationExplanation.trim() || null
      : line.amountCalculationExplanation.trim() || null,
    remark: line.remark.trim() || null
  };
}

export function buildLiveApprovalRoleLabels(
  lines: ReadonlyArray<{ contractTypeKey: string }>
): Array<{ roleKey: string; label: string; conditional: boolean }> {
  const fixed: Array<{ roleKey: string; label: string; conditional: boolean }> = [
    { roleKey: "project_manager", label: "项目经理", conditional: false },
    { roleKey: "contract_director", label: "合同部主管", conditional: false },
    { roleKey: "finance_director", label: "财务主管", conditional: false },
    { roleKey: "deputy_general_manager", label: "副总经理", conditional: false }
  ];

  const conditionalRoles = resolvePaymentPlanConditionalApprovalRoles(
    lines.map((line) => line.contractTypeKey)
  );
  const conditionalLabelMap: Record<string, string> = {
    material_director: "物资部主管（材料/机械）",
    comprehensive_director: "综合部主管（分包/其他）"
  };

  for (const roleKey of conditionalRoles) {
    fixed.push({
      roleKey,
      label: conditionalLabelMap[roleKey] ?? formatLedgerRoleLabel(roleKey, "审批岗位"),
      conditional: true
    });
  }

  fixed.push({
    roleKey: "chairman_or_gm",
    label: "董事长 / 总经理（二选一终审）",
    conditional: false
  });

  return fixed;
}

export function describeBalanceVisibilityHint(visibility: PaymentPlanBalanceVisibility): string {
  if (visibility === "full") {
    return "按拟出款账户实时测算双口径余额；余额不足仅标红提醒，不阻断提交或审批。";
  }
  if (visibility === "affiliate_only") {
    return "按权限展示表内各拟出款账户本期计划小计及本项目施工企业留存资金参考。";
  }
  return "按权限仅展示各拟出款账户本期计划小计，不展示资金账户余额。";
}
