import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan, moneyCentsToApi } from "../money/decimal-money";
import { historicalAdvancePaymentBasis } from "./contract-takeover-balance";
import { readDirectPaymentContractLimit } from "./payment-text-agreement";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "./settlement-payment-capacity";
import { paymentRequestOutstandingCents } from "./signed-settlement-payment-capacity";

/** 合同预付款重点关注比例阈值：有效合同总额的 30%（3000 bps）。 */
export const CONTRACT_ADVANCE_WARNING_RATIO_BPS = 3000n;
export const CONTRACT_ADVANCE_WARNING_THRESHOLD_BPS = 3000;
export const CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT = "30%";

export interface ContractAdvanceVersionLimitRow {
  id: string;
  contractId: string;
  amountCents?: bigint | number | string | Prisma.Decimal | null;
  amountYuan?: Prisma.Decimal | null;
  amountLimitType?: string | null;
  numericProtocolVersion?: number | null;
  draftData?: unknown;
}

/**
 * 读取无固定总价合同（unlimited / uncapped / V2 空总价）上明确约定的固定预付款上限（分）。
 * - 非敞口合同返回 null；
 * - 敞口合同明确填写了正数 advanceLimitYuan 时返回对应分值；
 * - 敞口合同未填写固定预付款上限时返回 0n（默认禁止发起合同预付款申请）。
 */
export function readUncappedContractAdvanceLimitCents(
  version: Pick<
    ContractAdvanceVersionLimitRow,
    "amountLimitType" | "amountYuan" | "numericProtocolVersion" | "draftData"
  >
): bigint | null {
  const isUncapped =
    version.amountLimitType === "unlimited" ||
    version.amountLimitType === "uncapped" ||
    (version.numericProtocolVersion === 2 && version.amountYuan === null);
  if (!isUncapped) {
    return null;
  }
  const draft =
    version.draftData && typeof version.draftData === "object" && !Array.isArray(version.draftData)
      ? (version.draftData as Record<string, unknown>)
      : null;
  const simpleForm =
    draft?.simpleForm && typeof draft.simpleForm === "object" && !Array.isArray(draft.simpleForm)
      ? (draft.simpleForm as Record<string, unknown>)
      : null;
  const rawLimit =
    simpleForm && typeof simpleForm.advanceLimitYuan === "number"
      ? simpleForm.advanceLimitYuan
      : draft && typeof draft.advanceLimitYuan === "number"
        ? draft.advanceLimitYuan
        : null;
  if (rawLimit !== null && Number.isFinite(rawLimit) && rawLimit > 0) {
    return BigInt(
      new Prisma.Decimal(String(rawLimit))
        .mul(100)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(0)
    );
  }
  return 0n;
}

export interface ContractAdvanceCapacityRequestRow {
  id?: string;
  sourceType: string;
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
}

export interface ContractAdvanceHistoricalBalanceInput {
  takeoverLevel?: string | null;
  paidCents?: bigint | null;
  approvalPendingPaymentCents?: bigint | null;
  approvedPendingPaymentCents?: bigint | null;
  proxyPaidCents?: bigint | null;
  advancePaidCents?: bigint | null;
  advanceDeductedCents?: bigint | null;
  retentionWithheldCents?: bigint | null;
  retentionReleasedCents?: bigint | null;
  otherConfirmedOccupancyCents?: bigint | null;
}

export interface ContractAdvanceWarning {
  thresholdRatioBps: number;
  thresholdPercentText: string;
  unlimitedContractTotal: boolean;
  contractAmountCents: string | null;
  existingAdvanceOccupiedCents: string;
  currentRequestAmountCents: string;
  projectedCumulativeAdvanceCents: string;
  singleRequestRatioBps: number | null;
  singleRequestPercentText: string | null;
  cumulativeRatioBps: number | null;
  cumulativePercentText: string | null;
  singleRequestExceedsThreshold: boolean;
  cumulativeExceedsThreshold: boolean;
  exceedsThreshold: boolean;
  severity: "none" | "info" | "warning";
  label: string | null;
  message: string | null;
}

export interface ContractAdvanceCapacitySummary {
  unlimitedTotal: boolean;
  contractAmountCents: bigint | null;
  contractOccupiedCents: bigint;
  rawContractRemainingCents: bigint | null;
  contractRemainingCents: bigint | null;
  advancePaidCents: bigint;
  advanceInFlightCents: bigint;
  historicalUnsettledAdvanceCents: bigint;
  existingAdvanceOccupiedCents: bigint;
  warningThresholdAmountCents: bigint | null;
}

function ratioBpsForDisplay(amountCents: bigint, contractAmountCents: bigint, exceedsThreshold: boolean): number {
  const safeAmount = amountCents > 0n ? amountCents : 0n;
  const rounded = (safeAmount * 10000n + contractAmountCents / 2n) / contractAmountCents;
  const clamped =
    exceedsThreshold && rounded <= CONTRACT_ADVANCE_WARNING_RATIO_BPS
      ? CONTRACT_ADVANCE_WARNING_RATIO_BPS + 1n
      : rounded;
  return Number(clamped);
}

export function formatRatioBpsAsPercent(bps: number): string {
  const safe = Math.max(0, Math.trunc(bps));
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, "0");
  return `${whole}.${frac}%`;
}

/**
 * 合同预付款 30% 软预警计算（纯 BigInt 交叉乘法，无浮点误差）。
 * - 固定总价合同：单笔或累计预付严格超过有效合同总额的 30% 时标红提醒，不硬拦。
 * - 无固定总价合同：不计算比例，返回 info 提示由审批人结合合同约定把关。
 */
export function evaluateContractAdvanceWarning(input: {
  contractAmountCents: bigint | null;
  existingAdvanceOccupiedCents: bigint;
  currentRequestAmountCents: bigint;
}): ContractAdvanceWarning {
  const existing = input.existingAdvanceOccupiedCents > 0n ? input.existingAdvanceOccupiedCents : 0n;
  const current = input.currentRequestAmountCents > 0n ? input.currentRequestAmountCents : 0n;
  const projected = existing + current;

  if (input.contractAmountCents === null || input.contractAmountCents <= 0n) {
    return {
      thresholdRatioBps: CONTRACT_ADVANCE_WARNING_THRESHOLD_BPS,
      thresholdPercentText: CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT,
      unlimitedContractTotal: true,
      contractAmountCents: null,
      existingAdvanceOccupiedCents: moneyCentsToApi(existing),
      currentRequestAmountCents: moneyCentsToApi(current),
      projectedCumulativeAdvanceCents: moneyCentsToApi(projected),
      singleRequestRatioBps: null,
      singleRequestPercentText: null,
      cumulativeRatioBps: null,
      cumulativePercentText: null,
      singleRequestExceedsThreshold: false,
      cumulativeExceedsThreshold: false,
      exceedsThreshold: false,
      severity: "info",
      label: "无固定总价合同",
      message: "当前合同无固定总价，系统不按合同比例计算预付红线，请审批人结合合同付款约定与金额说明重点把关。"
    };
  }

  const contractAmountCents = input.contractAmountCents;
  const singleRequestExceedsThreshold =
    current * 10000n > contractAmountCents * CONTRACT_ADVANCE_WARNING_RATIO_BPS;
  const cumulativeExceedsThreshold =
    projected * 10000n > contractAmountCents * CONTRACT_ADVANCE_WARNING_RATIO_BPS;
  const exceedsThreshold = singleRequestExceedsThreshold || cumulativeExceedsThreshold;

  const singleRequestRatioBps = ratioBpsForDisplay(
    current,
    contractAmountCents,
    singleRequestExceedsThreshold
  );
  const cumulativeRatioBps = ratioBpsForDisplay(
    projected,
    contractAmountCents,
    cumulativeExceedsThreshold
  );
  const singleRequestPercentText = formatRatioBpsAsPercent(singleRequestRatioBps);
  const cumulativePercentText = formatRatioBpsAsPercent(cumulativeRatioBps);

  let message: string | null = null;
  if (exceedsThreshold) {
    if (singleRequestExceedsThreshold && existing > 0n) {
      message = `本次预付占合同有效总额 ${singleRequestPercentText}，累计预付占合同有效总额 ${cumulativePercentText}（已超过 ${CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT} 重点关注线），请审批人重点核对合同付款约定。`;
    } else if (singleRequestExceedsThreshold) {
      message = `本次预付占合同有效总额 ${singleRequestPercentText}（已超过 ${CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT} 重点关注线），请审批人重点核对合同付款约定。`;
    } else {
      message = `计入本次申请后，累计预付占合同有效总额 ${cumulativePercentText}（已超过 ${CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT} 重点关注线），请审批人重点核对合同付款约定。`;
    }
  }

  return {
    thresholdRatioBps: CONTRACT_ADVANCE_WARNING_THRESHOLD_BPS,
    thresholdPercentText: CONTRACT_ADVANCE_WARNING_THRESHOLD_TEXT,
    unlimitedContractTotal: false,
    contractAmountCents: moneyCentsToApi(contractAmountCents),
    existingAdvanceOccupiedCents: moneyCentsToApi(existing),
    currentRequestAmountCents: moneyCentsToApi(current),
    projectedCumulativeAdvanceCents: moneyCentsToApi(projected),
    singleRequestRatioBps,
    singleRequestPercentText,
    cumulativeRatioBps,
    cumulativePercentText,
    singleRequestExceedsThreshold,
    cumulativeExceedsThreshold,
    exceedsThreshold,
    severity: exceedsThreshold ? "warning" : "none",
    label: exceedsThreshold ? "预付超 30% 重点关注" : null,
    message
  };
}

export function calculateContractAdvanceCapacitySummary(input: {
  contractAmountCents: bigint | null;
  paymentRequests: readonly ContractAdvanceCapacityRequestRow[];
  proxyPaidCents: bigint;
  convertedTemporaryAdvanceCents?: bigint;
  historicalBalance?: ContractAdvanceHistoricalBalanceInput | null;
  excludePaymentRequestId?: string;
}): ContractAdvanceCapacitySummary {
  const activeRequests = input.paymentRequests.filter(
    (request) =>
      (!input.excludePaymentRequestId || request.id !== input.excludePaymentRequestId) &&
      (SETTLEMENT_CAPACITY_PAYMENT_STATUSES.includes(
        request.status as (typeof SETTLEMENT_CAPACITY_PAYMENT_STATUSES)[number]
      ) ||
        request.status === "paid")
  );

  let allRequestsOccupiedCents = 0n;
  let advancePaidCents = 0n;
  let advanceInFlightCents = 0n;
  for (const request of activeRequests) {
    const paid = request.paidAmountCents > 0n ? request.paidAmountCents : 0n;
    const outstanding = paymentRequestOutstandingCents(request);
    allRequestsOccupiedCents += paid + outstanding;
    if (request.sourceType === "contract_advance") {
      advancePaidCents += paid;
      advanceInFlightCents += outstanding;
    }
  }

  const historical = input.historicalBalance ?? null;
  const historicalAdvance = historical
    ? historicalAdvancePaymentBasis({
        takeoverLevel: historical.takeoverLevel,
        historicalAdvancePaidCents: historical.advancePaidCents ?? 0n,
        historicalAdvanceDeductedCents: historical.advanceDeductedCents ?? 0n
      })
    : {
        netAdvanceCents: 0n,
        paidAdvanceOutsideHistoricalPaidCents: 0n,
        advanceOutsidePaidTotalCents: 0n
      };
  const historicalRetentionUnreleasedCents = historical
    ? (historical.retentionWithheldCents ?? 0n) - (historical.retentionReleasedCents ?? 0n)
    : 0n;
  // 合同总额占用按真实累计已付口径计算：旧结算抵扣历史预付不增加 historicalPaidCents，
  // 因此必须计入 paidAdvanceOutsideHistoricalPaidCents（非 NONE 级 = 全额历史预付），
  // 防止已抵扣预付蒸发、突破合同总价上限；同时未结算预付预警仍按 netAdvanceCents 计算。
  const historicalOccupiedCents = historical
    ? (historical.paidCents ?? 0n) +
      (historical.approvalPendingPaymentCents ?? 0n) +
      (historical.approvedPendingPaymentCents ?? 0n) +
      (historical.proxyPaidCents ?? 0n) +
      historicalAdvance.paidAdvanceOutsideHistoricalPaidCents +
      (historicalRetentionUnreleasedCents > 0n ? historicalRetentionUnreleasedCents : 0n) +
      (historical.otherConfirmedOccupancyCents ?? 0n)
    : 0n;

  const proxyPaidCents = input.proxyPaidCents > 0n ? input.proxyPaidCents : 0n;
  const convertedTemporaryAdvanceCents =
    input.convertedTemporaryAdvanceCents && input.convertedTemporaryAdvanceCents > 0n
      ? input.convertedTemporaryAdvanceCents
      : 0n;
  advancePaidCents += convertedTemporaryAdvanceCents;
  const contractOccupiedCents =
    allRequestsOccupiedCents +
    convertedTemporaryAdvanceCents +
    proxyPaidCents +
    historicalOccupiedCents;
  const historicalUnsettledAdvanceCents = historicalAdvance.netAdvanceCents;
  const existingAdvanceOccupiedCents =
    advancePaidCents + advanceInFlightCents + historicalUnsettledAdvanceCents;

  if (input.contractAmountCents === null) {
    return {
      unlimitedTotal: true,
      contractAmountCents: null,
      contractOccupiedCents,
      rawContractRemainingCents: null,
      contractRemainingCents: null,
      advancePaidCents,
      advanceInFlightCents,
      historicalUnsettledAdvanceCents,
      existingAdvanceOccupiedCents,
      warningThresholdAmountCents: null
    };
  }

  const rawContractRemainingCents = input.contractAmountCents - contractOccupiedCents;
  const contractRemainingCents =
    rawContractRemainingCents > 0n ? rawContractRemainingCents : 0n;
  const warningThresholdAmountCents =
    (input.contractAmountCents * CONTRACT_ADVANCE_WARNING_RATIO_BPS) / 10000n;

  return {
    unlimitedTotal: false,
    contractAmountCents: input.contractAmountCents,
    contractOccupiedCents,
    rawContractRemainingCents,
    contractRemainingCents,
    advancePaidCents,
    advanceInFlightCents,
    historicalUnsettledAdvanceCents,
    existingAdvanceOccupiedCents,
    warningThresholdAmountCents
  };
}

/**
 * 解析合同预付款的有效合同总额上限（自动收敛已审批通过的「已签补充协议」金额）：
 * - 显式无固定总价（unlimited / uncapped）或 V2 敞口合同（amountYuan 为空且无已签补充约定总价）返回 null；
 * - 其余返回有效合同金额（分）。
 */
export async function resolveContractAdvanceLimitCents(
  tx: Partial<Pick<Prisma.TransactionClient, "$queryRaw" | "contractSignedChange">>,
  version: ContractAdvanceVersionLimitRow,
  projectId: string
): Promise<bigint | null> {
  if (version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped") {
    return null;
  }
  const directLimit = await readDirectPaymentContractLimit(
    tx,
    {
      id: version.id,
      contractId: version.contractId,
      amountLimitType: version.amountLimitType ?? "capped",
      amountYuan: version.amountYuan ?? null,
      numericProtocolVersion: version.numericProtocolVersion ?? null
    },
    projectId
  );
  if (directLimit !== null) {
    return directLimit;
  }
  if (version.numericProtocolVersion === 2 && (version.amountYuan === null || version.amountYuan === undefined)) {
    return null;
  }
  if (version.amountCents !== undefined && version.amountCents !== null) {
    return dbMoneyToBigInt(version.amountCents, "合同金额");
  }
  return null;
}

async function loadContractProxyPaidSafely(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<bigint> {
  const proxyClient = (tx as unknown as {
    projectProxyPayment?: {
      findMany?: (args: {
        where: { contractId: string; voidedAt: null };
        select: { amountCents: true };
      }) => Promise<Array<{ amountCents: bigint }>>;
    };
  }).projectProxyPayment;
  const legacyProxyRows =
    typeof proxyClient?.findMany === "function"
      ? await proxyClient.findMany({
          where: { contractId, voidedAt: null },
          select: { amountCents: true }
        })
      : [];
  const legacyProxyCents = legacyProxyRows.reduce((sum, row) => sum + row.amountCents, 0n);
  const hasNewProxyClients =
    typeof (tx as unknown as { settlement?: { findMany?: unknown } }).settlement?.findMany === "function" &&
    typeof (tx as unknown as { contractProxyExecution?: { findMany?: unknown } }).contractProxyExecution?.findMany === "function";
  const newProxyCents = hasNewProxyClients
    ? await contractProxyPaidForContract(tx, contractId)
    : 0n;
  return legacyProxyCents + newProxyCents;
}

async function loadConfirmedHistoricalBalanceSafely(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<ContractAdvanceHistoricalBalanceInput | null> {
  const takeoverClient = (tx as unknown as {
    contractTakeover?: {
      findFirst?: (args: {
        where: {
          contractId: string;
          takeoverStatus: string;
          historicalBalanceConfirmedAt: { not: null };
        };
        orderBy: { historicalBalanceConfirmedAt: "desc" };
        select: {
          takeoverLevel: true;
          historicalPaidCents: true;
          historicalApprovalPendingPaymentCents: true;
          historicalApprovedPendingPaymentCents: true;
          historicalProxyPaidCents: true;
          historicalAdvancePaidCents: true;
          historicalAdvanceDeductedCents: true;
          historicalRetentionWithheldCents: true;
          historicalRetentionReleasedCents: true;
          otherConfirmedOccupancyCents: true;
        };
      }) => Promise<{
        takeoverLevel?: string | null;
        historicalPaidCents: bigint | null;
        historicalApprovalPendingPaymentCents: bigint | null;
        historicalApprovedPendingPaymentCents: bigint | null;
        historicalProxyPaidCents: bigint | null;
        historicalAdvancePaidCents: bigint | null;
        historicalAdvanceDeductedCents: bigint | null;
        historicalRetentionWithheldCents: bigint | null;
        historicalRetentionReleasedCents: bigint | null;
        otherConfirmedOccupancyCents: bigint | null;
      } | null>;
    };
  }).contractTakeover;
  if (typeof takeoverClient?.findFirst !== "function") {
    return null;
  }
  const row = await takeoverClient.findFirst({
    where: {
      contractId,
      takeoverStatus: "confirmed",
      historicalBalanceConfirmedAt: { not: null }
    },
    orderBy: { historicalBalanceConfirmedAt: "desc" },
    select: {
      takeoverLevel: true,
      historicalPaidCents: true,
      historicalApprovalPendingPaymentCents: true,
      historicalApprovedPendingPaymentCents: true,
      historicalProxyPaidCents: true,
      historicalAdvancePaidCents: true,
      historicalAdvanceDeductedCents: true,
      historicalRetentionWithheldCents: true,
      historicalRetentionReleasedCents: true,
      otherConfirmedOccupancyCents: true
    }
  });
  if (!row) return null;
  return {
    takeoverLevel: row.takeoverLevel ?? null,
    paidCents: row.historicalPaidCents,
    approvalPendingPaymentCents: row.historicalApprovalPendingPaymentCents,
    approvedPendingPaymentCents: row.historicalApprovedPendingPaymentCents,
    proxyPaidCents: row.historicalProxyPaidCents,
    advancePaidCents: row.historicalAdvancePaidCents,
    advanceDeductedCents: row.historicalAdvanceDeductedCents,
    retentionWithheldCents: row.historicalRetentionWithheldCents,
    retentionReleasedCents: row.historicalRetentionReleasedCents,
    otherConfirmedOccupancyCents: row.otherConfirmedOccupancyCents
  };
}

export async function loadContractAdvanceCapacitySnapshot(
  tx: Prisma.TransactionClient,
  input: {
    contractId: string;
    projectId: string;
    contractVersion: ContractAdvanceVersionLimitRow;
    excludePaymentRequestId?: string;
  }
): Promise<ContractAdvanceCapacitySummary> {
  const [
    contractAmountCents,
    paymentRequests,
    proxyPaidCents,
    convertedTemporaryAdvanceCents,
    historicalBalance
  ] = await Promise.all([
      resolveContractAdvanceLimitCents(tx, input.contractVersion, input.projectId),
      tx.paymentRequest.findMany({
        where: {
          contractId: input.contractId,
          ...(input.excludePaymentRequestId ? { id: { not: input.excludePaymentRequestId } } : {}),
          status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
        },
        select: {
          id: true,
          sourceType: true,
          status: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          remainingWithdrawnCents: true
        }
      }),
      loadContractProxyPaidSafely(tx, input.contractId),
      loadConvertedTemporaryAdvanceForContract(tx, input.contractId),
      loadConfirmedHistoricalBalanceSafely(tx, input.contractId)
    ]);

  return calculateContractAdvanceCapacitySummary({
    contractAmountCents,
    paymentRequests,
    proxyPaidCents,
    convertedTemporaryAdvanceCents,
    historicalBalance,
    excludePaymentRequestId: input.excludePaymentRequestId
  });
}

export async function assertContractAdvanceTotalCapacity(
  tx: Prisma.TransactionClient,
  input: {
    contractId: string;
    projectId: string;
    contractVersion: ContractAdvanceVersionLimitRow;
    proposedAmountCents: bigint;
    excludePaymentRequestId?: string;
    errorPrefix?: string;
    actionVerb?: string;
  }
): Promise<{
  summary: ContractAdvanceCapacitySummary;
  warning: ContractAdvanceWarning;
}> {
  const summary = await loadContractAdvanceCapacitySnapshot(tx, {
    contractId: input.contractId,
    projectId: input.projectId,
    contractVersion: input.contractVersion,
    excludePaymentRequestId: input.excludePaymentRequestId
  });

  if (summary.unlimitedTotal) {
    const uncappedAdvanceCapCents =
      readUncappedContractAdvanceLimitCents({
        amountLimitType: "unlimited",
        draftData: input.contractVersion.draftData
      }) ?? 0n;
    if (uncappedAdvanceCapCents <= 0n) {
      throw new BadRequestException("无固定总价合同未约定固定预付款上限，禁止发起合同预付款申请");
    }
    const remainingAdvanceCents = uncappedAdvanceCapCents - summary.existingAdvanceOccupiedCents;
    if (input.proposedAmountCents > remainingAdvanceCents) {
      const prefix = input.errorPrefix ?? "无固定总价合同预付款超过合同约定的固定预付款上限";
      const verb = input.actionVerb ?? "申请";
      const remainingText = formatMoneyCentsAsYuan(
        remainingAdvanceCents > 0n ? remainingAdvanceCents : 0n
      );
      throw new BadRequestException(`${prefix}，当前最多可${verb} ${remainingText} 元`);
    }
  } else if (
    summary.contractAmountCents !== null &&
    summary.rawContractRemainingCents !== null &&
    input.proposedAmountCents > summary.rawContractRemainingCents
  ) {
    const prefix = input.errorPrefix ?? "合同预付款超过有效合同可申请总额";
    const verb = input.actionVerb ?? "申请";
    const remainingText = formatMoneyCentsAsYuan(summary.contractRemainingCents ?? 0n);
    throw new BadRequestException(`${prefix}，当前最多可${verb} ${remainingText} 元`);
  }

  const warning = evaluateContractAdvanceWarning({
    contractAmountCents: summary.contractAmountCents,
    existingAdvanceOccupiedCents: summary.existingAdvanceOccupiedCents,
    currentRequestAmountCents: input.proposedAmountCents
  });

  return { summary, warning };
}

export async function assertContractAdvanceCapacityForExistingPayment(
  tx: Prisma.TransactionClient,
  payment: {
    id: string;
    contractId: string;
    contractVersionId: string;
    projectId: string;
  },
  proposedAmountCents: bigint,
  options: {
    lock?: boolean;
    errorPrefix?: string;
    actionVerb?: string;
  } = {}
): Promise<void> {
  const versionClient = (tx as unknown as {
    contractVersion?: {
      findUnique?: (args: {
        where: { id: string };
        select: {
          id: true;
          contractId: true;
          amountCents: true;
          amountYuan: true;
          amountLimitType: true;
          numericProtocolVersion: true;
          draftData: true;
        };
      }) => Promise<ContractAdvanceVersionLimitRow | null>;
    };
    paymentRequest?: { findMany?: unknown };
  }).contractVersion;

  if (
    typeof versionClient?.findUnique !== "function" ||
    typeof (tx as unknown as { paymentRequest?: { findMany?: unknown } }).paymentRequest?.findMany !== "function"
  ) {
    return;
  }

  if (options.lock !== false && typeof tx.$queryRaw === "function") {
    await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Contract"
      WHERE "id" = ${payment.contractId}
      FOR UPDATE
    `);
  }

  const version = await versionClient.findUnique({
    where: { id: payment.contractVersionId },
    select: {
      id: true,
      contractId: true,
      amountCents: true,
      amountYuan: true,
      amountLimitType: true,
      numericProtocolVersion: true,
      draftData: true
    }
  });
  if (!version || version.contractId !== payment.contractId) {
    throw new ConflictException("付款申请的冻结合同版本不可核对");
  }

  await assertContractAdvanceTotalCapacity(tx, {
    contractId: payment.contractId,
    projectId: payment.projectId,
    contractVersion: version,
    proposedAmountCents,
    excludePaymentRequestId: payment.id,
    errorPrefix: options.errorPrefix ?? "合同预付款超过有效合同可付总额",
    actionVerb: options.actionVerb ?? "办理"
  });
}
