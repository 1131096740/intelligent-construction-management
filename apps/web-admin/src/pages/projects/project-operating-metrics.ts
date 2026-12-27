import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import type {
  OperatingProjectionExportKind,
  ProjectExpensePaymentMethod,
  ProjectExpenseSubtype,
  ProjectExpenseType,
  ProjectOperatingOverviewReadModel,
  ProjectUpstreamFundBasisType,
  ProjectUpstreamFundFactReadModel,
  ProjectUpstreamFundFactType
} from "../../api/core-flow-read.api";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../lib/money";
import { subtypeOptionsFor } from "./project-expense.config";
import {
  formatExecutiveMoneyCents,
  formatNonOperatingIncome,
  formatOperatingEvidenceSummary,
  formatV2ContractAmount,
  hasUpwardContractCommitment,
  type ExecutiveProjectOverview
} from "./project-operating.config";

export interface OperatingMetricItem {
  label: string;
  value: string;
}

export type ProjectOperatingMetricsSource = Pick<
  ProjectOperatingOverviewReadModel,
  | "counts"
  | "ownerBalance"
  | "upstreamFunds"
  | "constructionEnterprisePaid"
  | "cash"
  | "business"
  | "operatingProjection"
> &
  Partial<
    Pick<
      ProjectOperatingOverviewReadModel,
      "contractingMode" | "generalContractorCompany" | "constructionEnterprise"
    >
  >;

export function isSelfOperatedOverview(
  overview: Pick<ProjectOperatingMetricsSource, "contractingMode"> | null | undefined
): boolean {
  return overview?.contractingMode === "self_operated";
}

export interface CockpitHeroKpi {
  label: string;
  value: string;
  meta: string;
  tone: "" | "muted";
  warningHint?: string;
}

export interface CashWaterfallSummary {
  total: number;
  paidPct: number;
  lockedPct: number;
  freePct: number;
  paidPctText: string;
  lockedPctText: string;
  freePctText: string;
  reconciled: boolean;
  reconcileWarning: string | null;
  baseTitle: string;
  baseLabel: string;
  paidLabel: string;
  lockedTitle: string;
  lockedBreakdownText: string | null;
  lockedLabel: string;
  freeLabel: string;
}

export interface CashCeilingLockedBreakdown {
  payableCents: bigint;
  otherLockedCents: bigint;
  totalLockedCents: bigint;
  segmentLabel: string;
  detailSummary: string | null;
}

export interface ReceiptFormState {
  bankObservationReference: string;
  factType: ProjectUpstreamFundFactType;
  basisType: ProjectUpstreamFundBasisType;
  occurredAt: string;
  amountYuan: string;
  counterpartyName: string;
  upstreamSettlementId: string;
  companyEntityId: string;
  affiliateCompanyContractId: string;
  affiliateSettlementFactId: string;
  invoiceRecordId: string;
  deductionCategory: "management_fee" | "tax" | "deposit" | "insurance" | "other";
  evidenceReference: string;
  fundOpeningTreatment: FundReceiptOpeningTreatment;
  description: string;
  voucherFile: File | null;
}

export interface ProjectExpenseFormState {
  code: string;
  expenseType: ProjectExpenseType;
  expenseSubtype: ProjectExpenseSubtype;
  paymentSubject: string;
  reason: string;
  amountYuan: string;
  paymentMethod: ProjectExpensePaymentMethod;
  counterpartyName: string;
  counterpartyAccountName: string;
  counterpartyBankName: string;
  counterpartyBankAccount: string;
  attachmentFile: File | null;
}

export interface ProjectExpenseActionFormState {
  purchaseExecutedAt: string;
  purchaseExecutionNote: string;
  purchaseExecutionPassword: string;
}

export const GLOBAL_PROJECT_OVERVIEW_ROLE_KEYS = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "engineering_department_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "contract_director",
  "budget_director",
  "material_director",
  "comprehensive_director",
  "super_admin"
]);

export const VALID_OPERATING_TABS = new Set([
  "overview",
  "contracts",
  "personnel",
  "operations",
  "affiliate-business",
  "close-profit",
  "settings"
]);

export const operatingProjectionExportOptions: Array<{
  label: string;
  value: OperatingProjectionExportKind;
}> = [
  { label: "项目经营台账明细", value: "project_operating_ledger_detail" },
  { label: "施工企业资金核对", value: "construction_enterprise_funds_reconciliation" },
  { label: "公司项目资金分户账", value: "company_project_funds_subledger" },
  { label: "应收应付现金流明细", value: "receivable_payable_cashflow_detail" },
  { label: "历史接管覆盖与证据缺口", value: "takeover_coverage_evidence_gap" }
];

export function buildOperatingProjectionExportOptions(
  isSelfOperated: boolean
): Array<{ label: string; value: OperatingProjectionExportKind }> {
  if (!isSelfOperated) return operatingProjectionExportOptions;
  return operatingProjectionExportOptions.filter(
    (option) => option.value !== "construction_enterprise_funds_reconciliation"
  );
}

export const OPERATING_LABEL_GLOSSARY_MAP: Record<string, string> = {
  按现金算最多可分: "经营净现金流",
  可用资金: "经营净现金流",
  已实付: "实付净额",
  "已实付（全周期累计）": "实付净额",
  审批中预占: "在途占用",
  已批待付款: "已批待付",
  已批待付: "已批待付",
  生效合同额: "含税合同额",
  "对上合同额（内部往来，不并入下游合同额）": "表外对上合同",
  生效结算额: "累计生效结算",
  结算可付额: "可付余额",
  未结算业主预付款: "暂付款",
  收尾与质保预留金: "必要费用准备",
  垫资本金: "垫资本金",
  应付未付: "应付未付"
};

const ALWAYS_VISIBLE_OPERATING_METRIC_LABELS = new Set<string>([
  "施工企业已转我方",
  "其中：财务已记出账（上线后）"
]);

export function isZeroOperatingMetricValue(value: string): boolean {
  const normalized = value.trim();
  return /^[+-]?¥0(?:\.0{1,4})?(?:\s*（[^）]*）)?$/.test(normalized);
}

export function isCollapsibleZeroOperatingMetricItem(item: OperatingMetricItem): boolean {
  if (ALWAYS_VISIBLE_OPERATING_METRIC_LABELS.has(item.label)) {
    return false;
  }
  return isZeroOperatingMetricValue(item.value);
}

export function filterOperatingMetricItems(
  items: readonly OperatingMetricItem[],
  showZeroItems: boolean
): {
  visibleItems: OperatingMetricItem[];
  hiddenZeroCount: number;
} {
  if (showZeroItems) {
    return {
      visibleItems: [...items],
      hiddenZeroCount: 0
    };
  }
  const visibleItems: OperatingMetricItem[] = [];
  let hiddenZeroCount = 0;
  for (const item of items) {
    if (isCollapsibleZeroOperatingMetricItem(item)) {
      hiddenZeroCount += 1;
    } else {
      visibleItems.push(item);
    }
  }
  return { visibleItems, hiddenZeroCount };
}

export function glossaryTermForOperatingLabel(label: string): string | undefined {
  return OPERATING_LABEL_GLOSSARY_MAP[label];
}

export function formatOperatingCents(value: string | null): string {
  return formatCentsDisplay(value, { emptyText: "暂无数据" });
}

function formatOperatingYuan(value: string | null | undefined, emptyText = "暂无数据"): string {
  return formatYuanDisplay(value, { emptyText });
}

export function parsePositiveCentsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    const parsed = BigInt(value);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

function parsePositiveYuanToCentsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  const trimmed = value.trim().replaceAll(",", "");
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match || match[1] === "-") return 0n;
  const whole = BigInt(match[2]);
  const frac2 = BigInt((match[3] ?? "").padEnd(2, "0").slice(0, 2));
  return whole * 100n + frac2;
}

function resolveOperatingCostCents(
  overview: Pick<ProjectOperatingMetricsSource, "business" | "operatingProjection"> | null | undefined
): bigint {
  if (!overview) return 0n;
  const fromBusinessYuan = parsePositiveYuanToCentsBigInt(overview.business?.operatingCostYuan);
  if (fromBusinessYuan > 0n) return fromBusinessYuan;
  const fromBusinessCents = parsePositiveCentsBigInt(overview.business?.operatingCostCents);
  if (fromBusinessCents > 0n) return fromBusinessCents;
  const fromProjYuan = parsePositiveYuanToCentsBigInt(
    overview.operatingProjection?.operating?.confirmedCostYuan
  );
  if (fromProjYuan > 0n) return fromProjYuan;
  return parsePositiveCentsBigInt(
    overview.operatingProjection?.operating?.confirmedCostCents
  );
}

export function isHistoricalPaidSuspectIncomplete(
  overview: Pick<ProjectOperatingMetricsSource, "cash" | "business" | "operatingProjection"> | null | undefined
): boolean {
  if (!overview) return false;
  const operatingCost = resolveOperatingCostCents(overview);
  if (operatingCost <= 10000n) return false;
  const actualPaid = parsePositiveCentsBigInt(overview.cash?.actualPaidCents);
  const payable = parsePositiveCentsBigInt(overview.operatingProjection?.operating?.payableCents);
  const accountedCost = actualPaid + payable;
  return accountedCost < operatingCost && (operatingCost - accountedCost) * 5n > operatingCost;
}

function formatWaterfallPctText(part: bigint, total: bigint): string {
  if (total <= 0n || part <= 0n) return "0%";
  if (part * 1000n < total) return "<0.1%";
  let tenths = (part * 1000n + total / 2n) / total;
  if (part < total && tenths >= 1000n) {
    tenths = 999n;
  }
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return `${whole.toString()}.${frac.toString()}%`;
}

function formatReceivable(
  yuan: string | null | undefined,
  cents: string | null | undefined
): string {
  if (yuan !== undefined) return yuan === null ? "暂无数据" : formatOperatingYuan(yuan);
  return formatOperatingCents(cents ?? null);
}

export function buildSummaryItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const counts = overview?.counts ?? { contracts: 0, settlements: 0, payments: 0 };
  return [
    { label: "合同", value: String(counts.contracts) },
    { label: "结算", value: String(counts.settlements) },
    { label: "付款", value: String(counts.payments) },
    { label: "按现金算最多可分", value: formatOperatingCents(overview?.cash.availableFundsCents ?? null) }
  ];
}

function hasNonZeroCents(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || !/^-?\d+$/u.test(trimmed)) return false;
  return BigInt(trimmed) !== 0n;
}

export function computeCashCeilingLockedBreakdown(
  proj: ProjectOperatingMetricsSource["operatingProjection"] | null | undefined
): CashCeilingLockedBreakdown {
  if (!proj) {
    return {
      payableCents: 0n,
      otherLockedCents: 0n,
      totalLockedCents: 0n,
      segmentLabel: "预留与争议锁定",
      detailSummary: null
    };
  }
  const payableCents = parsePositiveCentsBigInt(proj.operating?.payableCents);
  const otherLockedCents =
    parsePositiveCentsBigInt(proj.restrictions?.necessaryExpenseReserveCents) +
    parsePositiveCentsBigInt(proj.restrictions?.projectDisputedFundsCents) +
    parsePositiveCentsBigInt(proj.restrictions?.estimatedClearingExpenseCents) +
    parsePositiveCentsBigInt(proj.restrictions?.constructionEnterpriseFrozenFundsCents) +
    parsePositiveCentsBigInt(proj.restrictions?.openUncoveredReconciliationCents) +
    parsePositiveCentsBigInt(proj.actualFunds?.companyAdvanceForProjectCents) +
    parsePositiveCentsBigInt(proj.restrictions?.temporaryProfitDistributionCents);
  const totalLockedCents = payableCents + otherLockedCents;

  if (payableCents > 0n && otherLockedCents === 0n) {
    return {
      payableCents,
      otherLockedCents,
      totalLockedCents,
      segmentLabel: "下游应付占用",
      detailSummary: null
    };
  }
  if (payableCents > 0n && otherLockedCents > 0n) {
    return {
      payableCents,
      otherLockedCents,
      totalLockedCents,
      segmentLabel: "下游应付及预留锁定",
      detailSummary: `含应付 ${formatOperatingCents(payableCents.toString())} · 预留与争议 ${formatOperatingCents(otherLockedCents.toString())}`
    };
  }
  return {
    payableCents,
    otherLockedCents,
    totalLockedCents,
    segmentLabel: "预留与争议锁定",
    detailSummary: null
  };
}

export function buildCockpitHeroKpis(
  overview: ProjectOperatingMetricsSource | null
): CockpitHeroKpi[] {
  if (!overview) return [];
  const selfOperated = isSelfOperatedOverview(overview);
  const cash = overview.cash;
  const business = overview.business;
  const proj = overview.operatingProjection;
  const lockedBreakdown = computeCashCeilingLockedBreakdown(proj);
  const lockedAmountText = formatOperatingCents(lockedBreakdown.totalLockedCents.toString());
  const lockedMeta = lockedBreakdown.detailSummary
    ? `${lockedBreakdown.segmentLabel} ${lockedAmountText}（${lockedBreakdown.detailSummary}）`
    : `${lockedBreakdown.segmentLabel} ${lockedAmountText}`;
  const receiptsPrefix = selfOperated ? "我方实际到账" : "项目累计实收";
  const grossProfitText = business.grossProfitYuan
    ? formatOperatingYuan(business.grossProfitYuan)
    : formatOperatingCents(business.grossProfitCents ?? null);
  const incomeText = business.operatingIncomeYuan
    ? formatOperatingYuan(business.operatingIncomeYuan)
    : formatOperatingCents(business.operatingIncomeCents ?? null);
  const nonOpIncomeText = formatNonOperatingIncome(business);
  const hasNonOpIncome =
    parsePositiveCentsBigInt(
      business.nonOperatingIncomeCents ?? proj.operating.nonOperatingIncomeCents ?? "0"
    ) !== 0n;
  const costText = business.operatingCostYuan
    ? formatOperatingYuan(business.operatingCostYuan)
    : formatOperatingCents(business.operatingCostCents ?? null);
  const paidSuspectIncomplete = isHistoricalPaidSuspectIncomplete(overview);
  const moneyIncomplete = proj.integrity?.moneyComplete === false;
  const cashCeilingWarningHint = paidSuspectIncomplete
    ? "口径核对修复中，请勿据此分配（已录已实付偏低，仅供参考）"
    : moneyIncomplete
      ? "口径待核对，请勿据此分配"
      : undefined;
  return [
    {
      label: "按现金算最多可分",
      value: formatOperatingCents(cash.availableFundsCents ?? null),
      meta: `${receiptsPrefix} ${formatOperatingCents(cash.actualReceiptsCents ?? null)} · 已实付 ${formatOperatingCents(cash.actualPaidCents ?? "0")}`,
      tone: cashCeilingWarningHint ? "muted" : "",
      ...(cashCeilingWarningHint ? { warningHint: cashCeilingWarningHint } : {})
    },
    {
      label: "当前经营毛利",
      value: grossProfitText,
      meta: hasNonOpIncome
        ? `经营收入 ${incomeText} · 营业外收入 ${nonOpIncomeText} · 经营成本 ${costText}`
        : `经营收入 ${incomeText} · 经营成本 ${costText}`,
      tone: ""
    },
    {
      label: "按利润算最多可分",
      value: formatOperatingCents(proj.distribution.currentDistributableProfitCents ?? null),
      meta: lockedMeta,
      tone: ""
    },
    {
      label: "下游应付余额",
      value: formatOperatingCents(proj.operating.payableCents ?? null),
      meta: `审批中 ${formatOperatingCents(cash.approvalPendingOccupancyCents ?? null)} · 待付 ${formatOperatingCents(cash.approvedPendingPaymentCents ?? null)}`,
      tone: ""
    }
  ];
}

export function buildCashWaterfall(
  overview: ProjectOperatingMetricsSource | null
): CashWaterfallSummary {
  if (!overview) {
    return {
      total: 0,
      paidPct: 0,
      lockedPct: 0,
      freePct: 0,
      paidPctText: "0%",
      lockedPctText: "0%",
      freePctText: "0%",
      reconciled: true,
      reconcileWarning: null,
      baseTitle: "到账参考",
      baseLabel: "—",
      paidLabel: "—",
      lockedTitle: "预留与争议锁定",
      lockedBreakdownText: null,
      lockedLabel: "—",
      freeLabel: "—"
    };
  }
  const selfOperated = isSelfOperatedOverview(overview);
  const baseTitle = selfOperated ? "我方实际到账" : "项目累计实收";
  const paid = parsePositiveCentsBigInt(overview.cash.actualPaidCents);
  const lockedBreakdown = computeCashCeilingLockedBreakdown(overview.operatingProjection);
  const locked = lockedBreakdown.totalLockedCents;
  const free = parsePositiveCentsBigInt(overview.cash.availableFundsCents);
  const sum = paid + locked + free;
  const rawActualReceipts = overview.cash.actualReceiptsCents?.trim() ?? "";
  const hasActualReceipts = /^-?\d+$/u.test(rawActualReceipts);
  const actualReceipts = hasActualReceipts ? BigInt(rawActualReceipts) : sum;
  const diff = sum >= actualReceipts ? sum - actualReceipts : actualReceipts - sum;
  const clampedZeroDeficit = free === 0n && sum > actualReceipts;
  const reconciled = !hasActualReceipts || clampedZeroDeficit || diff <= 100n;
  const reconcileWarning = reconciled
    ? null
    : "三项合计与到账参考存在差额（口径核对修复中）";
  if (sum <= 0n) {
    return {
      total: 0,
      paidPct: 0,
      lockedPct: 0,
      freePct: 0,
      paidPctText: "0%",
      lockedPctText: "0%",
      freePctText: "0%",
      reconciled,
      reconcileWarning,
      baseTitle,
      baseLabel: hasActualReceipts ? formatOperatingCents(rawActualReceipts) : "¥0.00",
      paidLabel: "¥0.00",
      lockedTitle: lockedBreakdown.segmentLabel,
      lockedBreakdownText: lockedBreakdown.detailSummary,
      lockedLabel: "¥0.00",
      freeLabel: "¥0.00"
    };
  }
  let paidPct: number;
  let lockedPct: number;
  let freePct: number;
  if (free > 0n) {
    paidPct = Number((paid * 100n) / sum);
    lockedPct = Number((locked * 100n) / sum);
    freePct = Math.max(0, 100 - paidPct - lockedPct);
  } else if (locked > 0n) {
    paidPct = Number((paid * 100n) / sum);
    lockedPct = Math.max(0, 100 - paidPct);
    freePct = 0;
  } else {
    paidPct = 100;
    lockedPct = 0;
    freePct = 0;
  }
  return {
    total: Number(sum),
    paidPct,
    lockedPct,
    freePct,
    paidPctText: formatWaterfallPctText(paid, sum),
    lockedPctText: formatWaterfallPctText(locked, sum),
    freePctText: formatWaterfallPctText(free, sum),
    reconciled,
    reconcileWarning,
    baseTitle,
    baseLabel: hasActualReceipts ? formatOperatingCents(rawActualReceipts) : formatOperatingCents(sum.toString()),
    paidLabel: formatOperatingCents(paid.toString()),
    lockedTitle: lockedBreakdown.segmentLabel,
    lockedBreakdownText: lockedBreakdown.detailSummary,
    lockedLabel: formatOperatingCents(locked.toString()),
    freeLabel: formatOperatingCents(free.toString())
  };
}

export function buildCashItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const cash = overview?.cash;
  const selfOperated = isSelfOperatedOverview(overview);
  const showHistoricalOpeningSplit = hasNonZeroCents(cash?.historicalOpeningPaidCents);
  return [
    {
      label: selfOperated ? "我方实际到账" : "项目累计实收（含业主付施工企业）",
      value: formatOperatingCents(cash?.actualReceiptsCents ?? null)
    },
    ...(selfOperated
      ? []
      : [{ label: "施工企业已转我方", value: formatOperatingCents(cash?.affiliateRemittanceCents ?? null) }]),
    { label: "历史收款口径", value: formatOperatingCents(cash?.legacyReceiptsCents ?? null) },
    { label: "供应商退款", value: formatOperatingCents(cash?.supplierRefundsCents ?? null) },
    { label: "按现金算最多可分", value: formatOperatingCents(cash?.availableFundsCents ?? null) },
    { label: "已实付（全周期累计）", value: formatOperatingCents(cash?.actualPaidCents ?? "0") },
    ...(showHistoricalOpeningSplit
      ? [
          {
            label: "其中：历史接管期初已付",
            value: formatOperatingCents(cash?.historicalOpeningPaidCents ?? null)
          },
          {
            label: "其中：财务已记出账（上线后）",
            value: formatOperatingCents(cash?.financeRecordedOutflowCents ?? null)
          }
        ]
      : []),
    { label: "审批中预占", value: formatOperatingCents(cash?.approvalPendingOccupancyCents ?? null) },
    { label: "已批待付款", value: formatOperatingCents(cash?.approvedPendingPaymentCents ?? null) },
    ...(showHistoricalOpeningSplit
      ? []
      : [{ label: "财务已记出账", value: formatOperatingCents(cash?.financeRecordedOutflowCents ?? null) }])
  ];
}

export function buildBusinessItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const business = overview?.business;
  const upstream = overview?.upstreamFunds;
  const owner = overview?.ownerBalance;
  const selfOperated = isSelfOperatedOverview(overview);
  const showUpwardContractAmount = !selfOperated && hasUpwardContractCommitment(business);
  return [
    {
      label: "生效合同额",
      value: formatV2ContractAmount({
        amountYuan: business?.effectiveContractAmountYuan,
        knownAmountYuan: business?.knownEffectiveContractAmountYuan,
        unknownCount: business?.unknownContractCount,
        fallbackCents: business?.effectiveContractAmountCents ?? "0"
      })
    },
    ...(showUpwardContractAmount
      ? [
          {
            label: "对上合同额（内部往来，不并入下游合同额）",
            value: formatV2ContractAmount({
              amountYuan: business?.upwardContractAmountYuan,
              knownAmountYuan: business?.upwardKnownContractAmountYuan,
              unknownCount: business?.upwardUnknownContractCount
            })
          }
        ]
      : []),
    { label: "生效结算额", value: formatOperatingCents(business?.effectiveSettlementAmountCents ?? null) },
    { label: "结算可付额", value: formatOperatingCents(business?.payableSettlementAmountCents ?? null) },
    { label: "业主已结算", value: owner ? formatOperatingYuan(owner.settlementYuan) : "暂无数据" },
    {
      label: "业主已付",
      value: owner ? formatOperatingYuan(owner.receivedYuan) : formatOperatingCents(upstream?.ownerPaymentCents ?? null)
    },
    { label: "业主未付", value: owner ? formatOperatingYuan(owner.outstandingYuan) : "暂无数据" },
    { label: "未结算业主预付款", value: owner ? formatOperatingYuan(owner.advanceYuan) : "暂无数据" },
    ...(selfOperated
      ? []
      : [
          { label: "施工企业扣款", value: formatOperatingCents(upstream?.affiliateDeductionCents ?? null) },
          {
            label: "待核对到账差额",
            value: formatOperatingCents(upstream?.unreconciledReceiptDifferenceCents ?? null)
          }
        ]),
    {
      label: "经营收入",
      value: business?.operatingIncomeYuan
        ? formatOperatingYuan(business.operatingIncomeYuan)
        : formatOperatingCents(business?.operatingIncomeCents ?? null)
    },
    { label: "营业外收入（其他收入）", value: formatNonOperatingIncome(business) },
    ...(selfOperated
      ? [
          {
            label: "项目对外支付（我方直接付下游）",
            value: formatOperatingCents(business?.projectExternalPaidCents ?? null)
          }
        ]
      : [
          {
            label: "施工企业已付金额（与项目对外支付不可相加）",
            value: formatOperatingCents(overview?.constructionEnterprisePaid?.paidCents ?? null)
          },
          {
            label: "项目对外支付（施工企业直接付下游 + 我方付下游）",
            value: formatOperatingCents(business?.projectExternalPaidCents ?? null)
          },
          {
            label: "施工企业超付提示",
            value: formatOperatingCents(overview?.constructionEnterprisePaid?.overpaidCents ?? "0")
          }
        ]),
    {
      label: "经营成本",
      value: business?.operatingCostYuan
        ? formatOperatingYuan(business.operatingCostYuan)
        : formatOperatingCents(business?.operatingCostCents ?? null)
    },
    {
      label: "毛利",
      value: business?.grossProfitYuan
        ? formatOperatingYuan(business.grossProfitYuan)
        : formatOperatingCents(business?.grossProfitCents ?? null)
    }
  ];
}

export function buildReceivablePayableItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const operating = overview?.operatingProjection.operating;
  const attribution = overview?.operatingProjection.costAttribution;
  const selfOperated = isSelfOperatedOverview(overview);
  const allowedRelationships = selfOperated
    ? ["inside", "unclassified", "non_contract"]
    : ["inside", "outside", "unclassified", "non_contract"];
  return [
    {
      label: "已确认收入",
      value:
        operating?.confirmedIncomeYuan != null
          ? formatOperatingYuan(operating.confirmedIncomeYuan)
          : formatOperatingCents(operating?.confirmedIncomeCents ?? null)
    },
    { label: "营业外收入（其他收入）", value: formatNonOperatingIncome(operating) },
    {
      label: "已确认成本",
      value: operating?.confirmedCostYuan
        ? formatOperatingYuan(operating.confirmedCostYuan)
        : formatOperatingCents(operating?.confirmedCostCents ?? null)
    },
    ...(overview?.operatingProjection.relationshipTotals ?? [])
      .filter((row) => allowedRelationships.includes(row.relationship))
      .map((row) => ({
        label: `${row.label}确认成本`,
        value:
          row.confirmedCostYuan != null
            ? formatOperatingYuan(row.confirmedCostYuan)
            : formatOperatingCents(row.confirmedCostCents)
      })),
    ...(selfOperated
      ? []
      : [
          {
            label: "对上内部应收（项目合并抵销）",
            value: formatReceivable(operating?.internalReceivableYuan, operating?.internalReceivableCents)
          }
        ]),
    ...(overview?.operatingProjection.costAttribution?.byBearingCompany ?? []).map((row) => ({
      label: `${row.name ?? "成本承担公司"}确认成本`,
      value: row.costYuan != null ? formatOperatingYuan(row.costYuan) : formatOperatingCents(row.costCents)
    })),
    {
      label: "待归属成本（承担公司未明）",
      value:
        attribution?.unattributedCostYuan != null
          ? formatOperatingYuan(attribution.unattributedCostYuan)
          : formatOperatingCents(attribution?.unattributedCostCents ?? null)
    },
    {
      label: "公共现金支付成本",
      value: formatOperatingCents(
        overview?.operatingProjection.costAttribution?.publicCashCostCents ?? null
      )
    },
    {
      label: "业主及其他应收",
      value: formatReceivable(operating?.receivableYuan, operating?.receivableCents)
    },
    { label: "下游及其他应付", value: formatOperatingCents(operating?.payableCents ?? null) }
  ];
}

export function buildSubjectFundsItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const funds = overview?.operatingProjection.actualFunds;
  const restrictions = overview?.operatingProjection.restrictions;
  const selfOperated = isSelfOperatedOverview(overview);
  return [
    ...(selfOperated
      ? []
      : [
          {
            label: "施工企业账上项目资金",
            value: formatOperatingCents(funds?.constructionEnterpriseFundsCents ?? null)
          }
        ]),
    {
      label: "我方公司持有项目资金",
      value: formatOperatingCents(funds?.companyProjectFundsCents ?? null)
    },
    {
      label: "我方公司为项目垫资",
      value: formatOperatingCents(funds?.companyAdvanceForProjectCents ?? null)
    },
    ...(selfOperated
      ? []
      : [
          {
            label: "施工企业冻结资金",
            value: formatOperatingCents(restrictions?.constructionEnterpriseFrozenFundsCents ?? null)
          }
        ]),
    {
      label: "收尾与质保预留金",
      value: formatOperatingCents(restrictions?.necessaryExpenseReserveCents ?? null)
    },
    {
      label: "争议冻结资金",
      value: formatOperatingCents(restrictions?.projectDisputedFundsCents ?? null)
    }
  ];
}

export interface ProfitProjectionInput {
  operatingProjection?: {
    integrity?: { moneyComplete?: boolean };
    profitAndLoss?: {
      currentOperatingProfitCents?: string | null;
      currentOperatingProfitYuan?: string | null;
      estimatedClearingExpenseCents?: string | null;
      currentEstimatedProfitCents?: string | null;
      currentEstimatedProfitYuan?: string | null;
      finalConfirmedProfitCents?: string | null;
      finalConfirmable?: boolean;
    };
    distribution?: {
      currentDistributableProfitCents?: string | null;
    };
  };
}

export function isProfitIncomplete(overview: ProfitProjectionInput | null | undefined): boolean {
  const projection = overview?.operatingProjection;
  return (
    projection?.integrity?.moneyComplete === false ||
    projection?.profitAndLoss?.finalConfirmable === false
  );
}

export function buildProfitAndLossItems(
  overview: ProfitProjectionInput | null | undefined
): OperatingMetricItem[] {
  const incomplete = isProfitIncomplete(overview);
  const profit = overview?.operatingProjection?.profitAndLoss;
  const distribution = overview?.operatingProjection?.distribution;
  const currentProfitCents = profit?.currentOperatingProfitCents ?? null;
  const currentProfitYuan = profit?.currentOperatingProfitYuan;
  const knownCurrentProfit = currentProfitCents !== null || currentProfitYuan != null;
  const currentProfit =
    currentProfitCents === null && currentProfitYuan
      ? formatOperatingYuan(currentProfitYuan)
      : formatOperatingCents(currentProfitCents);
  return [
    {
      label:
        knownCurrentProfit && incomplete
          ? "当前经营盈亏（已知数，资料待补充）"
          : "当前经营盈亏",
      value: !knownCurrentProfit
        ? "暂不可确认（资料待核对）"
        : incomplete
          ? `${currentProfit}（已知数，不作为最终利润）`
          : currentProfit
    },
    {
      label: "预计待清算费用",
      value: formatOperatingCents(profit?.estimatedClearingExpenseCents ?? null)
    },
    {
      label: "当前预计盈亏",
      value:
        profit?.currentEstimatedProfitYuan != null
          ? formatOperatingYuan(profit.currentEstimatedProfitYuan)
          : formatOperatingCents(profit?.currentEstimatedProfitCents ?? null)
    },
    {
      label: "最终确认盈亏",
      value:
        profit?.finalConfirmable === false
          ? "暂不可确认（资料待补充）"
          : formatOperatingCents(profit?.finalConfirmedProfitCents ?? null)
    },
    {
      label: "当前可分配利润",
      value: formatOperatingCents(distribution?.currentDistributableProfitCents ?? null)
    }
  ];
}

export function buildEvidenceItems(
  overview: ProjectOperatingMetricsSource | null
): OperatingMetricItem[] {
  const projection = overview?.operatingProjection;
  const evidence = projection?.evidence;
  const gapFactCount = evidence?.C.factCount ?? 0;
  return [
    { label: "统计截止日", value: projection?.asOf.businessDate ?? "—" },
    { label: "完整性", value: projection?.integrity.statusLabel ?? "—" },
    { label: "对账关系", value: projection?.restrictions.relationshipCompletenessLabel ?? "—" },
    {
      label: "已确认经营记录",
      value: formatOperatingEvidenceSummary([evidence?.A, evidence?.B])
    },
    ...(gapFactCount > 0
      ? [{ label: "历史待补齐事项", value: formatOperatingEvidenceSummary([evidence?.C]) }]
      : [])
  ];
}

function formatExecutiveMoney(
  yuan: string | null | undefined,
  cents: string | null | undefined
): string {
  if (yuan !== undefined && yuan !== null) return formatOperatingYuan(yuan);
  return formatExecutiveMoneyCents(cents ?? null);
}

export function buildExecutiveSummaryItems(
  executiveOverview: ExecutiveProjectOverview | null
): OperatingMetricItem[] {
  const summary = executiveOverview?.summary;
  return [
    { label: "项目数", value: String(summary?.projectCount ?? 0) },
    {
      label: "生效合同额",
      value: formatV2ContractAmount({
        amountYuan: summary?.contractAmountYuan,
        knownAmountYuan: summary?.knownContractAmountYuan,
        unknownCount: summary?.unknownContractCount,
        fallbackCents: summary?.contractAmountCents ?? null,
        emptyText: "—"
      })
    },
    {
      label: "已确认收入",
      value: formatExecutiveMoney(summary?.confirmedIncomeYuan, summary?.confirmedIncomeCents)
    },
    {
      label: "已确认成本",
      value: formatExecutiveMoney(summary?.confirmedCostYuan, summary?.confirmedCostCents)
    },
    {
      label: "当前经营盈亏",
      value: formatExecutiveMoney(
        summary?.currentOperatingProfitYuan,
        summary?.currentOperatingProfitCents
      )
    },
    { label: "应付余额", value: formatExecutiveMoneyCents(summary?.payableAmountCents ?? null) },
    { label: "实际收款", value: formatExecutiveMoneyCents(summary?.actualReceiptsCents ?? null) },
    { label: "已实付", value: formatExecutiveMoneyCents(summary?.actualPaidCents ?? null) },
    {
      label: "项目净现金头寸",
      value: formatExecutiveMoneyCents(summary?.netProjectCashPositionCents ?? null)
    },
    { label: "数据缺口", value: `${summary?.dataGapCount ?? 0} 项` }
  ];
}

export function todayText(): string {
  return chinaDateOnly();
}

export function createReceiptForm(
  factType: ProjectUpstreamFundFactType = "affiliate_remittance_to_company"
): ReceiptFormState {
  return {
    factType,
    bankObservationReference: "",
    basisType: "written",
    occurredAt: todayText(),
    amountYuan: "",
    counterpartyName: "",
    upstreamSettlementId: "",
    companyEntityId: "",
    affiliateCompanyContractId: "",
    affiliateSettlementFactId: "",
    invoiceRecordId: "",
    deductionCategory: "management_fee",
    evidenceReference: "",
    fundOpeningTreatment: "post_opening_add",
    description: "",
    voucherFile: null
  };
}

export function createProjectExpenseForm(
  expenseType: ProjectExpenseType = "sporadic_payment"
): ProjectExpenseFormState {
  return {
    code: "",
    expenseType,
    expenseSubtype: subtypeOptionsFor(expenseType)[0].value,
    paymentSubject: "",
    reason: "",
    amountYuan: "",
    paymentMethod: "bank_transfer",
    counterpartyName: "",
    counterpartyAccountName: "",
    counterpartyBankName: "",
    counterpartyBankAccount: "",
    attachmentFile: null
  };
}

export function projectExpenseFormSnapshot(form: ProjectExpenseFormState): string {
  return JSON.stringify({
    code: form.code,
    expenseType: form.expenseType,
    expenseSubtype: form.expenseSubtype,
    paymentSubject: form.paymentSubject,
    reason: form.reason,
    amountYuan: form.amountYuan,
    paymentMethod: form.paymentMethod,
    counterpartyName: form.counterpartyName,
    counterpartyAccountName: form.counterpartyAccountName,
    counterpartyBankName: form.counterpartyBankName,
    counterpartyBankAccount: form.counterpartyBankAccount,
    attachment: form.attachmentFile
      ? {
          name: form.attachmentFile.name,
          size: form.attachmentFile.size,
          type: form.attachmentFile.type,
          lastModified: form.attachmentFile.lastModified
        }
      : null
  });
}

export function createProjectExpenseActionForm(): ProjectExpenseActionFormState {
  return {
    purchaseExecutedAt: todayText(),
    purchaseExecutionNote: "",
    purchaseExecutionPassword: ""
  };
}

export function requiredText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`请填写${label}`);
  }
  return trimmed;
}

export function parseYuanToCents(value: string, label: string): string {
  const trimmed = value.trim();
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(trimmed);
  } catch {
    throw new Error(`${label}必须是大于 0 的数字，最多保留两位小数`);
  }
  if (amountCents === "0") {
    throw new Error(`${label}必须大于 0`);
  }
  return amountCents;
}

export function upstreamFundStatusLabel(status: ProjectUpstreamFundFactReadModel["status"]): string {
  if (status === "confirmed") return "已确认";
  if (status === "pending_reconciliation") return "待核对";
  return "待确认";
}

export function formatOperatingDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(value));
}

export function formatOperatingDateTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

export function apiDownloadUrl(url: string): string {
  return url.startsWith("/files/") ? `/api${url}` : url;
}

export function triggerFileDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function buildExpenseSubmitConfirmFacts(input: {
  form: ProjectExpenseFormState;
  typeLabel: string;
  projectLabel: string;
}): SensitiveActionFact[] {
  const { form, typeLabel, projectLabel } = input;
  const isSpotPurchase = form.expenseType === "spot_purchase";
  const facts: SensitiveActionFact[] = [];
  if (projectLabel) facts.push({ label: "所属项目", value: projectLabel });
  if (form.code.trim()) facts.push({ label: "支出单号", value: form.code.trim() });
  facts.push({ label: "支出类型", value: typeLabel });
  if (form.paymentSubject.trim()) {
    facts.push({
      label: isSpotPurchase ? "采购事项" : "付款主体",
      value: form.paymentSubject.trim()
    });
  }
  if (form.amountYuan.trim()) {
    facts.push({
      label: isSpotPurchase ? "预算金额" : "申请金额",
      value: `¥${form.amountYuan.trim()}`,
      emphasis: true
    });
  }
  if (form.counterpartyName.trim()) {
    facts.push({
      label: isSpotPurchase ? "供应商" : "对方名称",
      value: form.counterpartyName.trim()
    });
  }
  if (form.reason.trim()) {
    facts.push({
      label: isSpotPurchase ? "采购用途" : "付款事由",
      value: form.reason.trim()
    });
  }
  return facts;
}
