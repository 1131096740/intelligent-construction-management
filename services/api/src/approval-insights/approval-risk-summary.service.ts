import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  CONTRACT_TAKEOVER_BALANCE_SELECT,
  historicalAdvancePaymentBasis,
  legacySettlementStoredPayableCents,
  loadLegacySettlementAdvanceDeductions,
  toHistoricalContractPaymentBalance,
  type ContractTakeoverBalanceRow
} from "../payment/contract-takeover-balance";
import {
  SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
  settlementAmountYuanToCents
} from "../payment/signed-settlement-payment-capacity";
import { loadAffiliateContractPaymentCapacity } from "../payment/affiliate-contract-payment-capacity";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";
import {
  canReadContractFullRecord,
  canReadContractVersionDraft,
  canReadExpenseClaimRecord,
  canReadGeneralProcurementRecord,
  canReadPaymentRequestRecord,
  canReadSettlementRecord,
  canReadSpotProcurementRecord,
  filterReadableSpotPaymentIds,
  hasActiveApprovalReviewerAccess,
  hasAnyApprovalInstance,
  loadActorRoleScopes
} from "./approval-insights-access";
import type {
  ApprovalRiskSummaryResult,
  MetricTone,
  RiskLevel,
  RiskSummaryCounterparty,
  RiskSummaryFlag,
  RiskSummaryMetric
} from "./approval-insights.types";
import { DuplicateRadarService, normalizeCounterpartyName } from "./duplicate-radar.service";

const EFFECTIVE_SETTLEMENT_STATUSES = [
  "effective",
  "partially_paid",
  "paid"
] as const;

const EFFECTIVE_SETTLEMENT_STATUS_SET = new Set<string>(EFFECTIVE_SETTLEMENT_STATUSES);

const SPOT_PAYMENT_INACTIVE_RISK_STATUSES = [
  "draft",
  "returned",
  "withdrawn",
  "rejected",
  "voided",
  "invalidated",
  "abandoned"
] as const;
const SPOT_PAYMENT_INACTIVE_RISK_STATUS_SET = new Set<string>(SPOT_PAYMENT_INACTIVE_RISK_STATUSES);
const GENERAL_CLAIM_INACTIVE_RISK_STATUSES = [
  "draft",
  "voided",
  "rejected",
  "withdrawn",
  "abandoned"
] as const;

function parseDecimalYuanToCents(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/u.test(text)) return null;
  const [yuanPart, rawFrac = ""] = text.split(".");
  const padded = rawFrac.padEnd(3, "0");
  let cents = BigInt(yuanPart) * 100n + BigInt(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1n;
  return cents;
}

function multiplyDecimalYuanToCents(qtyRaw: unknown, priceRaw: unknown): bigint | null {
  if (qtyRaw === null || qtyRaw === undefined || priceRaw === null || priceRaw === undefined) {
    return null;
  }
  const qtyText = String(qtyRaw).trim();
  const priceText = String(priceRaw).trim();
  if (!qtyText || !priceText) return null;
  try {
    const qty = new Prisma.Decimal(qtyText);
    const price = new Prisma.Decimal(priceText);
    if (!qty.isFinite() || !price.isFinite() || qty.lte(0) || price.lt(0)) return null;
    return BigInt(
      qty.mul(price).mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0)
    );
  } catch {
    return null;
  }
}

function sumSpotLineEstimatedCents(
  lines: ReadonlyArray<{
    estimatedAmount?: unknown;
    quantity?: unknown;
    estimatedUnitPrice?: unknown;
  }>
): bigint | null {
  let total = 0n;
  let knownCount = 0;
  for (const line of lines) {
    const direct = parseDecimalYuanToCents(line.estimatedAmount);
    if (direct !== null) {
      total += direct;
      knownCount += 1;
      continue;
    }
    const multiplied = multiplyDecimalYuanToCents(line.quantity, line.estimatedUnitPrice);
    if (multiplied !== null) {
      total += multiplied;
      knownCount += 1;
    }
  }
  return knownCount > 0 ? total : null;
}

function sumGeneralLineEstimatedCents(rawLines: unknown): bigint | null {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return null;
  let total = 0n;
  let knownCount = 0;
  for (const raw of rawLines) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const line = raw as { estimatedAmount?: unknown; quantity?: unknown; unitPrice?: unknown };
    const direct = parseDecimalYuanToCents(line.estimatedAmount);
    if (direct !== null) {
      total += direct;
      knownCount += 1;
      continue;
    }
    const multiplied = multiplyDecimalYuanToCents(line.quantity, line.unitPrice);
    if (multiplied !== null) {
      total += multiplied;
      knownCount += 1;
    }
  }
  return knownCount > 0 ? total : null;
}

const SUPPORTED_BUSINESS_TYPES = new Set([
  "contract",
  "contract_version",
  "settlement",
  "payment_request",
  "payment",
  "spot_procurement",
  "spot_procurement_payment",
  "general_procurement",
  "expense_claim",
  "project_fund_plan",
  "outbound_loan",
  "company_transfer"
]);

const PROJECT_FUND_PLAN_READ_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "contract_director",
  "contract_staff",
  "project_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "comprehensive_staff",
  "material_director"
]);

const FINANCE_GLOBAL_LEDGER_READ_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director"
]);

const COMPANY_TRANSFER_PROJECT_FINANCE_ROLES = new Set<RoleKey>([
  "finance_staff",
  "finance_accountant",
  "finance_director"
]);

const COMPANY_TRANSFER_KIND_LABELS: Record<string, string> = {
  deposit: "资金转存",
  temporary_loan: "临时借款调剂",
  loan_repayment: "归还已有往来",
  proxy_repayment: "同项目代付归还"
};

const EMPTY_DUPLICATE_RADAR = {
  hasDuplicates: false,
  fileHashMatches: [],
  nearDuplicateMatches: []
};

function decimalYuanToCentsBigInt(value: { toString(): string } | string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const raw = value.toString().trim();
  const match = /^(-)?(\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) return 0n;
  const sign = match[1] ? -1n : 1n;
  const whole = BigInt(match[2]);
  const frac = (match[3] ?? "").padEnd(3, "0");
  let cents = whole * 100n + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1n;
  return sign * cents;
}

function resolveContractVersionBaseAmountCents(
  version: {
    amountCents?: bigint | null;
    amountYuan?: Prisma.Decimal | string | number | null;
    numericProtocolVersion?: number | null;
    amountLimitType?: string | null;
  } | null | undefined
): { isUnlimited: boolean; amountCents: bigint | null } {
  if (!version) return { isUnlimited: false, amountCents: null };
  const isUnlimited =
    version.amountLimitType === "unlimited" ||
    version.amountLimitType === "uncapped" ||
    (version.numericProtocolVersion === 2 &&
      (version.amountYuan === null || version.amountYuan === undefined));
  if (isUnlimited) {
    return { isUnlimited: true, amountCents: null };
  }
  if (version.numericProtocolVersion === 2) {
    return {
      isUnlimited: false,
      amountCents: decimalYuanToCentsBigInt(version.amountYuan)
    };
  }
  return {
    isUnlimited: false,
    amountCents: version.amountCents ?? null
  };
}

const PAYMENT_CONTRACT_OVERVIEW_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "contract_director",
  "contract_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "project_manager"
]);

function recordObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function calcPercent(current: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  const pct = Number((current * 10000n) / total) / 100;
  return Math.max(0, Math.min(999, Math.round(pct * 10) / 10));
}

function overallRiskOf(flags: readonly RiskSummaryFlag[], hasDuplicates: boolean): RiskLevel {
  if (flags.some((f) => f.level === "danger")) return "danger";
  if (hasDuplicates || flags.some((f) => f.level === "warning")) return "warning";
  return "clear";
}

function buildCounterparty(input: {
  name: string | null;
  accountName: string | null;
  bankName: string | null;
  bankAccount: string | null;
}): RiskSummaryCounterparty | null {
  if (!input.name && !input.accountName && !input.bankName && !input.bankAccount) return null;
  const normName = normalizeCounterpartyName(input.name);
  const normAcc = normalizeCounterpartyName(input.accountName);
  const bankNameMismatch = Boolean(normName && normAcc && normName !== normAcc);
  return {
    ...input,
    bankNameMismatch
  };
}

@Injectable()
export class ApprovalRiskSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly duplicateRadar: DuplicateRadarService,
    @Optional()
    private readonly spotAccess?: SpotProcurementAccessService
  ) {}

  async getRiskSummary(
    actorUserId: string,
    rawBusinessType: string,
    businessId: string
  ): Promise<ApprovalRiskSummaryResult> {
    const businessType = rawBusinessType?.trim().toLowerCase();
    if (!businessType || !SUPPORTED_BUSINESS_TYPES.has(businessType) || !businessId?.trim()) {
      throw new BadRequestException("请提供有效的业务单据类型与标识");
    }

    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    const visibleProjectSet = new Set(visibleProjectIds);

    switch (businessType) {
      case "payment_request":
      case "payment":
        return this.buildPaymentRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "contract":
      case "contract_version":
        return this.buildContractRiskSummary(actorUserId, businessType, businessId.trim(), visibleProjectSet);
      case "settlement":
        return this.buildSettlementRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "spot_procurement":
      case "spot_procurement_payment":
        return this.buildSpotProcurementRiskSummary(actorUserId, businessType, businessId.trim(), visibleProjectSet);
      case "general_procurement":
        return this.buildGeneralProcurementRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "expense_claim":
        return this.buildExpenseClaimRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "project_fund_plan":
        return this.buildPaymentPlanRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "outbound_loan":
        return this.buildOutboundLoanRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "company_transfer":
        return this.buildCompanyTransferRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      default:
        throw new BadRequestException("暂不支持该业务类型的风控摘要");
    }
  }

  private async loadEffectiveContractAmountCents(
    contractId: string | null | undefined,
    baseVersionId: string | null | undefined,
    baseAmountCents: bigint | null
  ): Promise<bigint | null> {
    if (!contractId || baseAmountCents === null) return baseAmountCents;
    const changeClient = (this.prisma as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: { contractId: string; baseVersionId?: string; status: string };
          orderBy: Array<{ sequenceNo: "asc" }>;
          select: { sequenceNo: true; effectiveAmountYuan: true; amountDeltaYuan: true };
        }) => Promise<
          Array<{
            sequenceNo: number;
            effectiveAmountYuan: Prisma.Decimal | string | number | null;
            amountDeltaYuan: Prisma.Decimal | string | number | null;
          }>
        >;
      };
    }).contractSignedChange;
    if (typeof changeClient?.findMany !== "function") {
      return baseAmountCents;
    }
    const changes = await changeClient.findMany({
      where: {
        contractId,
        ...(baseVersionId ? { baseVersionId } : {}),
        status: "approved"
      },
      orderBy: [{ sequenceNo: "asc" }],
      select: { sequenceNo: true, effectiveAmountYuan: true, amountDeltaYuan: true }
    });
    if (!changes.length) return baseAmountCents;
    let total = baseAmountCents;
    for (const change of changes) {
      if (change.effectiveAmountYuan !== null && change.effectiveAmountYuan !== undefined) {
        total = decimalYuanToCentsBigInt(change.effectiveAmountYuan);
      } else {
        total += decimalYuanToCentsBigInt(change.amountDeltaYuan);
      }
    }
    return total > 0n ? total : 0n;
  }

  private async loadContractFinancialTotals(
    contractId: string,
    options: {
      excludePaymentRequestId?: string;
      excludeSettlementId?: string;
      excludeHistoricalSettled?: boolean;
    } = {}
  ): Promise<{
    cumulativeSettledCents: bigint;
    cumulativePayableCents: bigint;
    retentionWithheldCents: bigint;
    cumulativePaidCents: bigint;
    historicalPaidTotalCents: bigint;
    inFlightCents: bigint;
  }> {
    const [
      settlements,
      signedSettlements,
      takeover,
      siblingPayments,
      proxyBySource,
      convertedTempAdvanceCents
    ] = await Promise.all([
      typeof this.prisma.settlement?.findMany === "function"
        ? this.prisma.settlement.findMany({
            where: {
              contractId,
              status: { in: [...EFFECTIVE_SETTLEMENT_STATUSES] },
              ...(options.excludeSettlementId ? { id: { not: options.excludeSettlementId } } : {})
            },
            select: {
              id: true,
              code: true,
              amountCents: true,
              payableAmountCents: true,
              sourceType: true,
              sourceTakeoverId: true
            }
          })
        : Promise.resolve([]),
      typeof this.prisma.signedContractSettlement?.findMany === "function"
        ? this.prisma.signedContractSettlement.findMany({
            where: {
              contractKind: SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
              contractId,
              state: "confirmed"
            },
            select: {
              id: true,
              number: true,
              confirmationNo: true,
              amountYuan: true,
              retentionWithheldYuan: true,
              retentionReleasedYuan: true,
              payableAmountYuan: true
            }
          })
        : Promise.resolve([]),
      typeof this.prisma.contractTakeover?.findFirst === "function"
        ? this.prisma.contractTakeover.findFirst({
            where: {
              contractId,
              takeoverStatus: "confirmed",
              historicalBalanceConfirmedAt: { not: null }
            },
            select: { ...CONTRACT_TAKEOVER_BALANCE_SELECT, takeoverLevel: true }
          })
        : Promise.resolve(null),
      typeof this.prisma.paymentRequest?.findMany === "function"
        ? this.prisma.paymentRequest.findMany({
            where: {
              contractId,
              abandonedAt: null,
              status: { notIn: ["voided", "abandoned", "rejected", "draft"] }
            },
            select: {
              id: true,
              status: true,
              requestedAmountCents: true,
              approvedAmountCents: true,
              paidAmountCents: true,
              remainingWithdrawnCents: true
            }
          })
        : Promise.resolve([]),
      typeof this.prisma.settlement?.findMany === "function" &&
      typeof this.prisma.contractProxyExecution?.findMany === "function"
        ? contractProxyPaidForContract(
            this.prisma as unknown as Prisma.TransactionClient,
            contractId
          )
        : Promise.resolve(0n),
      loadConvertedTemporaryAdvanceForContract(this.prisma, contractId)
    ]);

    const settlementIds = settlements
      .map((row) => row.id)
      .filter((id): id is string => Boolean(id));
    const proxyRows =
      typeof this.prisma.projectProxyPayment?.findMany === "function"
        ? await this.prisma.projectProxyPayment.findMany({
            where: {
              voidedAt: null,
              OR: [
                { contractId },
                ...(settlementIds.length > 0 ? [{ settlementId: { in: settlementIds } }] : [])
              ]
            },
            select: { amountCents: true }
          })
        : [];

    const historicalBalance = toHistoricalContractPaymentBalance(
      takeover as ContractTakeoverBalanceRow | null
    );
    const nonTakeoverSettlements = settlements.filter(
      (row) =>
        row.sourceType !== "historical_takeover" &&
        (row.sourceTakeoverId ?? null) === null &&
        !row.code?.trim().startsWith("HT-OPEN-")
    );
    // 仅收录旧 Settlement 编号用于跨表去重；严禁写入 SignedContractSettlement 内部手填编号，
    // 防止同号负向红冲结算被静默吞没（P0-6）。
    const legacySettlementCodes = new Set<string>();
    for (const row of nonTakeoverSettlements) {
      const code = row.code?.trim();
      if (code) legacySettlementCodes.add(code);
    }
    const legacySettledCents = nonTakeoverSettlements.reduce(
      (sum, row) => sum + row.amountCents,
      0n
    );
    const legacyStoredPayableCents = nonTakeoverSettlements.reduce(
      (sum, row) => sum + legacySettlementStoredPayableCents(row),
      0n
    );
    const legacyAdvanceDeductions = await loadLegacySettlementAdvanceDeductions(
      this.prisma,
      nonTakeoverSettlements,
      historicalBalance ? (takeover as ContractTakeoverBalanceRow | null) : null
    );
    const legacyPayableCents =
      legacyStoredPayableCents + legacyAdvanceDeductions.totalDeductedCents;
    const legacyRetentionWithheldCents =
      legacySettledCents > legacyPayableCents ? legacySettledCents - legacyPayableCents : 0n;

    const seenSignedSettlementIds = new Set<string>();
    let signedSettledYuan = new Prisma.Decimal(0);
    let signedPayableYuan = new Prisma.Decimal(0);
    for (const row of signedSettlements) {
      if (row.id) {
        if (seenSignedSettlementIds.has(row.id)) continue;
        seenSignedSettlementIds.add(row.id);
      }
      const code =
        row.number?.trim() ||
        (row.confirmationNo != null
          ? `YSJS-${row.confirmationNo.toString()}`
          : row.id
            ? `YSJS-${row.id.slice(0, 6)}`
            : null);
      if (code && legacySettlementCodes.has(code)) continue;
      const rowAmount = new Prisma.Decimal(row.amountYuan == null ? 0 : row.amountYuan.toString());
      const rowPayable =
        row.payableAmountYuan !== null && row.payableAmountYuan !== undefined
          ? new Prisma.Decimal(row.payableAmountYuan.toString())
          : rowAmount
              .minus(
                new Prisma.Decimal(
                  row.retentionWithheldYuan == null ? 0 : row.retentionWithheldYuan.toString()
                )
              )
              .plus(
                new Prisma.Decimal(
                  row.retentionReleasedYuan == null ? 0 : row.retentionReleasedYuan.toString()
                )
              );
      signedSettledYuan = signedSettledYuan.plus(rowAmount);
      signedPayableYuan = signedPayableYuan.plus(rowPayable);
    }
    const signedSettledCents = settlementAmountYuanToCents(signedSettledYuan);
    const signedPayableCents = settlementAmountYuanToCents(signedPayableYuan);
    const signedRetentionWithheldCents =
      signedSettledCents > signedPayableCents ? signedSettledCents - signedPayableCents : 0n;
    const historicalSettledCents = options.excludeHistoricalSettled
      ? 0n
      : (historicalBalance?.settledCents ?? 0n);
    const cumulativeSettledCents =
      legacySettledCents + signedSettledCents + historicalSettledCents;

    const historicalRetentionNetCents =
      (historicalBalance?.retentionWithheldCents ?? 0n) -
      (historicalBalance?.retentionReleasedCents ?? 0n);
    const historicalRetentionWithheldCents =
      historicalRetentionNetCents > 0n ? historicalRetentionNetCents : 0n;
    const retentionWithheldCents =
      legacyRetentionWithheldCents +
      signedRetentionWithheldCents +
      historicalRetentionWithheldCents;
    const cumulativePayableCents = cumulativeSettledCents - retentionWithheldCents;

    const historicalAdvance = historicalAdvancePaymentBasis(
      historicalBalance ? (takeover as ContractTakeoverBalanceRow | null) : null
    );
    const historicalPaidDirectCents =
      (historicalBalance?.paidCents ?? 0n) + historicalAdvance.paidAdvanceOutsideHistoricalPaidCents;
    const historicalProxyPaidCents = historicalBalance?.proxyPaidCents ?? 0n;
    const historicalPaidTotalCents = historicalPaidDirectCents + historicalProxyPaidCents;

    let systemPaidCents = 0n;
    let inFlightCents = 0n;
    for (const row of siblingPayments) {
      systemPaidCents += row.paidAmountCents;
      if (
        options.excludePaymentRequestId &&
        row.id !== options.excludePaymentRequestId &&
        row.remainingWithdrawnCents == null
      ) {
        const occupied = row.approvedAmountCents ?? row.requestedAmountCents;
        const unpaid = occupied > row.paidAmountCents ? occupied - row.paidAmountCents : 0n;
        if (
          ["approval_pending", "in_approval", "approved_pending_payment", "partially_paid"].includes(
            row.status
          )
        ) {
          inFlightCents += unpaid;
        }
      }
    }

    const historicalInFlightCents =
      (historicalBalance?.approvalPendingPaymentCents ?? 0n) +
      (historicalBalance?.approvedPendingPaymentCents ?? 0n) +
      (historicalBalance?.otherConfirmedOccupancyCents ?? 0n);
    if (options.excludePaymentRequestId) {
      inFlightCents += historicalInFlightCents;
    }

    const systemProxyPaidCents =
      proxyRows.reduce((sum, row) => sum + row.amountCents, 0n) + proxyBySource;
    const cumulativePaidCents =
      systemPaidCents +
      historicalPaidTotalCents +
      systemProxyPaidCents +
      convertedTempAdvanceCents;

    return {
      cumulativeSettledCents,
      cumulativePayableCents,
      retentionWithheldCents,
      cumulativePaidCents,
      historicalPaidTotalCents,
      inFlightCents
    };
  }

  private async buildPaymentRiskSummary(
    actorUserId: string,
    paymentId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const paymentSelect = {
      id: true,
      projectId: true,
      contractId: true,
      contractVersionId: true,
      settlementId: true,
      signedSettlementId: true,
      affiliateContractFactId: true,
      affiliateContractLedgerId: true,
      code: true,
      status: true,
      sourceType: true,
      abandonedByUserId: true,
      paymentPlanId: true,
      requestedAmountCents: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      remainingWithdrawnCents: true,
      paymentMatter: true
    } as const;
    const payment =
      (await this.prisma.paymentRequest.findUnique({
        where: { id: paymentId },
        select: paymentSelect
      })) ??
      (typeof this.prisma.paymentRequest.findFirst === "function"
        ? await this.prisma.paymentRequest.findFirst({
            where: { code: paymentId },
            select: paymentSelect
          })
        : null);
    if (!payment) throw new NotFoundException("未找到该付款申请");
    const canRead = await canReadPaymentRequestRecord(
      this.prisma,
      this.visibility,
      payment,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该付款申请的风控摘要");
    }

    const scopes = await loadActorRoleScopes(this.visibility, actorUserId, payment.projectId);
    const isActiveReviewer =
      payment.status === "approval_pending" &&
      (await hasActiveApprovalReviewerAccess(
        this.prisma,
        "payment_request",
        payment.id,
        actorUserId,
        scopes
      ));
    const hasContractWideOverviewAccess =
      isActiveReviewer ||
      (visibleProjectSet.has(payment.projectId) &&
        scopes.effectiveRoleKeys.some((role) => PAYMENT_CONTRACT_OVERVIEW_ROLES.has(role)));

    const [
      project,
      contract,
      contractVersion,
      affiliateContractFact,
      contractTotals,
      invoices,
      duplicateRadar
    ] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: payment.projectId }, select: { name: true } }),
      payment.contractId
        ? this.prisma.contract.findUnique({
            where: { id: payment.contractId },
            select: { id: true, code: true, name: true, counterparty: true }
          })
        : Promise.resolve(null),
      hasContractWideOverviewAccess && payment.contractVersionId
        ? this.prisma.contractVersion.findUnique({
            where: { id: payment.contractVersionId },
            select: {
              id: true,
              amountCents: true,
              amountYuan: true,
              numericProtocolVersion: true,
              amountLimitType: true,
              status: true,
              draftData: true
            }
          })
        : Promise.resolve(null),
      !payment.contractId &&
      payment.affiliateContractFactId &&
      typeof this.prisma.projectAffiliateContractFact?.findUnique === "function"
        ? this.prisma.projectAffiliateContractFact.findUnique({
            where: { id: payment.affiliateContractFactId },
            select: {
              ledgerId: true,
              externalContractReference: true,
              counterpartyName: true,
              counterpartyVersionId: true,
              amountCents: true,
              amountNature: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve(null),
      hasContractWideOverviewAccess && payment.contractId
        ? this.loadContractFinancialTotals(payment.contractId, {
            excludePaymentRequestId: payment.id
          })
        : Promise.resolve(null),
      this.prisma.invoiceRecord.findMany({
        where: { sourceBusinessId: payment.id, status: "active" },
        select: { id: true, totalAmountCents: true }
      }),
      this.duplicateRadar.check(actorUserId, {
        businessType: "payment_request",
        businessId: payment.id
      })
    ]);

    const [partySnapshots, affiliateCounterpartyVersion] = await Promise.all([
      hasContractWideOverviewAccess && payment.contractVersionId
        ? this.prisma.contractPartySnapshot.findMany({
            where: { contractVersionId: payment.contractVersionId },
            select: { roleKey: true, snapshot: true }
          })
        : Promise.resolve([]),
      affiliateContractFact?.counterpartyVersionId &&
      typeof this.prisma.businessPartyVersion?.findUnique === "function"
        ? this.prisma.businessPartyVersion.findUnique({
            where: { id: affiliateContractFact.counterpartyVersionId },
            select: { snapshot: true }
          })
        : Promise.resolve(null)
    ]);

    const resolvedTitle =
      payment.paymentMatter ||
      contract?.name ||
      affiliateContractFact?.externalContractReference ||
      "付款申请";
    const effectiveRequestCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
    if (!hasContractWideOverviewAccess) {
      const restrictedFlags: RiskSummaryFlag[] = [];
      if (invoices.length === 0) {
        restrictedFlags.push({
          code: "missing_invoice",
          level: "warning",
          title: "暂未绑定发票",
          detail: "当前付款单尚未关联有效电子发票，审批通过后需跟进补票"
        });
      }
      return {
        businessType: "payment_request",
        businessId: payment.id,
        businessCode: payment.code,
        title: resolvedTitle,
        projectName: project?.name ?? null,
        amountCents: effectiveRequestCents.toString(),
        amountLabel: "本次付款申请金额",
        metrics: [
          {
            key: "current_requested",
            label: "本次申请金额",
            valueCents: effectiveRequestCents.toString()
          },
          {
            key: "current_paid",
            label: "本笔已付金额",
            valueCents: payment.paidAmountCents.toString()
          }
        ],
        progress: null,
        completeness: {
          archiveStatus: "not_required",
          archiveLabel: "仅限查看本笔付款范围",
          invoiceStatus: invoices.length > 0 ? "complete" : "missing",
          invoiceLabel: invoices.length > 0 ? `已关联 ${invoices.length} 张发票` : "暂未关联发票"
        },
        counterparty: buildCounterparty({
          name: contract?.counterparty ?? affiliateContractFact?.counterpartyName ?? null,
          accountName: null,
          bankName: null,
          bankAccount: null
        }),
        riskFlags: restrictedFlags,
        overallRiskLevel: overallRiskOf(restrictedFlags, duplicateRadar.hasDuplicates),
        duplicateRadar
      };
    }
    const affiliateLedgerId =
      payment.affiliateContractLedgerId ?? affiliateContractFact?.ledgerId ?? null;
    const affiliateCapacity =
      hasContractWideOverviewAccess &&
      !payment.contractId &&
      affiliateLedgerId &&
      typeof this.prisma.projectAffiliateContractFact?.findMany === "function" &&
      typeof this.prisma.projectAffiliateSettlementFact?.findMany === "function" &&
      typeof this.prisma.projectAffiliatePaymentFact?.findMany === "function"
        ? await loadAffiliateContractPaymentCapacity(
            this.prisma as unknown as Prisma.TransactionClient,
            {
              projectId: payment.projectId,
              affiliateContractLedgerId: affiliateLedgerId,
              excludePaymentRequestId: payment.id
            }
          ).catch((error) => {
            if (error instanceof NotFoundException) return null;
            throw error;
          })
        : null;

    const versionBase = resolveContractVersionBaseAmountCents(contractVersion);
    const isUnlimited = affiliateCapacity
      ? affiliateCapacity.amountNature === "uncapped"
      : versionBase.isUnlimited ||
        affiliateContractFact?.amountNature === "open_amount" ||
        affiliateContractFact?.amountNature === "uncapped";
    const baseContractTotalCents = affiliateCapacity
      ? affiliateCapacity.effectiveContractAmountCents
      : payment.contractId
        ? versionBase.amountCents
        : affiliateContractFact?.amountCents ?? null;
    const contractTotalCents = isUnlimited
      ? null
      : payment.contractId
        ? await this.loadEffectiveContractAmountCents(
            payment.contractId,
            payment.contractVersionId,
            baseContractTotalCents
          )
        : baseContractTotalCents;
    const cumulativeSettledCents =
      affiliateCapacity?.totalConfirmedSettledCents ??
      contractTotals?.cumulativeSettledCents ??
      0n;
    const cumulativePayableCents =
      affiliateCapacity?.totalConfirmedPayableCents ??
      contractTotals?.cumulativePayableCents ??
      0n;
    const affiliateRetentionCents =
      affiliateCapacity && affiliateCapacity.confirmedSignedRetentionWithheldCents > 0n
        ? affiliateCapacity.confirmedSignedRetentionWithheldCents
        : 0n;
    const retentionWithheldCents = affiliateCapacity
      ? affiliateRetentionCents
      : contractTotals?.retentionWithheldCents ?? 0n;
    const cumulativePaidCents = affiliateCapacity
      ? affiliateCapacity.actualPaidCents + affiliateCapacity.proxyPaidCents
      : contractTotals?.cumulativePaidCents ?? payment.paidAmountCents;
    const historicalPaidTotalCents = contractTotals?.historicalPaidTotalCents ?? 0n;
    const inFlightCents =
      affiliateCapacity?.outstandingPaymentRequestCents ??
      contractTotals?.inFlightCents ??
      0n;

    const currentUnpaidCents =
      payment.status === "paid" || payment.remainingWithdrawnCents != null
        ? 0n
        : effectiveRequestCents > payment.paidAmountCents
          ? effectiveRequestCents - payment.paidAmountCents
          : 0n;
    const projectedPaidCents = cumulativePaidCents + inFlightCents + currentUnpaidCents;
    const payableCapCents = cumulativeSettledCents > 0n
      ? cumulativePayableCents
      : (!isUnlimited && contractTotalCents && contractTotalCents > 0n ? contractTotalCents : null);
    const remainingAfterCents = payableCapCents !== null ? payableCapCents - projectedPaidCents : null;

    // Extract counterparty bank info
    const partySnap = partySnapshots.find((s) => ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey));
    const snapObj = recordObj(partySnap?.snapshot);
    const affiliatePartySnapObj = recordObj(affiliateCounterpartyVersion?.snapshot);
    const draftObj = recordObj(contractVersion?.draftData);
    const simpleForm = recordObj(draftObj.simpleForm);
    const counterparty = buildCounterparty({
      name:
        contract?.counterparty ??
        affiliateContractFact?.counterpartyName ??
        readString(snapObj, "name", "partyName") ??
        readString(affiliatePartySnapObj, "name", "partyName"),
      accountName:
        readString(snapObj, "bankAccountName", "accountName") ??
        readString(affiliatePartySnapObj, "bankAccountName", "accountName") ??
        readString(simpleForm, "partyBAccountName", "payeeAccountName"),
      bankName:
        readString(snapObj, "bankName", "openBankName") ??
        readString(affiliatePartySnapObj, "bankName", "openBankName") ??
        readString(simpleForm, "partyBBankName", "payeeBankName"),
      bankAccount:
        readString(snapObj, "bankAccount", "accountNo") ??
        readString(affiliatePartySnapObj, "bankAccount", "accountNo") ??
        readString(simpleForm, "partyBBankAccount", "payeeBankAccount")
    });

    const flags: RiskSummaryFlag[] = [];
    if (remainingAfterCents !== null && remainingAfterCents < 0n) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: cumulativeSettledCents > 0n
          ? (retentionWithheldCents > 0n ? "累计付款将超出生效结算可付额" : "累计付款将超出生效结算额")
          : "累计付款将超出合同总金额",
        detail: `本次批复后累计占用 ¥${formatMoneyCentsAsYuan(projectedPaidCents)}，超出控制基数 ¥${formatMoneyCentsAsYuan(-remainingAfterCents)}`
      });
    }
    if (
      contractTotalCents &&
      contractTotalCents > 0n &&
      !isUnlimited &&
      cumulativeSettledCents === 0n &&
      projectedPaidCents * 100n > contractTotalCents * 30n
    ) {
      flags.push({
        code: "prepayment_over_30pct",
        level: "warning",
        title: "无生效结算预付比例超 30%",
        detail: `尚未形成生效结算，本次累计占用已达合同总额的 ${calcPercent(projectedPaidCents, contractTotalCents)}%`
      });
    }
    if (contractVersion && contractVersion.status !== "effective") {
      flags.push({
        code: "contract_not_effective",
        level: "danger",
        title: "关联合同版本尚未归档生效",
        detail: "请核对合同双签归档确认状态后再办理付款"
      });
    }
    if (invoices.length === 0) {
      flags.push({
        code: "missing_invoice",
        level: "warning",
        title: "暂未绑定发票",
        detail: "当前付款单尚未关联有效电子发票，审批通过后需跟进补票"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与签约相对方不一致",
        detail: `签约方「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致，请核实委托收款说明`
      });
    }

    const metrics: RiskSummaryMetric[] = [
      {
        key: "contract_total",
        label: "合同总额",
        valueCents: isUnlimited ? null : contractTotalCents?.toString() ?? null,
        valueText: isUnlimited ? "无固定总价" : contractTotalCents === null ? "—" : null
      },
      {
        key: "cumulative_settled",
        label: "累计生效结算",
        valueCents: cumulativeSettledCents.toString()
      },
      ...(retentionWithheldCents > 0n
        ? [
            {
              key: "retention_withheld",
              label: "质保金扣留（未到期）",
              valueCents: retentionWithheldCents.toString(),
              tone: "default" as const
            }
          ]
        : []),
      {
        key: "cumulative_paid",
        label: "累计已付",
        valueCents: cumulativePaidCents.toString(),
        ...(historicalPaidTotalCents > 0n
          ? { sublabel: `含历史期初 ¥${formatMoneyCentsAsYuan(historicalPaidTotalCents)}` }
          : {})
      },
      {
        key: "in_flight",
        label: "其他在途占用",
        valueCents: inFlightCents.toString(),
        tone: inFlightCents > 0n ? "warning" : "default"
      },
      {
        key: "remaining_after",
        label: "批后剩余可付",
        valueCents: remainingAfterCents?.toString() ?? null,
        valueText: remainingAfterCents === null ? "—" : null,
        tone: remainingAfterCents !== null && remainingAfterCents < 0n ? "danger" : "success"
      }
    ];

    const progressTotal = payableCapCents;
    const progressPercent = progressTotal ? calcPercent(projectedPaidCents, progressTotal) : 0;
    const progressTone: MetricTone = progressPercent > 100 ? "danger" : progressPercent >= 85 ? "warning" : "default";

    return {
      businessType: "payment_request",
      businessId: payment.id,
      businessCode: payment.code,
      title: resolvedTitle,
      projectName: project?.name ?? null,
      amountCents: effectiveRequestCents.toString(),
      amountLabel: "本次付款申请金额",
      metrics,
      progress: progressTotal
        ? {
            label:
              cumulativeSettledCents > 0n
                ? retentionWithheldCents > 0n
                  ? "累计付款占生效结算可付额进度"
                  : "累计付款占生效结算进度"
                : "累计付款占合同总额进度",
            currentCents: projectedPaidCents.toString(),
            totalCents: progressTotal.toString(),
            percent: progressPercent,
            tone: progressTone
          }
        : null,
      completeness: {
        archiveStatus:
          contractVersion?.status === "effective"
            ? "complete"
            : affiliateContractFact
              ? "not_required"
              : "pending",
        archiveLabel:
          contractVersion?.status === "effective"
            ? "合同已归档生效"
            : affiliateContractFact
              ? "表外合同已登记确认"
              : "合同归档待完成",
        invoiceStatus: invoices.length > 0 ? "complete" : "missing",
        invoiceLabel: invoices.length > 0 ? `已关联 ${invoices.length} 张发票` : "暂未关联发票"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildContractRiskSummary(
    actorUserId: string,
    businessType: string,
    id: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    let contractId = id;
    let targetVersionId: string | undefined;

    if (businessType === "contract_version") {
      const ver = await this.prisma.contractVersion.findUnique({
        where: { id },
        select: { id: true, contractId: true }
      });
      if (!ver) throw new NotFoundException("未找到该合同版本");
      contractId = ver.contractId;
      targetVersionId = ver.id;
    }

    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        projectId: true,
        ownerUserId: true,
        contractTypeKey: true,
        code: true,
        temporaryCode: true,
        name: true,
        counterparty: true
      }
    });
    if (!contract) throw new NotFoundException("未找到该合同");
    if (!visibleProjectSet.has(contract.projectId)) {
      throw new ForbiddenException("当前账号无权查看该合同的风控摘要");
    }

    const versions = await this.prisma.contractVersion.findMany({
      where: { contractId: contract.id, status: { not: "deleting" } },
      orderBy: { versionNo: "desc" },
      select: {
        id: true,
        versionNo: true,
        status: true,
        firstSubmittedAt: true,
        amountCents: true,
        amountYuan: true,
        numericProtocolVersion: true,
        amountLimitType: true,
        changeType: true,
        taxFactStatus: true,
        draftData: true
      }
    });

    const contractAccess = await canReadContractFullRecord(
      this.prisma,
      this.visibility,
      contract,
      versions,
      actorUserId,
      visibleProjectSet
    );
    if (!contractAccess.allowed) {
      throw new ForbiddenException("当前账号无权查看该合同的风控摘要");
    }

    const readableVersions = versions.filter((v) =>
      canReadContractVersionDraft(v, contract.ownerUserId, actorUserId, contractAccess.scopes)
    );
    if (targetVersionId && !readableVersions.some((v) => v.id === targetVersionId)) {
      throw new ForbiddenException("当前账号无权查看该未提交合同草稿版本");
    }

    const currentVersion = (targetVersionId ? readableVersions.find((v) => v.id === targetVersionId) : readableVersions[0]) ?? readableVersions[0];
    if (!currentVersion) {
      if (versions.length > 0) {
        throw new ForbiddenException("当前账号无权查看该未提交合同草稿版本");
      }
      throw new NotFoundException("未找到该合同的有效版本");
    }

    const [project, contractTotals] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: contract.projectId }, select: { name: true } }),
      this.loadContractFinancialTotals(contract.id)
    ]);

    const [archiveFiles, partySnapshots] = await Promise.all([
      this.prisma.contractArchiveFile.findMany({
        where: { contractVersionId: currentVersion.id },
        select: { status: true }
      }),
      this.prisma.contractPartySnapshot.findMany({
        where: { contractVersionId: currentVersion.id },
        select: { roleKey: true, snapshot: true }
      })
    ]);

    const currentBase = resolveContractVersionBaseAmountCents(currentVersion);
    const isUnlimited = currentBase.isUnlimited;
    const effectiveContractAmountCents = isUnlimited
      ? null
      : await this.loadEffectiveContractAmountCents(
          contract.id,
          currentVersion.id,
          currentBase.amountCents
        );
    const contractEffectiveCents = effectiveContractAmountCents ?? currentBase.amountCents ?? 0n;
    const cumulativeSettledCents = contractTotals.cumulativeSettledCents;
    const cumulativePaidCents = contractTotals.cumulativePaidCents;
    const historicalPaidTotalCents = contractTotals.historicalPaidTotalCents;
    const prevVersion = readableVersions.find((v) => v.versionNo < currentVersion.versionNo);
    const prevBase = prevVersion ? resolveContractVersionBaseAmountCents(prevVersion) : null;
    const prevAmountCents = prevBase && !prevBase.isUnlimited ? prevBase.amountCents : null;
    const versionDeltaCents =
      !isUnlimited && currentBase.amountCents !== null && prevAmountCents !== null
        ? currentBase.amountCents - prevAmountCents
        : null;

    const partySnap = partySnapshots.find((s) => ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey));
    const snapObj = recordObj(partySnap?.snapshot);
    const draftObj = recordObj(currentVersion.draftData);
    const simpleForm = recordObj(draftObj.simpleForm);
    const counterparty = buildCounterparty({
      name: contract.counterparty || readString(snapObj, "name", "partyName"),
      accountName: readString(snapObj, "bankAccountName", "accountName") ?? readString(simpleForm, "partyBAccountName"),
      bankName: readString(snapObj, "bankName", "openBankName") ?? readString(simpleForm, "partyBBankName"),
      bankAccount: readString(snapObj, "bankAccount", "accountNo") ?? readString(simpleForm, "partyBBankAccount")
    });

    const archiveConfirmed = currentVersion.status === "effective" || archiveFiles.some((a) => a.status === "confirmed");
    const flags: RiskSummaryFlag[] = [];
    if (isUnlimited) {
      flags.push({
        code: "unlimited_contract_total",
        level: "info",
        title: "无固定总价合同（按实结算）",
        detail: "请重点核对单价条款、付款比例及结算确认边界"
      });
    }
    if (versionDeltaCents !== null && prevVersion && prevAmountCents !== null && prevAmountCents > 0n) {
      const pct = Number((versionDeltaCents * 10000n) / prevAmountCents) / 100;
      if (pct >= 10) {
        flags.push({
          code: "major_increase",
          level: "warning",
          title: `本次合同变更增额达 +${pct.toFixed(1)}%`,
          detail: `较 V${prevVersion.versionNo} 增加 ¥${formatMoneyCentsAsYuan(versionDeltaCents)}，建议对照下方红绿变更明细核验`
        });
      }
    }
    if (!archiveConfirmed && currentVersion.status !== "draft") {
      flags.push({
        code: "archive_pending",
        level: "warning",
        title: "双方盖章归档尚未确认生效",
        detail: "合同需完成盖章原件归档并由合同主管确认后才可进入结算与付款"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与签约相对方不一致",
        detail: `签约方「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致`
      });
    }

    const metrics: RiskSummaryMetric[] = [
      { key: "version_no", label: "当前版本", valueText: `V${currentVersion.versionNo}` },
      { key: "cumulative_settled", label: "累计生效结算", valueCents: cumulativeSettledCents.toString() },
      {
        key: "cumulative_paid",
        label: "累计已付金额",
        valueCents: cumulativePaidCents.toString(),
        ...(historicalPaidTotalCents > 0n
          ? { sublabel: `含历史期初 ¥${formatMoneyCentsAsYuan(historicalPaidTotalCents)}` }
          : {})
      },
      ...(versionDeltaCents !== null
        ? [{
            key: "version_delta",
            label: "较上版增减额",
            valueCents: versionDeltaCents.toString(),
            tone: (versionDeltaCents > 0n ? "warning" : "success") as MetricTone
          }]
        : [])
    ];

    const progress = !isUnlimited && contractEffectiveCents > 0n && cumulativeSettledCents > 0n
      ? {
          label: "累计结算占合同总额进度",
          currentCents: cumulativeSettledCents.toString(),
          totalCents: contractEffectiveCents.toString(),
          percent: calcPercent(cumulativeSettledCents, contractEffectiveCents),
          tone: (cumulativeSettledCents > contractEffectiveCents ? "danger" : "default") as MetricTone
        }
      : null;

    return {
      businessType: "contract",
      businessId: contract.id,
      businessCode: contract.code || contract.temporaryCode || contract.id.slice(0, 8),
      title: contract.name,
      projectName: project?.name ?? null,
      amountCents: isUnlimited ? null : contractEffectiveCents.toString(),
      amountLabel: isUnlimited ? "合同金额（无固定总价）" : `V${currentVersion.versionNo} 合同金额`,
      metrics,
      progress,
      completeness: {
        archiveStatus: archiveConfirmed ? "complete" : "pending",
        archiveLabel: archiveConfirmed ? "已归档生效" : "待归档确认",
        invoiceStatus: currentVersion.taxFactStatus === "confirmed" ? "complete" : "partial",
        invoiceLabel: currentVersion.taxFactStatus === "confirmed" ? "税务口径已核定" : "税务口径待确认"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: { hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }
    };
  }

  private async buildSettlementRiskSummary(
    actorUserId: string,
    settlementId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const settlementSelect = {
      id: true,
      projectId: true,
      contractId: true,
      contractVersionId: true,
      preparedByUserId: true,
      code: true,
      periodLabel: true,
      status: true,
      amountCents: true,
      payableAmountCents: true,
      paidAmountCents: true,
      sourceType: true,
      sourceTakeoverId: true
    } as const;
    const settlement =
      (await this.prisma.settlement.findUnique({
        where: { id: settlementId },
        select: settlementSelect
      })) ??
      (typeof this.prisma.settlement.findFirst === "function"
        ? await this.prisma.settlement.findFirst({
            where: { code: settlementId },
            select: settlementSelect
          })
        : null);
    if (!settlement) throw new NotFoundException("未找到该结算单");
    const canRead = await canReadSettlementRecord(
      this.prisma,
      this.visibility,
      settlement,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该结算单的风控摘要");
    }

    const [project, contract, version, contractTotals, signedDocs] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: settlement.projectId }, select: { name: true } }),
      this.prisma.contract.findUnique({ where: { id: settlement.contractId }, select: { code: true, name: true, counterparty: true } }),
      this.prisma.contractVersion.findUnique({
        where: { id: settlement.contractVersionId },
        select: {
          id: true,
          amountCents: true,
          amountYuan: true,
          numericProtocolVersion: true,
          amountLimitType: true
        }
      }),
      this.loadContractFinancialTotals(settlement.contractId, {
        excludeSettlementId: settlement.id,
        excludeHistoricalSettled:
          settlement.sourceType === "historical_takeover" ||
          (settlement.sourceTakeoverId ?? null) !== null ||
          settlement.code.startsWith("HT-OPEN-")
      }),
      this.prisma.settlementSignedDocument.findMany({
        where: { settlementId: settlement.id, status: "active" },
        select: { confirmedAt: true }
      })
    ]);

    const versionBase = resolveContractVersionBaseAmountCents(version);
    const isUnlimited = versionBase.isUnlimited;
    const effectiveContractTotalCents = isUnlimited
      ? null
      : await this.loadEffectiveContractAmountCents(
          settlement.contractId,
          settlement.contractVersionId,
          versionBase.amountCents ?? 0n
        );
    const priorTotalCents = contractTotals.cumulativeSettledCents;
    const projectedTotalCents = priorTotalCents + settlement.amountCents;
    const contractTotalCents = effectiveContractTotalCents ?? 0n;
    const archived =
      EFFECTIVE_SETTLEMENT_STATUS_SET.has(settlement.status) ||
      signedDocs.some((d) => Boolean(d.confirmedAt));

    const flags: RiskSummaryFlag[] = [];
    if (!isUnlimited && contractTotalCents > 0n && projectedTotalCents > contractTotalCents) {
      flags.push({
        code: "over_contract_cap",
        level: "danger",
        title: "累计结算将超出合同总金额",
        detail: `计入本期后累计结算 ¥${formatMoneyCentsAsYuan(projectedTotalCents)}，超出合同总额 ¥${formatMoneyCentsAsYuan(projectedTotalCents - contractTotalCents)}`
      });
    }
    if (!archived && settlement.status !== "draft") {
      flags.push({
        code: "settlement_archive_pending",
        level: "warning",
        title: "结算归档确认尚未完成",
        detail: "结算单审批通过后仍须归档确认方可生效并用于发起付款"
      });
    }

    const metrics: RiskSummaryMetric[] = [
      {
        key: "contract_total",
        label: "关联合同总额",
        valueCents: isUnlimited ? null : contractTotalCents.toString(),
        valueText: isUnlimited ? "无固定总价" : null
      },
      { key: "prior_settled", label: "往期累计生效结算", valueCents: priorTotalCents.toString() },
      {
        key: "projected_settled",
        label: "含本期预计累计",
        valueCents: projectedTotalCents.toString(),
        tone: !isUnlimited && contractTotalCents > 0n && projectedTotalCents > contractTotalCents ? "danger" : "default"
      },
      { key: "paid", label: "本单已付金额", valueCents: settlement.paidAmountCents.toString() }
    ];

    const progress = !isUnlimited && contractTotalCents > 0n
      ? {
          label: "累计结算占合同总额比例",
          currentCents: projectedTotalCents.toString(),
          totalCents: contractTotalCents.toString(),
          percent: calcPercent(projectedTotalCents, contractTotalCents),
          tone: (projectedTotalCents > contractTotalCents ? "danger" : projectedTotalCents * 100n >= contractTotalCents * 90n ? "warning" : "default") as MetricTone
        }
      : null;

    return {
      businessType: "settlement",
      businessId: settlement.id,
      businessCode: settlement.code,
      title: `${contract?.name ?? "合同结算"} · ${settlement.periodLabel}`,
      projectName: project?.name ?? null,
      amountCents: settlement.amountCents.toString(),
      amountLabel: "本期结算金额",
      metrics,
      progress,
      completeness: {
        archiveStatus: archived ? "complete" : "pending",
        archiveLabel: archived ? "已归档生效" : "待归档确认",
        invoiceStatus: "not_required",
        invoiceLabel: "随付款阶段核验发票"
      },
      counterparty: buildCounterparty({
        name: contract?.counterparty ?? null,
        accountName: null,
        bankName: null,
        bankAccount: null
      }),
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: { hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }
    };
  }

  private async buildSpotProcurementRiskSummary(
    actorUserId: string,
    businessType: string,
    id: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    let procurementId = id;
    let spotPaymentAuthorized = false;
    if (businessType === "spot_procurement_payment") {
      const sp = await this.prisma.spotProcurementPayment.findUnique({
        where: { id },
        select: { id: true, procurementId: true, projectId: true, status: true, handlerUserId: true, submittedAt: true }
      });
      if (!sp) throw new NotFoundException("未找到该零采付款单");
      const allowedSpotPaymentIds = await filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        [sp],
        actorUserId,
        visibleProjectSet,
        this.spotAccess
      );
      if (!allowedSpotPaymentIds.has(sp.id)) {
        throw new ForbiddenException("当前账号无权查看该零采付款单的风控摘要");
      }
      spotPaymentAuthorized = true;
      procurementId = sp.procurementId;
    }

    const procurement = await this.prisma.spotProcurement.findUnique({
      where: { id: procurementId },
      select: {
        id: true,
        projectId: true,
        code: true,
        status: true,
        applicantUserId: true,
        handlerUserId: true,
        supplierNameSnapshot: true,
        approvedAmountCents: true,
        currentVersionId: true
      }
    });
    if (!procurement) throw new NotFoundException("未找到该零星采购单");
    const canReadProcurement = await canReadSpotProcurementRecord(
      this.prisma,
      this.visibility,
      procurement,
      actorUserId,
      visibleProjectSet,
      this.spotAccess
    );
    if (!spotPaymentAuthorized && !canReadProcurement) {
      throw new ForbiddenException("当前账号无权查看该零星采购单的风控摘要");
    }

    const [project, version, rawPayments, duplicateRadar] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: procurement.projectId }, select: { name: true } }),
      procurement.currentVersionId
        ? this.prisma.spotProcurementVersion.findUnique({
            where: { id: procurement.currentVersionId },
            select: { id: true, applicationNameSnapshot: true, estimatedTotalAmount: true, reason: true }
          })
        : Promise.resolve(null),
      this.prisma.spotProcurementPayment.findMany({
        where: {
          procurementId: procurement.id,
          ...(businessType === "spot_procurement_payment"
            ? {
                OR: [
                  {
                    invalidatedAt: null,
                    status: { notIn: [...SPOT_PAYMENT_INACTIVE_RISK_STATUSES] }
                  },
                  { id }
                ]
              }
            : {
                invalidatedAt: null,
                status: { notIn: [...SPOT_PAYMENT_INACTIVE_RISK_STATUSES] }
              })
        },
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          status: true,
          invalidatedAt: true,
          handlerUserId: true,
          submittedAt: true,
          settlementAmountCents: true,
          companyPaymentAmountCents: true,
          paidAmountCents: true,
          merchantNameSnapshot: true,
          payeeNameSnapshot: true,
          payeeAccountNameSnapshot: true,
          payeeBankNameSnapshot: true,
          payeeBankAccountSnapshot: true
        }
      }),
      this.duplicateRadar.check(actorUserId, { businessType, businessId: id })
    ]);

    const nonForeignDraftPayments = rawPayments.filter(
      (p) =>
        p.status !== "draft" ||
        (businessType === "spot_procurement_payment" && p.id === id && p.handlerUserId === actorUserId)
    );
    const allowedPaymentIds = nonForeignDraftPayments.length
      ? await filterReadableSpotPaymentIds(
          this.prisma,
          this.visibility,
          nonForeignDraftPayments,
          actorUserId,
          visibleProjectSet,
          this.spotAccess
        )
      : new Set<string>();
    const visiblePayments = nonForeignDraftPayments.filter((p) => {
      if (!allowedPaymentIds.has(p.id)) return false;
      if (businessType === "spot_procurement_payment" && !canReadProcurement) {
        return p.id === id;
      }
      return true;
    });
    // 仅统计有效关联付款：严格排除草稿、已退回、已撤回、已驳回、已作废、已失效及已放弃，
    // 防止退回/撤回克隆草稿或历史撤回单导致累计申请额翻倍。
    const effectivePayments = visiblePayments.filter(
      (p) =>
        (p.invalidatedAt ?? null) === null &&
        !SPOT_PAYMENT_INACTIVE_RISK_STATUS_SET.has(p.status)
    );

    const [attachments, versionLines, invoices, rawLinkedClaims] = await Promise.all([
      version
        ? this.prisma.spotProcurementAttachment.findMany({
            where: { versionId: version.id },
            select: { id: true }
          })
        : Promise.resolve([]),
      version &&
      (version.estimatedTotalAmount === null || version.estimatedTotalAmount === undefined) &&
      (procurement.approvedAmountCents === null || procurement.approvedAmountCents === undefined || procurement.approvedAmountCents <= 0n) &&
      typeof this.prisma.spotProcurementLine?.findMany === "function"
        ? this.prisma.spotProcurementLine.findMany({
            where: { versionId: version.id },
            select: { estimatedAmount: true, quantity: true, estimatedUnitPrice: true }
          })
        : Promise.resolve([]),
      effectivePayments.length
        ? this.prisma.spotProcurementPaymentInvoice.findMany({
            where: { paymentId: { in: effectivePayments.map((p) => p.id) }, status: "active" },
            select: { id: true }
          })
        : Promise.resolve([]),
      canReadProcurement && typeof this.prisma.expenseClaim?.findMany === "function"
        ? this.prisma.expenseClaim.findMany({
            where: {
              OR: [
                { spotProcurementId: procurement.id },
                { procurementLinks: { some: { spotProcurementId: procurement.id, isActive: true } } }
              ],
              voidedAt: null,
              status: { notIn: [...GENERAL_CLAIM_INACTIVE_RISK_STATUSES] }
            },
            select: { id: true, status: true, requestedAmountCents: true, fundedAmountCents: true }
          })
        : Promise.resolve([])
    ]);

    const effectiveLinkedClaims = rawLinkedClaims.filter(
      (c) =>
        !c.status ||
        !GENERAL_CLAIM_INACTIVE_RISK_STATUSES.includes(
          c.status as (typeof GENERAL_CLAIM_INACTIVE_RISK_STATUSES)[number]
        )
    );
    const linkedClaimIds = effectiveLinkedClaims
      .map((c) => c.id)
      .filter((claimId): claimId is string => typeof claimId === "string" && claimId.length > 0);
    const siblingSpotClaimLinks =
      linkedClaimIds.length > 0 &&
      typeof this.prisma.expenseClaimProcurementLink?.findMany === "function"
        ? await this.prisma.expenseClaimProcurementLink.findMany({
            where: { expenseClaimId: { in: linkedClaimIds }, isActive: true },
            select: { expenseClaimId: true }
          })
        : [];
    const spotClaimLinkCountByClaimId = new Map<string, number>();
    for (const link of siblingSpotClaimLinks) {
      spotClaimLinkCountByClaimId.set(
        link.expenseClaimId,
        (spotClaimLinkCountByClaimId.get(link.expenseClaimId) ?? 0) + 1
      );
    }
    const singleLinkedClaims = effectiveLinkedClaims.filter(
      (c) => !c.id || (spotClaimLinkCountByClaimId.get(c.id) ?? 1) <= 1
    );
    const mergedLinkedClaims = effectiveLinkedClaims.filter(
      (c) => Boolean(c.id) && (spotClaimLinkCountByClaimId.get(c.id!) ?? 1) > 1
    );

    const headerEstimatedCents = parseDecimalYuanToCents(version?.estimatedTotalAmount);
    const approvedAmountCents =
      procurement.approvedAmountCents !== null &&
      procurement.approvedAmountCents !== undefined &&
      procurement.approvedAmountCents > 0n
        ? procurement.approvedAmountCents
        : null;
    const lineEstimatedCents =
      headerEstimatedCents === null && approvedAmountCents === null
        ? sumSpotLineEstimatedCents(versionLines)
        : null;
    const estimatedCents = headerEstimatedCents ?? approvedAmountCents ?? lineEstimatedCents;
    const directSpotPaymentCents = effectivePayments.reduce(
      (sum, p) => sum + (p.settlementAmountCents || p.companyPaymentAmountCents),
      0n
    );
    const linkedClaimTotalCents = singleLinkedClaims.reduce(
      (sum, c) => sum + c.requestedAmountCents,
      0n
    );
    const totalLinkedPaymentCents = directSpotPaymentCents + linkedClaimTotalCents;
    const totalPaidCents =
      effectivePayments.reduce((sum, p) => sum + p.paidAmountCents, 0n) +
      singleLinkedClaims.reduce((sum, c) => sum + c.fundedAmountCents, 0n);
    const linkedPaymentCount = effectivePayments.length + singleLinkedClaims.length;
    const primaryPayment = businessType === "spot_procurement_payment"
      ? visiblePayments.find((p) => p.id === id) ?? null
      : effectivePayments[0] ?? null;

    const counterparty = buildCounterparty({
      name: primaryPayment?.payeeNameSnapshot ?? primaryPayment?.merchantNameSnapshot ?? procurement.supplierNameSnapshot ?? null,
      accountName: primaryPayment?.payeeAccountNameSnapshot ?? null,
      bankName: primaryPayment?.payeeBankNameSnapshot ?? null,
      bankAccount: primaryPayment?.payeeBankAccountSnapshot ?? null
    });

    const flags: RiskSummaryFlag[] = [];
    if (attachments.length === 0) {
      flags.push({
        code: "missing_quotation",
        level: "warning",
        title: "暂未上传采购询价单或参考照片",
        detail: "建议核对现场材料需求与参考报价后再审批"
      });
    }
    if (estimatedCents !== null && estimatedCents > 0n && totalLinkedPaymentCents > estimatedCents) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: "关联付款金额已超出预估采购额",
        detail: `关联付款 ¥${formatMoneyCentsAsYuan(totalLinkedPaymentCents)} 超出预估 ¥${formatMoneyCentsAsYuan(estimatedCents)}`
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与供应商/收款方不一致",
        detail: `收款方「${counterparty.name}」与账户户名「${counterparty.accountName}」不一致`
      });
    }

    return {
      businessType: "spot_procurement",
      businessId: procurement.id,
      businessCode: procurement.code,
      title: version?.applicationNameSnapshot || version?.reason || "零星材料采购申请",
      projectName: project?.name ?? null,
      amountCents: (estimatedCents ?? (totalLinkedPaymentCents > 0n ? totalLinkedPaymentCents : null))?.toString() ?? null,
      amountLabel: estimatedCents !== null ? "预估采购金额" : "关联采购金额",
      metrics: [
        { key: "linked_payments", label: "关联付款笔数", valueText: `${linkedPaymentCount} 笔` },
        { key: "linked_amount", label: "关联付款总额", valueCents: totalLinkedPaymentCents.toString() },
        { key: "paid_amount", label: "累计已付", valueCents: totalPaidCents.toString() },
        ...(mergedLinkedClaims.length > 0
          ? [{
              key: "merged_claims",
              label: "含多单合并报销",
              valueText: `${mergedLinkedClaims.length} 笔（不计入单笔占用额）`
            }]
          : [])
      ],
      progress: estimatedCents && estimatedCents > 0n && totalLinkedPaymentCents > 0n
        ? {
            label: "付款占用预估采购额进度",
            currentCents: totalLinkedPaymentCents.toString(),
            totalCents: estimatedCents.toString(),
            percent: calcPercent(totalLinkedPaymentCents, estimatedCents),
            tone: totalLinkedPaymentCents > estimatedCents ? "danger" : "default"
          }
        : null,
      completeness: {
        archiveStatus: attachments.length > 0 ? "complete" : "pending",
        archiveLabel: attachments.length > 0 ? `已附 ${attachments.length} 份申请资料` : "暂未附询价/现场资料",
        invoiceStatus: invoices.length > 0 ? "complete" : effectivePayments.length > 0 ? "missing" : "not_required",
        invoiceLabel: invoices.length > 0 ? `已传 ${invoices.length} 份发票` : effectivePayments.length > 0 ? "暂未上传发票" : "采购付款时补传发票"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildGeneralProcurementRiskSummary(
    actorUserId: string,
    procurementId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const procurement = await this.prisma.generalProcurement.findUnique({
      where: { id: procurementId },
      select: {
        id: true,
        code: true,
        projectId: true,
        applicantUserId: true,
        applicantNameSnapshot: true,
        companyNameSnapshot: true,
        category: true,
        reason: true,
        requestedAmountCents: true,
        estimatedAmount: true,
        lines: true,
        requestProtocolVersion: true,
        status: true,
        archiveFileId: true
      }
    });
    if (!procurement) throw new NotFoundException("未找到该综合采购申请");
    const canRead = await canReadGeneralProcurementRecord(
      this.prisma,
      this.visibility,
      procurement,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该综合采购申请的风控摘要");
    }

    const [project, rawLinkedClaims, duplicateRadar] = await Promise.all([
      procurement.projectId
        ? this.prisma.project.findUnique({ where: { id: procurement.projectId }, select: { name: true } })
        : Promise.resolve(null),
      this.prisma.expenseClaim.findMany({
        where: {
          OR: [
            { generalProcurementId: procurement.id },
            { procurementLinks: { some: { generalProcurementId: procurement.id, isActive: true } } }
          ],
          voidedAt: null,
          status: { notIn: [...GENERAL_CLAIM_INACTIVE_RISK_STATUSES] }
        },
        select: { id: true, status: true, requestedAmountCents: true, fundedAmountCents: true }
      }),
      this.duplicateRadar.check(actorUserId, { businessType: "general_procurement", businessId: procurement.id })
    ]);

    const effectiveLinkedClaims = rawLinkedClaims.filter(
      (c) => !c.status || !GENERAL_CLAIM_INACTIVE_RISK_STATUSES.includes(c.status as (typeof GENERAL_CLAIM_INACTIVE_RISK_STATUSES)[number])
    );
    const linkedClaimIds = effectiveLinkedClaims
      .map((c) => c.id)
      .filter((claimId): claimId is string => typeof claimId === "string" && claimId.length > 0);
    const siblingLinks =
      linkedClaimIds.length > 0 &&
      typeof this.prisma.expenseClaimProcurementLink?.findMany === "function"
        ? await this.prisma.expenseClaimProcurementLink.findMany({
            where: { expenseClaimId: { in: linkedClaimIds }, isActive: true },
            select: { expenseClaimId: true }
          })
        : [];
    const linkCountByClaimId = new Map<string, number>();
    for (const link of siblingLinks) {
      linkCountByClaimId.set(
        link.expenseClaimId,
        (linkCountByClaimId.get(link.expenseClaimId) ?? 0) + 1
      );
    }
    const singleLinkedClaims = effectiveLinkedClaims.filter(
      (c) => !c.id || (linkCountByClaimId.get(c.id) ?? 1) <= 1
    );
    const mergedLinkedClaims = effectiveLinkedClaims.filter(
      (c) => Boolean(c.id) && (linkCountByClaimId.get(c.id!) ?? 1) > 1
    );

    const amountCents =
      procurement.requestedAmountCents ??
      parseDecimalYuanToCents(procurement.estimatedAmount) ??
      sumGeneralLineEstimatedCents(procurement.lines);
    const linkedClaimTotalCents = singleLinkedClaims.reduce((sum, c) => sum + c.requestedAmountCents, 0n);
    const linkedFundedCents = singleLinkedClaims.reduce((sum, c) => sum + c.fundedAmountCents, 0n);

    const flags: RiskSummaryFlag[] = [];
    if (amountCents !== null && amountCents > 0n && linkedClaimTotalCents > amountCents) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: "关联付款/报销总额超出采购申请金额",
        detail: `关联请款 ¥${formatMoneyCentsAsYuan(linkedClaimTotalCents)} 超出申请额 ¥${formatMoneyCentsAsYuan(amountCents)}`
      });
    }
    const isV1Legacy = procurement.requestProtocolVersion === 1;
    if (isV1Legacy && !procurement.archiveFileId && procurement.status === "approved_pending_archive") {
      flags.push({
        code: "archive_pending",
        level: "warning",
        title: "采购资料尚未归档",
        detail: "完成采购后请及时上传资料归档"
      });
    }

    return {
      businessType: "general_procurement",
      businessId: procurement.id,
      businessCode: procurement.code,
      title: procurement.reason || "综合采购申请",
      projectName: project?.name ?? procurement.companyNameSnapshot ?? null,
      amountCents: amountCents?.toString() ?? null,
      amountLabel: "申请/预估采购金额",
      metrics: [
        { key: "applicant", label: "申请人", valueText: procurement.applicantNameSnapshot },
        { key: "linked_claims", label: "关联付款/报销总额", valueCents: linkedClaimTotalCents.toString() },
        { key: "linked_funded", label: "累计已付", valueCents: linkedFundedCents.toString() },
        ...(mergedLinkedClaims.length > 0
          ? [{
              key: "merged_claims",
              label: "含多单合并报销",
              valueText: `${mergedLinkedClaims.length} 笔（不计入单笔占用额）`
            }]
          : [])
      ],
      progress: amountCents && amountCents > 0n && linkedClaimTotalCents > 0n
        ? {
            label: "关联请款占申请额比例",
            currentCents: linkedClaimTotalCents.toString(),
            totalCents: amountCents.toString(),
            percent: calcPercent(linkedClaimTotalCents, amountCents),
            tone: linkedClaimTotalCents > amountCents ? "danger" : "default"
          }
        : null,
      completeness: {
        archiveStatus:
          procurement.status === "closed"
            ? "complete"
            : !isV1Legacy
              ? "not_required"
              : procurement.archiveFileId
                ? "complete"
                : "pending",
        archiveLabel:
          procurement.status === "closed"
            ? "采购已完成（单据齐备）"
            : !isV1Legacy
              ? "采购办理中（审批单已自动留存）"
              : procurement.archiveFileId
                ? "采购资料已保存"
                : "采购资料待补充",
        invoiceStatus: "not_required",
        invoiceLabel: "随关联报销/付款核验"
      },
      counterparty: null,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildExpenseClaimRiskSummary(
    actorUserId: string,
    claimId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const claim = await this.prisma.expenseClaim.findUnique({
      where: { id: claimId },
      select: {
        id: true,
        code: true,
        claimType: true,
        status: true,
        submittedAt: true,
        approvalInstanceId: true,
        projectId: true,
        generalProcurementId: true,
        linkedProcurementKind: true,
        applicantUserId: true,
        handledByUserId: true,
        applicantNameSnapshot: true,
        companyEntityNameSnapshot: true,
        reason: true,
        requestedAmountCents: true,
        loanOffsetAmountCents: true,
        companyPayableAmountCents: true,
        fundedAmountCents: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        payeeBankNameSnapshot: true,
        payeeBankAccountSnapshot: true
      }
    });
    if (!claim) throw new NotFoundException("未找到该费用与报销单");

    const canRead = await canReadExpenseClaimRecord(
      this.prisma,
      this.visibility,
      claim,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该费用报销单的风控摘要");
    }

    const [project, lines, attachments, duplicateRadar] = await Promise.all([
      claim.projectId
        ? this.prisma.project.findUnique({ where: { id: claim.projectId }, select: { name: true } })
        : Promise.resolve(null),
      this.prisma.expenseClaimLine.findMany({
        where: { expenseClaimId: claim.id },
        select: { evidenceType: true, receiptCount: true, noEvidenceReason: true }
      }),
      this.prisma.expenseClaimAttachment.findMany({
        where: { expenseClaimId: claim.id, removedAt: null },
        select: { id: true, category: true }
      }),
      this.duplicateRadar.check(actorUserId, { businessType: "expense_claim", businessId: claim.id })
    ]);

    const hasMissingReceiptLines = lines.some((l) => l.evidenceType === "none" || l.receiptCount === 0);
    const counterparty = buildCounterparty({
      name: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? null,
      accountName: claim.payeeAccountNameSnapshot ?? null,
      bankName: claim.payeeBankNameSnapshot ?? null,
      bankAccount: claim.payeeBankAccountSnapshot ?? null
    });

    const flags: RiskSummaryFlag[] = [];
    if (attachments.length === 0) {
      flags.push({
        code: "missing_invoice",
        level: "warning",
        title: "暂未上传发票或报销凭证附件",
        detail: "请核对费用真实性或要求补充票据原件"
      });
    } else if (hasMissingReceiptLines) {
      flags.push({
        code: "partial_receipts",
        level: "warning",
        title: "存在无票据明细项",
        detail: "部分报销明细标注为无票/待补票，请审阅说明原因"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与报销收款人不一致",
        detail: `收款人「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致，请核实代收说明`
      });
    }

    const netPayable = claim.companyPayableAmountCents > 0n
      ? claim.companyPayableAmountCents
      : (claim.requestedAmountCents > claim.loanOffsetAmountCents
        ? claim.requestedAmountCents - claim.loanOffsetAmountCents
        : 0n);

    return {
      businessType: "expense_claim",
      businessId: claim.id,
      businessCode: claim.code,
      title: claim.reason || "费用与报销单",
      projectName: project?.name ?? claim.companyEntityNameSnapshot ?? null,
      amountCents: claim.requestedAmountCents.toString(),
      amountLabel: "本次申报金额",
      metrics: [
        { key: "loan_offset", label: "借款冲抵", valueCents: claim.loanOffsetAmountCents.toString() },
        { key: "company_payable", label: "公司应付净额", valueCents: netPayable.toString() },
        { key: "funded", label: "已实付金额", valueCents: claim.fundedAmountCents.toString() },
        { key: "line_count", label: "费用明细", valueText: `${lines.length} 笔 · ${attachments.length} 份附件` }
      ],
      progress: netPayable > 0n && claim.fundedAmountCents > 0n
        ? {
            label: "实付完成进度",
            currentCents: claim.fundedAmountCents.toString(),
            totalCents: netPayable.toString(),
            percent: calcPercent(claim.fundedAmountCents, netPayable),
            tone: claim.fundedAmountCents >= netPayable ? "success" : "default"
          }
        : null,
      completeness: {
        archiveStatus: "not_required",
        archiveLabel: "审批完自动留存电子审批单",
        invoiceStatus: attachments.length === 0 ? "missing" : hasMissingReceiptLines ? "partial" : "complete",
        invoiceLabel: attachments.length === 0 ? "未附票据附件" : hasMissingReceiptLines ? `已附 ${attachments.length} 份（含无票项）` : `已附 ${attachments.length} 份票据`
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildPaymentPlanRiskSummary(
    actorUserId: string,
    planId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const plan = await this.prisma.paymentPlan.findUnique({
      where: { id: planId },
      select: {
        id: true,
        code: true,
        projectId: true,
        title: true,
        periodType: true,
        periodStartDate: true,
        periodEndDate: true,
        status: true,
        submissionCount: true,
        submittedAt: true,
        currentApprovalInstanceId: true,
        ourCompanyTotalCents: true,
        affiliateTotalCents: true,
        itemCount: true,
        createdByUserId: true,
        submittedByUserId: true,
        project: { select: { name: true } },
        items: {
          select: {
            id: true,
            lineNo: true,
            paymentSubjectType: true,
            contractId: true,
            affiliateContractLedgerId: true,
            payeeNameSnapshot: true,
            plannedPayerAccountScopeKey: true,
            requestedAmountCents: true,
            paymentMatter: true,
            amountCalculationExplanation: true
          },
          orderBy: { lineNo: "asc" }
        }
      }
    });
    if (!plan) throw new NotFoundException("未找到该项目资金计划");

    const scopes = await loadActorRoleScopes(this.visibility, actorUserId, plan.projectId);
    if (scopes.isGlobalSuperAdmin) {
      throw new ForbiddenException("当前账号无权查看该项目资金计划的风控摘要");
    }
    const isApplicant = plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId;
    const isNeverSubmittedAbandoned =
      plan.status === "abandoned" &&
      (plan.submissionCount ?? 0) === 0 &&
      !plan.submittedAt &&
      !plan.currentApprovalInstanceId &&
      !(await hasAnyApprovalInstance(this.prisma, "project_fund_plan", plan.id));
    if (plan.status === "draft" || isNeverSubmittedAbandoned) {
      if (!isApplicant) {
        throw new ForbiddenException("当前账号无权查看该项目资金计划的风控摘要");
      }
    } else {
      const isReviewer = await hasActiveApprovalReviewerAccess(
        this.prisma,
        "project_fund_plan",
        plan.id,
        actorUserId,
        scopes
      );
      const hasScopedReaderRole =
        visibleProjectSet.has(plan.projectId) &&
        scopes.effectiveRoleKeys.some((role) => PROJECT_FUND_PLAN_READ_ROLES.has(role));
      if (!isApplicant && !isReviewer && !hasScopedReaderRole) {
        throw new ForbiddenException("当前账号无权查看该项目资金计划的风控摘要");
      }
    }

    const totalCents = plan.ourCompanyTotalCents + plan.affiliateTotalCents;
    const flags: RiskSummaryFlag[] = [];
    if (plan.items.length === 0) {
      flags.push({
        code: "empty_plan_items",
        level: "warning",
        title: "本批次资金计划暂无明细行",
        detail: "请核对计划明细后再行审批"
      });
    }
    const missingBasisCount = plan.items.filter(
      (item) => !item.paymentMatter?.trim() || !item.amountCalculationExplanation?.trim()
    ).length;
    if (missingBasisCount > 0) {
      flags.push({
        code: "incomplete_line_basis",
        level: "warning",
        title: `有 ${missingBasisCount} 笔明细缺少付款事项或计算说明`,
        detail: "请审批人结合原合同与结算单核实请款依据"
      });
    }
    const seenContractPayees = new Set<string>();
    let duplicateLines = 0;
    for (const item of plan.items) {
      const refId = item.contractId ?? item.affiliateContractLedgerId ?? "";
      const payeeKey = normalizeCounterpartyName(item.payeeNameSnapshot);
      const dedupKey = `${refId}|${payeeKey}`;
      if (refId && seenContractPayees.has(dedupKey)) {
        duplicateLines += 1;
      } else if (refId) {
        seenContractPayees.add(dedupKey);
      }
    }
    if (duplicateLines > 0) {
      flags.push({
        code: "duplicate_plan_payee",
        level: "warning",
        title: `同批次存在 ${duplicateLines} 笔相同合同/收款方重复请款`,
        detail: "请核对是否误将同一笔款项拆分成多行重复申报"
      });
    }
    const missingPayerAccountCount = plan.items.filter(
      (item) => item.paymentSubjectType === "our_company" && !item.plannedPayerAccountScopeKey?.trim()
    ).length;
    if (missingPayerAccountCount > 0) {
      flags.push({
        code: "missing_planned_payer_account",
        level: "info",
        title: `有 ${missingPayerAccountCount} 笔我方付款明细未指定预计出款账户`,
        detail: "审批通过后将由出纳在办理实付时核定付款账户"
      });
    }

    return {
      businessType: "project_fund_plan",
      businessId: plan.id,
      businessCode: plan.code,
      title: plan.title || "项目资金计划",
      projectName: plan.project?.name ?? null,
      amountCents: totalCents.toString(),
      amountLabel: "本批计划申请总额",
      metrics: [
        { key: "our_company_total", label: "我方签约合计", valueCents: plan.ourCompanyTotalCents.toString() },
        { key: "affiliate_total", label: "施工企业合计", valueCents: plan.affiliateTotalCents.toString() },
        { key: "item_count", label: "明细笔数", valueText: `${plan.itemCount || plan.items.length} 笔` },
        { key: "period", label: "计划周期", valueText: `${plan.periodStartDate} 至 ${plan.periodEndDate}` }
      ],
      progress: null,
      completeness: {
        archiveStatus: "not_required",
        archiveLabel: "审批完自动留存批次审批单",
        invoiceStatus: "not_required",
        invoiceLabel: "随明细原合同与结算核验"
      },
      counterparty: null,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: EMPTY_DUPLICATE_RADAR
    };
  }

  private async buildOutboundLoanRiskSummary(
    actorUserId: string,
    loanId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const loan = await this.prisma.outboundLoan.findUnique({
      where: { id: loanId },
      select: {
        id: true,
        code: true,
        entryMode: true,
        status: true,
        borrowerKind: true,
        borrowerNameSnapshot: true,
        projectId: true,
        projectNameSnapshot: true,
        amountYuan: true,
        disbursedYuan: true,
        expectedRepayOn: true,
        preferredFundingChannel: true,
        reason: true,
        evidenceFileId: true,
        approvalInstanceId: true,
        registrationId: true,
        confirmedAt: true,
        approvedAt: true,
        rejectedAt: true,
        withdrawnAt: true,
        createdByUserId: true
      }
    });
    if (!loan) throw new NotFoundException("未找到该对外出借单");

    const scopes = await loadActorRoleScopes(this.visibility, actorUserId, loan.projectId);
    if (scopes.isGlobalSuperAdmin) {
      throw new ForbiddenException("当前账号无权查看该对外出借单的风控摘要");
    }
    const isApplicant = loan.createdByUserId === actorUserId;
    const isNeverSubmittedAbandoned =
      loan.status === "abandoned" &&
      !loan.approvalInstanceId &&
      !loan.registrationId &&
      !loan.confirmedAt &&
      !loan.approvedAt &&
      !loan.rejectedAt &&
      !loan.withdrawnAt &&
      !(await hasAnyApprovalInstance(this.prisma, "outbound_loan", loan.id));
    if (loan.status === "draft" || isNeverSubmittedAbandoned) {
      if (!isApplicant) {
        throw new ForbiddenException("当前账号无权查看该对外出借单的风控摘要");
      }
    } else {
      const isReviewer = await hasActiveApprovalReviewerAccess(
        this.prisma,
        "outbound_loan",
        loan.id,
        actorUserId,
        scopes
      );
      const hasGlobalRead = scopes.globalRoleKeys.some((role) => FINANCE_GLOBAL_LEDGER_READ_ROLES.has(role));
      const isScopedProjectManager =
        loan.entryMode === "approval" &&
        Boolean(loan.projectId && visibleProjectSet.has(loan.projectId)) &&
        scopes.projectRoleKeys.includes("project_manager");
      if (!isApplicant && !isReviewer && !hasGlobalRead && !isScopedProjectManager) {
        throw new ForbiddenException("当前账号无权查看该对外出借单的风控摘要");
      }
    }

    const amountCents = decimalYuanToCentsBigInt(loan.amountYuan);
    const disbursedCents = decimalYuanToCentsBigInt(loan.disbursedYuan);
    const flags: RiskSummaryFlag[] = [];
    if (!loan.evidenceFileId) {
      flags.push({
        code: "missing_loan_evidence",
        level: "warning",
        title: "暂未上传借款协议或佐证附件",
        detail: "建议核实借款书面凭据与还款承诺后再放行"
      });
    }
    if (!loan.expectedRepayOn) {
      flags.push({
        code: "missing_expected_repay_date",
        level: "info",
        title: "未填写预计归还日期",
        detail: "审批人可向申请人确认预期回款周期"
      });
    }
    if (loan.preferredFundingChannel === "public_cash") {
      flags.push({
        code: "public_cash_channel",
        level: "info",
        title: "拟从公共现金渠道出借",
        detail: "审批通过后须由公共现金保管人（综合部主管）办理"
      });
    }

    return {
      businessType: "outbound_loan",
      businessId: loan.id,
      businessCode: loan.code,
      title: loan.reason || "对外出借申请",
      projectName: loan.projectNameSnapshot ?? null,
      amountCents: amountCents.toString(),
      amountLabel: "申请出借金额",
      metrics: [
        { key: "borrower", label: "借款对象", valueText: loan.borrowerNameSnapshot },
        { key: "disbursed", label: "已放款金额", valueCents: disbursedCents.toString() },
        { key: "expected_repay_on", label: "预计归还日", valueText: loan.expectedRepayOn ?? "未约定" },
        {
          key: "funding_channel",
          label: "预计出款渠道",
          valueText: loan.preferredFundingChannel === "public_cash" ? "公共现金" : loan.preferredFundingChannel === "company_bank" ? "对公账户" : "待确认"
        }
      ],
      progress: amountCents > 0n && disbursedCents > 0n
        ? {
            label: "放款进度",
            currentCents: disbursedCents.toString(),
            totalCents: amountCents.toString(),
            percent: calcPercent(disbursedCents, amountCents),
            tone: disbursedCents >= amountCents ? "success" : "default"
          }
        : null,
      completeness: {
        archiveStatus: loan.evidenceFileId ? "complete" : "pending",
        archiveLabel: loan.evidenceFileId ? "已附借款依据附件" : "未附借款依据附件",
        invoiceStatus: "not_required",
        invoiceLabel: "对外出借无需发票"
      },
      counterparty: buildCounterparty({
        name: loan.borrowerNameSnapshot,
        accountName: null,
        bankName: null,
        bankAccount: null
      }),
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: EMPTY_DUPLICATE_RADAR
    };
  }

  private async buildCompanyTransferRiskSummary(
    actorUserId: string,
    transferId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const transfer = await this.prisma.companyTransfer.findUnique({
      where: { id: transferId },
      select: {
        id: true,
        code: true,
        kind: true,
        protocolVersion: true,
        status: true,
        approvalInstanceId: true,
        approvedAt: true,
        sourceCompanyId: true,
        destinationCompanyId: true,
        sourceProjectId: true,
        destinationProjectId: true,
        sourceAccountLast4: true,
        destinationAccountLast4: true,
        amountCents: true,
        reason: true,
        evidenceFileId: true,
        frozenParties: true,
        requiresParallelRepaymentApproval: true,
        applicantUserId: true
      }
    });
    if (!transfer) throw new NotFoundException("未找到该公司互转单");

    const scopeCache = new Map<string, Awaited<ReturnType<typeof loadActorRoleScopes>>>();
    const contextProjectId = transfer.sourceProjectId ?? transfer.destinationProjectId ?? null;
    const scopes = await loadActorRoleScopes(this.visibility, actorUserId, contextProjectId, scopeCache);
    if (scopes.isGlobalSuperAdmin) {
      throw new ForbiddenException("当前账号无权查看该公司互转单的风控摘要");
    }
    const isApplicant = transfer.applicantUserId === actorUserId;
    const isNeverSubmittedAbandoned =
      transfer.status === "abandoned" &&
      !transfer.approvalInstanceId &&
      !transfer.approvedAt &&
      !(await hasAnyApprovalInstance(this.prisma, "company_transfer", transfer.id));
    if (transfer.status === "draft" || isNeverSubmittedAbandoned) {
      if (!isApplicant) {
        throw new ForbiddenException("当前账号无权查看该公司互转单的风控摘要");
      }
    } else {
      const isReviewer = await hasActiveApprovalReviewerAccess(
        this.prisma,
        "company_transfer",
        transfer.id,
        actorUserId,
        scopes
      );
      const hasGlobalRead = scopes.globalRoleKeys.some((role) => FINANCE_GLOBAL_LEDGER_READ_ROLES.has(role));
      let hasBothProjectsFinanceRead = false;
      if (
        !hasGlobalRead &&
        transfer.sourceProjectId &&
        transfer.destinationProjectId &&
        visibleProjectSet.has(transfer.sourceProjectId) &&
        visibleProjectSet.has(transfer.destinationProjectId)
      ) {
        const [sourceScopes, destinationScopes] = await Promise.all([
          loadActorRoleScopes(this.visibility, actorUserId, transfer.sourceProjectId, scopeCache),
          loadActorRoleScopes(this.visibility, actorUserId, transfer.destinationProjectId, scopeCache)
        ]);
        hasBothProjectsFinanceRead =
          sourceScopes.effectiveRoleKeys.some((role) => COMPANY_TRANSFER_PROJECT_FINANCE_ROLES.has(role)) &&
          destinationScopes.effectiveRoleKeys.some((role) => COMPANY_TRANSFER_PROJECT_FINANCE_ROLES.has(role));
      }
      if (!isApplicant && !isReviewer && !hasGlobalRead && !hasBothProjectsFinanceRead) {
        throw new ForbiddenException("当前账号无权查看该公司互转单的风控摘要");
      }
    }

    const frozen = recordObj(transfer.frozenParties);
    const sourceCompanyName =
      readString(recordObj(frozen.sourceCompany), "name") ??
      readString(frozen, "sourceCompanyName") ??
      "转出公司";
    const destinationCompanyName =
      readString(recordObj(frozen.destinationCompany), "name") ??
      readString(frozen, "destinationCompanyName") ??
      "转入公司";
    const flags: RiskSummaryFlag[] = [];
    if (!transfer.evidenceFileId) {
      flags.push({
        code: "missing_transfer_evidence",
        level: "warning",
        title: "暂未上传互转依据或银行凭据附件",
        detail: "建议核对双方账户用途与内部调拨说明"
      });
    }
    if (transfer.requiresParallelRepaymentApproval) {
      flags.push({
        code: "parallel_repayment_approval",
        level: "info",
        title: "涉及跨公司代付归还，须经财务主管与老板并联确认",
        detail: "请核对原代付挂账金额与本次归还金额是否一致"
      });
    }

    return {
      businessType: "company_transfer",
      businessId: transfer.id,
      businessCode: transfer.code,
      title: transfer.reason || "公司账户互转",
      projectName: null,
      amountCents: transfer.amountCents.toString(),
      amountLabel: "公司互转金额",
      metrics: [
        { key: "kind", label: "互转类型", valueText: COMPANY_TRANSFER_KIND_LABELS[transfer.kind] ?? "账户互转" },
        {
          key: "source_company",
          label: "转出方",
          valueText: transfer.sourceAccountLast4 ? `${sourceCompanyName}（尾号 ${transfer.sourceAccountLast4}）` : sourceCompanyName
        },
        {
          key: "destination_company",
          label: "转入方",
          valueText: transfer.destinationAccountLast4 ? `${destinationCompanyName}（尾号 ${transfer.destinationAccountLast4}）` : destinationCompanyName
        },
        { key: "protocol", label: "审批方式", valueText: transfer.protocolVersion >= 2 ? "标准审批流程" : "历史单据" }
      ],
      progress: null,
      completeness: {
        archiveStatus: transfer.evidenceFileId ? "complete" : "pending",
        archiveLabel: transfer.evidenceFileId ? "已附互转依据附件" : "未附互转依据附件",
        invoiceStatus: "not_required",
        invoiceLabel: "内部账户互转无需发票"
      },
      counterparty: null,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: EMPTY_DUPLICATE_RADAR
    };
  }
}
