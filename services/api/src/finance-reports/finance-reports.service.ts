import {
  bankFeeCategoryLabel,
  chinaDateOnly,
  downstreamContractRelationship,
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
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { InternalBankLedgerService } from "../fund-account/internal-bank-ledger.service";
import { nonOperatingIncomeCategoryLabel } from "../fund-account/non-operating-income.dto";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { loadInboundRollingDataWithBilateralOffsets } from "../outbound-loan/inbound-bilateral-rolling-ledger";
import { loadAllOutboundLoanRollingData } from "../outbound-loan/outbound-loan-rolling-ledger";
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

export const FINANCE_REPORTS_READ_ROLE_KEYS: readonly RoleKey[] = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director"
];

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
  legacyDebtOffsetYuan: string;
  spotSupplierBalanceYuan: string;
  outboundLoanReceivableYuan: string;
  inboundAdvancePayableYuan: string;
  invoicedYuan: string;
  uninvoicedYuan: string;
  hasBilateralActivity: boolean;
}

export interface CounterpartiesReportResponse {
  generatedAt: string;
  summary: {
    counterpartyCount: number;
    totalContractAmountYuan: string;
    totalSettledYuan: string;
    totalPayableYuan?: string;
    totalRetentionWithheldYuan?: string;
    totalPaidYuan: string;
    totalUnpaidPayableYuan: string;
    totalLegacyDebtOffsetYuan: string;
    totalSpotBalanceYuan: string;
    totalOutboundLoanReceivableYuan: string;
    totalInboundAdvancePayableYuan: string;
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
}

export interface CounterpartyDetailResponse {
  counterpartyKey: string;
  counterpartyName: string;
  contracts: CounterpartyDetailContractItem[];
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
  executionMode: string;
  executionModeLabel: string;
  ownerContractAmountYuan: string | null;
  ownerSettledIncomeYuan: string;
  nonOperatingIncomeYuan: string;
  confirmedCostYuan: string;
  legacyDebtOffsetYuan: string;
  operatingProfitYuan: string;
  grossMarginPercent: string | null;
  ownerReceivedYuan: string;
  affiliateRetainedYuan: string;
  externalPaidYuan: string;
  unpaidPayableYuan: string;
  internalBankInflowYuan: string;
  internalBankOutflowYuan: string;
  internalBankNetPositionYuan: string;
  dataIncomplete: boolean;
}

export interface ProjectsOverviewReportResponse {
  generatedAt: string;
  summary: {
    projectCount: number;
    totalOwnerIncomeYuan: string;
    totalNonOperatingIncomeYuan: string;
    totalConfirmedCostYuan: string;
    totalOperatingProfitYuan: string;
    totalOwnerReceivedYuan: string;
    totalAffiliateRetainedYuan: string;
    totalExternalPaidYuan: string;
    totalUnpaidPayableYuan: string;
    totalInternalBankNetPositionYuan: string;
  };
  rows: ProjectOverviewReportRow[];
}

export interface CompanySubledgerRow {
  companyId: string;
  companyName: string;
  registeredBalanceYuan: string | null;
  asOfDate: string | null;
  confirmedRevenueYuan: string;
  confirmedCostYuan: string;
  operatingProfitYuan: string;
  unpaidPayableYuan: string;
  invoicedYuan: string;
  uninvoicedYuan: string;
  netInterCompanyReceivableYuan: string;
}

export interface InterCompanyMatrixEdge {
  debtorCompanyId: string;
  debtorCompanyName: string;
  creditorCompanyId: string;
  creditorCompanyName: string;
  transferLoanYuan: string;
  proxyPaymentYuan: string;
  outboundLoanOffsetYuan: string;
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
  throw new BadRequestException(`${fieldLabel}参数格式不正确，请传入 true 或 false`);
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
  legacyDebtOffsetCents: bigint;
  spotSupplierBalanceCents: bigint;
  outboundLoanReceivableCents: bigint;
  inboundAdvancePayableCents: bigint;
  invoicedCents: bigint;
  contracts: CounterpartyDetailContractItem[];
  legacyDebtOffsets: CounterpartyDetailResponse["legacyDebtOffsets"];
  spotBalances: CounterpartyDetailResponse["spotBalances"];
  outboundLoans: CounterpartyDetailResponse["outboundLoans"];
  inboundAdvances: CounterpartyDetailResponse["inboundAdvances"];
}

interface MutableOverheadMonth {
  month: string;
  reimbursementExpenseCents: bigint;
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
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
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
    const buckets = await this.loadCounterpartyBuckets(actorUserId);

    const rows: CounterpartySummaryRow[] = [];
    let totalContractAmountCents = 0n;
    let totalSettledCents = 0n;
    let totalPayableCents = 0n;
    let totalPaidCents = 0n;
    let totalUnpaidPayableCents = 0n;
    let totalLegacyDebtOffsetCents = 0n;
    let totalSpotBalanceCents = 0n;
    let totalOutboundLoanReceivableCents = 0n;
    let totalInboundAdvancePayableCents = 0n;
    let totalUninvoicedCents = 0n;

    const sortedBuckets = [...buckets.values()].sort((a, b) => {
      const aPaidTotal = a.paidCashCents + a.paidLoanOffsetCents;
      const bPaidTotal = b.paidCashCents + b.paidLoanOffsetCents;
      const aScore =
        absBigInt(a.payableCents - aPaidTotal) +
        absBigInt(a.outboundLoanReceivableCents) +
        absBigInt(a.inboundAdvancePayableCents) +
        absBigInt(a.spotSupplierBalanceCents);
      const bScore =
        absBigInt(b.payableCents - bPaidTotal) +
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
      const uninvoicedCents = maxZero(paidTotalCents - bucket.invoicedCents);

      const hasAnyBalance =
        unpaidPayableCents !== 0n ||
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

      totalContractAmountCents += bucket.contractAmountCents;
      totalSettledCents += bucket.settledCents;
      totalPayableCents += bucket.payableCents;
      totalPaidCents += paidTotalCents;
      totalUnpaidPayableCents += unpaidPayableCents;
      totalLegacyDebtOffsetCents += bucket.legacyDebtOffsetCents;
      totalSpotBalanceCents += bucket.spotSupplierBalanceCents;
      totalOutboundLoanReceivableCents += bucket.outboundLoanReceivableCents;
      totalInboundAdvancePayableCents += bucket.inboundAdvancePayableCents;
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
        totalContractAmountYuan: centsToYuan(totalContractAmountCents),
        totalSettledYuan: centsToYuan(totalSettledCents),
        totalPayableYuan: centsToYuan(totalPayableCents),
        totalRetentionWithheldYuan: centsToYuan(totalSettledCents - totalPayableCents),
        totalPaidYuan: centsToYuan(totalPaidCents),
        totalUnpaidPayableYuan: centsToYuan(totalUnpaidPayableCents),
        totalLegacyDebtOffsetYuan: centsToYuan(totalLegacyDebtOffsetCents),
        totalSpotBalanceYuan: centsToYuan(totalSpotBalanceCents),
        totalOutboundLoanReceivableYuan: centsToYuan(totalOutboundLoanReceivableCents),
        totalInboundAdvancePayableYuan: centsToYuan(totalInboundAdvancePayableCents),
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
      throw new BadRequestException("请提供有效的往来单位标识（counterpartyKey）");
    }
    const buckets = await this.loadCounterpartyBuckets(actorUserId);
    const bucket = buckets.get(key);
    if (!bucket) {
      throw new NotFoundException("未找到对应往来单位的对账明细");
    }
    return {
      counterpartyKey: bucket.counterpartyKey,
      counterpartyName: bucket.counterpartyName,
      contracts: bucket.contracts,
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
          onlyWithBalance: parseOptionalBoolean(query.onlyWithBalance, "仅看有余额"),
          counterpartyCount: report.summary.counterpartyCount,
          totalUnpaidPayableYuan: report.summary.totalUnpaidPayableYuan
        }
      },
      options?.watermarkActor
    );
  }

  private async loadCounterpartyBuckets(
    actorUserId: string
  ): Promise<Map<string, MutableCounterpartyBucket>> {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.authorizeRead(tx, actorUserId);

      const [
        projects,
        businessParties,
        contracts,
        legacyDebtOffsets,
        spotAccounts,
        outboundLoanData,
        inboundAdvanceData
      ] = await Promise.all([
        tx.project.findMany({ select: { id: true, name: true, code: true } }),
        typeof tx.businessParty?.findMany === "function"
          ? tx.businessParty.findMany({ select: { id: true, name: true } })
          : Promise.resolve([]),
        tx.contract.findMany({
          where: { voidedAt: null },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        }),
        typeof tx.contractLegacyDebtOffset?.findMany === "function"
          ? tx.contractLegacyDebtOffset.findMany({
              where: { status: "confirmed", reversedAt: null },
              orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }]
            })
          : Promise.resolve([]),
        typeof tx.supplierBalanceAccount?.findMany === "function"
          ? tx.supplierBalanceAccount.findMany({ orderBy: [{ updatedAt: "desc" }, { id: "asc" }] })
          : Promise.resolve([]),
        loadAllOutboundLoanRollingData(tx),
        loadInboundRollingDataWithBilateralOffsets(tx)
      ]);

      const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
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
            legacyDebtOffsetCents: 0n,
            spotSupplierBalanceCents: 0n,
            outboundLoanReceivableCents: 0n,
            inboundAdvancePayableCents: 0n,
            invoicedCents: 0n,
            contracts: [],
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
      const contractIds = contracts.map((c) => c.id);
      const [
        effectiveVersions,
        signedChanges,
        settlements,
        signedSettlements,
        paymentRequests,
        takeovers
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
                  where: { contractId: { in: contractIds }, state: "confirmed" }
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
                    historicalProxyPaidCents: true
                  }
                })
              : Promise.resolve([])
          ])
        : [[], [], [], [], [], []];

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
      const [executions, proxyPayments] = await Promise.all([
        allPaymentRequestIds.length
          ? tx.paymentExecution.findMany({
              where: { paymentRequestId: { in: allPaymentRequestIds } },
              orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }]
            })
          : Promise.resolve([]),
        uniqueSettlementIds.length && typeof tx.projectProxyPayment?.findMany === "function"
          ? tx.projectProxyPayment.findMany({
              where: { settlementId: { in: uniqueSettlementIds }, voidedAt: null }
            })
          : Promise.resolve([])
      ]);

      const executionIds = executions.map((e) => e.id);
      const [refunds, confirmedCorrections, confirmedOffsets, invoices] = await Promise.all([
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
        contractIds.length && typeof tx.invoiceRecord?.findMany === "function"
          ? tx.invoiceRecord.findMany({
              where: {
                status: "active",
                invalidatedAt: null,
                sourceBusinessId: {
                  in: [
                    ...new Set([
                      ...contractIds,
                      ...uniqueSettlementIds,
                      ...allPaymentRequestIds,
                      ...executionIds
                    ])
                  ]
                }
              },
              select: {
                id: true,
                sourceBusinessId: true,
                totalAmountCents: true
              }
            })
          : Promise.resolve([])
      ]);

      const executionsByRequestId = new Map<string, typeof executions>();
      for (const exec of executions) {
        const list = executionsByRequestId.get(exec.paymentRequestId) ?? [];
        list.push(exec);
        executionsByRequestId.set(exec.paymentRequestId, list);
      }

      const proxyPaymentsBySettlementId = new Map<string, typeof proxyPayments>();
      for (const proxy of proxyPayments) {
        if (!proxy.settlementId) continue;
        const list = proxyPaymentsBySettlementId.get(proxy.settlementId) ?? [];
        list.push(proxy);
        proxyPaymentsBySettlementId.set(proxy.settlementId, list);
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

      const invoicesBySourceId = new Map<string, Array<{ id: string; totalAmountCents: bigint }>>();
      for (const inv of invoices) {
        const list = invoicesBySourceId.get(inv.sourceBusinessId) ?? [];
        list.push(inv);
        invoicesBySourceId.set(inv.sourceBusinessId, list);
      }

      // Group legacy debt offsets by contractId for contract-level display
      const legacyOffsetCentsByContractId = new Map<string, bigint>();
      for (const row of legacyDebtOffsets) {
        if (row.contractId) {
          legacyOffsetCentsByContractId.set(
            row.contractId,
            (legacyOffsetCentsByContractId.get(row.contractId) ?? 0n) + row.amountCents
          );
        }
      }

      const contractById = new Map(contracts.map((c) => [c.id, c]));

      // ---- 1B. Aggregate contracts into counterparty buckets ----
      for (const contract of contracts) {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (!effectiveVersion) continue;

        const relationship = downstreamContractRelationship({
          signingSubjectType: effectiveVersion.signingSubjectType,
          companyEntityIdSnapshot: effectiveVersion.companyEntityIdSnapshot,
          companyEntityVersionId: effectiveVersion.companyEntityVersionId,
          affiliateAssignmentId: effectiveVersion.affiliateAssignmentId,
          affiliateBusinessPartyVersionId: effectiveVersion.affiliateBusinessPartyVersionId,
          draftData: effectiveVersion.draftData
        });
        if (relationship === "upward") continue;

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
        const contractAmountCents = effectiveVersion.amountCents + supplementalDeltaCents;

        const takeover = takeoverByContractId.get(contract.id) ?? null;
        const contractSettlements = settlementsByContractId.get(contract.id) ?? [];
        const contractSignedSettlements = signedSettlementsByContractId.get(contract.id) ?? [];
        const contractPaymentRequests = paymentRequestsByContractId.get(contract.id) ?? [];

        let settledCents = 0n;
        let payableCents = 0n;
        const seenSettlementCodes = new Set<string>();
        if (takeover && takeover.historicalSettledCents > 0n) {
          settledCents += takeover.historicalSettledCents;
          payableCents += takeover.historicalSettledCents;
        }
        for (const s of contractSettlements) {
          settledCents += s.amountCents;
          payableCents += s.payableAmountCents ?? s.amountCents;
          seenSettlementCodes.add(s.code);
        }
        for (const ss of contractSignedSettlements) {
          const code =
            ss.number?.trim() || `YSJS-${ss.confirmationNo?.toString() ?? ss.id.slice(0, 6)}`;
          if (seenSettlementCodes.has(code)) continue;
          seenSettlementCodes.add(code);
          const signedCents = decimalOrStringToCents(ss.amountYuan);
          settledCents += signedCents;
          payableCents += signedCents;
        }

        let paidCashCents = 0n;
        let paidLoanOffsetCents = 0n;

        if (takeover) {
          const advanceOutsidePaid =
            takeover.takeoverLevel === "NONE" ? 0n : (takeover.historicalAdvancePaidCents ?? 0n);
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

        const contractSettlementIds = [
          ...new Set(
            [
              ...contractSettlements.map((s) => s.id),
              takeover?.historicalInitialSettlementId ?? null
            ].filter((id): id is string => Boolean(id))
          )
        ];
        for (const sid of contractSettlementIds) {
          for (const proxy of proxyPaymentsBySettlementId.get(sid) ?? []) {
            paidCashCents += proxy.amountCents;
          }
        }

        const seenInvoiceIds = new Set<string>();
        let contractInvoicedCents = 0n;
        for (const srcId of [
          contract.id,
          ...contractSettlementIds,
          ...contractPaymentRequests.map((p) => p.id),
          ...contractExecIds
        ]) {
          for (const inv of invoicesBySourceId.get(srcId) ?? []) {
            if (seenInvoiceIds.has(inv.id)) continue;
            seenInvoiceIds.add(inv.id);
            contractInvoicedCents += inv.totalAmountCents;
          }
        }

        const paidTotalCents = paidCashCents + paidLoanOffsetCents;
        const unpaidPayableCents = payableCents - paidTotalCents;
        const retentionWithheldCents = settledCents - payableCents;
        const contractLegacyOffsetCents = legacyOffsetCentsByContractId.get(contract.id) ?? 0n;

        bucket.contractAmountCents += contractAmountCents;
        bucket.settledCents += settledCents;
        bucket.payableCents += payableCents;
        bucket.paidCashCents += paidCashCents;
        bucket.paidLoanOffsetCents += paidLoanOffsetCents;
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
          projectName: projectNameById.get(contract.projectId) ?? "未命名项目",
          contractId: contract.id,
          contractCode:
            contract.code?.trim() || contract.temporaryCode?.trim() || contract.id.slice(0, 8),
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
          legacyDebtOffsetYuan: centsToYuan(contractLegacyOffsetCents)
        });
      }

      // ---- 1C. Aggregate Legacy Debt Offsets ----
      for (const offset of legacyDebtOffsets) {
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

      // ---- 1D. Aggregate Spot Procurement Supplier Balances ----
      const spotAccountIds = spotAccounts.map((a) => a.id);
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

      for (const account of spotAccounts) {
        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: account.supplierPartyId,
          name: account.supplierNameSnapshot,
          fallbackKey: `spot:${account.supplierKey}`
        });
        const bucket = ensureBucket(key, displayName);
        bucket.projectIds.add(account.projectId);
        bucket.spotSupplierBalanceCents += account.availableAmountCents;

        const projName = projectNameById.get(account.projectId) ?? "未命名项目";
        const entries = spotEntriesByAccountId.get(account.id) ?? [];
        if (entries.length) {
          for (const entry of entries) {
            bucket.spotBalances.push({
              id: entry.id,
              projectName: projName,
              amountYuan: centsToYuan(entry.availableDeltaCents),
              note: entry.reason?.trim() || entry.entryType,
              occurredOn: chinaDateOnly(entry.createdAt)
            });
          }
        } else if (account.availableAmountCents !== 0n) {
          bucket.spotBalances.push({
            id: account.id,
            projectName: projName,
            amountYuan: centsToYuan(account.availableAmountCents),
            note: "零星供应商账户余额",
            occurredOn: chinaDateOnly(account.updatedAt)
          });
        }
      }

      // ---- 1E. Aggregate Outbound Loans (Authoritative Rolling Ledger) ----
      for (const [loanCpKey, ledger] of outboundLoanData.ledgersByCounterpartyKey.entries()) {
        const meta = outboundLoanData.metaByCounterpartyKey.get(loanCpKey);
        const remainingTotalCents = decimalOrStringToCents(ledger.summary.netRemainingPrincipalYuan);
        if (remainingTotalCents === 0n && ledger.origins.length === 0) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId: meta?.borrowerBusinessPartyId,
          name: meta?.borrowerName,
          fallbackKey: loanCpKey
        });
        const bucket = ensureBucket(key, displayName);
        bucket.outboundLoanReceivableCents += remainingTotalCents;

        for (const origin of ledger.origins) {
          if (origin.projectId) bucket.projectIds.add(origin.projectId);
          const remCents = decimalOrStringToCents(origin.remainingPrincipalYuan);
          if (remCents === 0n) continue;
          bucket.outboundLoans.push({
            id: origin.loanId ?? origin.originId,
            code: origin.code ?? origin.originId.slice(0, 8),
            projectName:
              origin.projectName ??
              (origin.projectId ? projectNameById.get(origin.projectId) ?? "未命名项目" : "公司级出借"),
            remainingPrincipalYuan: centsToYuan(remCents)
          });
        }
      }

      // ---- 1F. Aggregate Inbound Advances (Authoritative Rolling Ledger + Bilateral Offsets) ----
      for (const [contribKey, ledger] of inboundAdvanceData.ledgersByContributorKey.entries()) {
        const meta = inboundAdvanceData.contributorMetaByKey.get(contribKey);
        // 仅汇总外部垫资借入（排除我方公司内部垫资）
        if (meta?.contributorKind === "company" || contribKey.startsWith("company:")) continue;
        const remainingTotalCents = decimalOrStringToCents(ledger.summary.netRemainingPrincipalYuan);
        if (remainingTotalCents === 0n && ledger.origins.length === 0) continue;

        const { key, displayName } = resolveCanonicalKeyAndName({
          partyId:
            meta?.contributorKind === "construction_enterprise" ? meta.contributorId : null,
          name: meta?.contributorName,
          fallbackKey: contribKey
        });
        const bucket = ensureBucket(key, displayName);
        bucket.inboundAdvancePayableCents += remainingTotalCents;

        for (const origin of ledger.origins) {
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
        where: { isActive: true },
        select: {
          id: true,
          code: true,
          name: true,
          contractingMode: true
        },
        orderBy: [{ code: "asc" }, { name: "asc" }]
      });

      const filteredProjects = allProjects.filter((project) => {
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

      const projectIds = filteredProjects.map((p) => p.id);
      const [ownerContracts, ownerSupplements, legacyOffsets] = projectIds.length
        ? await Promise.all([
            typeof tx.projectOwnerContract?.findMany === "function"
              ? tx.projectOwnerContract.findMany({
                  where: {
                    projectId: { in: projectIds },
                    status: "effective",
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
                    status: "effective",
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
              : Promise.resolve([])
          ])
        : [[], [], []];

      return { filteredProjects, ownerContracts, ownerSupplements, legacyOffsets };
    });

    const supplementsByContractId = new Map<
      string,
      Array<{ changeDirection: string; amountDeltaCents: bigint }>
    >();
    for (const sup of baseData.ownerSupplements) {
      const list = supplementsByContractId.get(sup.ownerContractId) ?? [];
      list.push(sup);
      supplementsByContractId.set(sup.ownerContractId, list);
    }

    const ownerContractCentsByProjectId = new Map<string, bigint | null>();
    for (const oc of baseData.ownerContracts) {
      const baseAmount =
        oc.amountNature === "fixed" ? oc.amountCents : oc.estimatedAmountCents;
      if (baseAmount === null) {
        if (!ownerContractCentsByProjectId.has(oc.projectId)) {
          ownerContractCentsByProjectId.set(oc.projectId, null);
        }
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
        prev === null || prev === undefined ? effectiveCents : prev + effectiveCents
      );
    }

    const legacyOffsetByProjectId = new Map<string, bigint>();
    for (const row of baseData.legacyOffsets) {
      legacyOffsetByProjectId.set(
        row.projectId,
        (legacyOffsetByProjectId.get(row.projectId) ?? 0n) + row.amountCents
      );
    }

    // Reuse InternalBankLedgerService authoritative positions
    const internalBankSummary = await this.internalBankLedger.getSummary(actorUserId, {});
    const internalBankByProjectId = new Map(
      internalBankSummary.projects.map((p) => [p.projectId, p])
    );

    const rows: ProjectOverviewReportRow[] = [];
    let totalOwnerIncomeCents = 0n;
    let totalNonOperatingIncomeCents = 0n;
    let totalConfirmedCostCents = 0n;
    let totalOperatingProfitCents = 0n;
    let totalOwnerReceivedCents = 0n;
    let totalAffiliateRetainedCents = 0n;
    let totalExternalPaidCents = 0n;
    let totalUnpaidPayableCents = 0n;
    let totalInternalBankNetPositionCents = 0n;

    // Sequential calls keep concurrency <= 1 against OperatingProjectionReadLimiter (max 2)
    for (const project of baseData.filteredProjects) {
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
          : 0n;
      const operatingProfitCents =
        view.profitAndLoss.currentOperatingProfitYuan !== null
          ? decimalOrStringToCents(view.profitAndLoss.currentOperatingProfitYuan)
          : 0n;
      const ownerReceivedCents = BigInt(view.actualFunds.confirmedProjectInflowsCents);
      const affiliateRetainedCents = BigInt(view.actualFunds.constructionEnterpriseFundsCents);
      const externalPaidCents = BigInt(view.actualFunds.projectExternalPaidCents);
      const unpaidPayableCents =
        view.operating.payableCents !== null ? BigInt(view.operating.payableCents) : 0n;
      const legacyDebtOffsetCents = legacyOffsetByProjectId.get(project.id) ?? 0n;

      const dataIncomplete =
        !view.integrity.moneyComplete ||
        view.operating.confirmedCostYuan === null ||
        view.profitAndLoss.currentOperatingProfitYuan === null ||
        view.operating.payableCents === null;

      const grossMarginPercent =
        view.profitAndLoss.currentOperatingProfitYuan === null
          ? null
          : formatGrossMarginPercent(operatingProfitCents, ownerSettledIncomeCents);

      const ib = internalBankByProjectId.get(project.id);
      const internalBankInflowCents = decimalOrStringToCents(ib?.inflowYuan ?? "0.00");
      const internalBankOutflowCents = decimalOrStringToCents(ib?.outflowYuan ?? "0.00");
      const internalBankNetPositionCents = decimalOrStringToCents(
        ib?.comprehensivePositionYuan ?? ib?.netPositionYuan ?? "0.00"
      );

      totalOwnerIncomeCents += ownerSettledIncomeCents;
      totalNonOperatingIncomeCents += nonOperatingIncomeCents;
      totalConfirmedCostCents += confirmedCostCents;
      totalOperatingProfitCents += operatingProfitCents;
      totalOwnerReceivedCents += ownerReceivedCents;
      totalAffiliateRetainedCents += affiliateRetainedCents;
      totalExternalPaidCents += externalPaidCents;
      totalUnpaidPayableCents += unpaidPayableCents;
      totalInternalBankNetPositionCents += internalBankNetPositionCents;

      const ownerContractCents = ownerContractCentsByProjectId.get(project.id) ?? null;

      rows.push({
        projectId: project.id,
        projectCode: project.code ?? "",
        projectName: project.name,
        executionMode,
        executionModeLabel,
        ownerContractAmountYuan:
          ownerContractCents !== null ? centsToYuan(ownerContractCents) : null,
        ownerSettledIncomeYuan: centsToYuan(ownerSettledIncomeCents),
        nonOperatingIncomeYuan: centsToYuan(nonOperatingIncomeCents),
        confirmedCostYuan: centsToYuan(confirmedCostCents),
        legacyDebtOffsetYuan: centsToYuan(legacyDebtOffsetCents),
        operatingProfitYuan: centsToYuan(operatingProfitCents),
        grossMarginPercent,
        ownerReceivedYuan: centsToYuan(ownerReceivedCents),
        affiliateRetainedYuan: centsToYuan(affiliateRetainedCents),
        externalPaidYuan: centsToYuan(externalPaidCents),
        unpaidPayableYuan: centsToYuan(unpaidPayableCents),
        internalBankInflowYuan: centsToYuan(internalBankInflowCents),
        internalBankOutflowYuan: centsToYuan(internalBankOutflowCents),
        internalBankNetPositionYuan: centsToYuan(internalBankNetPositionCents),
        dataIncomplete
      });
    }

    return {
      generatedAt: now.toISOString(),
      summary: {
        projectCount: rows.length,
        totalOwnerIncomeYuan: centsToYuan(totalOwnerIncomeCents),
        totalNonOperatingIncomeYuan: centsToYuan(totalNonOperatingIncomeCents),
        totalConfirmedCostYuan: centsToYuan(totalConfirmedCostCents),
        totalOperatingProfitYuan: centsToYuan(totalOperatingProfitCents),
        totalOwnerReceivedYuan: centsToYuan(totalOwnerReceivedCents),
        totalAffiliateRetainedYuan: centsToYuan(totalAffiliateRetainedCents),
        totalExternalPaidYuan: centsToYuan(totalExternalPaidCents),
        totalUnpaidPayableYuan: centsToYuan(totalUnpaidPayableCents),
        totalInternalBankNetPositionYuan: centsToYuan(totalInternalBankNetPositionCents)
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
        activeCompanies,
        allCompanies,
        transfers,
        interEntityEntries,
        operationalPayments,
        proxyExecutions,
        fundMovements,
        companyInvoices
      ] = await Promise.all([
        tx.companyEntity.findMany({
          where: { isActive: true },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.companyEntity.findMany({ select: { id: true, name: true } }),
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
                amountCents: true
              }
            })
          : Promise.resolve([]),
        typeof tx.registeredOperationalPayment?.findMany === "function"
          ? tx.registeredOperationalPayment.findMany({
              where: {
                actualPayerCompanyId: { not: null },
                originalDebtorCompanyId: { not: null }
              },
              select: {
                id: true,
                originalDebtorCompanyId: true,
                actualPayerCompanyId: true,
                amountCents: true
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
        typeof tx.invoiceRecord?.findMany === "function"
          ? tx.invoiceRecord.findMany({
              where: {
                status: "active",
                invalidatedAt: null,
                owningCompanyEntityId: { not: null }
              },
              select: {
                owningCompanyEntityId: true,
                direction: true,
                totalAmountCents: true
              }
            })
          : Promise.resolve([])
      ]);

      const transferIds = transfers.map((t) => t.id);
      const [transferEvents, registeredExecutions] = transferIds.length
        ? await Promise.all([
            typeof tx.companyTransferEvent?.findMany === "function"
              ? tx.companyTransferEvent.findMany({
                  where: { transferId: { in: transferIds } },
                  select: {
                    transferId: true,
                    kind: true,
                    amountCents: true,
                    returnedIncomingEventId: true
                  }
                })
              : Promise.resolve([]),
            typeof tx.registeredCompanyTransferExecution?.findMany === "function"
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
              : Promise.resolve([])
          ])
        : [[], []];

      return {
        activeCompanies,
        allCompanies,
        transfers,
        transferEvents,
        registeredExecutions,
        interEntityEntries,
        operationalPayments,
        proxyExecutions,
        fundMovements,
        companyInvoices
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
          outboundLoanOffsetCents: 0n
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

      // Third-party on-behalf repayment: sourceCompany paid destinationCompany on behalf of repaymentDebtorCompany
      if (t.repaymentDebtorCompanyId && t.repaymentDebtorCompanyId !== t.sourceCompanyId) {
        const edge = ensureEdge(t.repaymentDebtorCompanyId, t.sourceCompanyId);
        if (edge) edge.transferLoanCents += repaid;
      }
    }

    // Pass 2: CompanyTransfer loans (source lends to destination => destination owes source)
    for (const t of raw.transfers) {
      if (t.kind !== "loan") continue;
      const received = confirmedTransferNetReceived(t.id);
      if (received <= 0n) continue;
      const repaid = repaidByOriginalTransferId.get(t.id) ?? 0n;
      const remaining = maxZero(received - repaid);
      if (remaining <= 0n) continue;
      const edge = ensureEdge(t.destinationCompanyId, t.sourceCompanyId);
      if (edge) edge.transferLoanCents += remaining;
    }

    // Pass 3: InterEntityRelationshipEntry (proxy_payment & outbound_loan_offset, strictly netting decrease/reversal)
    const interEntityDecreaseByRootId = new Map<string, bigint>();
    for (const entry of raw.interEntityEntries) {
      if (entry.direction === "decrease" && entry.adjustsEntryId) {
        interEntityDecreaseByRootId.set(
          entry.adjustsEntryId,
          (interEntityDecreaseByRootId.get(entry.adjustsEntryId) ?? 0n) + entry.amountCents
        );
      }
    }
    for (const entry of raw.interEntityEntries) {
      if (entry.direction !== "increase" || entry.adjustsEntryId !== null) continue;
      if (entry.originalDebtorCompanyId === entry.creditorCompanyId) continue;
      const decreases = interEntityDecreaseByRootId.get(entry.id) ?? 0n;
      const repaid = repaidByOriginalInterEntityId.get(entry.id) ?? 0n;
      const remaining = maxZero(entry.amountCents - decreases - repaid);
      if (remaining <= 0n) continue;

      const edge = ensureEdge(entry.originalDebtorCompanyId, entry.creditorCompanyId);
      if (!edge) continue;
      if (entry.entryKind === "outbound_loan_offset") {
        edge.outboundLoanOffsetCents += remaining;
      } else if (entry.entryKind === "proxy_payment") {
        edge.proxyPaymentCents += remaining;
      }
    }

    // Pass 4: RegisteredOperationalPayment cross-company proxy payments
    for (const op of raw.operationalPayments) {
      if (
        !op.originalDebtorCompanyId ||
        !op.actualPayerCompanyId ||
        op.originalDebtorCompanyId === op.actualPayerCompanyId
      ) {
        continue;
      }
      const repaid = repaidByOriginalOperationalId.get(op.id) ?? 0n;
      const remaining = maxZero(op.amountCents - repaid);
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

    // Build matrix rows & net inter-company receivable per company
    const matrix: InterCompanyMatrixEdge[] = [];
    const totalDebtByPairKey = new Map<string, bigint>();
    const netInterCompanyReceivableByCompanyId = new Map<string, bigint>();

    for (const edge of edgeMap.values()) {
      const totalCents =
        edge.transferLoanCents + edge.proxyPaymentCents + edge.outboundLoanOffsetCents;
      if (totalCents <= 0n) continue;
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
        totalDebtYuan: centsToYuan(totalCents)
      });
    }

    matrix.sort((a, b) => {
      const d = a.debtorCompanyName.localeCompare(b.debtorCompanyName, "zh");
      return d !== 0 ? d : a.creditorCompanyName.localeCompare(b.creditorCompanyName, "zh");
    });

    // ---- 3B. Build netPairs across all active companies ----
    const netPairs: InterCompanyNetPair[] = [];
    for (let i = 0; i < raw.activeCompanies.length; i += 1) {
      for (let j = i + 1; j < raw.activeCompanies.length; j += 1) {
        const companyA = raw.activeCompanies[i]!;
        const companyB = raw.activeCompanies[j]!;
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

    // ---- 3C. Build company subledger rows (physical balance + operating projection + invoices) ----
    const internalBankSummary = await this.internalBankLedger.getSummary(actorUserId, {});
    const physicalAccountByCompanyId = new Map(
      internalBankSummary.physicalAccounts
        .filter((acc) => acc.accountKind === "company" && acc.companyEntityId)
        .map((acc) => [acc.companyEntityId!, acc])
    );

    const invoicedByCompanyId = new Map<string, bigint>();
    for (const inv of raw.companyInvoices) {
      if (!inv.owningCompanyEntityId) continue;
      if (inv.direction === "outbound") continue;
      invoicedByCompanyId.set(
        inv.owningCompanyEntityId,
        (invoicedByCompanyId.get(inv.owningCompanyEntityId) ?? 0n) + inv.totalAmountCents
      );
    }

    const companies: CompanySubledgerRow[] = [];
    for (const company of raw.activeCompanies) {
      const physical = physicalAccountByCompanyId.get(company.id);
      const view = await this.operatingProjection.getCompanyView(actorUserId, {
        companyEntityId: company.id,
        numericProtocolVersion: 2
      });

      const confirmedRevenueCents = decimalOrStringToCents(view.operating.confirmedIncomeYuan);
      const confirmedCostCents =
        view.operating.confirmedCostYuan !== null
          ? decimalOrStringToCents(view.operating.confirmedCostYuan)
          : 0n;
      const operatingProfitCents =
        view.profitAndLoss.currentOperatingProfitYuan !== null
          ? decimalOrStringToCents(view.profitAndLoss.currentOperatingProfitYuan)
          : 0n;
      const unpaidPayableCents =
        view.operating.payableCents !== null ? BigInt(view.operating.payableCents) : 0n;
      const invoicedCents = invoicedByCompanyId.get(company.id) ?? 0n;
      const uninvoicedCents = maxZero(confirmedCostCents - invoicedCents);
      const netInterCompanyReceivableCents =
        netInterCompanyReceivableByCompanyId.get(company.id) ?? 0n;

      companies.push({
        companyId: company.id,
        companyName: company.name,
        registeredBalanceYuan:
          physical && physical.confirmedBalanceYuan !== null
            ? centsToYuan(decimalOrStringToCents(physical.confirmedBalanceYuan))
            : null,
        asOfDate: physical?.asOfDate ?? null,
        confirmedRevenueYuan: centsToYuan(confirmedRevenueCents),
        confirmedCostYuan: centsToYuan(confirmedCostCents),
        operatingProfitYuan: centsToYuan(operatingProfitCents),
        unpaidPayableYuan: centsToYuan(unpaidPayableCents),
        invoicedYuan: centsToYuan(invoicedCents),
        uninvoicedYuan: centsToYuan(uninvoicedCents),
        netInterCompanyReceivableYuan: centsToYuan(netInterCompanyReceivableCents)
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
                generalProcurementId: true,
                linkedProcurementKind: true,
                companyEntityId: true,
                companyEntityNameSnapshot: true,
                paymentSubjectNameSnapshot: true,
                applicantNameSnapshot: true,
                reason: true,
                requestedAmountCents: true,
                requestedAmountYuan: true,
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
        typeof tx.bankFeeRegistration?.findMany === "function"
          ? tx.bankFeeRegistration.findMany({
              where: {
                status: "confirmed",
                reversedAt: null,
                openingTreatment: { not: "included_in_opening" }
              },
              select: {
                id: true,
                code: true,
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
                reversedAt: null,
                openingTreatment: { not: "included_in_opening" }
              },
              select: {
                id: true,
                code: true,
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
                reversedAt: null,
                openingTreatment: { not: "included_in_opening" }
              },
              select: {
                id: true,
                code: true,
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
                businessType: { not: "employee_loan" }
              },
              select: {
                id: true,
                code: true,
                status: true,
                reversedAt: true,
                projectId: true,
                businessType: true,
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

      // Load procurement links, actual purchase batches, and expense payment refunds to prevent double counting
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
                status: { not: "voided" }
              },
              select: {
                id: true,
                procurementId: true,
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

      const batchesByGpId = new Map<string, typeof gpBatches>();
      for (const batch of gpBatches) {
        const list = batchesByGpId.get(batch.procurementId) ?? [];
        list.push(batch);
        batchesByGpId.set(batch.procurementId, list);
      }

      const claimNetCents = (claim: (typeof expenseClaims)[number]): bigint => {
        const gross =
          claim.requestedAmountYuan !== null && claim.requestedAmountYuan !== undefined
            ? decimalOrStringToCents(claim.requestedAmountYuan)
            : claim.requestedAmountCents;
        const refunded = refundByClaimId.get(claim.id) ?? 0n;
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

      // 4A. 无项目员工报销（排除已关联综合采购的报销，防止与综合采购重复计算）
      const handledClaimIds = new Set<string>();
      for (const claim of expenseClaims) {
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

      // 4A-3. 无项目非借款线下已付补录（严防 employee_loan 员工暂支误算进公司费用）
      for (const backfill of nonProjectOfflineBackfills) {
        if (
          backfill.projectId !== null ||
          backfill.status !== "confirmed" ||
          backfill.reversedAt !== null ||
          backfill.businessType === "employee_loan"
        ) {
          continue;
        }
        const categoryLabel =
          backfill.businessType === "incidental_expense"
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
          category: "offline_paid_backfill_expense",
          categoryLabel,
          companyOrAccountName: companyName,
          summary: `${backfill.code} · ${backfill.payeeName} · ${backfill.summary}`,
          amountCents: backfill.paidAmountCents,
          direction: "expense",
          detailPath: `/线下已付补录/${encodeURIComponent(backfill.id)}`
        });
      }

      // 4B. 无项目综合采购（批次实采 > 关联报销实额 > V1 归档额，严防双算）
      for (const gp of generalProcurements) {
        const batches = batchesByGpId.get(gp.id) ?? [];
        const linkedClaims = linkedClaimsByGpId.get(gp.id) ?? [];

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
              detailPath: `/综合采购`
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
        } else if (gp.status === "archived" || gp.status === "closed") {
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
            detailPath: `/综合采购`
          });
        }
      }

      // Orphan general-procurement-linked expense claims whose GP was not in the above list
      for (const claim of expenseClaims) {
        if (handledClaimIds.has(claim.id)) continue;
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

      // 4C. 公司银行手续费（全部已确认非冲销非期初历史，含随单与独立）
      for (const fee of bankFees) {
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

      // 4D. 无项目混池现金回流手续费
      for (const cr of cashReturns) {
        if (cr.handlingFeeAmountCents <= 0n) continue;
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

      // 4F. 无项目营业外收入
      for (const inc of nonOperatingIncomes) {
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
        sumGeneralProcurement += bucket.generalProcurementCents;
        sumBankFee += bucket.bankFeeCents;
        sumCashReturnFee += bucket.cashReturnFeeCents;
        sumBadDebtLoss += bucket.badDebtLossCents;
        sumNonOperatingIncome += bucket.nonOperatingIncomeCents;

        monthlyRows.push({
          month: bucket.month,
          reimbursementExpenseYuan: centsToYuan(bucket.reimbursementExpenseCents),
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

      return {
        generatedAt: now.toISOString(),
        year,
        month,
        summary: {
          reimbursementExpenseYuan: centsToYuan(sumReimbursement),
          generalProcurementYuan: centsToYuan(sumGeneralProcurement),
          bankFeeYuan: centsToYuan(sumBankFee),
          cashReturnFeeYuan: centsToYuan(sumCashReturnFee),
          badDebtLossYuan: centsToYuan(sumBadDebtLoss),
          totalOverheadExpenseYuan: centsToYuan(totalOverheadExpense),
          nonOperatingIncomeYuan: centsToYuan(sumNonOperatingIncome),
          netCompanyOverheadYuan: centsToYuan(netCompanyOverhead)
        },
        monthlyRows,
        recentItems: allItems.slice(0, MAX_OVERHEAD_RECENT_ITEMS)
      };
    });
  }

  async exportCompanyOverheadExcel(
    actorUserId: string,
    query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto(),
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<BuiltFinanceReportWorkbook> {
    const now = options?.now ?? new Date();
    const report = await this.getCompanyOverheadReport(actorUserId, query, now);
    return this.finalizeExcelExport(
      actorUserId,
      () => buildCompanyOverheadWorkbookBuffer(report, now),
      {
        auditAction: "finance_reports.company_overhead.export",
        businessType: "finance_report_company_overhead",
        targetLabel: `公司日常管理费用与财务费用损益总表（${report.year}${report.month ? `-${String(report.month).padStart(2, "0")}` : "年"}）`,
        metadata: {
          year: report.year,
          month: report.month,
          totalOverheadExpenseYuan: report.summary.totalOverheadExpenseYuan,
          netCompanyOverheadYuan: report.summary.netCompanyOverheadYuan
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
