import {
  FINANCE_REPORTS_READ_ROLE_KEYS as SHARED_FINANCE_REPORTS_READ_ROLE_KEYS,
  bankFeeCategoryLabel,
  chinaDateOnly,
  downstreamContractRelationship,
  operatingContractRelationship,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { APPROVAL_PDF_CONTRACT_TYPE_LABELS } from "../approval/approval-pdf-labels";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { excelExportConcurrencyGate } from "../common/concurrency-gate";
import {
  applyExcelBufferWatermark,
  watermarkExportedExcelBuffer
} from "../common/export-watermark";
import type { WatermarkActor } from "../common/pdf-watermark";
import {
  registeredExecutionTotals,
  transferTotals
} from "../company-transfer/company-transfer.domain";
import { CONTRACT_BALANCE_SETTLED_STATUSES } from "../contract/contract-balance-warning";
import {
  isUpwardContractVersion,
  loadTakeoverRootDraftDataByContractIds
} from "../contract/contract-subject-guard";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import {
  summarizeCompanyEntityInvoiceReceipts,
  summarizeContractInvoiceReceiptsByContractIds
} from "../contract-invoice-receipt/contract-invoice-receipt.summary";
import {
  allocatedProxyAmountForRefs,
  loadContractProxyExecutionsForSourceRefs
} from "../contract-ledger/contract-proxy-capacity";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { InternalBankLedgerService } from "../fund-account/internal-bank-ledger.service";
import { nonOperatingIncomeCategoryLabel } from "../fund-account/non-operating-income.dto";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import {
  normalizeSettlementPeriod,
  settlementDedupKey,
  settlementEconomicIdentity
} from "../operating-ledger/settlement-source-dedup";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { loadInboundRollingDataWithBilateralOffsets } from "../outbound-loan/inbound-bilateral-rolling-ledger";
import { loadAllOutboundLoanRollingData } from "../outbound-loan/outbound-loan-rolling-ledger";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import { resolveCorrectionState } from "../payment/payment-correction.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  buildCompaniesMatrixWorkbookBuffer,
  buildCompanyOverheadWorkbookBuffer,
  buildCounterpartiesWorkbookBuffer,
  buildProjectsOverviewWorkbookBuffer,
  type BuiltFinanceReportWorkbook
} from "./finance-reports-excel";
import {
  QueryCompanyOverheadReportDto,
  QueryCounterpartiesReportDto,
  QueryCounterpartyDetailDto,
  QueryProjectsOverviewReportDto
} from "./finance-reports.dto";

export const FINANCE_REPORTS_READ_ROLE_KEYS: readonly RoleKey[] =
  SHARED_FINANCE_REPORTS_READ_ROLE_KEYS;

const HUNDRED = new Prisma.Decimal(100);
const CONFIRMED_EXPENSE_CLAIM_STATUSES = [
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "offset_completed"
] as const;
const CONFIRMED_GENERAL_PROCUREMENT_STATUSES = [
  "approved_pending_procurement",
  "archived",
  "closed"
] as const;
const MAX_OVERHEAD_RECENT_ITEMS = 200;

// ============================================================================
// Shared API Response Contracts
// ============================================================================

export interface CounterpartySummaryRow {
  counterpartyKey: string;
  counterpartyName: string;
  projectCount: number;
  contractCount: number;
  contractAmountYuan: string;
  settledYuan: string;
  payableYuan?: string;
  retentionWithheldYuan?: string;
  paidCashYuan: string;
  paidLoanOffsetYuan: string;
  paidTotalYuan: string;
  unpaidPayableYuan: string;
  tempAdvanceOpenYuan: string;
  procurementUnpaidYuan: string;
  legacyDebtOffsetYuan: string;
  spotSupplierBalanceYuan: string;
  outboundLoanReceivableYuan: string;
  inboundAdvancePayableYuan: string;
  /** 累计已收进项发票（元）。 */
  invoicedYuan: string;
  /** 付款欠票金额（元）：表 1 对账口径为 `max(0, 累计已付 − 累计已收票)`；与表 3 公司税务成本缺票口径（`已确认成本 − 收票`）各自独立。 */
  uninvoicedYuan: string;
  hasBilateralActivity: boolean;
}

export interface CounterpartiesReportResponse {
  generatedAt: string;
  summary: {
    counterpartyCount: number;
    totalProjectCount?: number;
    totalContractAmountYuan: string;
    totalSettledYuan: string;
    totalPayableYuan?: string;
    totalRetentionWithheldYuan?: string;
    totalPaidCashYuan?: string;
    totalPaidLoanOffsetYuan?: string;
    totalPaidYuan: string;
    totalUnpaidPayableYuan: string;
    totalTempAdvanceOpenYuan: string;
    totalProcurementUnpaidYuan: string;
    totalLegacyDebtOffsetYuan: string;
    totalSpotBalanceYuan: string;
    totalOutboundLoanReceivableYuan: string;
    totalInboundAdvancePayableYuan: string;
    totalInvoicedYuan: string;
    totalUninvoicedYuan: string;
  };
  rows: CounterpartySummaryRow[];
}

export interface CounterpartyDetailContractItem {
  projectId: string;
  projectName: string;
  contractId: string;
  contractCode: string;
  contractName: string;
  categoryLabel: string;
  companyName: string;
  contractAmountYuan: string;
  settledYuan: string;
  payableYuan?: string;
  retentionWithheldYuan?: string;
  paidCashYuan: string;
  paidLoanOffsetYuan: string;
  paidTotalYuan: string;
  unpaidPayableYuan: string;
  legacyDebtOffsetYuan: string;
  invoicedYuan?: string;
  uninvoicedYuan?: string;
}

export interface CounterpartyDetailConvertedTempAdvanceItem {
  id: string;
  temporaryAdvanceId: string;
  code: string;
  projectId: string;
  projectName: string;
  contractId: string;
  contractCode: string;
  contractName: string;
  amountYuan: string;
  convertedAt: string;
  note: string;
}

export interface CounterpartyDetailOpenTempAdvanceItem {
  id: string;
  code: string;
  projectId: string;
  projectName: string;
  expectedContractSummary: string;
  paidAmountYuan: string;
  openBalanceYuan: string;
  expectedSignDate: string;
  status: string;
}

export interface CounterpartyDetailProcurementUnpaidItem {
  id: string;
  kind: "spot_material" | "general";
  code: string;
  procurementId: string;
  projectId: string | null;
  projectName: string;
  confirmedAmountYuan: string;
  paidAmountYuan: string;
  unpaidAmountYuan: string;
  note: string;
}

export interface CounterpartyDetailResponse {
  counterpartyKey: string;
  counterpartyName: string;
  contracts: CounterpartyDetailContractItem[];
  convertedTempAdvances: CounterpartyDetailConvertedTempAdvanceItem[];
  openTempAdvances: CounterpartyDetailOpenTempAdvanceItem[];
  procurementUnpaids: CounterpartyDetailProcurementUnpaidItem[];
  legacyDebtOffsets: Array<{
    id: string;
    code: string;
    projectName: string;
    legacyProjectName: string;
    amountYuan: string;
    occurredOn: string;
  }>;
  spotBalances: Array<{
    id: string;
    projectName: string;
    amountYuan: string;
    note: string;
    occurredOn: string;
  }>;
  outboundLoans: Array<{
    id: string;
    code: string;
    projectName: string;
    remainingPrincipalYuan: string;
    entryMode?: "approval" | "backfill";
  }>;
  inboundAdvances: Array<{
    id: string;
    code: string;
    projectName: string;
    remainingPrincipalYuan: string;
  }>;
}

export interface ProjectOverviewReportRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  isActive?: boolean;
  executionMode: string;
  executionModeLabel: string;
  ownerContractAmountYuan: string | null;
  ownerSettledIncomeYuan: string;
  nonOperatingIncomeYuan: string;
  confirmedCostYuan: string | null;
  legacyDebtOffsetYuan: string;
  operatingProfitYuan: string | null;
  grossMarginPercent: string | null;
  ownerReceivedYuan: string;
  affiliateRetainedYuan: string;
  externalPaidYuan: string;
  historicalOpeningPaidYuan?: string;
  cumulativePaidYuan?: string;
  unpaidPayableYuan: string | null;
  internalBankOpeningAttributedYuan: string;
  internalBankInflowYuan: string;
  internalBankOutflowYuan: string;
  internalBankNetPositionYuan: string;
  necessaryExpenseReserveYuan: string;
  projectDisputedFundsYuan: string;
  constructionEnterpriseFrozenYuan: string;
  totalLockedFundsYuan: string;
  dataIncomplete: boolean;
}

export interface ProjectsOverviewReportResponse {
  generatedAt: string;
  summary: {
    projectCount: number;
    incompleteProjectCount: number;
    costIncompleteCount: number;
    profitIncompleteCount: number;
    payableIncompleteCount: number;
    confirmedPnlProjectCount?: number;
    totalOwnerContractAmountYuan: string | null;
    totalOwnerIncomeYuan: string;
    totalNonOperatingIncomeYuan: string;
    /** 全部项目均已核定时等于总已确认成本；存在任一待核定项目时置 null，避免与全量收入相减导致「收入 − 成本 ≠ 毛利」。 */
    totalConfirmedCostYuan: string | null;
    totalLegacyDebtOffsetYuan: string;
    /** 全部项目均已核定时等于总经营毛利；存在任一待核定项目时与 totalConfirmedCostYuan 同步置 null。 */
    totalOperatingProfitYuan: string | null;
    /** 仅统计已核定成本与毛利项目的同口径收入/营业外/成本/毛利小计（严格满足 收入 + 营业外 − 成本 ≡ 毛利）。 */
    confirmedProjectsOwnerIncomeYuan?: string;
    confirmedProjectsNonOperatingIncomeYuan?: string;
    confirmedProjectsCostYuan?: string;
    confirmedProjectsOperatingProfitYuan?: string;
    totalOwnerReceivedYuan: string;
    totalAffiliateRetainedYuan: string;
    totalExternalPaidYuan: string;
    totalUnpaidPayableYuan: string;
    totalInternalBankOpeningAttributedYuan: string;
    totalInternalBankInflowYuan: string;
    totalInternalBankOutflowYuan: string;
    totalInternalBankNetPositionYuan: string;
    totalNecessaryExpenseReserveYuan: string;
    totalProjectDisputedFundsYuan: string;
    totalConstructionEnterpriseFrozenYuan: string;
    totalLockedFundsYuan: string;
  };
  rows: ProjectOverviewReportRow[];
}

export interface CompanySubledgerRow {
  companyId: string;
  companyName: string;
  isActive?: boolean;
  registeredBalanceYuan: string | null;
  asOfDate: string | null;
  /** 公司主体已确认收入（元）：包含自营总包项目业主已确认结算收入 + 挂靠项目我方公司对上已确认结算收入。 */
  confirmedRevenueYuan: string;
  nonOperatingIncomeYuan: string;
  confirmedCostYuan: string | null;
  operatingProfitYuan: string | null;
  unpaidPayableYuan: string | null;
  invoicedYuan: string;
  /** 成本缺票金额（元）：表 3 公司分账税务合规口径为 `max(0, 已确认成本 − 已收项目进项票)`；与表 1 往来方付款欠票口径（`已付 − 收票`）各自独立。 */
  uninvoicedYuan: string | null;
  netInterCompanyReceivableYuan: string;
  dataIncomplete: boolean;
}

export interface InterCompanyMatrixEdge {
  debtorCompanyId: string;
  debtorCompanyName: string;
  creditorCompanyId: string;
  creditorCompanyName: string;
  transferLoanYuan: string;
  proxyPaymentYuan: string;
  outboundLoanOffsetYuan: string;
  companyAdvanceYuan?: string;
  totalDebtYuan: string;
}

export interface InterCompanyNetPair {
  companyAId: string;
  companyAName: string;
  companyBId: string;
  companyBName: string;
  aOwesBYuan: string;
  bOwesAYuan: string;
  netDebtorCompanyId: string | null;
  netDebtorCompanyName: string | null;
  netCreditorCompanyId: string | null;
  netCreditorCompanyName: string | null;
  netAmountYuan: string;
}

export interface CompaniesMatrixReportResponse {
  generatedAt: string;
  companies: CompanySubledgerRow[];
  matrix: InterCompanyMatrixEdge[];
  netPairs: InterCompanyNetPair[];
}

export interface CompanyOverheadPeriodRow {
  reimbursementExpenseYuan: string;
  employeeReimbursementOnlyYuan?: string;
  companyHistoryAndBackfillYuan?: string;
  generalProcurementYuan: string;
  bankFeeYuan: string;
  cashReturnFeeYuan: string;
  badDebtLossYuan: string;
  totalOverheadExpenseYuan: string;
  nonOperatingIncomeYuan: string;
  netCompanyOverheadYuan: string;
}

export interface CompanyOverheadMonthlyRow extends CompanyOverheadPeriodRow {
  month: string;
}

export interface CompanyOverheadItem {
  id: string;
  occurredOn: string;
  category: string;
  categoryLabel: string;
  companyOrAccountName: string;
  summary: string;
  amountYuan: string;
  direction: "expense" | "income";
  detailPath: string | null;
}

export interface CompanyOverheadReportResponse {
  generatedAt: string;
  year: number;
  month: number | null;
  summary: CompanyOverheadPeriodRow;
  monthlyRows: CompanyOverheadMonthlyRow[];
  recentItems: CompanyOverheadItem[];
  totalItemCount?: number;
  recentItemsTruncated?: boolean;
}

// ============================================================================
// Pure Money & Normalization Helpers (Strict BigInt / Decimal Arithmetic)
// ============================================================================

export function decimalOrStringToCents(
  value: Prisma.Decimal | string | bigint | null | undefined
): bigint {
  if (value === null || value === undefined || value === "") return 0n;
  if (typeof value === "bigint") return value;
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  return BigInt(decimal.mul(HUNDRED).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

function centsToYuan(cents: bigint): string {
  return formatMoneyCentsAsPlainYuan(cents);
}

function maxZero(cents: bigint): bigint {
  return cents > 0n ? cents : 0n;
}

function absBigInt(cents: bigint): bigint {
  return cents < 0n ? -cents : cents;
}

/**
 * 解析合同有效版本的基础签约额（分）：
 * - 无固定总价（unlimited / uncapped）按 0 分计入汇总；
 * - V2 精度合同（numericProtocolVersion === 2）或 amountCents === 0n 且 amountYuan 非空时，优先取 amountYuan 转分，
 *   避免 V2 合同 amountCents 为 0n 时签约额全部显示为 ¥0.00。
 */
function resolveContractVersionBaseAmountCents(version: {
  numericProtocolVersion?: number | null;
  amountCents?: bigint | null;
  amountYuan?: Prisma.Decimal | string | null;
  amountLimitType?: string | null;
}): bigint {
  if (
    version.amountLimitType === "unlimited" ||
    version.amountLimitType === "uncapped"
  ) {
    return 0n;
  }
  const legacyCents = version.amountCents ?? 0n;
  if (
    version.numericProtocolVersion === 2 &&
    version.amountYuan !== null &&
    version.amountYuan !== undefined
  ) {
    return decimalOrStringToCents(version.amountYuan);
  }
  if (
    legacyCents === 0n &&
    version.amountYuan !== null &&
    version.amountYuan !== undefined
  ) {
    return decimalOrStringToCents(version.amountYuan);
  }
  return legacyCents;
}

function signedAffiliateFactAmountCents(
  amountCents: bigint | null | undefined,
  effectDirection: string | null | undefined
): bigint {
  const abs = absBigInt(amountCents ?? 0n);
  return effectDirection === "decrease" ? -abs : abs;
}

function resolveViewFallbackInternalReceivableCents(view: {
  operating?: {
    internalReceivableYuan?: string | null;
    internalReceivableCents?: string | null;
  };
}): bigint {
  const yuan = view.operating?.internalReceivableYuan;
  if (yuan !== undefined && yuan !== null && yuan.trim() !== "") {
    return maxZero(decimalOrStringToCents(yuan));
  }
  const cents = view.operating?.internalReceivableCents;
  if (cents !== undefined && cents !== null && cents.trim() !== "") {
    return maxZero(BigInt(cents));
  }
  return 0n;
}

function formatGrossMarginPercent(
  operatingProfitCents: bigint,
  ownerSettledIncomeCents: bigint
): string | null {
  if (ownerSettledIncomeCents === 0n) return null;
  const pct = new Prisma.Decimal(operatingProfitCents.toString())
    .mul(HUNDRED)
    .div(new Prisma.Decimal(ownerSettledIncomeCents.toString()))
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(2);
  return `${pct}%`;
}

function parseOptionalBoolean(value: string | boolean | undefined, fieldLabel: string): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (typeof value === "boolean") return value;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new BadRequestException(`${fieldLabel}参数格式不正确，请重新选择是或否`);
}

function spotBalanceEntryTypeLabel(entryType: string | null | undefined): string {
  const labels: Record<string, string> = {
    credit_from_discrepancy: "收货少货差异转预存",
    reserve: "零星付款预占预存余额",
    execute: "零星付款抵扣预存余额",
    release: "释放预占预存余额",
    partial_release: "部分释放预占预存余额",
    manual_credit: "新增预存余额",
    credit: "新增预存余额",
    refund: "预存余额退回"
  };
  return (entryType ? labels[entryType] : undefined) ?? "预存余额变动";
}

function normalizeExecutionMode(raw: string | null | undefined): {
  executionMode: string;
  executionModeLabel: string;
} {
  if (raw === "self_operated" || raw === "self_operated_general_contractor") {
    return {
      executionMode: "self_operated_general_contractor",
      executionModeLabel: "我方公司自营总包"
    };
  }
  if (raw === "external_construction_enterprise") {
    return {
      executionMode: "external_construction_enterprise",
      executionModeLabel: "外部施工企业总包"
    };
  }
  return {
    executionMode: "unconfigured",
    executionModeLabel: "待配置"
  };
}

function normalizeCounterpartyName(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/\s+/gu, " ");
}

function contractCategoryLabel(contractTypeKey: string | null | undefined): string {
  const key = (contractTypeKey ?? "").trim().toLowerCase();
  if (!key) return "其他合同";
  return APPROVAL_PDF_CONTRACT_TYPE_LABELS[key] ?? "其他合同";
}

function parseOverheadPeriod(
  query: QueryCompanyOverheadReportDto,
  now: Date
): { year: number; month: number | null } {
  const defaultYear = Number(chinaDateOnly(now).slice(0, 4));
  const rawYear = query.year?.trim() ?? "";
  const year = rawYear ? Number.parseInt(rawYear, 10) : defaultYear;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new BadRequestException("年份须为 2000 至 2100 之间的有效整数");
  }
  const rawMonth = query.month?.trim() ?? "";
  if (!rawMonth) {
    return { year, month: null };
  }
  const month = Number.parseInt(rawMonth, 10);
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new BadRequestException("月份须为 1 至 12 之间的整数");
  }
  return { year, month };
}

function isDateInPeriod(dateStr: string, year: number, month: number | null): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dateStr)) return false;
  const y = Number.parseInt(dateStr.slice(0, 4), 10);
  if (y !== year) return false;
  if (month !== null) {
    const m = Number.parseInt(dateStr.slice(5, 7), 10);
    if (m !== month) return false;
  }
  return true;
}

// ============================================================================
// Internal Accumulator Types
// ============================================================================

interface MutableCounterpartyBucket {
  counterpartyKey: string;
  counterpartyName: string;
  projectIds: Set<string>;
  contractCount: number;
  contractAmountCents: bigint;
  settledCents: bigint;
  payableCents: bigint;
  paidCashCents: bigint;
  paidLoanOffsetCents: bigint;
  onBookPaidCents: bigint;
  tempAdvanceOpenCents: bigint;
  procurementUnpaidCents: bigint;
  legacyDebtOffsetCents: bigint;
  spotSupplierBalanceCents: bigint;
  outboundLoanReceivableCents: bigint;
  inboundAdvancePayableCents: bigint;
  invoicedCents: bigint;
  contracts: CounterpartyDetailContractItem[];
  convertedTempAdvances: CounterpartyDetailConvertedTempAdvanceItem[];
  openTempAdvances: CounterpartyDetailOpenTempAdvanceItem[];
  procurementUnpaids: CounterpartyDetailProcurementUnpaidItem[];
  legacyDebtOffsets: CounterpartyDetailResponse["legacyDebtOffsets"];
  spotBalances: CounterpartyDetailResponse["spotBalances"];
  outboundLoans: CounterpartyDetailResponse["outboundLoans"];
  inboundAdvances: CounterpartyDetailResponse["inboundAdvances"];
}

interface MutableOverheadMonth {
  month: string;
  reimbursementExpenseCents: bigint;
  employeeReimbursementOnlyCents: bigint;
  companyHistoryAndBackfillCents: bigint;
  generalProcurementCents: bigint;
  bankFeeCents: bigint;
  cashReturnFeeCents: bigint;
  badDebtLossCents: bigint;
  nonOperatingIncomeCents: bigint;
}

interface MutableMatrixEdge {
  debtorCompanyId: string;
  creditorCompanyId: string;
  transferLoanCents: bigint;
  proxyPaymentCents: bigint;
  outboundLoanOffsetCents: bigint;
  companyAdvanceCents: bigint;
}

// ============================================================================
// Service Implementation
// ============================================================================

@Injectable()
export class FinanceReportsService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly operatingProjection: OperatingProjectionService,
    private readonly internalBankLedger: InternalBankLedgerService,
    @Optional() private readonly auditLog?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional() private readonly projectVisibility?: ProjectVisibilityService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  // ==========================================================================
  // 1. 《供应商 / 往来单位全局对账总账》
  // ==========================================================================

  async getCounterpartiesReport(
    actorUserId: string,
    query: QueryCounterpartiesReportDto = new QueryCounterpartiesReportDto(),
    now = new Date()
  ): Promise<CounterpartiesReportResponse> {
    const keyword = (query.keyword ?? "").trim().toLowerCase();
    const onlyWithBalance = parseOptionalBoolean(query.onlyWithBalance, "仅看有余额");
    const projectIdFilter = (query.projectId ?? "").trim() || null;
    const buckets = await this.loadCounterpartyBuckets(actorUserId, projectIdFilter);

    const rows: CounterpartySummaryRow[] = [];
    const totalProjectIds = new Set<string>();
    let totalContractAmountCents = 0n;
    let totalSettledCents = 0n;
    let totalPayableCents = 0n;
    let totalPaidCashCents = 0n;
    let totalPaidLoanOffsetCents = 0n;
    let totalPaidCents = 0n;
    let totalUnpaidPayableCents = 0n;
    let totalTempAdvanceOpenCents = 0n;
    let totalProcurementUnpaidCents = 0n;
    let totalLegacyDebtOffsetCents = 0n;
    let totalSpotBalanceCents = 0n;
    let totalOutboundLoanReceivableCents = 0n;
    let totalInboundAdvancePayableCents = 0n;
    let totalInvoicedCents = 0n;
    let totalUninvoicedCents = 0n;

    const sortedBuckets = [...buckets.values()].sort((a, b) => {
      const aPaidTotal = a.paidCashCents + a.paidLoanOffsetCents;
      const bPaidTotal = b.paidCashCents + b.paidLoanOffsetCents;
      const aScore =
        absBigInt(a.payableCents - aPaidTotal) +
        absBigInt(a.tempAdvanceOpenCents) +
        absBigInt(a.procurementUnpaidCents) +
        absBigInt(a.outboundLoanReceivableCents) +
        absBigInt(a.inboundAdvancePayableCents) +
        absBigInt(a.spotSupplierBalanceCents);
      const bScore =
        absBigInt(b.payableCents - bPaidTotal) +
        absBigInt(b.tempAdvanceOpenCents) +
        absBigInt(b.procurementUnpaidCents) +
        absBigInt(b.outboundLoanReceivableCents) +
        absBigInt(b.inboundAdvancePayableCents) +
        absBigInt(b.spotSupplierBalanceCents);
      if (aScore !== bScore) return bScore > aScore ? 1 : -1;
      return a.counterpartyName.localeCompare(b.counterpartyName, "zh");
    });

    for (const bucket of sortedBuckets) {
      if (
        keyword &&
        !bucket.counterpartyName.toLowerCase().includes(keyword) &&
        !bucket.counterpartyKey.toLowerCase().includes(keyword)
      ) {
        continue;
      }

      const paidTotalCents = bucket.paidCashCents + bucket.paidLoanOffsetCents;
      const unpaidPayableCents = bucket.payableCents - paidTotalCents;
      const retentionWithheldCents = bucket.settledCents - bucket.payableCents;
      const uninvoicedCents = maxZero(bucket.onBookPaidCents - bucket.invoicedCents);

      const hasAnyBalance =
        unpaidPayableCents !== 0n ||
        bucket.tempAdvanceOpenCents !== 0n ||
        bucket.procurementUnpaidCents !== 0n ||
        bucket.spotSupplierBalanceCents !== 0n ||
        bucket.outboundLoanReceivableCents !== 0n ||
        bucket.inboundAdvancePayableCents !== 0n ||
        uninvoicedCents !== 0n ||
        bucket.legacyDebtOffsetCents !== 0n;

      if (onlyWithBalance && !hasAnyBalance) {
        continue;
      }

      const hasBilateralActivity =
        (bucket.outboundLoanReceivableCents > 0n &&
          (bucket.inboundAdvancePayableCents > 0n || bucket.contractCount > 0)) ||
        (bucket.inboundAdvancePayableCents > 0n &&
          (bucket.outboundLoanReceivableCents > 0n || bucket.contractCount > 0)) ||
        bucket.paidLoanOffsetCents > 0n ||
        bucket.legacyDebtOffsetCents > 0n;

      for (const pid of bucket.projectIds) {
        totalProjectIds.add(pid);
      }
      totalContractAmountCents += bucket.contractAmountCents;
      totalSettledCents += bucket.settledCents;
      totalPayableCents += bucket.payableCents;
      totalPaidCashCents += bucket.paidCashCents;
      totalPaidLoanOffsetCents += bucket.paidLoanOffsetCents;
      totalPaidCents += paidTotalCents;
      totalUnpaidPayableCents += unpaidPayableCents;
      totalTempAdvanceOpenCents += bucket.tempAdvanceOpenCents;
      totalProcurementUnpaidCents += bucket.procurementUnpaidCents;
      totalLegacyDebtOffsetCents += bucket.legacyDebtOffsetCents;
      totalSpotBalanceCents += bucket.spotSupplierBalanceCents;
      totalOutboundLoanReceivableCents += bucket.outboundLoanReceivableCents;
      totalInboundAdvancePayableCents += bucket.inboundAdvancePayableCents;
      totalInvoicedCents += bucket.invoicedCents;
      totalUninvoicedCents += uninvoicedCents;

      rows.push({
        counterpartyKey: bucket.counterpartyKey,
        counterpartyName: bucket.counterpartyName,
        projectCount: bucket.projectIds.size,
        contractCount: bucket.contractCount,
        contractAmountYuan: centsToYuan(bucket.contractAmountCents),
        settledYuan: centsToYuan(bucket.settledCents),
        payableYuan: centsToYuan(bucket.payableCents),
        retentionWithheldYuan: centsToYuan(retentionWithheldCents),
        paidCashYuan: centsToYuan(bucket.paidCashCents),
        paidLoanOffsetYuan: centsToYuan(bucket.paidLoanOffsetCents),
        paidTotalYuan: centsToYuan(paidTotalCents),
        unpaidPayableYuan: centsToYuan(unpaidPayableCents),
        tempAdvanceOpenYuan: centsToYuan(bucket.tempAdvanceOpenCents),
        procurementUnpaidYuan: centsToYuan(bucket.procurementUnpaidCents),
        legacyDebtOffsetYuan: centsToYuan(bucket.legacyDebtOffsetCents),
        spotSupplierBalanceYuan: centsToYuan(bucket.spotSupplierBalanceCents),
        outboundLoanReceivableYuan: centsToYuan(bucket.outboundLoanReceivableCents),
        inboundAdvancePayableYuan: centsToYuan(bucket.inboundAdvancePayableCents),
        invoicedYuan: centsToYuan(bucket.invoicedCents),
        uninvoicedYuan: centsToYuan(uninvoicedCents),
        hasBilateralActivity
      });
    }

    return {
      generatedAt: now.toISOString(),
      summary: {
        counterpartyCount: rows.length,
        totalProjectCount: totalProjectIds.size,
        totalContractAmountYuan: centsToYuan(totalContractAmountCents),
        totalSettledYuan: centsToYuan(totalSettledCents),
        totalPayableYuan: centsToYuan(totalPayableCents),
        totalRetentionWithheldYuan: centsToYuan(totalSettledCents - totalPayableCents),
        totalPaidCashYuan: centsToYuan(totalPaidCashCents),
        totalPaidLoanOffsetYuan: centsToYuan(totalPaidLoanOffsetCents),
        totalPaidYuan: centsToYuan(totalPaidCents),
        totalUnpaidPayableYuan: centsToYuan(totalUnpaidPayableCents),
        totalTempAdvanceOpenYuan: centsToYuan(totalTempAdvanceOpenCents),
        totalProcurementUnpaidYuan: centsToYuan(totalProcurementUnpaidCents),
        totalLegacyDebtOffsetYuan: centsToYuan(totalLegacyDebtOffsetCents),
        totalSpotBalanceYuan: centsToYuan(totalSpotBalanceCents),
        totalOutboundLoanReceivableYuan: centsToYuan(totalOutboundLoanReceivableCents),
        totalInboundAdvancePayableYuan: centsToYuan(totalInboundAdvancePayableCents),
        totalInvoicedYuan: centsToYuan(totalInvoicedCents),
        totalUninvoicedYuan: centsToYuan(totalUninvoicedCents)
      },
      rows
    };
  }

  async getCounterpartyDetail(
    actorUserId: string,
    query: QueryCounterpartyDetailDto = new QueryCounterpartyDetailDto()
  ): Promise<CounterpartyDetailResponse> {
    const key = (query.counterpartyKey ?? "").trim();
    if (!key) {
      throw new BadRequestException("请先选择有效的往来单位");
    }
    const projectIdFilter = (query.projectId ?? "").trim() || null;
    const buckets = await this.loadCounterpartyBuckets(actorUserId, projectIdFilter);
    const bucket = buckets.get(key);
    if (!bucket) {
      throw new NotFoundException("未找到对应往来单位的对账明细");
    }
    return {
      counterpartyKey: bucket.counterpartyKey,
      counterpartyName: bucket.counterpartyName,
      contracts: bucket.contracts,
      convertedTempAdvances: bucket.convertedTempAdvances,
      openTempAdvances: bucket.openTempAdvances,
      procurementUnpaids: bucket.procurementUnpaids,
      legacyDebtOffsets: bucket.legacyDebtOffsets,
      spotBalances: bucket.spotBalances,
      outboundLoans: bucket.outboundLoans,
      inboundAdvances: bucket.inboundAdvances
    };
  }

  async exportCounterpartiesExcel(
    actorUserId: string,
    query: QueryCounterpartiesReportDto = new QueryCounterpartiesReportDto(),
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<BuiltFinanceReportWorkbook> {
    const now = options?.now ?? new Date();
    const report = await this.getCounterpartiesReport(actorUserId, query, now);
    return this.finalizeExcelExport(
      actorUserId,
      () => buildCounterpartiesWorkbookBuffer(report, now),
      {
        auditAction: "finance_reports.counterparties.export",
        businessType: "finance_report_counterparties",
        targetLabel: `供应商往来全局对账总账（${report.rows.length} 家单位）`,
        metadata: {
          keyword: query.keyword?.trim() || null,
          projectId: query.projectId?.trim() || null,
          onlyWithBalance: parseOptionalBoolean(query.onlyWithBalance, "仅看有余额"),
          counterpartyCount: report.summary.counterpartyCount,
          totalUnpaidPayableYuan: report.summary.totalUnpaidPayableYuan
        }
      },
      options?.watermarkActor
    );
  }

  private async loadCounterpartyBuckets(
    actorUserId: string,
    projectIdFilter: string | null = null
  ): Promise<Map<string, MutableCounterpartyBucket>> {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.authorizeRead(tx, actorUserId);

      const [
        projects,
        activeOwnCompanies,
        businessParties,
        contracts,
        affiliateContractFacts,
        affiliateSettlementFacts,
        affiliatePaymentFacts,
        legacyDebtOffsets,
        spotAccounts,
        tempAdvances,
        costConfirmedBatches,
        standaloneSpotPayments,
        outboundLoanData,
        inboundAdvanceData
      ] = await Promise.all([
        tx.project.findMany({ select: { id: true, name: true, code: true } }),
        typeof tx.companyEntity?.findMany === "function"
          ? tx.companyEntity.findMany({
              where: { isActive: true },
              select: { id: true, isActive: true }
            })
          : Promise.resolve([]),
        typeof tx.businessParty?.findMany === "function"
          ? tx.businessParty.findMany({ select: { id: true, name: true } })
          : Promise.resolve([]),
        tx.contract.findMany({
          where: {
            voidedAt: null,
            ...(projectIdFilter ? { projectId: projectIdFilter } : {})
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        }),
        typeof tx.projectAffiliateContractFact?.findMany === "function"
          ? tx.projectAffiliateContractFact.findMany({
              where: {
                status: "confirmed",
                voidedAt: null,
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              orderBy: [{ signedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
            })
          : Promise.resolve([]),
        typeof tx.projectAffiliateSettlementFact?.findMany === "function"
          ? tx.projectAffiliateSettlementFact.findMany({
              where: {
                status: "confirmed",
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              orderBy: [{ settledAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
            })
          : Promise.resolve([]),
        typeof tx.projectAffiliatePaymentFact?.findMany === "function"
          ? tx.projectAffiliatePaymentFact.findMany({
              where: {
                status: "confirmed",
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
            })
          : Promise.resolve([]),
        typeof tx.contractLegacyDebtOffset?.findMany === "function"
          ? tx.contractLegacyDebtOffset.findMany({
              where: {
                status: "confirmed",
                reversedAt: null,
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }]
            })
          : Promise.resolve([]),
        typeof tx.supplierBalanceAccount?.findMany === "function"
          ? tx.supplierBalanceAccount.findMany({
              where: projectIdFilter ? { projectId: projectIdFilter } : undefined,
              orderBy: [{ updatedAt: "desc" }, { id: "asc" }]
            })
          : Promise.resolve([]),
        typeof tx.temporaryContractAdvance?.findMany === "function"
          ? tx.temporaryContractAdvance.findMany({
              where: {
                status: { notIn: ["draft", "rejected", "cancelled", "voided"] },
                paidAmountCents: { gt: 0n },
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              orderBy: [{ expectedSignDate: "asc" }, { createdAt: "desc" }]
            })
          : Promise.resolve([]),
        typeof tx.actualPurchaseBatch?.findMany === "function"
          ? tx.actualPurchaseBatch.findMany({
              where: {
                status: "cost_confirmed",
                kind: { in: ["spot_material", "general"] },
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              select: {
                id: true,
                kind: true,
                procurementId: true,
                projectId: true,
                supplierName: true,
                effectiveTotalAmountCents: true,
                status: true,
                note: true
              }
            })
          : Promise.resolve([]),
        typeof tx.spotProcurementPayment?.findMany === "function"
          ? tx.spotProcurementPayment.findMany({
              where: {
                actualPurchaseBatchId: null,
                invalidatedAt: null,
                status: { in: ["approved_pending_payment", "partially_paid"] },
                ...(projectIdFilter ? { projectId: projectIdFilter } : {})
              },
              select: {
                id: true,
                code: true,
                projectId: true,
                procurementId: true,
                status: true,
                companyPaymentAmountCents: true,
                canceledCompanyPaymentAmountCents: true,
                paidAmountCents: true,
                payeePartyId: true,
                merchantNameSnapshot: true,
                payeeNameSnapshot: true,
                paymentNote: true
              }
            })
          : Promise.resolve([]),
        loadAllOutboundLoanRollingData(tx),
        loadInboundRollingDataWithBilateralOffsets(tx)
      ]);

      const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
      const activeOwnCompanyIdSet = new Set(
        activeOwnCompanies
          .filter((company) => (company as { isActive?: boolean }).isActive !== false)
          .map((company) => company.id)
      );
      const partyNameById = new Map<string, string>();
      const partyIdByNormName = new Map<string, string>();
      for (const party of businessParties) {
        const cleanName = normalizeCounterpartyName(party.name);
        partyNameById.set(party.id, cleanName || party.name);
        if (cleanName && !partyIdByNormName.has(cleanName.toLowerCase())) {
          partyIdByNormName.set(cleanName.toLowerCase(), party.id);
        }
      }

      const buckets = new Map<string, MutableCounterpartyBucket>();

      const resolveCanonicalKeyAndName = (input: {
        partyId?: string | null;
        name?: string | null;
        fallbackKey?: string | null;
      }): { key: string; displayName: string } => {
        const cleanName = normalizeCounterpartyName(input.name);
        const directPartyId = input.partyId?.trim() || null;
        if (directPartyId && partyNameById.has(directPartyId)) {
          return {
            key: `party:${directPartyId}`,
            displayName: cleanName || partyNameById.get(directPartyId)!
          };
        }
        if (cleanName) {
          const matchedPartyId = partyIdByNormName.get(cleanName.toLowerCase());
          if (matchedPartyId) {
            return {
              key: `party:${matchedPartyId}`,
              displayName: partyNameById.get(matchedPartyId) ?? cleanName
            };
          }
          return {
            key: `name:${cleanName.toLowerCase()}`,
            displayName: cleanName
          };
        }
        const fallback = (input.fallbackKey ?? "unknown").trim() || "unknown";
        return { key: fallback, displayName: fallback };
      };

      const ensureBucket = (key: string, displayName: string): MutableCounterpartyBucket => {
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            counterpartyKey: key,
            counterpartyName: displayName,
            projectIds: new Set<string>(),
            contractCount: 0,
            contractAmountCents: 0n,
            settledCents: 0n,
            payableCents: 0n,
            paidCashCents: 0n,
            paidLoanOffsetCents: 0n,
            onBookPaidCents: 0n,
            tempAdvanceOpenCents: 0n,
            procurementUnpaidCents: 0n,
            legacyDebtOffsetCents: 0n,
            spotSupplierBalanceCents: 0n,
            outboundLoanReceivableCents: 0n,
            inboundAdvancePayableCents: 0n,
            invoicedCents: 0n,
            contracts: [],
            convertedTempAdvances: [],
            openTempAdvances: [],
            procurementUnpaids: [],
            legacyDebtOffsets: [],
            spotBalances: [],
            outboundLoans: [],
            inboundAdvances: []
          };
          buckets.set(key, bucket);
        }
        return bucket;
      };

      // ---- 1A. Load contract children in batches ----
      const filteredContracts = projectIdFilter
        ? contracts.filter((c) => c.projectId === projectIdFilter)
        : contracts;
      const contractIds = filteredContracts.map((c) => c.id);
      const [
        effectiveVersions,
        signedChanges,
        settlements,
        signedSettlements,
        paymentRequests,
        takeovers,
        convertedTempAdvances,
        takeoverRootDraftDataByContractId
      ] = contractIds.length
        ? await Promise.all([
            tx.contractVersion.findMany({
              where: { contractId: { in: contractIds }, status: "effective" },
              orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
            }),
            typeof tx.contractSignedChange?.findMany === "function"
              ? tx.contractSignedChange.findMany({
                  where: { contractId: { in: contractIds }, status: "approved" },
                  orderBy: { sequenceNo: "asc" }
                })
              : Promise.resolve([]),
            tx.settlement.findMany({
              where: {
                contractId: { in: contractIds },
                status: { in: [...CONTRACT_BALANCE_SETTLED_STATUSES] },
                sourceTakeoverId: null,
                NOT: { sourceType: "historical_takeover" }
              }
            }),
            typeof tx.signedContractSettlement?.findMany === "function"
              ? tx.signedContractSettlement.findMany({
                  where: {
                    contractId: { in: contractIds },
                    state: "confirmed",
                    contractKind: { not: "outside_fact" }
                  },
                  select: {
                    id: true,
                    contractId: true,
                    contractKind: true,
                    number: true,
                    confirmationNo: true,
                    amountYuan: true,
                    retentionWithheldYuan: true,
                    retentionReleasedYuan: true,
                    payableAmountYuan: true
                  }
                })
              : Promise.resolve([]),
            tx.paymentRequest.findMany({
              where: {
                contractId: { in: contractIds },
                status: { notIn: ["voided", "abandoned"] }
              },
              select: { id: true, contractId: true, code: true }
            }),
            typeof tx.contractTakeover?.findMany === "function"
              ? tx.contractTakeover.findMany({
                  where: {
                    contractId: { in: contractIds },
                    takeoverStatus: "confirmed",
                    historicalBalanceConfirmedAt: { not: null }
                  },
                  select: {
                    id: true,
                    contractId: true,
                    takeoverLevel: true,
                    historicalInitialSettlementId: true,
                    historicalSettledCents: true,
                    historicalPaidCents: true,
                    historicalAdvancePaidCents: true,
                    historicalAdvanceDeductedCents: true,
                    historicalRetentionWithheldCents: true,
                    historicalRetentionReleasedCents: true,
                    historicalProxyPaidCents: true
                  }
                })
              : Promise.resolve([]),
            typeof tx.temporaryContractAdvanceContractConversion?.findMany === "function"
              ? tx.temporaryContractAdvanceContractConversion.findMany({
                  where: { contractId: { in: contractIds } },
                  orderBy: [{ convertedAt: "desc" }, { id: "desc" }],
                  include: {
                    advance: {
                      select: {
                        id: true,
                        code: true,
                        projectId: true,
                        payeeNameSnapshot: true
                      }
                    }
                  }
                })
              : Promise.resolve([]),
            loadTakeoverRootDraftDataByContractIds(tx, contractIds)
          ])
        : [[], [], [], [], [], [], [], new Map<string, unknown>()];

      const effectiveVersionByContractId = new Map<string, (typeof effectiveVersions)[number]>();
      for (const version of effectiveVersions) {
        if (!effectiveVersionByContractId.has(version.contractId)) {
          effectiveVersionByContractId.set(version.contractId, version);
        }
      }

      const signedChangesByContractVersion = new Map<string, typeof signedChanges>();
      for (const change of signedChanges) {
        const composite = `${change.contractId}:${change.baseVersionId}`;
        const list = signedChangesByContractVersion.get(composite) ?? [];
        list.push(change);
        signedChangesByContractVersion.set(composite, list);
      }

      const takeoverByContractId = new Map<string, (typeof takeovers)[number]>();
      for (const takeover of takeovers) {
        if (!takeoverByContractId.has(takeover.contractId)) {
          takeoverByContractId.set(takeover.contractId, takeover);
        }
      }

      const convertedTempAdvancesByContractId = new Map<string, typeof convertedTempAdvances>();
      for (const conv of convertedTempAdvances) {
        const list = convertedTempAdvancesByContractId.get(conv.contractId) ?? [];
        list.push(conv);
        convertedTempAdvancesByContractId.set(conv.contractId, list);
      }

      const settlementsByContractId = new Map<string, typeof settlements>();
      const allSettlementIds: string[] = [];
      for (const row of settlements) {
        if (row.sourceType === "historical_takeover" || row.sourceTakeoverId) continue;
        const list = settlementsByContractId.get(row.contractId) ?? [];
        list.push(row);
        settlementsByContractId.set(row.contractId, list);
        allSettlementIds.push(row.id);
      }
      for (const takeover of takeovers) {
        if (takeover.historicalInitialSettlementId) {
          allSettlementIds.push(takeover.historicalInitialSettlementId);
        }
      }

      const signedSettlementsByContractId = new Map<string, typeof signedSettlements>();
      for (const row of signedSettlements) {
        if ((row as { contractKind?: string | null }).contractKind === "outside_fact") continue;
        const list = signedSettlementsByContractId.get(row.contractId) ?? [];
        list.push(row);
        signedSettlementsByContractId.set(row.contractId, list);
      }

      const paymentRequestsByContractId = new Map<string, typeof paymentRequests>();
      const allPaymentRequestIds: string[] = [];
      for (const pr of paymentRequests) {
        if (!pr.contractId) continue;
        const list = paymentRequestsByContractId.get(pr.contractId) ?? [];
        list.push(pr);
        paymentRequestsByContractId.set(pr.contractId, list);
        allPaymentRequestIds.push(pr.id);
      }

      const uniqueSettlementIds = [...new Set(allSettlementIds)];
      const contractProxyRefsByContractId = new Map<string, string[]>();
      const allContractProxySourceRefs: string[] = [];
      for (const c of filteredContracts) {
        const effVersion = effectiveVersionByContractId.get(c.id);
        const cSetts = settlementsByContractId.get(c.id) ?? [];
        const cSignedSetts = signedSettlementsByContractId.get(c.id) ?? [];
        const cTakeover = takeoverByContractId.get(c.id);
        const refs = [
          `contract:${c.id}`,
          ...(effVersion ? [`contract_version:${effVersion.id}`] : []),
          ...cSetts.map((s) => `settlement:${s.id}`),
          ...(cTakeover?.historicalInitialSettlementId
            ? [`settlement:${cTakeover.historicalInitialSettlementId}`]
            : []),
          ...cSignedSetts.map((ss) => `signed_settlement:${ss.id}`)
        ];
        const uniqueRefs = [...new Set(refs)];
        contractProxyRefsByContractId.set(c.id, uniqueRefs);
        allContractProxySourceRefs.push(...uniqueRefs);
      }

      const [executions, proxyPayments, contractProxyExecutions] = await Promise.all([
        allPaymentRequestIds.length
          ? tx.paymentExecution.findMany({
              where: { paymentRequestId: { in: allPaymentRequestIds } },
              orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }]
            })
          : Promise.resolve([]),
        (uniqueSettlementIds.length || contractIds.length) &&
        typeof tx.projectProxyPayment?.findMany === "function"
          ? tx.projectProxyPayment.findMany({
              where: {
                voidedAt: null,
                OR: [
                  ...(uniqueSettlementIds.length
                    ? [{ settlementId: { in: uniqueSettlementIds } }]
                    : []),
                  ...(contractIds.length
                    ? [{ contractId: { in: contractIds }, settlementId: null }]
                    : [])
                ]
              }
            })
          : Promise.resolve([]),
        allContractProxySourceRefs.length
          ? loadContractProxyExecutionsForSourceRefs(tx, allContractProxySourceRefs, {
              includePending: false,
              unlinkedOnly: true
            })
          : Promise.resolve([])
      ]);

      const executionsByRequestId = new Map<string, typeof executions>();
      for (const exec of executions) {
        const list = executionsByRequestId.get(exec.paymentRequestId) ?? [];
        list.push(exec);
        executionsByRequestId.set(exec.paymentRequestId, list);
      }

      const sourceBusinessIdsByContractId = new Map<string, string[]>();
      for (const c of filteredContracts) {
        const cSettlements = settlementsByContractId.get(c.id) ?? [];
        const cTakeover = takeoverByContractId.get(c.id);
        const cSettlementIds = [
          ...new Set(
            [
              ...cSettlements.map((s) => s.id),
              cTakeover?.historicalInitialSettlementId ?? null
            ].filter((id): id is string => Boolean(id))
          )
        ];
        const cPaymentRequests = paymentRequestsByContractId.get(c.id) ?? [];
        const cExecIds = cPaymentRequests.flatMap((pr) =>
          (executionsByRequestId.get(pr.id) ?? []).map((e) => e.id)
        );
        sourceBusinessIdsByContractId.set(c.id, [
          c.id,
          ...cSettlementIds,
          ...cPaymentRequests.map((p) => p.id),
          ...cExecIds
        ]);
      }

      const executionIds = executions.map((e) => e.id);
      const [refunds, confirmedCorrections, confirmedOffsets, invoiceSummariesByContractId] =
        await Promise.all([
          executionIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
            ? tx.paymentExecutionRefund.findMany({
                where: { paymentExecutionId: { in: executionIds } }
              })
            : Promise.resolve([]),
          executionIds.length && typeof tx.paymentExecutionCorrection?.findMany === "function"
            ? tx.paymentExecutionCorrection.findMany({
                where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
                orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }]
              })
            : Promise.resolve([]),
          executionIds.length &&
          typeof tx.paymentExecutionOutboundLoanOffset?.findMany === "function"
            ? tx.paymentExecutionOutboundLoanOffset.findMany({
                where: {
                  paymentExecutionId: { in: executionIds },
                  status: "confirmed",
                  reversedAt: null
                },
                select: {
                  paymentExecutionId: true,
                  cashPaidCents: true,
                  offsetAmountCents: true
                }
              })
            : Promise.resolve([]),
          contractIds.length
            ? summarizeContractInvoiceReceiptsByContractIds(tx, contractIds, {
                sourceBusinessIdsByContractId
              })
            : Promise.resolve(new Map())
        ]);

      const proxyPaymentsBySettlementId = new Map<string, typeof proxyPayments>();
      const directProxyPaymentsByContractId = new Map<string, typeof proxyPayments>();
      for (const proxy of proxyPayments) {
        if (proxy.settlementId) {
          const list = proxyPaymentsBySettlementId.get(proxy.settlementId) ?? [];
          list.push(proxy);
          proxyPaymentsBySettlementId.set(proxy.settlementId, list);
        } else if (proxy.contractId) {
          const list = directProxyPaymentsByContractId.get(proxy.contractId) ?? [];
          list.push(proxy);
          directProxyPaymentsByContractId.set(proxy.contractId, list);
        }
      }

      const refundsByExecId = new Map<string, bigint>();
      for (const refund of refunds) {
        if (!refund.paymentExecutionId) continue;
        refundsByExecId.set(
          refund.paymentExecutionId,
          (refundsByExecId.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents
        );
      }

      const correctionsByExecId = new Map<string, typeof confirmedCorrections>();
      for (const corr of confirmedCorrections) {
        const list = correctionsByExecId.get(corr.paymentExecutionId) ?? [];
        list.push(corr);
        correctionsByExecId.set(corr.paymentExecutionId, list);
      }

      const offsetByExecId = new Map(
        confirmedOffsets.map((row) => [row.paymentExecutionId, row])
      );

      // Group legacy debt offsets by contractId & affiliateContractFactId for contract-level display
      const filteredLegacyDebtOffsets = projectIdFilter
        ? legacyDebtOffsets.filter((row) => row.projectId === projectIdFilter)
        : legacyDebtOffsets;
      const legacyOffsetCentsByContractId = new Map<string, bigint>();
      const legacyOffsetCentsByAffiliateFactId = new Map<string, bigint>();
      for (const row of filteredLegacyDebtOffsets) {
        if (row.contractId) {
          legacyOffsetCentsByContractId.set(
            row.contractId,
            (legacyOffsetCentsByContractId.get(row.contractId) ?? 0n) + row.amountCents
          );
        }
        const affFactId = (row as { affiliateContractFactId?: string | null })
          .affiliateContractFactId;
        if (affFactId) {
          legacyOffsetCentsByAffiliateFactId.set(
            affFactId,
            (legacyOffsetCentsByAffiliateFactId.get(affFactId) ?? 0n) + row.amountCents
          );
        }
      }

      const contractById = new Map(filteredContracts.map((c) => [c.id, c]));

      // ---- 1B. Aggregate contracts into counterparty buckets ----
      for (const contract of filteredContracts) {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (!effectiveVersion) continue;
        if (isBridgedChangeSupplementCarrier(contract, effectiveVersion)) {
          continue;
        }

        const takeoverRootDraftData = takeoverRootDraftDataByContractId.get(contract.id);
        const relationship = downstreamContractRelationship(
          {
            signingSubjectType: effectiveVersion.signingSubjectType,
            companyEntityIdSnapshot: effectiveVersion.companyEntityIdSnapshot,
            companyEntityVersionId: effectiveVersion.companyEntityVersionId,
            affiliateAssignmentId: effectiveVersion.affiliateAssignmentId,
            affiliateBusinessPartyVersionId: effectiveVersion.affiliateBusinessPartyVersionId,
            draftData: effectiveVersion.draftData,
            takeoverRootDraftData
          },
          takeoverRootDraftData
        );
        // 排除全部对上合同（含残缺对上合同、#682 Option A 及变更 v2 历史对上合同）与已并入变更补充协议载体
        if (
          isUpwardContractVersion(effectiveVersion, takeoverRootDraftData) ||
          relationship === "upward" ||
          relationship === "owner"
        ) {
          continue;
        }

        const { key, displayName } = resolveCanonicalKeyAndName({
          name: contract.counterparty,
          fallbackKey: `contract:${contract.id}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(contract.projectId);
        bucket.contractCount += 1;

        const changes =
          signedChangesByContractVersion.get(`${contract.id}:${effectiveVersion.id}`) ?? [];
        let supplementalDeltaCents = 0n;
        for (const change of changes) {
          supplementalDeltaCents += decimalOrStringToCents(change.amountDeltaYuan);
        }
        const contractAmountCents =
          resolveContractVersionBaseAmountCents(effectiveVersion) + supplementalDeltaCents;

        const takeover = takeoverByContractId.get(contract.id) ?? null;
        const contractSettlements = settlementsByContractId.get(contract.id) ?? [];
        const contractSignedSettlements = signedSettlementsByContractId.get(contract.id) ?? [];
        const contractPaymentRequests = paymentRequestsByContractId.get(contract.id) ?? [];
        const contractTempConversions = convertedTempAdvancesByContractId.get(contract.id) ?? [];

        let settledCents = 0n;
        let payableCents = 0n;
        const seenLegacySettlementKeys = new Set<string>();
        if (takeover) {
          const histSettled = takeover.historicalSettledCents > 0n ? takeover.historicalSettledCents : 0n;
          const histRetentionUnreleased = maxZero(
            (takeover.historicalRetentionWithheldCents ?? 0n) -
              (takeover.historicalRetentionReleasedCents ?? 0n)
          );
          settledCents += histSettled;
          payableCents += histSettled - histRetentionUnreleased;
        }
        for (const s of contractSettlements) {
          settledCents += s.amountCents;
          // 负结算（amountCents < 0n）若历史库 payableAmountCents=0n，按 amountCents 冲减应付款，避免扭曲质保金为负
          const rowPayableCents =
            s.amountCents < 0n
              ? s.payableAmountCents !== null &&
                s.payableAmountCents !== undefined &&
                s.payableAmountCents < 0n
                ? s.payableAmountCents
                : s.amountCents
              : (s.payableAmountCents ?? s.amountCents);
          payableCents += rowPayableCents;
          const codeKey = s.code?.trim() ? normalizeSettlementPeriod(s.code.trim()) : null;
          const periodKey = s.periodLabel?.trim()
            ? normalizeSettlementPeriod(s.periodLabel.trim())
            : null;
          if (codeKey) seenLegacySettlementKeys.add(codeKey);
          if (periodKey) seenLegacySettlementKeys.add(periodKey);
        }
        const seenSignedSettlementIds = new Set<string>();
        for (const ss of contractSignedSettlements) {
          if (seenSignedSettlementIds.has(ss.id)) continue;
          seenSignedSettlementIds.add(ss.id);
          const numberKey = ss.number?.trim() ? normalizeSettlementPeriod(ss.number.trim()) : null;
          if (numberKey && seenLegacySettlementKeys.has(numberKey)) continue;
          const signedCents = decimalOrStringToCents(ss.amountYuan);
          const signedPayableCents =
            ss.payableAmountYuan !== null && ss.payableAmountYuan !== undefined
              ? decimalOrStringToCents(ss.payableAmountYuan)
              : decimalOrStringToCents(
                  new Prisma.Decimal(ss.amountYuan ?? 0)
                    .sub(new Prisma.Decimal(ss.retentionWithheldYuan ?? 0))
                    .add(new Prisma.Decimal(ss.retentionReleasedYuan ?? 0))
                );
          settledCents += signedCents;
          payableCents += signedPayableCents;
        }

        let paidCashCents = 0n;
        let paidLoanOffsetCents = 0n;

        if (takeover) {
          const advanceOutsidePaid = historicalAdvancePaymentBasis({
            takeoverLevel: takeover.takeoverLevel,
            historicalAdvancePaidCents: takeover.historicalAdvancePaidCents,
            historicalAdvanceDeductedCents: takeover.historicalAdvanceDeductedCents
          }).advanceOutsidePaidTotalCents;
          paidCashCents +=
            takeover.historicalPaidCents +
            advanceOutsidePaid +
            takeover.historicalProxyPaidCents;
        }

        const contractExecIds: string[] = [];
        for (const pr of contractPaymentRequests) {
          const execs = executionsByRequestId.get(pr.id) ?? [];
          for (const exec of execs) {
            contractExecIds.push(exec.id);
            const execCorrs = correctionsByExecId.get(exec.id) ?? [];
            const effective = execCorrs.length
              ? resolveCorrectionState(
                  { amountCents: exec.amountCents, paidAt: exec.paidAt },
                  execCorrs
                )
              : { amountCents: exec.amountCents, paidAt: exec.paidAt };
            const offset = offsetByExecId.get(exec.id);
            if (offset && offset.offsetAmountCents > 0n) {
              paidLoanOffsetCents += offset.offsetAmountCents;
              paidCashCents += effective.amountCents - offset.offsetAmountCents;
            } else {
              paidCashCents += effective.amountCents;
            }
            const refunded = refundsByExecId.get(exec.id) ?? 0n;
            paidCashCents -= refunded;
          }
        }

        const contractCode =
          contract.code?.trim() || contract.temporaryCode?.trim() || contract.id.slice(0, 8);
        const contractProjectName = projectNameById.get(contract.projectId) ?? "未命名项目";

        // 已补签合同转挂的暂付款计入合同实付现金（自动扣减应付未付）
        for (const conv of contractTempConversions) {
          if (conv.amountCents <= 0n) continue;
          paidCashCents += conv.amountCents;
          bucket.convertedTempAdvances.push({
            id: conv.id,
            temporaryAdvanceId: conv.temporaryAdvanceId,
            code: conv.advance?.code?.trim() || conv.temporaryAdvanceId.slice(0, 8),
            projectId: conv.advance?.projectId ?? contract.projectId,
            projectName:
              projectNameById.get(conv.advance?.projectId ?? contract.projectId) ??
              contractProjectName,
            contractId: contract.id,
            contractCode,
            contractName: contract.name,
            amountYuan: centsToYuan(conv.amountCents),
            convertedAt: chinaDateOnly(conv.convertedAt),
            note: conv.note?.trim() || "补签合同转挂预付款"
          });
        }

        const contractSettlementIds = [
          ...new Set(
            [
              ...contractSettlements.map((s) => s.id),
              takeover?.historicalInitialSettlementId ?? null
            ].filter((id): id is string => Boolean(id))
          )
        ];
        const seenProxyIds = new Set<string>();
        for (const sid of contractSettlementIds) {
          for (const proxy of proxyPaymentsBySettlementId.get(sid) ?? []) {
            if (seenProxyIds.has(proxy.id)) continue;
            seenProxyIds.add(proxy.id);
            paidCashCents += proxy.amountCents;
          }
        }
        // 补算无 settlementId、直挂 contractId 的项目代付
        for (const proxy of directProxyPaymentsByContractId.get(contract.id) ?? []) {
          if (seenProxyIds.has(proxy.id)) continue;
          seenProxyIds.add(proxy.id);
          paidCashCents += proxy.amountCents;
        }
        // 补算存量 ContractProxyExecution（未关联付款申请的已确认受控代付及代付退款）
        const contractProxyRefs = contractProxyRefsByContractId.get(contract.id) ?? [];
        if (contractProxyRefs.length && contractProxyExecutions.length) {
          for (const proxyExec of contractProxyExecutions) {
            const allocated = allocatedProxyAmountForRefs(proxyExec, contractProxyRefs);
            if (allocated <= 0n) continue;
            paidCashCents += proxyExec.entryKind === "refund" ? -allocated : allocated;
          }
        }

        const isOffBookAffiliateContract =
          effectiveVersion.signingSubjectType === "affiliate" || relationship === "outside";
        const contractInvoicedCents = isOffBookAffiliateContract
          ? 0n
          : (invoiceSummariesByContractId.get(contract.id)?.totalInvoicedCents ?? 0n);

        const paidTotalCents = paidCashCents + paidLoanOffsetCents;
        const unpaidPayableCents = payableCents - paidTotalCents;
        const retentionWithheldCents = settledCents - payableCents;
        const contractUninvoicedCents = isOffBookAffiliateContract
          ? 0n
          : maxZero(paidTotalCents - contractInvoicedCents);
        const contractLegacyOffsetCents = legacyOffsetCentsByContractId.get(contract.id) ?? 0n;

        bucket.contractAmountCents += contractAmountCents;
        bucket.settledCents += settledCents;
        bucket.payableCents += payableCents;
        bucket.paidCashCents += paidCashCents;
        bucket.paidLoanOffsetCents += paidLoanOffsetCents;
        if (!isOffBookAffiliateContract) {
          bucket.onBookPaidCents += paidTotalCents;
        }
        bucket.invoicedCents += contractInvoicedCents;

        const companyName =
          effectiveVersion.signingSubjectType === "affiliate"
            ? effectiveVersion.affiliateNameSnapshot?.trim() ||
              effectiveVersion.companyEntityNameSnapshot?.trim() ||
              contract.companyEntityName?.trim() ||
              "施工企业签约主体"
            : effectiveVersion.companyEntityNameSnapshot?.trim() ||
              contract.companyEntityName?.trim() ||
              "我方公司";

        bucket.contracts.push({
          projectId: contract.projectId,
          projectName: contractProjectName,
          contractId: contract.id,
          contractCode,
          contractName: contract.name,
          categoryLabel: contractCategoryLabel(contract.contractTypeKey),
          companyName,
          contractAmountYuan: centsToYuan(contractAmountCents),
          settledYuan: centsToYuan(settledCents),
          payableYuan: centsToYuan(payableCents),
          retentionWithheldYuan: centsToYuan(retentionWithheldCents),
          paidCashYuan: centsToYuan(paidCashCents),
          paidLoanOffsetYuan: centsToYuan(paidLoanOffsetCents),
          paidTotalYuan: centsToYuan(paidTotalCents),
          unpaidPayableYuan: centsToYuan(unpaidPayableCents),
          legacyDebtOffsetYuan: centsToYuan(contractLegacyOffsetCents),
          invoicedYuan: centsToYuan(contractInvoicedCents),
          uninvoicedYuan: centsToYuan(contractUninvoicedCents)
        });
      }

      // ---- 1B-1b. Aggregate Off-Book Construction Enterprise Contracts / Settlements / Payments ----
      const activeAffiliateContracts = affiliateContractFacts.filter((row) => {
        if (projectIdFilter && row.projectId !== projectIdFilter) return false;
        if (row.status !== undefined && row.status !== "confirmed") return false;
        if (row.voidedAt !== undefined && row.voidedAt !== null) return false;
        return true;
      });
      if (activeAffiliateContracts.length) {
        const legacyInternalAffiliateKeys = new Set<string>();
        const downstreamAffiliateSettlementsByKey = new Map<
          string,
          typeof affiliateSettlementFacts
        >();
        for (const row of affiliateSettlementFacts) {
          if (projectIdFilter && row.projectId !== projectIdFilter) continue;
          if (row.status !== undefined && row.status !== "confirmed") continue;
          const compositeKey = `${row.projectId}::${row.contractLedgerId}`;
          if (row.affiliateCompanyContractId) {
            legacyInternalAffiliateKeys.add(compositeKey);
            continue;
          }
          const list = downstreamAffiliateSettlementsByKey.get(compositeKey) ?? [];
          list.push(row);
          downstreamAffiliateSettlementsByKey.set(compositeKey, list);
        }

        const affiliatePaymentsByKey = new Map<string, typeof affiliatePaymentFacts>();
        for (const row of affiliatePaymentFacts) {
          if (projectIdFilter && row.projectId !== projectIdFilter) continue;
          if (row.status !== undefined && row.status !== "confirmed") continue;
          const compositeKey = `${row.projectId}::${row.contractLedgerId}`;
          const list = affiliatePaymentsByKey.get(compositeKey) ?? [];
          list.push(row);
          affiliatePaymentsByKey.set(compositeKey, list);
        }

        const affiliateContractsByKey = new Map<string, typeof activeAffiliateContracts>();
        const affiliateLedgerIds: string[] = [];
        for (const row of activeAffiliateContracts) {
          const compositeKey = `${row.projectId}::${row.ledgerId}`;
          if (legacyInternalAffiliateKeys.has(compositeKey)) continue;
          const list = affiliateContractsByKey.get(compositeKey);
          if (list) {
            list.push(row);
          } else {
            affiliateContractsByKey.set(compositeKey, [row]);
            affiliateLedgerIds.push(row.ledgerId);
          }
        }

        const outsideSignedSettlements =
          affiliateLedgerIds.length && typeof tx.signedContractSettlement?.findMany === "function"
            ? await tx.signedContractSettlement.findMany({
                where: {
                  contractKind: "outside_fact",
                  contractId: { in: [...new Set(affiliateLedgerIds)] },
                  state: "confirmed",
                  ...(projectIdFilter ? { projectId: projectIdFilter } : {})
                },
                select: {
                  id: true,
                  projectId: true,
                  contractId: true,
                  contractKind: true,
                  number: true,
                  confirmationNo: true,
                  amountYuan: true,
                  retentionWithheldYuan: true,
                  retentionReleasedYuan: true,
                  payableAmountYuan: true
                }
              })
            : [];
        const outsideSignedSettlementsByKey = new Map<string, typeof outsideSignedSettlements>();
        for (const row of outsideSignedSettlements) {
          if (
            (row as { contractKind?: string | null }).contractKind !== undefined &&
            (row as { contractKind?: string | null }).contractKind !== "outside_fact"
          ) {
            continue;
          }
          if (projectIdFilter && row.projectId && row.projectId !== projectIdFilter) continue;
          const compositeKey = row.projectId
            ? `${row.projectId}::${row.contractId}`
            : `::${row.contractId}`;
          const list = outsideSignedSettlementsByKey.get(compositeKey) ?? [];
          list.push(row);
          outsideSignedSettlementsByKey.set(compositeKey, list);
        }

        for (const [compositeKey, facts] of affiliateContractsByKey.entries()) {
          const original = facts.find((item) => item.entryKind === "original") ?? facts[0]!;
          const isUnlimited =
            original.amountNature === "uncapped" || original.amountNature === "unlimited";
          const netContractAmountCents = isUnlimited
            ? 0n
            : maxZero(
                facts.reduce(
                  (sum, item) =>
                    sum + signedAffiliateFactAmountCents(item.amountCents, item.effectDirection),
                  0n
                )
              );

          const settlementRows = downstreamAffiliateSettlementsByKey.get(compositeKey) ?? [];
          const signedRows = [
            ...(outsideSignedSettlementsByKey.get(compositeKey) ?? []),
            ...(outsideSignedSettlementsByKey.get(`::${original.ledgerId}`) ?? [])
          ];
          const paymentRows = affiliatePaymentsByKey.get(compositeKey) ?? [];

          let settledCents = 0n;
          let payableCents = 0n;
          const legacyNetByPeriod = new Map<string, bigint>();
          for (const s of settlementRows) {
            const delta = signedAffiliateFactAmountCents(s.amountCents, s.effectDirection);
            settledCents += delta;
            payableCents += delta;
            const label = s.periodLabel?.trim();
            if (label) {
              const norm = normalizeSettlementPeriod(label);
              legacyNetByPeriod.set(norm, (legacyNetByPeriod.get(norm) ?? 0n) + delta);
            }
          }
          const seenSettlementNumbers = new Set<string>();
          for (const [norm, net] of legacyNetByPeriod.entries()) {
            if (net !== 0n) seenSettlementNumbers.add(norm);
          }
          const seenSignedIds = new Set<string>();
          for (const ss of signedRows) {
            if (seenSignedIds.has(ss.id)) continue;
            seenSignedIds.add(ss.id);
            const code = ss.number?.trim();
            const normCode = code ? normalizeSettlementPeriod(code) : null;
            if (normCode && seenSettlementNumbers.has(normCode)) continue;
            if (normCode) seenSettlementNumbers.add(normCode);
            const signedCents = decimalOrStringToCents(ss.amountYuan);
            const signedPayableCents =
              ss.payableAmountYuan !== null && ss.payableAmountYuan !== undefined
                ? decimalOrStringToCents(ss.payableAmountYuan)
                : decimalOrStringToCents(
                    new Prisma.Decimal(ss.amountYuan ?? 0)
                      .sub(new Prisma.Decimal(ss.retentionWithheldYuan ?? 0))
                      .add(new Prisma.Decimal(ss.retentionReleasedYuan ?? 0))
                  );
            settledCents += signedCents;
            payableCents += signedPayableCents;
          }

          let paidCashCents = 0n;
          for (const p of paymentRows) {
            paidCashCents += signedAffiliateFactAmountCents(p.amountCents, p.effectDirection);
          }

          // 若该表外合同已被完整冲销且无任何净结算/净付款，则不作为有效合同展示
          const hasContractReversal = facts.some((item) => item.entryKind === "reversal");
          if (
            hasContractReversal &&
            netContractAmountCents === 0n &&
            settledCents === 0n &&
            payableCents === 0n &&
            paidCashCents === 0n
          ) {
            continue;
          }

          let contractLegacyOffsetCents = 0n;
          for (const f of facts) {
            contractLegacyOffsetCents += legacyOffsetCentsByAffiliateFactId.get(f.id) ?? 0n;
          }

          const { key, displayName } = resolveCanonicalKeyAndName({
            name: original.counterpartyName,
            fallbackKey: `affiliate_contract:${original.id}`
          });
          const bucket = ensureBucket(key, displayName);
          bucket.projectIds.add(original.projectId);
          bucket.contractCount += 1;
          bucket.contractAmountCents += netContractAmountCents;
          bucket.settledCents += settledCents;
          bucket.payableCents += payableCents;
          bucket.paidCashCents += paidCashCents;

          const unpaidPayableCents = payableCents - paidCashCents;
          const retentionWithheldCents = settledCents - payableCents;
          const contractProjectName = projectNameById.get(original.projectId) ?? "未命名项目";
          const contractCode =
            original.externalContractReference?.trim() || original.ledgerId.slice(0, 8);
          const contractName =
            original.description?.trim() || original.externalContractReference?.trim() || "表外施工企业合同";

          bucket.contracts.push({
            projectId: original.projectId,
            projectName: contractProjectName,
            contractId: original.id,
            contractCode,
            contractName,
            categoryLabel: contractCategoryLabel(original.contractType),
            companyName: original.affiliateNameSnapshot?.trim() || "施工企业（表外）",
            contractAmountYuan: centsToYuan(netContractAmountCents),
            settledYuan: centsToYuan(settledCents),
            payableYuan: centsToYuan(payableCents),
            retentionWithheldYuan: centsToYuan(retentionWithheldCents),
            paidCashYuan: centsToYuan(paidCashCents),
            paidLoanOffsetYuan: "0.00",
            paidTotalYuan: centsToYuan(paidCashCents),
            unpaidPayableYuan: centsToYuan(unpaidPayableCents),
            legacyDebtOffsetYuan: centsToYuan(contractLegacyOffsetCents),
            invoicedYuan: "0.00",
            uninvoicedYuan: "0.00"
          });
        }
      }

      // ---- 1B-2. Aggregate Open Temporary Contract Advances (未转挂待补合同暂付款) ----
      const filteredTempAdvances = projectIdFilter
        ? tempAdvances.filter((row) => row.projectId === projectIdFilter)
        : tempAdvances;
      for (const adv of filteredTempAdvances) {
        if (["draft", "rejected", "cancelled", "voided"].includes(adv.status)) continue;
        const settledOrClosed =
          (adv.convertedAmountCents ?? 0n) +
          (adv.refundedAmountCents ?? 0n) +
          (adv.expenseConvertedAmountCents ?? 0n);
        const openBalanceCents = maxZero((adv.paidAmountCents ?? 0n) - settledOrClosed);
        if (openBalanceCents <= 0n) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: adv.payeeBusinessPartyId,
          name: adv.payeeNameSnapshot,
          fallbackKey: `temp_advance:${adv.id}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(adv.projectId);
        bucket.tempAdvanceOpenCents += openBalanceCents;
        bucket.openTempAdvances.push({
          id: adv.id,
          code: adv.code,
          projectId: adv.projectId,
          projectName: projectNameById.get(adv.projectId) ?? "未命名项目",
          expectedContractSummary: adv.expectedContractSummary,
          paidAmountYuan: centsToYuan(adv.paidAmountCents),
          openBalanceYuan: centsToYuan(openBalanceCents),
          expectedSignDate:
            adv.expectedSignDate instanceof Date
              ? adv.expectedSignDate.toISOString().slice(0, 10)
              : String(adv.expectedSignDate ?? ""),
          status: adv.status
        });
      }

      // ---- 1B-3. Aggregate Confirmed Direct Procurement Unpaid Payables (零星/综合采购应付未付) ----
      const activeConfirmedBatches = costConfirmedBatches.filter((batch) => {
        if (batch.status !== undefined && batch.status !== "cost_confirmed") return false;
        if (projectIdFilter && batch.projectId !== projectIdFilter) return false;
        return batch.effectiveTotalAmountCents > 0n;
      });
      const batchIds = activeConfirmedBatches.map((b) => b.id);
      const filteredStandaloneSpotPayments = standaloneSpotPayments.filter((p) => {
        if (projectIdFilter && p.projectId !== projectIdFilter) return false;
        return p.status === "approved_pending_payment" || p.status === "partially_paid";
      });

      const spotProcIdsToCheck = [
        ...new Set([
          ...activeConfirmedBatches
            .filter((b) => b.kind === "spot_material")
            .map((b) => b.procurementId),
          ...filteredStandaloneSpotPayments.map((p) => p.procurementId)
        ])
      ];
      const gpIdsToCheck = [
        ...new Set(
          activeConfirmedBatches.filter((b) => b.kind === "general").map((b) => b.procurementId)
        )
      ];

      const [
        batchSpotPayments,
        batchExpenseClaims,
        spotProcsMeta,
        generalProcsMeta
      ] = await Promise.all([
        batchIds.length && typeof tx.spotProcurementPayment?.findMany === "function"
          ? tx.spotProcurementPayment.findMany({
              where: { actualPurchaseBatchId: { in: batchIds }, invalidatedAt: null },
              select: {
                id: true,
                actualPurchaseBatchId: true,
                paidAmountCents: true,
                executedSupplierBalanceAmountCents: true,
                payeePartyId: true
              }
            })
          : Promise.resolve([]),
        batchIds.length && typeof tx.expenseClaim?.findMany === "function"
          ? tx.expenseClaim.findMany({
              where: {
                actualPurchaseBatchId: { in: batchIds },
                status: { in: [...CONFIRMED_EXPENSE_CLAIM_STATUSES] },
                voidedAt: null
              },
              select: {
                id: true,
                actualPurchaseBatchId: true,
                claimType: true,
                status: true,
                requestedAmountCents: true,
                requestedAmountYuan: true,
                loanOffsetAmountCents: true,
                fundedAmountCents: true,
                voidedRemainingAmountCents: true
              }
            })
          : Promise.resolve([]),
        spotProcIdsToCheck.length && typeof tx.spotProcurement?.findMany === "function"
          ? tx.spotProcurement.findMany({
              where: { id: { in: spotProcIdsToCheck } },
              select: {
                id: true,
                code: true,
                status: true,
                supplierPartyId: true,
                supplierNameSnapshot: true,
                voidedAt: true,
                abandonedAt: true
              }
            })
          : Promise.resolve([]),
        gpIdsToCheck.length && typeof tx.generalProcurement?.findMany === "function"
          ? tx.generalProcurement.findMany({
              where: { id: { in: gpIdsToCheck } },
              select: { id: true, code: true, status: true }
            })
          : Promise.resolve([])
      ]);

      const allSpotPaymentIdsForRefunds = [
        ...new Set([
          ...batchSpotPayments.map((p) => p.id),
          ...filteredStandaloneSpotPayments.map((p) => p.id)
        ])
      ];
      const batchClaimIds = batchExpenseClaims.map((c) => c.id);

      const [spotPaymentExecs, spotDiscrepancyRefunds, batchClaimExecs] = await Promise.all([
        allSpotPaymentIdsForRefunds.length &&
        typeof tx.spotProcurementPaymentExecution?.findMany === "function"
          ? tx.spotProcurementPaymentExecution.findMany({
              where: { paymentId: { in: allSpotPaymentIdsForRefunds }, voidedAt: null },
              select: { id: true, paymentId: true }
            })
          : Promise.resolve([]),
        allSpotPaymentIdsForRefunds.length &&
        typeof tx.spotProcurementRefund?.findMany === "function"
          ? tx.spotProcurementRefund.findMany({
              where: { paymentId: { in: allSpotPaymentIdsForRefunds } },
              select: { paymentId: true, amountCents: true }
            })
          : Promise.resolve([]),
        batchClaimIds.length && typeof tx.expenseClaimPaymentExecution?.findMany === "function"
          ? tx.expenseClaimPaymentExecution.findMany({
              where: { expenseClaimId: { in: batchClaimIds }, status: "confirmed" },
              select: { id: true, expenseClaimId: true }
            })
          : Promise.resolve([])
      ]);

      const spotExecIds = spotPaymentExecs.map((e) => e.id);
      const batchClaimExecIds = batchClaimExecs.map((e) => e.id);
      const [spotExecRefunds, batchClaimRefunds] = await Promise.all([
        spotExecIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
          ? tx.paymentExecutionRefund.findMany({
              where: { spotProcurementPaymentExecutionId: { in: spotExecIds } },
              select: { spotProcurementPaymentExecutionId: true, amountCents: true }
            })
          : Promise.resolve([]),
        batchClaimExecIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
          ? tx.paymentExecutionRefund.findMany({
              where: { expenseClaimPaymentExecutionId: { in: batchClaimExecIds } },
              select: { expenseClaimPaymentExecutionId: true, amountCents: true }
            })
          : Promise.resolve([])
      ]);

      const spotPaymentIdByExecId = new Map(spotPaymentExecs.map((e) => [e.id, e.paymentId]));
      const spotExecRefundByPaymentId = new Map<string, bigint>();
      for (const ref of spotExecRefunds) {
        const pid = ref.spotProcurementPaymentExecutionId
          ? spotPaymentIdByExecId.get(ref.spotProcurementPaymentExecutionId)
          : undefined;
        if (!pid) continue;
        spotExecRefundByPaymentId.set(
          pid,
          (spotExecRefundByPaymentId.get(pid) ?? 0n) + ref.amountCents
        );
      }

      const spotDiscrepancyRefundByPaymentId = new Map<string, bigint>();
      for (const ref of spotDiscrepancyRefunds) {
        if (!ref.paymentId) continue;
        spotDiscrepancyRefundByPaymentId.set(
          ref.paymentId,
          (spotDiscrepancyRefundByPaymentId.get(ref.paymentId) ?? 0n) + ref.amountCents
        );
      }

      const batchClaimIdByExecId = new Map(batchClaimExecs.map((e) => [e.id, e.expenseClaimId]));
      const batchClaimRefundByClaimId = new Map<string, bigint>();
      for (const ref of batchClaimRefunds) {
        const cid = ref.expenseClaimPaymentExecutionId
          ? batchClaimIdByExecId.get(ref.expenseClaimPaymentExecutionId)
          : undefined;
        if (!cid) continue;
        batchClaimRefundByClaimId.set(
          cid,
          (batchClaimRefundByClaimId.get(cid) ?? 0n) + ref.amountCents
        );
      }

      const spotProcById = new Map(spotProcsMeta.map((p) => [p.id, p]));
      const gpMetaById = new Map(generalProcsMeta.map((g) => [g.id, g]));
      const batchSpotPaymentsByBatchId = new Map<string, typeof batchSpotPayments>();
      for (const p of batchSpotPayments) {
        if (!p.actualPurchaseBatchId) continue;
        const list = batchSpotPaymentsByBatchId.get(p.actualPurchaseBatchId) ?? [];
        list.push(p);
        batchSpotPaymentsByBatchId.set(p.actualPurchaseBatchId, list);
      }
      const batchClaimsByBatchId = new Map<string, typeof batchExpenseClaims>();
      for (const c of batchExpenseClaims) {
        if (!c.actualPurchaseBatchId) continue;
        const list = batchClaimsByBatchId.get(c.actualPurchaseBatchId) ?? [];
        list.push(c);
        batchClaimsByBatchId.set(c.actualPurchaseBatchId, list);
      }

      for (const batch of activeConfirmedBatches) {
        if (batch.kind === "spot_material") {
          const sp = spotProcById.get(batch.procurementId);
          if (sp && (sp.voidedAt !== null || sp.abandonedAt !== null)) continue;
        }
        const linkedSpotPayments = batchSpotPaymentsByBatchId.get(batch.id) ?? [];
        const linkedClaims = batchClaimsByBatchId.get(batch.id) ?? [];

        let settledAgainstBatchCents = 0n;
        let firstPartyId: string | null = null;
        for (const spPay of linkedSpotPayments) {
          if (!firstPartyId && spPay.payeePartyId) firstPartyId = spPay.payeePartyId;
          const grossPaid =
            (spPay.paidAmountCents ?? 0n) + (spPay.executedSupplierBalanceAmountCents ?? 0n);
          const execRefund = spotExecRefundByPaymentId.get(spPay.id) ?? 0n;
          const discrepancyRefund = spotDiscrepancyRefundByPaymentId.get(spPay.id) ?? 0n;
          // 银行退款减少净已付，验收差异退款冲减采购应付，合并净抵扣：
          settledAgainstBatchCents += maxZero(grossPaid - execRefund) + discrepancyRefund;
        }
        for (const claim of linkedClaims) {
          const claimRefund = batchClaimRefundByClaimId.get(claim.id) ?? 0n;
          const claimVoidedCents =
            (claim as { voidedRemainingAmountCents?: bigint | null }).voidedRemainingAmountCents ?? 0n;
          const grossClaim =
            claim.requestedAmountYuan !== null && claim.requestedAmountYuan !== undefined
              ? decimalOrStringToCents(claim.requestedAmountYuan)
              : claim.requestedAmountCents;
          if (claimVoidedCents > 0n) {
            // Short-closed claim: derive net settled directly from loanOffset + net cash paid
            // (fundedAmountCents - claimRefund) so both pre- and post-short-close refunds stay exact.
            const loanOffsetCents =
              (claim as { loanOffsetAmountCents?: bigint | null }).loanOffsetAmountCents ?? 0n;
            const fundedCents = (claim as { fundedAmountCents?: bigint | null }).fundedAmountCents;
            settledAgainstBatchCents +=
              typeof fundedCents === "bigint"
                ? loanOffsetCents + maxZero(fundedCents - claimRefund)
                : maxZero(grossClaim - claimVoidedCents);
          } else if (claim.claimType === "reimbursement") {
            settledAgainstBatchCents += maxZero(grossClaim - claimRefund);
          } else {
            const paidClaim =
              claim.status === "paid" || claim.status === "offset_completed"
                ? grossClaim
                : (claim.fundedAmountCents ?? 0n);
            settledAgainstBatchCents += maxZero(paidClaim - claimRefund);
          }
        }

        const unpaidCents = maxZero(batch.effectiveTotalAmountCents - settledAgainstBatchCents);
        if (unpaidCents <= 0n) continue;

        const spMeta = batch.kind === "spot_material" ? spotProcById.get(batch.procurementId) : undefined;
        const gpMeta = batch.kind === "general" ? gpMetaById.get(batch.procurementId) : undefined;
        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: firstPartyId ?? spMeta?.supplierPartyId,
          name: batch.supplierName,
          fallbackKey: `proc_batch:${batch.id}`
        });
        const bucket = ensureBucket(key, displayName);
        if (batch.projectId) bucket.projectIds.add(batch.projectId);
        bucket.procurementUnpaidCents += unpaidCents;
        bucket.procurementUnpaids.push({
          id: batch.id,
          kind: batch.kind === "general" ? "general" : "spot_material",
          code:
            spMeta?.code ??
            gpMeta?.code ??
            `${batch.kind === "general" ? "ZHCG" : "LXCG"}-${batch.procurementId.slice(0, 8)}`,
          procurementId: batch.procurementId,
          projectId: batch.projectId,
          projectName: batch.projectId
            ? projectNameById.get(batch.projectId) ?? "未命名项目"
            : "公司统筹",
          confirmedAmountYuan: centsToYuan(batch.effectiveTotalAmountCents),
          paidAmountYuan: centsToYuan(settledAgainstBatchCents),
          unpaidAmountYuan: centsToYuan(unpaidCents),
          note:
            batch.note?.trim() ||
            (batch.kind === "general" ? "综合采购实采批次未付" : "零星采购实采批次未付")
        });
      }

      for (const spPay of filteredStandaloneSpotPayments) {
        const spMeta = spotProcById.get(spPay.procurementId);
        if (
          spMeta &&
          (spMeta.voidedAt !== null ||
            spMeta.abandonedAt !== null ||
            spMeta.status === "abnormally_terminated")
        ) {
          continue;
        }
        const effectiveCompanyPayable = maxZero(
          (spPay.companyPaymentAmountCents ?? 0n) - (spPay.canceledCompanyPaymentAmountCents ?? 0n)
        );
        const execRefund = spotExecRefundByPaymentId.get(spPay.id) ?? 0n;
        const discrepancyRefund = spotDiscrepancyRefundByPaymentId.get(spPay.id) ?? 0n;
        const netPaid = maxZero((spPay.paidAmountCents ?? 0n) - execRefund) + discrepancyRefund;
        const unpaidCents = maxZero(effectiveCompanyPayable - netPaid);
        if (unpaidCents <= 0n) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: spPay.payeePartyId ?? spMeta?.supplierPartyId,
          name:
            spPay.merchantNameSnapshot ??
            spPay.payeeNameSnapshot ??
            spMeta?.supplierNameSnapshot,
          fallbackKey: `spot_pay:${spPay.id}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(spPay.projectId);
        bucket.procurementUnpaidCents += unpaidCents;
        bucket.procurementUnpaids.push({
          id: spPay.id,
          kind: "spot_material",
          code: spPay.code,
          procurementId: spPay.procurementId,
          projectId: spPay.projectId,
          projectName: projectNameById.get(spPay.projectId) ?? "未命名项目",
          confirmedAmountYuan: centsToYuan(effectiveCompanyPayable),
          paidAmountYuan: centsToYuan(netPaid),
          unpaidAmountYuan: centsToYuan(unpaidCents),
          note: spPay.paymentNote?.trim() || "零星采购直付审批未付"
        });
      }

      // ---- 1C. Aggregate Legacy Debt Offsets ----
      for (const offset of filteredLegacyDebtOffsets) {
        const linkedContract = offset.contractId ? contractById.get(offset.contractId) : undefined;
        const { key, displayName } = resolveCanonicalKeyAndName({
          name: linkedContract?.counterparty ?? offset.supplierName,
          fallbackKey: `legacy:${offset.id}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(offset.projectId);
        bucket.legacyDebtOffsetCents += offset.amountCents;
        bucket.legacyDebtOffsets.push({
          id: offset.id,
          code: offset.code,
          projectName: projectNameById.get(offset.projectId) ?? "未命名项目",
          legacyProjectName: offset.legacyProjectName,
          amountYuan: centsToYuan(offset.amountCents),
          occurredOn: offset.occurredOn
        });
      }

      // ---- 1D. Aggregate Supplier Prepayment Balances (供应商多付预存余额，严格扣除占用额) ----
      const filteredSpotAccounts = projectIdFilter
        ? spotAccounts.filter((a) => a.projectId === projectIdFilter)
        : spotAccounts;
      const spotAccountIds = filteredSpotAccounts.map((a) => a.id);
      const spotEntries =
        spotAccountIds.length && typeof tx.supplierBalanceEntry?.findMany === "function"
          ? await tx.supplierBalanceEntry.findMany({
              where: { accountId: { in: spotAccountIds } },
              orderBy: [{ createdAt: "desc" }, { sequenceNo: "desc" }]
            })
          : [];
      const spotEntriesByAccountId = new Map<string, typeof spotEntries>();
      for (const entry of spotEntries) {
        const list = spotEntriesByAccountId.get(entry.accountId) ?? [];
        list.push(entry);
        spotEntriesByAccountId.set(entry.accountId, list);
      }

      for (const account of filteredSpotAccounts) {
        const netPredepositCents = maxZero(
          account.availableAmountCents - (account.reservedAmountCents ?? 0n)
        );
        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: account.supplierPartyId,
          name: account.supplierNameSnapshot,
          fallbackKey: `spot:${account.supplierKey}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(account.projectId);
        bucket.spotSupplierBalanceCents += netPredepositCents;

        const projName = projectNameById.get(account.projectId) ?? "未命名项目";
        const entries = spotEntriesByAccountId.get(account.id) ?? [];
        if (entries.length) {
          for (const entry of entries) {
            bucket.spotBalances.push({
              id: entry.id,
              projectName: projName,
              amountYuan: centsToYuan(entry.availableDeltaCents),
              note: entry.reason?.trim() || spotBalanceEntryTypeLabel(entry.entryType),
              occurredOn: chinaDateOnly(entry.createdAt)
            });
          }
        } else if (netPredepositCents > 0n) {
          bucket.spotBalances.push({
            id: account.id,
            projectName: projName,
            amountYuan: centsToYuan(netPredepositCents),
            note: "供应商多付预存余额",
            occurredOn: chinaDateOnly(account.updatedAt)
          });
        }
      }

      // ---- 1E. Aggregate Outbound Loans (Authoritative Rolling Ledger) ----
      for (const [loanCpKey, ledger] of outboundLoanData.ledgersByCounterpartyKey.entries()) {
        const meta = outboundLoanData.metaByCounterpartyKey.get(loanCpKey);
        const scopedOrigins = projectIdFilter
          ? ledger.origins.filter((o) => o.projectId === projectIdFilter)
          : ledger.origins;
        const remainingTotalCents = projectIdFilter
          ? scopedOrigins.reduce(
              (sum, o) => sum + decimalOrStringToCents(o.remainingPrincipalYuan),
              0n
            )
          : decimalOrStringToCents(ledger.summary.netRemainingPrincipalYuan);
        if (remainingTotalCents === 0n && scopedOrigins.length === 0) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: meta?.borrowerBusinessPartyId,
          name: meta?.borrowerName,
          fallbackKey: loanCpKey
        });
        const bucket = ensureBucket(key, displayName);
        bucket.outboundLoanReceivableCents += remainingTotalCents;

        for (const origin of scopedOrigins) {
          if (origin.projectId) bucket.projectIds.add(origin.projectId);
          const remCents = decimalOrStringToCents(origin.remainingPrincipalYuan);
          if (remCents === 0n) continue;
          bucket.outboundLoans.push({
            id: origin.loanId ?? origin.originId,
            code: origin.code ?? origin.originId.slice(0, 8),
            projectName:
              origin.projectName ??
              (origin.projectId ? projectNameById.get(origin.projectId) ?? "未命名项目" : "公司级出借"),
            remainingPrincipalYuan: centsToYuan(remCents),
            entryMode: origin.originKind === "backfill_loan" ? "backfill" : "approval"
          });
        }
      }

      // ---- 1F. Aggregate Inbound Advances (Authoritative Rolling Ledger + Bilateral Offsets) ----
      for (const [contribKey, ledger] of inboundAdvanceData.ledgersByContributorKey.entries()) {
        const meta = inboundAdvanceData.contributorMetaByKey.get(contribKey);
        const contributorKind =
          meta?.contributorKind ?? (contribKey.startsWith("company:") ? "company" : undefined);
        const contributorId =
          meta?.contributorId ??
          (contribKey.startsWith("company:") ? contribKey.slice("company:".length) : null);
        // 对齐 loan-ledger.service.ts：仅排除启用中我方公司垫资与 payment_advance；停用我方公司按外部垫资归类
        const isInternalCompanyAdvance =
          ledger.origins.some((o) => o.sourceKind === "payment_advance") ||
          (contributorKind === "company" &&
            contributorId !== null &&
            activeOwnCompanyIdSet.has(contributorId));
        if (isInternalCompanyAdvance) continue;

        const scopedOrigins = projectIdFilter
          ? ledger.origins.filter((o) => o.projectId === projectIdFilter)
          : ledger.origins;
        const remainingTotalCents = projectIdFilter
          ? scopedOrigins.reduce(
              (sum, o) => sum + decimalOrStringToCents(o.remainingPrincipalYuan),
              0n
            )
          : decimalOrStringToCents(ledger.summary.netRemainingPrincipalYuan);
        if (remainingTotalCents === 0n && scopedOrigins.length === 0) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId:
            meta?.contributorKind === "construction_enterprise" ? meta.contributorId : null,
          name: meta?.contributorName,
          fallbackKey: contribKey
        });
        const bucket = ensureBucket(key, displayName);
        bucket.inboundAdvancePayableCents += remainingTotalCents;

        for (const origin of scopedOrigins) {
          if (origin.projectId) bucket.projectIds.add(origin.projectId);
          const remCents = decimalOrStringToCents(origin.remainingPrincipalYuan);
          if (remCents === 0n) continue;
          bucket.inboundAdvances.push({
            id: origin.sourceId,
            code: origin.code ?? origin.sourceId.slice(0, 8),
            projectName:
              origin.projectName ??
              (origin.projectId ? projectNameById.get(origin.projectId) ?? "未命名项目" : "公司统筹垫资"),
            remainingPrincipalYuan: centsToYuan(remCents)
          });
        }
      }

      return buckets;
    });
  }

  // ==========================================================================
  // 2. 《多项目一屏经营盈亏与现金流对比总表》
  // ==========================================================================

  async getProjectsOverviewReport(
    actorUserId: string,
    query: QueryProjectsOverviewReportDto = new QueryProjectsOverviewReportDto(),
    now = new Date()
  ): Promise<ProjectsOverviewReportResponse> {
    const keyword = (query.keyword ?? "").trim().toLowerCase();
    const projectIdFilter = (query.projectId ?? "").trim() || null;
    const rawMode = (query.mode ?? "all").trim();
    const normalizedModeFilter =
      rawMode === "" || rawMode === "all"
        ? "all"
        : rawMode === "self_operated"
          ? "self_operated_general_contractor"
          : rawMode;

    if (
      normalizedModeFilter !== "all" &&
      normalizedModeFilter !== "external_construction_enterprise" &&
      normalizedModeFilter !== "self_operated_general_contractor"
    ) {
      throw new BadRequestException(
        "承接模式仅支持全部、外部施工企业或自营总包"
      );
    }

    const baseData = await runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.authorizeRead(tx, actorUserId);

      const allProjects = await tx.project.findMany({
        ...(projectIdFilter ? { where: { id: projectIdFilter } } : {}),
        select: {
          id: true,
          code: true,
          name: true,
          contractingMode: true,
          isActive: true
        },
        orderBy: [{ code: "asc" }, { name: "asc" }]
      });

      const projectScoped = projectIdFilter
        ? allProjects.filter((project) => project.id === projectIdFilter)
        : allProjects;

      if (projectIdFilter && this.projectVisibility) {
        const activeMatched = projectScoped.find(
          (project) => (project as { isActive?: boolean }).isActive !== false
        );
        if (activeMatched) {
          const visibleIds = await this.projectVisibility.visibleRequestedProjectIdsInTransaction(
            tx,
            actorUserId,
            [projectIdFilter]
          );
          if (!visibleIds.includes(projectIdFilter)) {
            throw new ForbiddenException("当前账号无权查看该项目经营对比总表");
          }
        }
      }

      const modeAndKeywordProjects = projectScoped.filter((project) => {
        const { executionMode } = normalizeExecutionMode(project.contractingMode);
        if (normalizedModeFilter !== "all" && executionMode !== normalizedModeFilter) {
          return false;
        }
        if (
          keyword &&
          !project.name.toLowerCase().includes(keyword) &&
          !(project.code ?? "").toLowerCase().includes(keyword)
        ) {
          return false;
        }
        return true;
      });

      const projectIds = modeAndKeywordProjects.map((p) => p.id);
      const [ownerContracts, ownerSupplements, legacyOffsets, ownerPaymentFacts] = projectIds.length
        ? await Promise.all([
            typeof tx.projectOwnerContract?.findMany === "function"
              ? tx.projectOwnerContract.findMany({
                  where: {
                    projectId: { in: projectIds },
                    status: { in: ["effective", "confirmed"] },
                    voidedAt: null
                  },
                  select: {
                    id: true,
                    projectId: true,
                    amountNature: true,
                    amountCents: true,
                    estimatedAmountCents: true
                  }
                })
              : Promise.resolve([]),
            typeof tx.projectOwnerContractSupplement?.findMany === "function"
              ? tx.projectOwnerContractSupplement.findMany({
                  where: {
                    projectId: { in: projectIds },
                    status: { in: ["effective", "confirmed"] },
                    voidedAt: null
                  },
                  select: {
                    ownerContractId: true,
                    changeDirection: true,
                    amountDeltaCents: true
                  }
                })
              : Promise.resolve([]),
            typeof tx.contractLegacyDebtOffset?.findMany === "function"
              ? tx.contractLegacyDebtOffset.findMany({
                  where: {
                    projectId: { in: projectIds },
                    status: "confirmed",
                    reversedAt: null
                  },
                  select: { projectId: true, amountCents: true }
                })
              : Promise.resolve([]),
            typeof tx.operatingFact?.findMany === "function"
              ? tx.operatingFact.findMany({
                  where: {
                    projectId: { in: projectIds },
                    status: "confirmed",
                    evidenceLevel: { in: ["A", "B"] },
                    factKind: "owner_payment",
                    actualPayerSubjectKind: "owner"
                  },
                  select: {
                    id: true,
                    projectId: true,
                    factKind: true,
                    actualPayerSubjectKind: true,
                    sourceType: true,
                    sourceSnapshot: true,
                    impacts: {
                      where: {
                        impactKind: {
                          in: [
                            "company_project_funds_increase",
                            "construction_enterprise_funds_increase",
                            "receivable_decrease"
                          ]
                        },
                        direction: { in: ["increase", "decrease"] }
                      },
                      select: {
                        impactKind: true,
                        direction: true,
                        numericProtocolVersion: true,
                        amountCents: true,
                        amountYuan: true
                      }
                    }
                  }
                })
              : Promise.resolve([])
          ])
        : [[], [], [], []];

      return {
        modeAndKeywordProjects,
        ownerContracts,
        ownerSupplements,
        legacyOffsets,
        ownerPaymentFacts
      };
    });

    // Reuse InternalBankLedgerService authoritative positions (incl. inactive projects with positions)
    const internalBankSummary = await this.internalBankLedger.getSummary(actorUserId, {});
    const internalBankByProjectId = new Map(
      internalBankSummary.projects.map((p) => [p.projectId, p])
    );

    const hasInternalBankPosition = (projectId: string): boolean => {
      const ib = internalBankByProjectId.get(projectId);
      if (!ib) return false;
      return (
        decimalOrStringToCents(ib.openingAttributedYuan ?? "0.00") !== 0n ||
        decimalOrStringToCents(ib.inflowYuan ?? "0.00") !== 0n ||
        decimalOrStringToCents(ib.outflowYuan ?? "0.00") !== 0n ||
        decimalOrStringToCents(ib.netPositionYuan ?? "0.00") !== 0n ||
        decimalOrStringToCents(ib.comprehensivePositionYuan ?? "0.00") !== 0n
      );
    };

    const filteredProjects = baseData.modeAndKeywordProjects.filter((project) => {
      const active = (project as { isActive?: boolean }).isActive !== false;
      return active || hasInternalBankPosition(project.id) || projectIdFilter === project.id;
    });

    const projectModeById = new Map(
      filteredProjects.map((p) => [p.id, p.contractingMode])
    );

    // 真实业主回款（对齐 Wave 3A project-owner-balance.ts：仅 factKind === "owner_payment"，
    // 自营项目同时纳入核对日前已含期初余额的 owner_payment_to_company(included_in_opening)，严禁混入退款与营业外收入）
    const ownerReceivedCentsByProjectId = new Map<string, bigint>();
    for (const fact of baseData.ownerPaymentFacts) {
      if (fact.factKind !== "owner_payment" || fact.actualPayerSubjectKind !== "owner") {
        continue;
      }
      const mode = projectModeById.get(fact.projectId);
      const isSelfOperated =
        mode === "self_operated" || mode === "self_operated_general_contractor";
      const expectedImpactKind = isSelfOperated
        ? "company_project_funds_increase"
        : "construction_enterprise_funds_increase";
      const impacts = fact.impacts ?? [];
      const hasPrimaryFundsImpact = impacts.some(
        (imp) => imp.impactKind === expectedImpactKind
      );
      const snapshot =
        fact.sourceSnapshot &&
        typeof fact.sourceSnapshot === "object" &&
        !Array.isArray(fact.sourceSnapshot)
          ? (fact.sourceSnapshot as Record<string, unknown>)
          : null;
      const isSelfOperatedOpeningReceipt =
        isSelfOperated &&
        !hasPrimaryFundsImpact &&
        fact.sourceType === "project_upstream_fund_fact" &&
        snapshot?.factType === "owner_payment_to_company" &&
        snapshot?.fundOpeningTreatment === "included_in_opening";
      for (const imp of impacts) {
        if (imp.direction !== "increase" && imp.direction !== "decrease") continue;
        const mag =
          imp.numericProtocolVersion === 2
            ? decimalOrStringToCents(imp.amountYuan)
            : (imp.amountCents ?? 0n);
        if (imp.impactKind === expectedImpactKind) {
          const signed = imp.direction === "decrease" ? -mag : mag;
          ownerReceivedCentsByProjectId.set(
            fact.projectId,
            (ownerReceivedCentsByProjectId.get(fact.projectId) ?? 0n) + signed
          );
        } else if (
          isSelfOperatedOpeningReceipt &&
          imp.impactKind === "receivable_decrease"
        ) {
          // 自营项目期初直收无资金分录，仅留 receivable_decrease（收款 direction="decrease" 取正，冲销 direction="increase" 取负）
          const signed = imp.direction === "decrease" ? mag : -mag;
          ownerReceivedCentsByProjectId.set(
            fact.projectId,
            (ownerReceivedCentsByProjectId.get(fact.projectId) ?? 0n) + signed
          );
        }
      }
    }

    const supplementsByContractId = new Map<
      string,
      Array<{ changeDirection: string; amountDeltaCents: bigint }>
    >();
    for (const sup of baseData.ownerSupplements) {
      const list = supplementsByContractId.get(sup.ownerContractId) ?? [];
      list.push(sup);
      supplementsByContractId.set(sup.ownerContractId, list);
    }

    // 多份业主合同中只要存在任一无固定/暂估总价（null），整个项目业主合同额保持 null，绝不被后续合同覆盖
    const ownerContractCentsByProjectId = new Map<string, bigint | null>();
    const ownerContractNullProjects = new Set<string>();
    for (const oc of baseData.ownerContracts) {
      if (ownerContractNullProjects.has(oc.projectId)) {
        ownerContractCentsByProjectId.set(oc.projectId, null);
        continue;
      }
      const baseAmount =
        oc.amountNature === "fixed" ? oc.amountCents : oc.estimatedAmountCents;
      if (baseAmount === null || baseAmount === undefined) {
        ownerContractNullProjects.add(oc.projectId);
        ownerContractCentsByProjectId.set(oc.projectId, null);
        continue;
      }
      let delta = 0n;
      for (const sup of supplementsByContractId.get(oc.id) ?? []) {
        if (sup.changeDirection === "increase") delta += sup.amountDeltaCents;
        else if (sup.changeDirection === "decrease") delta -= sup.amountDeltaCents;
      }
      const effectiveCents = maxZero(baseAmount + delta);
      const prev = ownerContractCentsByProjectId.get(oc.projectId);
      ownerContractCentsByProjectId.set(
        oc.projectId,
        prev === undefined || prev === null ? effectiveCents : prev + effectiveCents
      );
    }

    const legacyOffsetByProjectId = new Map<string, bigint>();
    for (const row of baseData.legacyOffsets) {
      legacyOffsetByProjectId.set(
        row.projectId,
        (legacyOffsetByProjectId.get(row.projectId) ?? 0n) + row.amountCents
      );
    }

    const rows: ProjectOverviewReportRow[] = [];
    let incompleteProjectCount = 0;
    let costIncompleteCount = 0;
    let profitIncompleteCount = 0;
    let payableIncompleteCount = 0;
    let confirmedPnlProjectCount = 0;
    let totalOwnerContractCents = 0n;
    let hasKnownOwnerContract = false;
    let totalOwnerIncomeCents = 0n;
    let totalNonOperatingIncomeCents = 0n;
    let confirmedProjectsOwnerIncomeCents = 0n;
    let confirmedProjectsNonOperatingIncomeCents = 0n;
    let confirmedProjectsCostCents = 0n;
    let confirmedProjectsOperatingProfitCents = 0n;
    let totalLegacyDebtOffsetCents = 0n;
    let totalOwnerReceivedCents = 0n;
    let totalAffiliateRetainedCents = 0n;
    let totalExternalPaidCents = 0n;
    let totalUnpaidPayableCents = 0n;
    let totalInternalBankOpeningAttributedCents = 0n;
    let totalInternalBankInflowCents = 0n;
    let totalInternalBankOutflowCents = 0n;
    let totalInternalBankNetPositionCents = 0n;
    let totalNecessaryExpenseReserveCents = 0n;
    let totalProjectDisputedFundsCents = 0n;
    let totalConstructionEnterpriseFrozenCents = 0n;
    let totalLockedFundsCents = 0n;

    // Sequential calls keep concurrency <= 1 against OperatingProjectionReadLimiter (max 2)
    for (const project of filteredProjects) {
      const { executionMode, executionModeLabel } = normalizeExecutionMode(
        project.contractingMode
      );
      const view = await this.operatingProjection.getProjectView(actorUserId, {
        projectId: project.id,
        numericProtocolVersion: 2
      });

      const ownerSettledIncomeCents = decimalOrStringToCents(view.operating.confirmedIncomeYuan);
      const nonOperatingIncomeCents = decimalOrStringToCents(
        view.operating.nonOperatingIncomeYuan
      );
      const confirmedCostCents =
        view.operating.confirmedCostYuan !== null
          ? decimalOrStringToCents(view.operating.confirmedCostYuan)
          : null;
      const rawOperatingProfitCents =
        view.profitAndLoss.currentOperatingProfitYuan !== null
          ? decimalOrStringToCents(view.profitAndLoss.currentOperatingProfitYuan)
          : null;
      // 成本待核定时毛利同步标记为 null，严禁行内出现「有毛利无成本」
      const operatingProfitCents =
        confirmedCostCents === null ? null : rawOperatingProfitCents;
      const ownerReceivedCents = ownerReceivedCentsByProjectId.get(project.id) ?? 0n;
      const affiliateRetainedCents = BigInt(view.actualFunds.constructionEnterpriseFundsCents);
      // Wave 3A projectExternalPaidCents 已含 7 类历史接管/期初对外已付并扣减退款与现金回流冲减
      const externalPaidCents = BigInt(view.actualFunds.projectExternalPaidCents);
      const historicalOpeningPaidRaw = view.actualFunds.historicalOpeningPaidCents;
      const cumulativePaidRaw = view.actualFunds.cumulativePaidCents;
      const unpaidPayableCents =
        view.operating.payableCents !== null ? BigInt(view.operating.payableCents) : null;
      const legacyDebtOffsetCents = legacyOffsetByProjectId.get(project.id) ?? 0n;

      const necessaryExpenseReserveCents = BigInt(
        view.restrictions?.necessaryExpenseReserveCents ?? "0"
      );
      const projectDisputedFundsCents = BigInt(
        view.restrictions?.projectDisputedFundsCents ?? "0"
      );
      const constructionEnterpriseFrozenCents = BigInt(
        view.restrictions?.constructionEnterpriseFrozenFundsCents ?? "0"
      );
      const lockedFundsCents =
        necessaryExpenseReserveCents +
        projectDisputedFundsCents +
        constructionEnterpriseFrozenCents;

      const dataIncomplete =
        !view.integrity.moneyComplete ||
        confirmedCostCents === null ||
        operatingProfitCents === null ||
        unpaidPayableCents === null;

      if (dataIncomplete) incompleteProjectCount += 1;
      if (confirmedCostCents === null) costIncompleteCount += 1;
      if (operatingProfitCents === null) profitIncompleteCount += 1;
      if (unpaidPayableCents === null) payableIncompleteCount += 1;

      // 毛利率分子分母严格同口径：(业主已结收入 − 已确认成本) / 业主已结收入（剔除营业外收入）
      const grossMarginPercent =
        confirmedCostCents === null
          ? null
          : formatGrossMarginPercent(
              ownerSettledIncomeCents - confirmedCostCents,
              ownerSettledIncomeCents
            );

      const ib = internalBankByProjectId.get(project.id);
      const internalBankOpeningAttributedCents = decimalOrStringToCents(
        ib?.openingAttributedYuan ?? "0.00"
      );
      const internalBankInflowCents = decimalOrStringToCents(ib?.inflowYuan ?? "0.00");
      const internalBankOutflowCents = decimalOrStringToCents(ib?.outflowYuan ?? "0.00");
      const internalBankNetPositionCents = decimalOrStringToCents(
        ib?.comprehensivePositionYuan ?? ib?.netPositionYuan ?? "0.00"
      );

      const ownerContractCents = ownerContractCentsByProjectId.get(project.id) ?? null;
      if (ownerContractCents !== null) {
        hasKnownOwnerContract = true;
        totalOwnerContractCents += ownerContractCents;
      }

      totalOwnerIncomeCents += ownerSettledIncomeCents;
      totalNonOperatingIncomeCents += nonOperatingIncomeCents;
      if (confirmedCostCents !== null && operatingProfitCents !== null) {
        confirmedPnlProjectCount += 1;
        confirmedProjectsOwnerIncomeCents += ownerSettledIncomeCents;
        confirmedProjectsNonOperatingIncomeCents += nonOperatingIncomeCents;
        confirmedProjectsCostCents += confirmedCostCents;
        confirmedProjectsOperatingProfitCents += operatingProfitCents;
      }
      totalLegacyDebtOffsetCents += legacyDebtOffsetCents;
      totalOwnerReceivedCents += ownerReceivedCents;
      totalAffiliateRetainedCents += affiliateRetainedCents;
      totalExternalPaidCents += externalPaidCents;
      if (unpaidPayableCents !== null) totalUnpaidPayableCents += unpaidPayableCents;
      totalInternalBankOpeningAttributedCents += internalBankOpeningAttributedCents;
      totalInternalBankInflowCents += internalBankInflowCents;
      totalInternalBankOutflowCents += internalBankOutflowCents;
      totalInternalBankNetPositionCents += internalBankNetPositionCents;
      totalNecessaryExpenseReserveCents += necessaryExpenseReserveCents;
      totalProjectDisputedFundsCents += projectDisputedFundsCents;
      totalConstructionEnterpriseFrozenCents += constructionEnterpriseFrozenCents;
      totalLockedFundsCents += lockedFundsCents;

      rows.push({
        projectId: project.id,
        projectCode: project.code ?? "",
        projectName: project.name,
        isActive: (project as { isActive?: boolean }).isActive !== false,
        executionMode,
        executionModeLabel,
        ownerContractAmountYuan:
          ownerContractCents !== null ? centsToYuan(ownerContractCents) : null,
        ownerSettledIncomeYuan: centsToYuan(ownerSettledIncomeCents),
        nonOperatingIncomeYuan: centsToYuan(nonOperatingIncomeCents),
        confirmedCostYuan:
          confirmedCostCents !== null ? centsToYuan(confirmedCostCents) : null,
        legacyDebtOffsetYuan: centsToYuan(legacyDebtOffsetCents),
        operatingProfitYuan:
          operatingProfitCents !== null ? centsToYuan(operatingProfitCents) : null,
        grossMarginPercent,
        ownerReceivedYuan: centsToYuan(ownerReceivedCents),
        affiliateRetainedYuan: centsToYuan(affiliateRetainedCents),
        externalPaidYuan: centsToYuan(externalPaidCents),
        ...(historicalOpeningPaidRaw !== undefined && historicalOpeningPaidRaw !== null
          ? { historicalOpeningPaidYuan: centsToYuan(BigInt(historicalOpeningPaidRaw)) }
          : {}),
        ...(cumulativePaidRaw !== undefined && cumulativePaidRaw !== null
          ? { cumulativePaidYuan: centsToYuan(BigInt(cumulativePaidRaw)) }
          : {}),
        unpaidPayableYuan:
          unpaidPayableCents !== null ? centsToYuan(unpaidPayableCents) : null,
        internalBankOpeningAttributedYuan: centsToYuan(internalBankOpeningAttributedCents),
        internalBankInflowYuan: centsToYuan(internalBankInflowCents),
        internalBankOutflowYuan: centsToYuan(internalBankOutflowCents),
        internalBankNetPositionYuan: centsToYuan(internalBankNetPositionCents),
        necessaryExpenseReserveYuan: centsToYuan(necessaryExpenseReserveCents),
        projectDisputedFundsYuan: centsToYuan(projectDisputedFundsCents),
        constructionEnterpriseFrozenYuan: centsToYuan(constructionEnterpriseFrozenCents),
        totalLockedFundsYuan: centsToYuan(lockedFundsCents),
        dataIncomplete
      });
    }

    const hasIncompletePnl = costIncompleteCount > 0 || profitIncompleteCount > 0;

    return {
      generatedAt: now.toISOString(),
      summary: {
        projectCount: rows.length,
        incompleteProjectCount,
        costIncompleteCount,
        profitIncompleteCount,
        payableIncompleteCount,
        confirmedPnlProjectCount,
        totalOwnerContractAmountYuan: hasKnownOwnerContract
          ? centsToYuan(totalOwnerContractCents)
          : null,
        totalOwnerIncomeYuan: centsToYuan(totalOwnerIncomeCents),
        totalNonOperatingIncomeYuan: centsToYuan(totalNonOperatingIncomeCents),
        totalConfirmedCostYuan: hasIncompletePnl
          ? null
          : centsToYuan(confirmedProjectsCostCents),
        totalLegacyDebtOffsetYuan: centsToYuan(totalLegacyDebtOffsetCents),
        totalOperatingProfitYuan: hasIncompletePnl
          ? null
          : centsToYuan(confirmedProjectsOperatingProfitCents),
        confirmedProjectsOwnerIncomeYuan: centsToYuan(confirmedProjectsOwnerIncomeCents),
        confirmedProjectsNonOperatingIncomeYuan: centsToYuan(
          confirmedProjectsNonOperatingIncomeCents
        ),
        confirmedProjectsCostYuan: centsToYuan(confirmedProjectsCostCents),
        confirmedProjectsOperatingProfitYuan: centsToYuan(
          confirmedProjectsOperatingProfitCents
        ),
        totalOwnerReceivedYuan: centsToYuan(totalOwnerReceivedCents),
        totalAffiliateRetainedYuan: centsToYuan(totalAffiliateRetainedCents),
        totalExternalPaidYuan: centsToYuan(totalExternalPaidCents),
        totalUnpaidPayableYuan: centsToYuan(totalUnpaidPayableCents),
        totalInternalBankOpeningAttributedYuan: centsToYuan(
          totalInternalBankOpeningAttributedCents
        ),
        totalInternalBankInflowYuan: centsToYuan(totalInternalBankInflowCents),
        totalInternalBankOutflowYuan: centsToYuan(totalInternalBankOutflowCents),
        totalInternalBankNetPositionYuan: centsToYuan(totalInternalBankNetPositionCents),
        totalNecessaryExpenseReserveYuan: centsToYuan(totalNecessaryExpenseReserveCents),
        totalProjectDisputedFundsYuan: centsToYuan(totalProjectDisputedFundsCents),
        totalConstructionEnterpriseFrozenYuan: centsToYuan(totalConstructionEnterpriseFrozenCents),
        totalLockedFundsYuan: centsToYuan(totalLockedFundsCents)
      },
      rows
    };
  }

  async exportProjectsOverviewExcel(
    actorUserId: string,
    query: QueryProjectsOverviewReportDto = new QueryProjectsOverviewReportDto(),
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<BuiltFinanceReportWorkbook> {
    const now = options?.now ?? new Date();
    const report = await this.getProjectsOverviewReport(actorUserId, query, now);
    return this.finalizeExcelExport(
      actorUserId,
      () => buildProjectsOverviewWorkbookBuffer(report, now),
      {
        auditAction: "finance_reports.projects_overview.export",
        businessType: "finance_report_projects_overview",
        targetLabel: `多项目经营盈亏与现金流对比总表（${report.rows.length} 个项目）`,
        metadata: {
          keyword: query.keyword?.trim() || null,
          mode: query.mode?.trim() || "all",
          projectId: query.projectId?.trim() || null,
          projectCount: report.summary.projectCount,
          totalOperatingProfitYuan: report.summary.totalOperatingProfitYuan
        }
      },
      options?.watermarkActor
    );
  }

  // ==========================================================================
  // 3. 《三家公司主体分账与法人间 N×N 往来矩阵表》
  // ==========================================================================

  async getCompaniesMatrixReport(
    actorUserId: string,
    now = new Date()
  ): Promise<CompaniesMatrixReportResponse> {
    const raw = await runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.authorizeRead(tx, actorUserId);

      const [
        allCompanies,
        companyEntityVersions,
        upwardCompanySettlementFacts,
        transfers,
        debtCorrections,
        interEntityEntries,
        operationalPayments,
        proxyExecutions,
        fundMovements,
        companyAdvanceReceipts,
        paymentProjectAdvances,
        principalReturnPayments,
        principalRepaymentBackfills,
        companyInvoices,
        companyInvoiceReceipts
      ] = await Promise.all([
        tx.companyEntity.findMany({
          select: { id: true, name: true, isActive: true },
          orderBy: { name: "asc" }
        }),
        typeof tx.companyEntityVersion?.findMany === "function"
          ? tx.companyEntityVersion.findMany({
              select: { id: true, companyEntityId: true }
            })
          : Promise.resolve([]),
        typeof tx.operatingFact?.findMany === "function"
          ? tx.operatingFact.findMany({
              where: {
                status: "confirmed",
                evidenceLevel: { in: ["A", "B"] },
                impacts: {
                  some: {
                    impactKind: "receivable_increase",
                    subjectKind: "participating_company"
                  }
                }
              },
              select: {
                id: true,
                projectId: true,
                sourceType: true,
                entryKind: true,
                sourceSnapshot: true,
                creditorSubjectKind: true,
                creditorSubjectId: true,
                impacts: {
                  where: {
                    impactKind: "receivable_increase",
                    subjectKind: "participating_company",
                    direction: { in: ["increase", "decrease"] }
                  },
                  select: {
                    impactKind: true,
                    direction: true,
                    subjectKind: true,
                    subjectId: true,
                    impactSnapshot: true,
                    numericProtocolVersion: true,
                    amountCents: true,
                    amountYuan: true
                  }
                }
              }
            })
          : Promise.resolve([]),
        typeof tx.companyTransfer?.findMany === "function"
          ? tx.companyTransfer.findMany({
              select: {
                id: true,
                kind: true,
                status: true,
                sourceCompanyId: true,
                destinationCompanyId: true,
                originalTransferId: true,
                originalProxyId: true,
                originalFundMovementRelationshipId: true,
                originalInterEntityRelationshipId: true,
                originalOperationalPaymentId: true,
                repaymentDebtorCompanyId: true
              }
            })
          : Promise.resolve([]),
        typeof tx.companyTransferOriginalDebtCorrection?.findMany === "function"
          ? tx.companyTransferOriginalDebtCorrection.findMany({
              where: { status: "confirmed" },
              select: {
                id: true,
                outgoingEventId: true,
                originalSource: true,
                targetOriginalSource: true
              }
            })
          : Promise.resolve([]),
        typeof tx.interEntityRelationshipEntry?.findMany === "function"
          ? tx.interEntityRelationshipEntry.findMany({
              where: { status: "confirmed" },
              select: {
                id: true,
                entryKind: true,
                direction: true,
                adjustsEntryId: true,
                originalDebtorCompanyId: true,
                creditorCompanyId: true,
                amountCents: true,
                paymentExecutionId: true,
                sourceType: true,
                sourceAggregateId: true,
                createdAt: true
              }
            })
          : Promise.resolve([]),
        typeof tx.registeredOperationalPayment?.findMany === "function"
          ? tx.registeredOperationalPayment.findMany({
              where: {
                actualPayerCompanyId: { not: null },
                originalDebtorCompanyId: { not: null },
                AND: [
                  {
                    OR: [
                      { expenseExecutionId: null },
                      { expenseExecution: { status: "confirmed", reversedAt: null } }
                    ]
                  },
                  {
                    OR: [
                      { spotExecutionId: null },
                      { spotExecution: { voidedAt: null } }
                    ]
                  }
                ]
              },
              select: {
                id: true,
                accountId: true,
                expenseExecutionId: true,
                spotExecutionId: true,
                originalDebtorCompanyId: true,
                actualPayerCompanyId: true,
                amountCents: true,
                expenseExecution: {
                  select: {
                    id: true,
                    status: true,
                    reversedAt: true,
                    refunds: { select: { amountCents: true, accountId: true } }
                  }
                },
                spotExecution: {
                  select: {
                    id: true,
                    voidedAt: true,
                    refunds: { select: { amountCents: true, accountId: true } }
                  }
                }
              }
            })
          : Promise.resolve([]),
        typeof tx.contractProxyExecution?.findMany === "function"
          ? tx.contractProxyExecution.findMany({
              where: { status: "confirmed" },
              select: {
                id: true,
                entryKind: true,
                originalId: true,
                amountCents: true,
                frozenSource: true
              }
            })
          : Promise.resolve([]),
        typeof tx.fundMovementRelationshipEntry?.findMany === "function"
          ? tx.fundMovementRelationshipEntry.findMany({
              where: { status: "confirmed" },
              select: {
                id: true,
                direction: true,
                adjustsEntryId: true,
                debtorCompanyEntityId: true,
                creditorCompanyEntityId: true,
                amountCents: true
              }
            })
          : Promise.resolve([]),
        typeof tx.registeredFundAdvanceReceipt?.findMany === "function"
          ? tx.registeredFundAdvanceReceipt.findMany({
              where: {
                status: "confirmed",
                reversedAt: null,
                historicalRepaymentStatus: { not: "full" },
                companyOwned: null,
                OR: [
                  { contributorKind: "company" },
                  { contributorKey: { startsWith: "company:" } }
                ]
              },
              select: {
                id: true,
                status: true,
                reversedAt: true,
                historicalRepaymentStatus: true,
                companyOwned: { select: { receiptId: true } },
                contributorKind: true,
                contributorKey: true,
                contributorId: true,
                amountYuan: true,
                historicalRepaidYuan: true,
                receivedOn: true,
                createdAt: true,
                account: {
                  select: { kind: true, companyEntityId: true }
                }
              }
            })
          : Promise.resolve([]),
        typeof tx.registeredPaymentProjectAdvance?.findMany === "function"
          ? tx.registeredPaymentProjectAdvance.findMany({
              select: {
                executionId: true,
                creditorCompanyId: true,
                amountCents: true,
                createdAt: true,
                account: { select: { companyEntityId: true } },
                execution: { select: { id: true, companyEntityIdSnapshot: true } },
                adjustments: { select: { amountCents: true } }
              }
            })
          : Promise.resolve([]),
        typeof tx.registeredPrincipalReturnPayment?.findMany === "function"
          ? tx.registeredPrincipalReturnPayment.findMany({
              where: { status: "confirmed", reversedAt: null },
              select: {
                id: true,
                status: true,
                reversedAt: true,
                amountYuan: true,
                application: { select: { sourceKind: true, sourceId: true } }
              }
            })
          : Promise.resolve([]),
        typeof tx.principalRepaymentBackfillRecord?.findMany === "function"
          ? tx.principalRepaymentBackfillRecord.findMany({
              where: {
                status: "confirmed",
                reversedAt: null,
                OR: [
                  { contributorKind: "company" },
                  { contributorKey: { startsWith: "company:" } }
                ]
              },
              select: {
                id: true,
                status: true,
                reversedAt: true,
                contributorKind: true,
                contributorKey: true,
                contributorId: true,
                companyEntityId: true,
                amountYuan: true,
                paidOn: true,
                createdAt: true,
                account: { select: { companyEntityId: true } }
              },
              orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }]
            })
          : Promise.resolve([]),
        typeof tx.invoiceRecord?.findMany === "function"
          ? tx.invoiceRecord.findMany({
              where: {
                status: "active",
                invalidatedAt: null,
                owningCompanyEntityId: { not: null }
              },
              select: {
                owningCompanyEntityId: true,
                projectId: true,
                direction: true,
                sourceBusinessType: true,
                totalAmountCents: true
              }
            })
          : Promise.resolve([]),
        summarizeCompanyEntityInvoiceReceipts(tx)
      ]);

      const transferIds = transfers.map((t) => t.id);
      const fallbackExpenseExecIds = operationalPayments
        .filter((op) => op.expenseExecutionId && op.expenseExecution?.refunds === undefined)
        .map((op) => op.expenseExecutionId as string);
      const fallbackSpotExecIds = operationalPayments
        .filter((op) => op.spotExecutionId && op.spotExecution?.refunds === undefined)
        .map((op) => op.spotExecutionId as string);

      const [transferEvents, registeredExecutions, fallbackOpRefunds] = await Promise.all([
        transferIds.length && typeof tx.companyTransferEvent?.findMany === "function"
          ? tx.companyTransferEvent.findMany({
              where: { transferId: { in: transferIds } },
              select: {
                id: true,
                transferId: true,
                kind: true,
                amountCents: true,
                outgoingEventId: true,
                returnedIncomingEventId: true
              }
            })
          : Promise.resolve([]),
        transferIds.length && typeof tx.registeredCompanyTransferExecution?.findMany === "function"
          ? tx.registeredCompanyTransferExecution.findMany({
              where: {
                transferId: { in: transferIds },
                status: "confirmed",
                reversedAt: null
              },
              select: {
                transferId: true,
                status: true,
                amountCents: true
              }
            })
          : Promise.resolve([]),
        (fallbackExpenseExecIds.length || fallbackSpotExecIds.length) &&
        typeof tx.paymentExecutionRefund?.findMany === "function"
          ? tx.paymentExecutionRefund.findMany({
              where: {
                OR: [
                  ...(fallbackExpenseExecIds.length
                    ? [{ expenseClaimPaymentExecutionId: { in: fallbackExpenseExecIds } }]
                    : []),
                  ...(fallbackSpotExecIds.length
                    ? [{ spotProcurementPaymentExecutionId: { in: fallbackSpotExecIds } }]
                    : [])
                ]
              },
              select: {
                expenseClaimPaymentExecutionId: true,
                spotProcurementPaymentExecutionId: true,
                amountCents: true,
                accountId: true
              }
            })
          : Promise.resolve([])
      ]);

      const opRefundAccountIds = new Set<string>();
      for (const op of operationalPayments) {
        const nestedRefunds = [
          ...(op.expenseExecution?.refunds ?? []),
          ...(op.spotExecution?.refunds ?? [])
        ];
        for (const ref of nestedRefunds) {
          if (ref.accountId && ref.accountId !== op.accountId) {
            opRefundAccountIds.add(ref.accountId);
          }
        }
      }
      for (const ref of fallbackOpRefunds) {
        if (ref.accountId) opRefundAccountIds.add(ref.accountId);
      }

      const refundAccounts =
        opRefundAccountIds.size && typeof tx.registeredFundAccount?.findMany === "function"
          ? await tx.registeredFundAccount.findMany({
              where: { id: { in: [...opRefundAccountIds] } },
              select: { id: true, companyEntityId: true }
            })
          : [];

      return {
        allCompanies,
        companyEntityVersions,
        upwardCompanySettlementFacts,
        transfers,
        debtCorrections,
        transferEvents,
        registeredExecutions,
        interEntityEntries,
        operationalPayments,
        fallbackOpRefunds,
        refundAccounts,
        proxyExecutions,
        fundMovements,
        companyAdvanceReceipts,
        paymentProjectAdvances,
        principalReturnPayments,
        principalRepaymentBackfills,
        companyInvoices,
        companyInvoiceReceipts
      };
    });

    const companyNameById = new Map(raw.allCompanies.map((c) => [c.id, c.name]));

    // ---- 3A. Compute confirmed transfer execution amounts (V1 + V2) ----
    const eventsByTransferId = new Map<string, typeof raw.transferEvents>();
    for (const ev of raw.transferEvents) {
      const list = eventsByTransferId.get(ev.transferId) ?? [];
      list.push(ev);
      eventsByTransferId.set(ev.transferId, list);
    }
    const v2ExecsByTransferId = new Map<string, typeof raw.registeredExecutions>();
    for (const ex of raw.registeredExecutions) {
      const list = v2ExecsByTransferId.get(ex.transferId) ?? [];
      list.push(ex);
      v2ExecsByTransferId.set(ex.transferId, list);
    }

    const confirmedTransferNetReceived = (transferId: string): bigint => {
      const v1 = transferTotals(eventsByTransferId.get(transferId) ?? []);
      const v2 = registeredExecutionTotals(v2ExecsByTransferId.get(transferId) ?? []);
      return v1.netReceived + v2.confirmed;
    };

    const repaidByOriginalTransferId = new Map<string, bigint>();
    const repaidByOriginalInterEntityId = new Map<string, bigint>();
    const repaidByOriginalOperationalId = new Map<string, bigint>();
    const repaidByOriginalProxyId = new Map<string, bigint>();
    const repaidByOriginalFundMovementId = new Map<string, bigint>();

    const applyOriginalSourceRepaidDelta = (sourceKey: string, deltaCents: bigint) => {
      if (deltaCents === 0n) return;
      if (sourceKey.startsWith("loan:")) {
        const id = sourceKey.slice("loan:".length);
        repaidByOriginalTransferId.set(id, (repaidByOriginalTransferId.get(id) ?? 0n) + deltaCents);
      } else if (sourceKey.startsWith("inter_entity:")) {
        const id = sourceKey.slice("inter_entity:".length);
        repaidByOriginalInterEntityId.set(
          id,
          (repaidByOriginalInterEntityId.get(id) ?? 0n) + deltaCents
        );
      } else if (sourceKey.startsWith("operational:")) {
        const id = sourceKey.slice("operational:".length);
        repaidByOriginalOperationalId.set(
          id,
          (repaidByOriginalOperationalId.get(id) ?? 0n) + deltaCents
        );
      } else if (sourceKey.startsWith("proxy:")) {
        const id = sourceKey.slice("proxy:".length);
        repaidByOriginalProxyId.set(id, (repaidByOriginalProxyId.get(id) ?? 0n) + deltaCents);
      } else if (sourceKey.startsWith("movement:")) {
        const id = sourceKey.slice("movement:".length);
        repaidByOriginalFundMovementId.set(
          id,
          (repaidByOriginalFundMovementId.get(id) ?? 0n) + deltaCents
        );
      }
    };

    const edgeMap = new Map<string, MutableMatrixEdge>();
    const ensureEdge = (debtorId: string, creditorId: string): MutableMatrixEdge | null => {
      if (!debtorId || !creditorId || debtorId === creditorId) return null;
      const key = `${debtorId}=>${creditorId}`;
      let edge = edgeMap.get(key);
      if (!edge) {
        edge = {
          debtorCompanyId: debtorId,
          creditorCompanyId: creditorId,
          transferLoanCents: 0n,
          proxyPaymentCents: 0n,
          outboundLoanOffsetCents: 0n,
          companyAdvanceCents: 0n
        };
        edgeMap.set(key, edge);
      }
      return edge;
    };

    // Pass 1: collect all repayments targeting original debts & handle third-party on-behalf repayments
    for (const t of raw.transfers) {
      if (t.kind !== "repayment") continue;
      const repaid = confirmedTransferNetReceived(t.id);
      if (repaid <= 0n) continue;

      if (t.originalTransferId) {
        repaidByOriginalTransferId.set(
          t.originalTransferId,
          (repaidByOriginalTransferId.get(t.originalTransferId) ?? 0n) + repaid
        );
      } else if (t.originalInterEntityRelationshipId) {
        repaidByOriginalInterEntityId.set(
          t.originalInterEntityRelationshipId,
          (repaidByOriginalInterEntityId.get(t.originalInterEntityRelationshipId) ?? 0n) + repaid
        );
      } else if (t.originalOperationalPaymentId) {
        repaidByOriginalOperationalId.set(
          t.originalOperationalPaymentId,
          (repaidByOriginalOperationalId.get(t.originalOperationalPaymentId) ?? 0n) + repaid
        );
      } else if (t.originalProxyId) {
        repaidByOriginalProxyId.set(
          t.originalProxyId,
          (repaidByOriginalProxyId.get(t.originalProxyId) ?? 0n) + repaid
        );
      } else if (t.originalFundMovementRelationshipId) {
        repaidByOriginalFundMovementId.set(
          t.originalFundMovementRelationshipId,
          (repaidByOriginalFundMovementId.get(t.originalFundMovementRelationshipId) ?? 0n) + repaid
        );
      }
    }

    // Pass 1B: Apply confirmed CompanyTransferOriginalDebtCorrection (aligned with company-transfer-legacy.ts)
    for (const corr of raw.debtCorrections) {
      if (!corr.outgoingEventId || !corr.originalSource || !corr.targetOriginalSource) continue;
      if (corr.originalSource === corr.targetOriginalSource) continue;
      const receivedForOutgoing = raw.transferEvents
        .filter((ev) => ev.outgoingEventId === corr.outgoingEventId)
        .reduce((sum, ev) => {
          if (ev.kind === "incoming") return sum + ev.amountCents;
          if (ev.returnedIncomingEventId) return sum - ev.amountCents;
          return sum;
        }, 0n);
      if (receivedForOutgoing <= 0n) continue;
      applyOriginalSourceRepaidDelta(corr.originalSource, -receivedForOutgoing);
      applyOriginalSourceRepaidDelta(corr.targetOriginalSource, receivedForOutgoing);
    }

    // Pass 2: CompanyTransfer loans & third-party on-behalf repayments
    // - loan: source lends to destination => destination owes source
    // - third-party repayment (repaymentDebtorCompanyId !== sourceCompanyId):
    //   sourceCompany paid destinationCompany on behalf of repaymentDebtorCompany => repaymentDebtorCompany owes sourceCompany
    //   Both subtract subsequent repayments referencing originalTransferId = t.id.
    for (const t of raw.transfers) {
      const isLoan = t.kind === "loan";
      const isThirdPartyRepayment =
        t.kind === "repayment" &&
        Boolean(t.repaymentDebtorCompanyId) &&
        t.repaymentDebtorCompanyId !== t.sourceCompanyId;
      if (!isLoan && !isThirdPartyRepayment) continue;
      const received = confirmedTransferNetReceived(t.id);
      if (received <= 0n) continue;
      const repaid = repaidByOriginalTransferId.get(t.id) ?? 0n;
      const remaining = maxZero(received - repaid);
      if (remaining <= 0n) continue;
      const debtorCompanyId = isThirdPartyRepayment
        ? t.repaymentDebtorCompanyId!
        : t.destinationCompanyId;
      const edge = ensureEdge(debtorCompanyId, t.sourceCompanyId);
      if (edge) edge.transferLoanCents += remaining;
    }

    // Collect confirmed formal principal returns (advance_receipt / payment_advance / proxy_payment)
    // so BOTH Pass 3 (InterEntityRelationshipEntry) and Pass 7 (advance receipts & payment advances) settle cleanly.
    const remainingFormalReturnBySourceKey = new Map<string, bigint>();
    for (const ret of raw.principalReturnPayments) {
      if (
        (ret.status !== undefined && ret.status !== "confirmed") ||
        (ret.reversedAt !== undefined && ret.reversedAt !== null)
      ) {
        continue;
      }
      const srcKind = ret.application?.sourceKind;
      const srcId = ret.application?.sourceId;
      if (!srcKind || !srcId) continue;
      const key = `${srcKind}:${srcId}`;
      remainingFormalReturnBySourceKey.set(
        key,
        (remainingFormalReturnBySourceKey.get(key) ?? 0n) + decimalOrStringToCents(ret.amountYuan)
      );
    }
    const consumeFormalReturn = (key: string, maxAmount: bigint): bigint => {
      if (maxAmount <= 0n) return 0n;
      const available = remainingFormalReturnBySourceKey.get(key) ?? 0n;
      if (available <= 0n) return 0n;
      const used = available >= maxAmount ? maxAmount : available;
      remainingFormalReturnBySourceKey.set(key, available - used);
      return used;
    };

    interface OpenCompanyAdvanceOrigin {
      sortKey: string;
      debtorCompanyId: string;
      creditorCompanyId: string;
      remainingCents: bigint;
      targetField: "companyAdvanceCents" | "proxyPaymentCents";
    }
    const companyAdvanceOrigins: OpenCompanyAdvanceOrigin[] = [];
    const paymentProjectAdvanceExecutionIds = new Set(
      raw.paymentProjectAdvances.map((padv) => padv.executionId)
    );

    // Pass 3: InterEntityRelationshipEntry (proxy_payment & outbound_loan_offset, strictly netting decrease/reversal + principal returns)
    const interEntityDecreaseByRootId = new Map<string, bigint>();
    const interEntityExecutionIds = new Set<string>();
    for (const entry of raw.interEntityEntries) {
      if (entry.direction === "decrease" && entry.adjustsEntryId) {
        interEntityDecreaseByRootId.set(
          entry.adjustsEntryId,
          (interEntityDecreaseByRootId.get(entry.adjustsEntryId) ?? 0n) + entry.amountCents
        );
      }
      if (entry.direction === "increase" && entry.adjustsEntryId === null) {
        if (entry.paymentExecutionId) interEntityExecutionIds.add(entry.paymentExecutionId);
        if (entry.sourceType === "registered_payment_execution" && entry.sourceAggregateId) {
          interEntityExecutionIds.add(entry.sourceAggregateId);
        }
      }
    }
    for (const entry of raw.interEntityEntries) {
      if (entry.direction !== "increase" || entry.adjustsEntryId !== null) continue;
      if (entry.originalDebtorCompanyId === entry.creditorCompanyId) continue;
      const decreases = interEntityDecreaseByRootId.get(entry.id) ?? 0n;
      const repaid = repaidByOriginalInterEntityId.get(entry.id) ?? 0n;
      let remaining = maxZero(entry.amountCents - decreases - repaid);
      if (remaining <= 0n) continue;

      remaining -= consumeFormalReturn(`proxy_payment:${entry.id}`, remaining);
      const linkedExecutionId =
        entry.paymentExecutionId ??
        (entry.sourceType === "registered_payment_execution" ? entry.sourceAggregateId : null);
      if (entry.entryKind === "proxy_payment" && linkedExecutionId && remaining > 0n) {
        remaining -= consumeFormalReturn(`payment_advance:${linkedExecutionId}`, remaining);
      }
      if (remaining <= 0n) continue;

      if (
        entry.entryKind === "proxy_payment" &&
        linkedExecutionId &&
        paymentProjectAdvanceExecutionIds.has(linkedExecutionId)
      ) {
        companyAdvanceOrigins.push({
          sortKey: `${entry.createdAt?.toISOString?.() ?? ""}|${linkedExecutionId}|${entry.id}`,
          debtorCompanyId: entry.originalDebtorCompanyId,
          creditorCompanyId: entry.creditorCompanyId,
          remainingCents: remaining,
          targetField: "proxyPaymentCents"
        });
        continue;
      }

      const edge = ensureEdge(entry.originalDebtorCompanyId, entry.creditorCompanyId);
      if (!edge) continue;
      if (entry.entryKind === "outbound_loan_offset") {
        edge.outboundLoanOffsetCents += remaining;
      } else if (entry.entryKind === "proxy_payment") {
        edge.proxyPaymentCents += remaining;
      }
    }

    // Pass 4: RegisteredOperationalPayment cross-company proxy payments
    // 严格剔除已冲销报销实付、已作废零星采购实付及已退回代付方账户的银行退款，彻底根治幽灵内部债
    const refundAccountCompanyById = new Map(
      raw.refundAccounts.map((acc) => [acc.id, acc.companyEntityId])
    );
    const fallbackRefundsByExpenseExecId = new Map<
      string,
      Array<{ amountCents: bigint; accountId: string | null }>
    >();
    const fallbackRefundsBySpotExecId = new Map<
      string,
      Array<{ amountCents: bigint; accountId: string | null }>
    >();
    for (const ref of raw.fallbackOpRefunds) {
      if (ref.expenseClaimPaymentExecutionId) {
        const list = fallbackRefundsByExpenseExecId.get(ref.expenseClaimPaymentExecutionId) ?? [];
        list.push({ amountCents: ref.amountCents, accountId: ref.accountId });
        fallbackRefundsByExpenseExecId.set(ref.expenseClaimPaymentExecutionId, list);
      }
      if (ref.spotProcurementPaymentExecutionId) {
        const list = fallbackRefundsBySpotExecId.get(ref.spotProcurementPaymentExecutionId) ?? [];
        list.push({ amountCents: ref.amountCents, accountId: ref.accountId });
        fallbackRefundsBySpotExecId.set(ref.spotProcurementPaymentExecutionId, list);
      }
    }

    for (const op of raw.operationalPayments) {
      if (
        !op.originalDebtorCompanyId ||
        !op.actualPayerCompanyId ||
        op.originalDebtorCompanyId === op.actualPayerCompanyId
      ) {
        continue;
      }
      if (
        op.expenseExecution &&
        ((op.expenseExecution.status !== undefined && op.expenseExecution.status !== "confirmed") ||
          op.expenseExecution.reversedAt != null)
      ) {
        continue;
      }
      if (op.spotExecution && op.spotExecution.voidedAt != null) {
        continue;
      }
      const opRefunds: Array<{ amountCents: bigint; accountId?: string | null }> = [];
      if (op.expenseExecution?.refunds !== undefined) {
        opRefunds.push(...op.expenseExecution.refunds);
      } else if (op.expenseExecutionId) {
        opRefunds.push(...(fallbackRefundsByExpenseExecId.get(op.expenseExecutionId) ?? []));
      }
      if (op.spotExecution?.refunds !== undefined) {
        opRefunds.push(...op.spotExecution.refunds);
      } else if (op.spotExecutionId) {
        opRefunds.push(...(fallbackRefundsBySpotExecId.get(op.spotExecutionId) ?? []));
      }
      let refundedToPayerCents = 0n;
      for (const ref of opRefunds) {
        const refundBelongsToPayer =
          !ref.accountId ||
          (op.accountId !== undefined && ref.accountId === op.accountId) ||
          refundAccountCompanyById.get(ref.accountId) === op.actualPayerCompanyId;
        if (refundBelongsToPayer) {
          refundedToPayerCents += ref.amountCents;
        }
      }
      const repaid = repaidByOriginalOperationalId.get(op.id) ?? 0n;
      const remaining = maxZero(op.amountCents - refundedToPayerCents - repaid);
      if (remaining <= 0n) continue;
      const edge = ensureEdge(op.originalDebtorCompanyId, op.actualPayerCompanyId);
      if (edge) edge.proxyPaymentCents += remaining;
    }

    // Pass 5: ContractProxyExecution cross-company payments
    const proxyReturnsByOriginalId = new Map<string, bigint>();
    for (const row of raw.proxyExecutions) {
      if (row.originalId) {
        proxyReturnsByOriginalId.set(
          row.originalId,
          (proxyReturnsByOriginalId.get(row.originalId) ?? 0n) + row.amountCents
        );
      }
    }
    for (const row of raw.proxyExecutions) {
      if (row.entryKind !== "payment" || row.originalId !== null) continue;
      const source = row.frozenSource as {
        debtor?: { kind?: string; id?: string };
        actualPayer?: { kind?: string; id?: string };
      } | null;
      if (
        source?.debtor?.kind !== "participating_company" ||
        source?.actualPayer?.kind !== "participating_company" ||
        !source.debtor.id ||
        !source.actualPayer.id ||
        source.debtor.id === source.actualPayer.id
      ) {
        continue;
      }
      const returned = proxyReturnsByOriginalId.get(row.id) ?? 0n;
      const repaid = repaidByOriginalProxyId.get(row.id) ?? 0n;
      const remaining = maxZero(row.amountCents - returned - repaid);
      if (remaining <= 0n) continue;
      const edge = ensureEdge(source.debtor.id, source.actualPayer.id);
      if (edge) edge.proxyPaymentCents += remaining;
    }

    // Pass 6: FundMovementRelationshipEntry cross-company balances
    const movementDecreaseByRootId = new Map<string, bigint>();
    for (const row of raw.fundMovements) {
      if (row.direction === "decrease" && row.adjustsEntryId) {
        movementDecreaseByRootId.set(
          row.adjustsEntryId,
          (movementDecreaseByRootId.get(row.adjustsEntryId) ?? 0n) + row.amountCents
        );
      }
    }
    for (const row of raw.fundMovements) {
      if (row.direction !== "increase" || row.adjustsEntryId !== null) continue;
      if (row.debtorCompanyEntityId === row.creditorCompanyEntityId) continue;
      const decreases = movementDecreaseByRootId.get(row.id) ?? 0n;
      const repaid = repaidByOriginalFundMovementId.get(row.id) ?? 0n;
      const remaining = maxZero(row.amountCents - decreases - repaid);
      if (remaining <= 0n) continue;
      const edge = ensureEdge(row.debtorCompanyEntityId, row.creditorCompanyEntityId);
      if (edge) edge.proxyPaymentCents += remaining;
    }

    // Pass 7: Inter-company Fund Advances & Principal Returns
    // (RegisteredFundAdvanceReceipt(company:*), RegisteredPaymentProjectAdvance, RegisteredPrincipalReturnPayment, PrincipalRepaymentBackfillRecord)
    for (const adv of raw.companyAdvanceReceipts) {
      if (
        (adv.status !== undefined && adv.status !== "confirmed") ||
        (adv.reversedAt !== undefined && adv.reversedAt !== null) ||
        adv.historicalRepaymentStatus === "full" ||
        adv.companyOwned != null
      ) {
        continue;
      }
      const creditorCompanyId =
        adv.contributorId ||
        (adv.contributorKey?.startsWith("company:")
          ? adv.contributorKey.slice("company:".length)
          : null);
      const debtorCompanyId = adv.account?.companyEntityId ?? null;
      if (!debtorCompanyId || !creditorCompanyId || debtorCompanyId === creditorCompanyId) {
        continue;
      }
      const basePrincipal = maxZero(
        decimalOrStringToCents(adv.amountYuan) - decimalOrStringToCents(adv.historicalRepaidYuan)
      );
      const formalReturned = consumeFormalReturn(`advance_receipt:${adv.id}`, basePrincipal);
      const remainingCents = maxZero(basePrincipal - formalReturned);
      if (remainingCents <= 0n) continue;
      companyAdvanceOrigins.push({
        sortKey: `${adv.receivedOn ?? ""}|${adv.createdAt?.toISOString?.() ?? ""}|${adv.id}`,
        debtorCompanyId,
        creditorCompanyId,
        remainingCents,
        targetField: "companyAdvanceCents"
      });
    }

    for (const padv of raw.paymentProjectAdvances) {
      if (interEntityExecutionIds.has(padv.executionId)) continue;
      const creditorCompanyId = padv.creditorCompanyId;
      const debtorCompanyId =
        padv.execution?.companyEntityIdSnapshot ?? padv.account?.companyEntityId ?? null;
      if (!debtorCompanyId || !creditorCompanyId || debtorCompanyId === creditorCompanyId) {
        continue;
      }
      const adjustedCents = (padv.adjustments ?? []).reduce((s, a) => s + a.amountCents, 0n);
      const basePrincipal = maxZero(padv.amountCents - adjustedCents);
      const formalReturned = consumeFormalReturn(`payment_advance:${padv.executionId}`, basePrincipal);
      const remainingCents = maxZero(basePrincipal - formalReturned);
      if (remainingCents <= 0n) continue;
      companyAdvanceOrigins.push({
        sortKey: `${padv.createdAt?.toISOString?.() ?? ""}|${padv.executionId}`,
        debtorCompanyId,
        creditorCompanyId,
        remainingCents,
        targetField: "companyAdvanceCents"
      });
    }

    companyAdvanceOrigins.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    for (const bf of raw.principalRepaymentBackfills) {
      if (
        (bf.status !== undefined && bf.status !== "confirmed") ||
        (bf.reversedAt !== undefined && bf.reversedAt !== null)
      ) {
        continue;
      }
      const creditorCompanyId =
        bf.contributorId ||
        (bf.contributorKey?.startsWith("company:")
          ? bf.contributorKey.slice("company:".length)
          : null);
      if (!creditorCompanyId) continue;
      const debtorCompanyId = bf.companyEntityId ?? bf.account?.companyEntityId ?? null;
      // public_cash / external_channel 本金归还补录（debtorCompanyId=null）归还的是公共现金/外部渠道本金，
      // 严禁跳过债务方过滤错冲其他我方公司间垫资债
      if (!debtorCompanyId || debtorCompanyId === creditorCompanyId) continue;
      let toAllocate = decimalOrStringToCents(bf.amountYuan);
      if (toAllocate <= 0n) continue;
      for (const origin of companyAdvanceOrigins) {
        if (toAllocate <= 0n) break;
        if (origin.creditorCompanyId !== creditorCompanyId) continue;
        if (origin.debtorCompanyId !== debtorCompanyId) continue;
        if (origin.remainingCents <= 0n) continue;
        const applied = origin.remainingCents >= toAllocate ? toAllocate : origin.remainingCents;
        origin.remainingCents -= applied;
        toAllocate -= applied;
      }
    }

    for (const origin of companyAdvanceOrigins) {
      if (origin.remainingCents <= 0n) continue;
      const edge = ensureEdge(origin.debtorCompanyId, origin.creditorCompanyId);
      if (edge) edge[origin.targetField] += origin.remainingCents;
    }

    // Build matrix rows & net inter-company receivable per company
    const matrix: InterCompanyMatrixEdge[] = [];
    const totalDebtByPairKey = new Map<string, bigint>();
    const netInterCompanyReceivableByCompanyId = new Map<string, bigint>();
    const companiesWithOpenDebt = new Set<string>();

    for (const edge of edgeMap.values()) {
      const totalCents =
        edge.transferLoanCents +
        edge.proxyPaymentCents +
        edge.outboundLoanOffsetCents +
        edge.companyAdvanceCents;
      if (totalCents <= 0n) continue;
      companiesWithOpenDebt.add(edge.debtorCompanyId);
      companiesWithOpenDebt.add(edge.creditorCompanyId);
      totalDebtByPairKey.set(`${edge.debtorCompanyId}=>${edge.creditorCompanyId}`, totalCents);
      netInterCompanyReceivableByCompanyId.set(
        edge.creditorCompanyId,
        (netInterCompanyReceivableByCompanyId.get(edge.creditorCompanyId) ?? 0n) + totalCents
      );
      netInterCompanyReceivableByCompanyId.set(
        edge.debtorCompanyId,
        (netInterCompanyReceivableByCompanyId.get(edge.debtorCompanyId) ?? 0n) - totalCents
      );
      matrix.push({
        debtorCompanyId: edge.debtorCompanyId,
        debtorCompanyName: companyNameById.get(edge.debtorCompanyId) ?? edge.debtorCompanyId,
        creditorCompanyId: edge.creditorCompanyId,
        creditorCompanyName:
          companyNameById.get(edge.creditorCompanyId) ?? edge.creditorCompanyId,
        transferLoanYuan: centsToYuan(edge.transferLoanCents),
        proxyPaymentYuan: centsToYuan(edge.proxyPaymentCents),
        outboundLoanOffsetYuan: centsToYuan(edge.outboundLoanOffsetCents),
        companyAdvanceYuan: centsToYuan(edge.companyAdvanceCents),
        totalDebtYuan: centsToYuan(totalCents)
      });
    }

    matrix.sort((a, b) => {
      const d = a.debtorCompanyName.localeCompare(b.debtorCompanyName, "zh");
      return d !== 0 ? d : a.creditorCompanyName.localeCompare(b.creditorCompanyName, "zh");
    });

    // 保留全部启用公司 + 有未结往来的停用公司进矩阵与汇总
    const includedCompanies = raw.allCompanies.filter(
      (c) => (c as { isActive?: boolean }).isActive !== false || companiesWithOpenDebt.has(c.id)
    );

    // ---- 3B. Build netPairs across all included companies ----
    const netPairs: InterCompanyNetPair[] = [];
    for (let i = 0; i < includedCompanies.length; i += 1) {
      for (let j = i + 1; j < includedCompanies.length; j += 1) {
        const companyA = includedCompanies[i]!;
        const companyB = includedCompanies[j]!;
        const aOwesBCents = totalDebtByPairKey.get(`${companyA.id}=>${companyB.id}`) ?? 0n;
        const bOwesACents = totalDebtByPairKey.get(`${companyB.id}=>${companyA.id}`) ?? 0n;

        let netDebtorCompanyId: string | null = null;
        let netDebtorCompanyName: string | null = null;
        let netCreditorCompanyId: string | null = null;
        let netCreditorCompanyName: string | null = null;
        let netAmountCents = 0n;

        if (aOwesBCents > bOwesACents) {
          netDebtorCompanyId = companyA.id;
          netDebtorCompanyName = companyA.name;
          netCreditorCompanyId = companyB.id;
          netCreditorCompanyName = companyB.name;
          netAmountCents = aOwesBCents - bOwesACents;
        } else if (bOwesACents > aOwesBCents) {
          netDebtorCompanyId = companyB.id;
          netDebtorCompanyName = companyB.name;
          netCreditorCompanyId = companyA.id;
          netCreditorCompanyName = companyA.name;
          netAmountCents = bOwesACents - aOwesBCents;
        }

        netPairs.push({
          companyAId: companyA.id,
          companyAName: companyA.name,
          companyBId: companyB.id,
          companyBName: companyB.name,
          aOwesBYuan: centsToYuan(aOwesBCents),
          bOwesAYuan: centsToYuan(bOwesACents),
          netDebtorCompanyId,
          netDebtorCompanyName,
          netCreditorCompanyId,
          netCreditorCompanyName,
          netAmountYuan: centsToYuan(netAmountCents)
        });
      }
    }

    // ---- 3C. Build company subledger rows (physical balance + operating projection + project inbound invoices) ----
    const internalBankSummary = await this.internalBankLedger.getSummary(actorUserId, {});
    const physicalAccountByCompanyId = new Map(
      internalBankSummary.physicalAccounts
        .filter((acc) => acc.accountKind === "company" && acc.companyEntityId)
        .map((acc) => [acc.companyEntityId!, acc])
    );

    // 仅扣项目进项票（排除无项目日常票与销项票），红字发票取负冲减，
    // 并叠加我方签约主体的轻量合同收票净额与已确认接管期初已收票额（与历史 InvoiceRecord 不重不漏）
    const invoicedByCompanyId = new Map<string, bigint>();
    for (const inv of raw.companyInvoices) {
      if (!inv.owningCompanyEntityId) continue;
      if (inv.direction === "outbound") continue;
      if (!inv.projectId) continue;
      const isRed = inv.sourceBusinessType === "global_clearing_invoice_red";
      const signedCents = isRed ? -absBigInt(inv.totalAmountCents) : inv.totalAmountCents;
      invoicedByCompanyId.set(
        inv.owningCompanyEntityId,
        (invoicedByCompanyId.get(inv.owningCompanyEntityId) ?? 0n) + signedCents
      );
    }
    for (const [companyId, receiptSummary] of raw.companyInvoiceReceipts.entries()) {
      if (receiptSummary.totalCents === 0n) continue;
      invoicedByCompanyId.set(
        companyId,
        (invoicedByCompanyId.get(companyId) ?? 0n) + receiptSummary.totalCents
      );
    }

    // 挂靠项目我方公司对上已签结算收入（OperatingFact upward receivable_increase，含历史/V2 结算与冲销，
    // 按跨来源去重键避免新旧入口双算）：解决挂靠项目我方公司视图因不计业主总包收入而被显示为 0 收入巨额假亏损的问题。
    const allCompanyIdSet = new Set(raw.allCompanies.map((c) => c.id));
    const companyIdByVersionId = new Map(
      raw.companyEntityVersions.map((v) => [v.id, v.companyEntityId])
    );
    const signedUpwardDedupKeys = new Set<string>();
    for (const fact of raw.upwardCompanySettlementFacts) {
      if (fact.sourceType !== "signed_contract_settlement" || fact.entryKind === "reversal") {
        continue;
      }
      const identity = settlementEconomicIdentity(fact.sourceType, fact.sourceSnapshot);
      if (identity && identity.contractKind === "upward") {
        signedUpwardDedupKeys.add(`${fact.projectId}\u0000${settlementDedupKey(identity)}`);
      }
    }
    const upwardSettledRevenueByCompanyId = new Map<string, bigint>();
    const companiesWithUpwardFacts = new Set<string>();
    for (const fact of raw.upwardCompanySettlementFacts) {
      if (fact.sourceType !== "signed_contract_settlement") {
        const identity = settlementEconomicIdentity(fact.sourceType, fact.sourceSnapshot);
        if (
          identity &&
          identity.contractKind === "upward" &&
          signedUpwardDedupKeys.has(`${fact.projectId}\u0000${settlementDedupKey(identity)}`)
        ) {
          continue;
        }
      }
      const factRel = operatingContractRelationship(fact.sourceType, fact.sourceSnapshot);
      if (factRel === "owner") continue;
      for (const imp of fact.impacts ?? []) {
        if (imp.impactKind !== "receivable_increase") continue;
        if (imp.direction !== "increase" && imp.direction !== "decrease") continue;
        if (imp.subjectKind !== "participating_company") continue;
        const impSnapshot =
          imp.impactSnapshot &&
          typeof imp.impactSnapshot === "object" &&
          !Array.isArray(imp.impactSnapshot)
            ? (imp.impactSnapshot as Record<string, unknown>)
            : null;
        const impRel =
          typeof impSnapshot?.relationship === "string" ? impSnapshot.relationship : null;
        if (factRel !== "upward" && impRel !== "upward") continue;
        const rawSubjectId =
          imp.subjectId ??
          (fact.creditorSubjectKind === "participating_company" ? fact.creditorSubjectId : null);
        if (!rawSubjectId) continue;
        const companyId =
          companyIdByVersionId.get(rawSubjectId) ??
          (allCompanyIdSet.has(rawSubjectId) ? rawSubjectId : null);
        if (!companyId) continue;
        const mag =
          imp.numericProtocolVersion === 2 &&
          imp.amountYuan !== null &&
          imp.amountYuan !== undefined
            ? decimalOrStringToCents(imp.amountYuan)
            : (imp.amountCents ?? 0n);
        const signed = imp.direction === "decrease" ? -mag : mag;
        companiesWithUpwardFacts.add(companyId);
        upwardSettledRevenueByCompanyId.set(
          companyId,
          (upwardSettledRevenueByCompanyId.get(companyId) ?? 0n) + signed
        );
      }
    }

    const companies: CompanySubledgerRow[] = [];
    for (const company of includedCompanies) {
      const physical = physicalAccountByCompanyId.get(company.id);
      const view = await this.operatingProjection.getCompanyView(actorUserId, {
        companyEntityId: company.id,
        numericProtocolVersion: 2
      });

      const upwardSettledRevenueCents = companiesWithUpwardFacts.has(company.id)
        ? (upwardSettledRevenueByCompanyId.get(company.id) ?? 0n)
        : resolveViewFallbackInternalReceivableCents(view);
      const confirmedRevenueCents =
        decimalOrStringToCents(view.operating.confirmedIncomeYuan) +
        upwardSettledRevenueCents;
      const nonOperatingIncomeCents = decimalOrStringToCents(
        view.operating.nonOperatingIncomeYuan
      );
      const confirmedCostCents =
        view.operating.confirmedCostYuan !== null
          ? decimalOrStringToCents(view.operating.confirmedCostYuan)
          : null;
      const operatingProfitCents =
        confirmedCostCents !== null &&
        view.profitAndLoss.currentOperatingProfitYuan !== null
          ? decimalOrStringToCents(view.profitAndLoss.currentOperatingProfitYuan) +
            upwardSettledRevenueCents
          : null;
      const unpaidPayableCents =
        view.operating.payableCents !== null ? BigInt(view.operating.payableCents) : null;
      const invoicedCents = invoicedByCompanyId.get(company.id) ?? 0n;
      const uninvoicedCents =
        confirmedCostCents !== null ? maxZero(confirmedCostCents - invoicedCents) : null;
      const netInterCompanyReceivableCents =
        netInterCompanyReceivableByCompanyId.get(company.id) ?? 0n;
      const dataIncomplete =
        !view.integrity.moneyComplete ||
        confirmedCostCents === null ||
        operatingProfitCents === null ||
        unpaidPayableCents === null;

      companies.push({
        companyId: company.id,
        companyName: company.name,
        isActive: (company as { isActive?: boolean }).isActive !== false,
        registeredBalanceYuan:
          physical && physical.confirmedBalanceYuan !== null
            ? centsToYuan(decimalOrStringToCents(physical.confirmedBalanceYuan))
            : null,
        asOfDate: physical?.asOfDate ?? null,
        confirmedRevenueYuan: centsToYuan(confirmedRevenueCents),
        nonOperatingIncomeYuan: centsToYuan(nonOperatingIncomeCents),
        confirmedCostYuan:
          confirmedCostCents !== null ? centsToYuan(confirmedCostCents) : null,
        operatingProfitYuan:
          operatingProfitCents !== null ? centsToYuan(operatingProfitCents) : null,
        unpaidPayableYuan:
          unpaidPayableCents !== null ? centsToYuan(unpaidPayableCents) : null,
        invoicedYuan: centsToYuan(invoicedCents),
        uninvoicedYuan:
          uninvoicedCents !== null ? centsToYuan(uninvoicedCents) : null,
        netInterCompanyReceivableYuan: centsToYuan(netInterCompanyReceivableCents),
        dataIncomplete
      });
    }

    return {
      generatedAt: now.toISOString(),
      companies,
      matrix,
      netPairs
    };
  }

  async exportCompaniesMatrixExcel(
    actorUserId: string,
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<BuiltFinanceReportWorkbook> {
    const now = options?.now ?? new Date();
    const report = await this.getCompaniesMatrixReport(actorUserId, now);
    return this.finalizeExcelExport(
      actorUserId,
      () => buildCompaniesMatrixWorkbookBuffer(report, now),
      {
        auditAction: "finance_reports.companies_matrix.export",
        businessType: "finance_report_companies_matrix",
        targetLabel: `公司主体分账与法人往来矩阵表（${report.companies.length} 家公司）`,
        metadata: {
          companyCount: report.companies.length,
          matrixEdgeCount: report.matrix.length,
          netPairCount: report.netPairs.length
        }
      },
      options?.watermarkActor
    );
  }

  // ==========================================================================
  // 4. 《公司日常管理费用与财务费用损益总表》
  // ==========================================================================

  async getCompanyOverheadReport(
    actorUserId: string,
    query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto(),
    now = new Date()
  ): Promise<CompanyOverheadReportResponse> {
    const { report } = await this.computeCompanyOverheadReport(actorUserId, query, now);
    return report;
  }

  private async computeCompanyOverheadReport(
    actorUserId: string,
    query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto(),
    now = new Date()
  ): Promise<{ report: CompanyOverheadReportResponse; allItems: CompanyOverheadItem[] }> {
    const { year, month } = parseOverheadPeriod(query, now);

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.authorizeRead(tx, actorUserId);

      const [
        companies,
        expenseClaims,
        generalProcurements,
        bankFees,
        cashReturns,
        writeOffs,
        nonOperatingIncomes,
        companyHistoryExpenseFacts,
        nonProjectOfflineBackfills
      ] = await Promise.all([
        tx.companyEntity.findMany({ select: { id: true, name: true } }),
        typeof tx.expenseClaim?.findMany === "function"
          ? tx.expenseClaim.findMany({
              where: {
                projectId: null,
                claimType: { in: ["reimbursement", "incidental_expense"] },
                status: { in: [...CONFIRMED_EXPENSE_CLAIM_STATUSES] },
                voidedAt: null
              },
              select: {
                id: true,
                code: true,
                claimType: true,
                actualPurchaseBatchId: true,
                generalProcurementId: true,
                spotProcurementId: true,
                linkedProcurementKind: true,
                companyEntityId: true,
                companyEntityNameSnapshot: true,
                paymentSubjectNameSnapshot: true,
                applicantNameSnapshot: true,
                reason: true,
                requestedAmountCents: true,
                requestedAmountYuan: true,
                loanOffsetAmountCents: true,
                fundedAmountCents: true,
                voidedRemainingAmountCents: true,
                approvedAt: true,
                updatedAt: true,
                createdAt: true
              }
            })
          : Promise.resolve([]),
        typeof tx.generalProcurement?.findMany === "function"
          ? tx.generalProcurement.findMany({
              where: {
                projectId: null,
                status: { in: [...CONFIRMED_GENERAL_PROCUREMENT_STATUSES] }
              },
              select: {
                id: true,
                code: true,
                status: true,
                requestProtocolVersion: true,
                category: true,
                reason: true,
                companyEntityId: true,
                companyNameSnapshot: true,
                requestedAmountCents: true,
                estimatedAmount: true,
                archivedAt: true,
                closedAt: true,
                updatedAt: true,
                createdAt: true
              }
            })
          : Promise.resolve([]),
        // 表 4 为期间损益视角（非期初后现金流水视角），与公司历史费用 / 线下已付补录保持一致，
        // 核对日前后已确认且未冲销的银行手续费、混池回流手续费、营业外收入均按实际发生日期归入损益统计。
        typeof tx.bankFeeRegistration?.findMany === "function"
          ? tx.bankFeeRegistration.findMany({
              where: {
                status: "confirmed",
                reversedAt: null
              },
              select: {
                id: true,
                code: true,
                status: true,
                reversedAt: true,
                entryMode: true,
                feeCategory: true,
                accountNameSnapshot: true,
                sourceBusinessCodeSnapshot: true,
                amountCents: true,
                occurredOn: true,
                note: true
              }
            })
          : Promise.resolve([]),
        typeof tx.projectCashReturnRegistration?.findMany === "function"
          ? tx.projectCashReturnRegistration.findMany({
              where: {
                attributionScope: "company_pool",
                projectId: null,
                status: "confirmed",
                reversedAt: null
              },
              select: {
                id: true,
                code: true,
                status: true,
                reversedAt: true,
                linkedCompanyNameSnapshot: true,
                counterpartyName: true,
                handlingFeeAmountCents: true,
                receivedOn: true,
                note: true
              }
            })
          : Promise.resolve([]),
        typeof tx.outboundLoanWriteOff?.findMany === "function"
          ? tx.outboundLoanWriteOff.findMany({
              where: {
                projectId: null,
                status: "approved"
              },
              select: {
                id: true,
                code: true,
                outboundLoanId: true,
                borrowerNameSnapshot: true,
                sourceCompanyEntityId: true,
                amountYuan: true,
                reason: true,
                approvedAt: true,
                createdAt: true
              }
            })
          : Promise.resolve([]),
        typeof tx.nonOperatingIncomeRegistration?.findMany === "function"
          ? tx.nonOperatingIncomeRegistration.findMany({
              where: {
                projectId: null,
                status: "confirmed",
                reversedAt: null
              },
              select: {
                id: true,
                code: true,
                status: true,
                reversedAt: true,
                incomeCategory: true,
                accountNameSnapshot: true,
                payerName: true,
                amountCents: true,
                receivedOn: true,
                note: true
              }
            })
          : Promise.resolve([]),
        typeof tx.companyHistoryExpenseFact?.findMany === "function"
          ? tx.companyHistoryExpenseFact.findMany({
              select: {
                id: true,
                entryKind: true,
                adjustsFactId: true,
                businessRef: true,
                companyEntityId: true,
                companyNameSnapshot: true,
                occurredAt: true,
                costCategoryCode: true,
                costCents: true,
                valuesSnapshot: true
              }
            })
          : Promise.resolve([]),
        typeof tx.offlinePaidBackfillRecord?.findMany === "function"
          ? tx.offlinePaidBackfillRecord.findMany({
              where: {
                projectId: null,
                status: "confirmed",
                reversedAt: null,
                OR: [
                  { businessType: { not: "employee_loan" } },
                  {
                    businessType: "employee_loan",
                    loanOffsetAmountCents: { gt: 0n }
                  }
                ]
              },
              select: {
                id: true,
                code: true,
                status: true,
                reversedAt: true,
                projectId: true,
                businessType: true,
                loanOffsetStatus: true,
                loanOffsetAmountCents: true,
                accountNameSnapshot: true,
                companyEntityId: true,
                payeeName: true,
                summary: true,
                paidOn: true,
                paidAmountCents: true
              }
            })
          : Promise.resolve([])
      ]);

      const companyNameById = new Map(companies.map((c) => [c.id, c.name]));

      // Load procurement links, actual purchase batches (ONLY status="cost_confirmed"), and expense payment refunds
      const claimIds = expenseClaims.map((c) => c.id);
      const gpIds = generalProcurements.map((g) => g.id);

      const [claimProcLinks, claimExecutions, gpBatches] = await Promise.all([
        claimIds.length && typeof tx.expenseClaimProcurementLink?.findMany === "function"
          ? tx.expenseClaimProcurementLink.findMany({
              where: {
                expenseClaimId: { in: claimIds },
                procurementKind: "general",
                releasedAt: null
              },
              select: { expenseClaimId: true, generalProcurementId: true }
            })
          : Promise.resolve([]),
        claimIds.length && typeof tx.expenseClaimPaymentExecution?.findMany === "function"
          ? tx.expenseClaimPaymentExecution.findMany({
              where: { expenseClaimId: { in: claimIds }, status: "confirmed" },
              select: { id: true, expenseClaimId: true }
            })
          : Promise.resolve([]),
        gpIds.length && typeof tx.actualPurchaseBatch?.findMany === "function"
          ? tx.actualPurchaseBatch.findMany({
              where: {
                kind: "general",
                procurementId: { in: gpIds },
                status: "cost_confirmed"
              },
              select: {
                id: true,
                procurementId: true,
                status: true,
                supplierName: true,
                effectiveTotalAmountCents: true,
                costConfirmedAt: true,
                createdAt: true
              }
            })
          : Promise.resolve([])
      ]);

      const claimExecIds = claimExecutions.map((e) => e.id);
      const claimRefunds =
        claimExecIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
          ? await tx.paymentExecutionRefund.findMany({
              where: { expenseClaimPaymentExecutionId: { in: claimExecIds } },
              select: { expenseClaimPaymentExecutionId: true, amountCents: true }
            })
          : [];

      const claimIdByExecId = new Map(claimExecutions.map((e) => [e.id, e.expenseClaimId]));
      const refundByClaimId = new Map<string, bigint>();
      for (const ref of claimRefunds) {
        const cid = ref.expenseClaimPaymentExecutionId
          ? claimIdByExecId.get(ref.expenseClaimPaymentExecutionId)
          : undefined;
        if (!cid) continue;
        refundByClaimId.set(cid, (refundByClaimId.get(cid) ?? 0n) + ref.amountCents);
      }

      const gpIdsByClaimId = new Map<string, Set<string>>();
      const linkedClaimsByGpId = new Map<string, typeof expenseClaims>();
      const claimById = new Map(expenseClaims.map((c) => [c.id, c]));

      for (const link of claimProcLinks) {
        if (!link.generalProcurementId) continue;
        const set = gpIdsByClaimId.get(link.expenseClaimId) ?? new Set<string>();
        set.add(link.generalProcurementId);
        gpIdsByClaimId.set(link.expenseClaimId, set);

        const claim = claimById.get(link.expenseClaimId);
        if (claim) {
          const list = linkedClaimsByGpId.get(link.generalProcurementId) ?? [];
          if (!list.some((item) => item.id === claim.id)) list.push(claim);
          linkedClaimsByGpId.set(link.generalProcurementId, list);
        }
      }
      for (const claim of expenseClaims) {
        if (claim.generalProcurementId) {
          const set = gpIdsByClaimId.get(claim.id) ?? new Set<string>();
          set.add(claim.generalProcurementId);
          gpIdsByClaimId.set(claim.id, set);

          const list = linkedClaimsByGpId.get(claim.generalProcurementId) ?? [];
          if (!list.some((item) => item.id === claim.id)) list.push(claim);
          linkedClaimsByGpId.set(claim.generalProcurementId, list);
        }
      }

      // 仅保留 status === "cost_confirmed" 的实采批次（排除未确认的 recorded / voided）
      const batchesByGpId = new Map<string, typeof gpBatches>();
      for (const batch of gpBatches) {
        if (batch.status !== undefined && batch.status !== "cost_confirmed") continue;
        const list = batchesByGpId.get(batch.procurementId) ?? [];
        list.push(batch);
        batchesByGpId.set(batch.procurementId, list);
      }

      const claimNetCents = (claim: (typeof expenseClaims)[number]): bigint => {
        const gross =
          claim.requestedAmountYuan !== null && claim.requestedAmountYuan !== undefined
            ? decimalOrStringToCents(claim.requestedAmountYuan)
            : claim.requestedAmountCents;
        const voidedRemaining =
          (claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n;
        const refunded = refundByClaimId.get(claim.id) ?? 0n;
        if (voidedRemaining > 0n) {
          const loanOffset =
            (claim as { loanOffsetAmountCents?: bigint | null }).loanOffsetAmountCents ?? 0n;
          const funded = (claim as { fundedAmountCents?: bigint | null }).fundedAmountCents;
          return typeof funded === "bigint"
            ? loanOffset + maxZero(funded - refunded)
            : maxZero(gross - voidedRemaining);
        }
        return maxZero(gross - refunded);
      };

      // Initialize monthly buckets (12 months for full year, or 1 month if filtered)
      const monthNumbers =
        month !== null ? [month] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
      const monthBuckets = new Map<string, MutableOverheadMonth>();
      for (const m of monthNumbers) {
        const key = `${year}-${String(m).padStart(2, "0")}`;
        monthBuckets.set(key, {
          month: key,
          reimbursementExpenseCents: 0n,
          employeeReimbursementOnlyCents: 0n,
          companyHistoryAndBackfillCents: 0n,
          generalProcurementCents: 0n,
          bankFeeCents: 0n,
          cashReturnFeeCents: 0n,
          badDebtLossCents: 0n,
          nonOperatingIncomeCents: 0n
        });
      }

      const allItems: CompanyOverheadItem[] = [];

      const recordItem = (input: {
        id: string;
        occurredOn: string;
        field:
          | "reimbursementExpenseCents"
          | "generalProcurementCents"
          | "bankFeeCents"
          | "cashReturnFeeCents"
          | "badDebtLossCents"
          | "nonOperatingIncomeCents";
        subField?: "employeeReimbursementOnlyCents" | "companyHistoryAndBackfillCents";
        category: string;
        categoryLabel: string;
        companyOrAccountName: string;
        summary: string;
        amountCents: bigint;
        direction: "expense" | "income";
        detailPath: string | null;
      }) => {
        if (input.amountCents <= 0n) return;
        if (!isDateInPeriod(input.occurredOn, year, month)) return;
        const monthKey = input.occurredOn.slice(0, 7);
        const bucket = monthBuckets.get(monthKey);
        if (!bucket) return;
        bucket[input.field] += input.amountCents;
        if (input.subField) {
          bucket[input.subField] += input.amountCents;
        }
        allItems.push({
          id: input.id,
          occurredOn: input.occurredOn,
          category: input.category,
          categoryLabel: input.categoryLabel,
          companyOrAccountName: input.companyOrAccountName,
          summary: input.summary,
          amountYuan: centsToYuan(input.amountCents),
          direction: input.direction,
          detailPath: input.detailPath
        });
      };

      // 4A. 无项目员工报销（严格排除已关联实采批次或综合采购的报销，彻底根治双算！）
      const handledClaimIds = new Set<string>();
      for (const claim of expenseClaims) {
        if (claim.actualPurchaseBatchId) {
          // 绑定实际采购批次的垫付报销成本只按批次确认计入，绝不在报销流重复计入
          handledClaimIds.add(claim.id);
          continue;
        }
        const isGeneralProcurementLinked =
          Boolean(claim.generalProcurementId) ||
          claim.linkedProcurementKind === "general" ||
          gpIdsByClaimId.has(claim.id);
        if (isGeneralProcurementLinked) continue;
        handledClaimIds.add(claim.id);
        const amountCents = claimNetCents(claim);
        const occurredOn = chinaDateOnly(claim.approvedAt ?? claim.updatedAt ?? claim.createdAt);
        const companyName =
          claim.paymentSubjectNameSnapshot?.trim() ||
          claim.companyEntityNameSnapshot?.trim() ||
          (claim.companyEntityId ? companyNameById.get(claim.companyEntityId) : undefined) ||
          "公司统筹";
        recordItem({
          id: claim.id,
          occurredOn,
          field: "reimbursementExpenseCents",
          subField: "employeeReimbursementOnlyCents",
          category: "reimbursement_expense",
          categoryLabel:
            claim.claimType === "incidental_expense" ? "公司直接费用付款" : "无项目员工报销",
          companyOrAccountName: companyName,
          summary: `${claim.code} · ${claim.applicantNameSnapshot} · ${claim.reason}`,
          amountCents,
          direction: "expense",
          detailPath: `/费用与报销/${encodeURIComponent(claim.id)}`
        });
      }

      // 4A-2. 公司历史日常费用（排除已被 reversal 冲销的原/替代记录及 reversal 负记录自身，避免重复计入）
      const reversedHistoryFactIds = new Set(
        companyHistoryExpenseFacts
          .filter((fact) => fact.entryKind === "reversal" && fact.adjustsFactId)
          .map((fact) => fact.adjustsFactId as string)
      );
      for (const fact of companyHistoryExpenseFacts) {
        if (fact.entryKind === "reversal" || reversedHistoryFactIds.has(fact.id)) continue;
        const snapshot =
          fact.valuesSnapshot &&
          typeof fact.valuesSnapshot === "object" &&
          !Array.isArray(fact.valuesSnapshot)
            ? (fact.valuesSnapshot as Record<string, unknown>)
            : {};
        const sourceDescription =
          typeof snapshot.sourceDescription === "string" ? snapshot.sourceDescription.trim() : "";
        const occurredOn = chinaDateOnly(fact.occurredAt);
        const companyName =
          fact.companyNameSnapshot?.trim() ||
          companyNameById.get(fact.companyEntityId) ||
          "公司统筹";
        recordItem({
          id: fact.id,
          occurredOn,
          field: "reimbursementExpenseCents",
          subField: "companyHistoryAndBackfillCents",
          category: "company_history_expense",
          categoryLabel: "公司历史日常费用",
          companyOrAccountName: companyName,
          summary: sourceDescription
            ? `${fact.businessRef} · ${sourceDescription}`
            : `${fact.businessRef} · 历史日常费用`,
          amountCents: fact.costCents,
          direction: "expense",
          detailPath: "/历史费用核实入账"
        });
      }

      // 4A-3. 无项目线下已付补录：
      // 非借款类全额入费用；无项目员工暂支（employee_loan）仅纳入已线下凭票冲抵金额（loanOffsetAmountCents），
      // 剩余未冲抵暂支与现金退回部分不计费用，且线下凭票冲抵不会生成线上 ExpenseClaim，杜绝与 4A 双算。
      for (const backfill of nonProjectOfflineBackfills) {
        if (
          backfill.projectId !== null ||
          backfill.status !== "confirmed" ||
          backfill.reversedAt !== null
        ) {
          continue;
        }
        const isEmployeeLoan = backfill.businessType === "employee_loan";
        const effectiveAmountCents = isEmployeeLoan
          ? (backfill.loanOffsetAmountCents ?? 0n)
          : backfill.paidAmountCents;
        if (effectiveAmountCents <= 0n) {
          continue;
        }
        const categoryLabel = isEmployeeLoan
          ? "线下补录暂支凭票冲抵"
          : backfill.businessType === "incidental_expense"
            ? "线下补录公司费用"
            : backfill.businessType === "expense_reimbursement"
              ? "线下补录员工报销"
              : backfill.businessType === "spot_procurement_payment"
                ? "线下补录零星采购"
                : "线下补录公司费用";
        const companyName =
          (backfill.companyEntityId ? companyNameById.get(backfill.companyEntityId) : undefined) ||
          backfill.accountNameSnapshot?.trim() ||
          "公司统筹";
        recordItem({
          id: backfill.id,
          occurredOn: backfill.paidOn,
          field: "reimbursementExpenseCents",
          subField: "companyHistoryAndBackfillCents",
          category: "offline_paid_backfill_expense",
          categoryLabel,
          companyOrAccountName: companyName,
          summary: `${backfill.code} · ${backfill.payeeName} · ${backfill.summary}`,
          amountCents: effectiveAmountCents,
          direction: "expense",
          detailPath: `/线下已付补录/${encodeURIComponent(backfill.id)}`
        });
      }

      // 4B. 无项目综合采购（cost_confirmed 批次实采 > 关联报销实额 > V1 归档额；空办结 V2 不按估算额虚增）
      const gpIdSet = new Set(gpIds);
      for (const gp of generalProcurements) {
        const batches = batchesByGpId.get(gp.id) ?? [];
        const linkedClaims = (linkedClaimsByGpId.get(gp.id) ?? []).filter(
          (c) => !c.actualPurchaseBatchId
        );

        const companyName =
          gp.companyNameSnapshot?.trim() ||
          (gp.companyEntityId ? companyNameById.get(gp.companyEntityId) : undefined) ||
          "公司统筹";

        if (batches.length) {
          for (const c of linkedClaims) handledClaimIds.add(c.id);
          for (const batch of batches) {
            const occurredOn = chinaDateOnly(batch.costConfirmedAt ?? batch.createdAt);
            recordItem({
              id: batch.id,
              occurredOn,
              field: "generalProcurementCents",
              category: "general_procurement",
              categoryLabel: "无项目综合采购",
              companyOrAccountName: companyName,
              summary: `${gp.code} · ${batch.supplierName} · ${gp.reason}`,
              amountCents: batch.effectiveTotalAmountCents,
              direction: "expense",
              detailPath: `/综合采购申请/${encodeURIComponent(gp.id)}`
            });
          }
        } else if (linkedClaims.length) {
          for (const claim of linkedClaims) {
            // 多张综合采购单合并关联同一张报销单时，按 claim.id 全局去重只计入一次
            if (handledClaimIds.has(claim.id)) continue;
            handledClaimIds.add(claim.id);
            const occurredOn = chinaDateOnly(
              claim.approvedAt ?? claim.updatedAt ?? claim.createdAt
            );
            recordItem({
              id: claim.id,
              occurredOn,
              field: "generalProcurementCents",
              category: "general_procurement",
              categoryLabel: "无项目综合采购",
              companyOrAccountName: companyName,
              summary: `${gp.code}（报销 ${claim.code}）· ${gp.reason}`,
              amountCents: claimNetCents(claim),
              direction: "expense",
              detailPath: `/费用与报销/${encodeURIComponent(claim.id)}`
            });
          }
        } else if (gp.status === "archived" && (gp.requestProtocolVersion ?? 1) < 2) {
          // 仅历史 V1 archived 单据按归档金额兜底；无批次且无关联报销的 V2 空办结（closed）绝不按 estimatedAmount 虚增
          const amountCents =
            gp.requestedAmountCents ?? decimalOrStringToCents(gp.estimatedAmount);
          const occurredOn = chinaDateOnly(
            gp.archivedAt ?? gp.closedAt ?? gp.updatedAt ?? gp.createdAt
          );
          recordItem({
            id: gp.id,
            occurredOn,
            field: "generalProcurementCents",
            category: "general_procurement",
            categoryLabel: "无项目综合采购",
            companyOrAccountName: companyName,
            summary: `${gp.code} · ${gp.reason}`,
            amountCents,
            direction: "expense",
            detailPath: `/综合采购申请/${encodeURIComponent(gp.id)}`
          });
        }
      }

      // Orphan general-procurement-linked expense claims:
      // 严禁把跨项目（projectId !== null）或未确认状态（非 CONFIRMED_GENERAL_PROCUREMENT_STATUSES）的综合采购误算进公司日常综合采购
      const orphanClaims = expenseClaims.filter(
        (claim) => !handledClaimIds.has(claim.id) && !claim.actualPurchaseBatchId
      );
      const orphanMissingGpIds = [
        ...new Set(
          orphanClaims.flatMap((claim) => {
            const ids = [...(gpIdsByClaimId.get(claim.id) ?? [])];
            if (claim.generalProcurementId) ids.push(claim.generalProcurementId);
            return ids.filter((id) => !gpIdSet.has(id));
          })
        )
      ];
      const orphanGps =
        orphanMissingGpIds.length && typeof tx.generalProcurement?.findMany === "function"
          ? await tx.generalProcurement.findMany({
              where: { id: { in: orphanMissingGpIds } },
              select: { id: true, projectId: true, status: true }
            })
          : [];
      const orphanGpById = new Map(orphanGps.map((g) => [g.id, g]));

      for (const claim of orphanClaims) {
        const linkedGpIds = [
          ...new Set([
            ...(gpIdsByClaimId.get(claim.id) ?? []),
            ...(claim.generalProcurementId ? [claim.generalProcurementId] : [])
          ])
        ];
        if (linkedGpIds.length > 0) {
          // 若关联采购单属于具体项目或尚未进入已确认采购状态，则排除出公司级日常综合采购
          const hasDisqualifyingGp = linkedGpIds.some((id) => {
            const gpRow = orphanGpById.get(id);
            if (!gpRow) return true;
            if (gpRow.projectId !== null) return true;
            return !(CONFIRMED_GENERAL_PROCUREMENT_STATUSES as readonly string[]).includes(
              gpRow.status
            );
          });
          if (hasDisqualifyingGp) continue;
        }
        const amountCents = claimNetCents(claim);
        const occurredOn = chinaDateOnly(claim.approvedAt ?? claim.updatedAt ?? claim.createdAt);
        const companyName =
          claim.paymentSubjectNameSnapshot?.trim() ||
          claim.companyEntityNameSnapshot?.trim() ||
          "公司统筹";
        recordItem({
          id: claim.id,
          occurredOn,
          field: "generalProcurementCents",
          category: "general_procurement",
          categoryLabel: "无项目综合采购",
          companyOrAccountName: companyName,
          summary: `${claim.code} · ${claim.reason}`,
          amountCents,
          direction: "expense",
          detailPath: `/费用与报销/${encodeURIComponent(claim.id)}`
        });
      }

      // 4C. 公司银行手续费（全部已确认且未冲销，含随单与独立，统一期间损益口径含核对日前历史补录）
      for (const fee of bankFees) {
        if (
          (fee.status !== undefined && fee.status !== "confirmed") ||
          (fee.reversedAt !== undefined && fee.reversedAt !== null)
        ) {
          continue;
        }
        const feeLabel = bankFeeCategoryLabel(fee.feeCategory);
        const modeTag = fee.entryMode === "attached_to_payment" ? "随单扣费" : "独立登记";
        const refText = fee.sourceBusinessCodeSnapshot
          ? `（关联 ${fee.sourceBusinessCodeSnapshot}）`
          : "";
        recordItem({
          id: fee.id,
          occurredOn: fee.occurredOn,
          field: "bankFeeCents",
          category: "bank_fee",
          categoryLabel: "公司银行手续费",
          companyOrAccountName: fee.accountNameSnapshot,
          summary: `${fee.code} · ${feeLabel} · ${modeTag}${refText}${fee.note ? ` · ${fee.note}` : ""}`,
          amountCents: fee.amountCents,
          direction: "expense",
          detailPath: "/资金账户"
        });
      }

      // 4D. 无项目混池现金回流手续费（统一期间损益口径，含核对日前已确认回流）
      for (const cr of cashReturns) {
        if (
          (cr.status !== undefined && cr.status !== "confirmed") ||
          (cr.reversedAt !== undefined && cr.reversedAt !== null) ||
          cr.handlingFeeAmountCents <= 0n
        ) {
          continue;
        }
        recordItem({
          id: cr.id,
          occurredOn: cr.receivedOn,
          field: "cashReturnFeeCents",
          category: "cash_return_fee",
          categoryLabel: "混池现金回流手续费",
          companyOrAccountName: cr.linkedCompanyNameSnapshot?.trim() || "公共现金 / 公司统筹池",
          summary: `${cr.code} · ${cr.counterpartyName?.trim() || "混池现金回流"}${cr.note ? ` · ${cr.note}` : ""}`,
          amountCents: cr.handlingFeeAmountCents,
          direction: "expense",
          detailPath: "/资金账户"
        });
      }

      // 4E. 无项目坏账核销损失
      for (const wo of writeOffs) {
        const amountCents = decimalOrStringToCents(wo.amountYuan);
        const occurredOn = chinaDateOnly(wo.approvedAt ?? wo.createdAt);
        const companyName =
          (wo.sourceCompanyEntityId ? companyNameById.get(wo.sourceCompanyEntityId) : undefined) ||
          "公司统筹";
        recordItem({
          id: wo.id,
          occurredOn,
          field: "badDebtLossCents",
          category: "bad_debt_loss",
          categoryLabel: "无项目坏账核销损失",
          companyOrAccountName: companyName,
          summary: `${wo.code} · ${wo.borrowerNameSnapshot} · ${wo.reason}`,
          amountCents,
          direction: "expense",
          detailPath: `/借款总台账/对外出借/${encodeURIComponent(wo.outboundLoanId)}`
        });
      }

      // 4F. 无项目营业外收入（统一期间损益口径，含核对日前已确认入账）
      for (const inc of nonOperatingIncomes) {
        if (
          (inc.status !== undefined && inc.status !== "confirmed") ||
          (inc.reversedAt !== undefined && inc.reversedAt !== null)
        ) {
          continue;
        }
        const catLabel = nonOperatingIncomeCategoryLabel(inc.incomeCategory);
        recordItem({
          id: inc.id,
          occurredOn: inc.receivedOn,
          field: "nonOperatingIncomeCents",
          category: "non_operating_income",
          categoryLabel: "公司营业外收入",
          companyOrAccountName: inc.accountNameSnapshot,
          summary: `${inc.code} · ${catLabel} · ${inc.payerName}${inc.note ? ` · ${inc.note}` : ""}`,
          amountCents: inc.amountCents,
          direction: "income",
          detailPath: "/资金账户"
        });
      }

      // Finalize monthlyRows and summary (strictly using bigint cents)
      let sumReimbursement = 0n;
      let sumEmployeeReimbursementOnly = 0n;
      let sumCompanyHistoryAndBackfill = 0n;
      let sumGeneralProcurement = 0n;
      let sumBankFee = 0n;
      let sumCashReturnFee = 0n;
      let sumBadDebtLoss = 0n;
      let sumNonOperatingIncome = 0n;

      const monthlyRows: CompanyOverheadMonthlyRow[] = [];
      for (const bucket of monthBuckets.values()) {
        const totalExpense =
          bucket.reimbursementExpenseCents +
          bucket.generalProcurementCents +
          bucket.bankFeeCents +
          bucket.cashReturnFeeCents +
          bucket.badDebtLossCents;
        const netOverhead = totalExpense - bucket.nonOperatingIncomeCents;

        sumReimbursement += bucket.reimbursementExpenseCents;
        sumEmployeeReimbursementOnly += bucket.employeeReimbursementOnlyCents;
        sumCompanyHistoryAndBackfill += bucket.companyHistoryAndBackfillCents;
        sumGeneralProcurement += bucket.generalProcurementCents;
        sumBankFee += bucket.bankFeeCents;
        sumCashReturnFee += bucket.cashReturnFeeCents;
        sumBadDebtLoss += bucket.badDebtLossCents;
        sumNonOperatingIncome += bucket.nonOperatingIncomeCents;

        monthlyRows.push({
          month: bucket.month,
          reimbursementExpenseYuan: centsToYuan(bucket.reimbursementExpenseCents),
          employeeReimbursementOnlyYuan: centsToYuan(bucket.employeeReimbursementOnlyCents),
          companyHistoryAndBackfillYuan: centsToYuan(bucket.companyHistoryAndBackfillCents),
          generalProcurementYuan: centsToYuan(bucket.generalProcurementCents),
          bankFeeYuan: centsToYuan(bucket.bankFeeCents),
          cashReturnFeeYuan: centsToYuan(bucket.cashReturnFeeCents),
          badDebtLossYuan: centsToYuan(bucket.badDebtLossCents),
          totalOverheadExpenseYuan: centsToYuan(totalExpense),
          nonOperatingIncomeYuan: centsToYuan(bucket.nonOperatingIncomeCents),
          netCompanyOverheadYuan: centsToYuan(netOverhead)
        });
      }

      const totalOverheadExpense =
        sumReimbursement +
        sumGeneralProcurement +
        sumBankFee +
        sumCashReturnFee +
        sumBadDebtLoss;
      const netCompanyOverhead = totalOverheadExpense - sumNonOperatingIncome;

      allItems.sort((a, b) => {
        if (a.occurredOn !== b.occurredOn) {
          return a.occurredOn < b.occurredOn ? 1 : -1;
        }
        return a.id < b.id ? 1 : -1;
      });

      const report: CompanyOverheadReportResponse = {
        generatedAt: now.toISOString(),
        year,
        month,
        summary: {
          reimbursementExpenseYuan: centsToYuan(sumReimbursement),
          employeeReimbursementOnlyYuan: centsToYuan(sumEmployeeReimbursementOnly),
          companyHistoryAndBackfillYuan: centsToYuan(sumCompanyHistoryAndBackfill),
          generalProcurementYuan: centsToYuan(sumGeneralProcurement),
          bankFeeYuan: centsToYuan(sumBankFee),
          cashReturnFeeYuan: centsToYuan(sumCashReturnFee),
          badDebtLossYuan: centsToYuan(sumBadDebtLoss),
          totalOverheadExpenseYuan: centsToYuan(totalOverheadExpense),
          nonOperatingIncomeYuan: centsToYuan(sumNonOperatingIncome),
          netCompanyOverheadYuan: centsToYuan(netCompanyOverhead)
        },
        monthlyRows,
        recentItems: allItems.slice(0, MAX_OVERHEAD_RECENT_ITEMS),
        totalItemCount: allItems.length,
        recentItemsTruncated: allItems.length > MAX_OVERHEAD_RECENT_ITEMS
      };

      return { report, allItems };
    });
  }

  async exportCompanyOverheadExcel(
    actorUserId: string,
    query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto(),
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<BuiltFinanceReportWorkbook> {
    const now = options?.now ?? new Date();
    const { report, allItems } = await this.computeCompanyOverheadReport(actorUserId, query, now);
    // Excel Sheet 2 导出全量明细（不截断 200 条），确保 Sheet 2 求和 ≡ Sheet 1 合计
    const fullExportReport: CompanyOverheadReportResponse = {
      ...report,
      recentItems: allItems
    };
    return this.finalizeExcelExport(
      actorUserId,
      () => buildCompanyOverheadWorkbookBuffer(fullExportReport, now),
      {
        auditAction: "finance_reports.company_overhead.export",
        businessType: "finance_report_company_overhead",
        targetLabel: `公司日常管理费用与财务费用损益总表（${report.year}${report.month ? `-${String(report.month).padStart(2, "0")}` : "年"}）`,
        metadata: {
          year: report.year,
          month: report.month,
          totalOverheadExpenseYuan: report.summary.totalOverheadExpenseYuan,
          netCompanyOverheadYuan: report.summary.netCompanyOverheadYuan,
          totalItemCount: allItems.length
        }
      },
      options?.watermarkActor
    );
  }

  // ==========================================================================
  // Shared Authorization & Export Plumbing
  // ==========================================================================

  private async authorizeRead(
    tx: Prisma.TransactionClient,
    actorUserId: string
  ): Promise<RoleKey[]> {
    let roles: RoleKey[];
    try {
      roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      throw new ForbiddenException("当前账号缺少查看财务决策总表的岗位权限");
    }
    if (!roles.some((role) => FINANCE_REPORTS_READ_ROLE_KEYS.includes(role))) {
      throw new ForbiddenException("当前岗位无权查阅老板核心财务决策总表");
    }
    return roles;
  }

  private async finalizeExcelExport(
    actorUserId: string,
    buildRaw: () => Promise<BuiltFinanceReportWorkbook>,
    audit: {
      auditAction: string;
      businessType: string;
      targetLabel: string;
      metadata: Record<string, unknown>;
    },
    watermarkActor?: WatermarkActor
  ): Promise<BuiltFinanceReportWorkbook> {
    const built = await excelExportConcurrencyGate.run(async () => {
      const raw = await buildRaw();
      const buffer = await this.applyWatermarkIfConfigured(
        raw.buffer,
        actorUserId,
        watermarkActor
      );
      return {
        buffer,
        fileName: raw.fileName,
        exportedRows: raw.exportedRows
      };
    });

    if (this.auditLog) {
      await this.auditLog.record(this.prisma, {
        actorUserId,
        action: audit.auditAction,
        businessType: audit.businessType,
        metadata: {
          ...audit.metadata,
          exportedRows: built.exportedRows
        }
      });
    }

    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId,
        fileCount: 1,
        totalBytes: built.buffer.length,
        source: "ledger_export",
        targetLabel: audit.targetLabel
      })
      .catch(() => undefined);

    return built;
  }

  private async applyWatermarkIfConfigured(
    buffer: Buffer,
    actorUserId: string | null | undefined,
    watermarkActor?: WatermarkActor
  ): Promise<Buffer> {
    if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false" || !buffer.length) {
      return buffer;
    }
    if (watermarkActor) {
      return applyExcelBufferWatermark(buffer, watermarkActor);
    }
    if (actorUserId) {
      return watermarkExportedExcelBuffer(this.prisma, actorUserId, buffer);
    }
    return buffer;
  }
}
