import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";
import {
  CONTRACT_TAKEOVER_BALANCE_SELECT,
  historicalAdvancePaymentBasis,
  legacySettlementStoredPayableCents,
  loadLegacySettlementAdvanceDeductions,
  toHistoricalContractPaymentBalance,
  type ContractTakeoverBalanceRow
} from "./contract-takeover-balance";
import {
  CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES,
  sumMoneyCents
} from "./settlement-payment-capacity";

const decimal = Prisma.Decimal.clone({ precision: 50 });

/** 付款写路径只登记下游合同；表外/对上结算不产生我方付款申请。 */
export const SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND = "downstream";

export interface ConfirmedSignedSettlementRow {
  id: string;
  number: string | null;
  amountYuan: Prisma.Decimal | string | null;
  retentionWithheldYuan?: Prisma.Decimal | string | null;
  retentionReleasedYuan?: Prisma.Decimal | string | null;
  payableAmountYuan?: Prisma.Decimal | string | null;
  confirmationNo: bigint | null;
  reviewedAt: Date | null;
}

export interface SignedSettlementCapacityFacts {
  /** 合同支付口径累计结算（已签 + 旧结算 + 历史起点），整数分。 */
  confirmedCents: bigint;
  /** 已签结算未释放质保金扣留，整数分（默认 0n）。 */
  retentionWithheldCents?: bigint;
  /** 已登记实付（含预付款实付与历史已付），整数分。 */
  paidCents: bigint;
  /** paidCents 中属于合同预付款的部分，用于区分未结算预付与异常超付。 */
  advancePaidCents: bigint;
  /** 审批中、批准待付、部分剩余的未付占用，整数分。 */
  outstandingCents: bigint;
  proxyPaidCents: bigint;
  historicalOutstandingCents: bigint;
}

export interface SignedSettlementPaymentCapacity {
  confirmedCents: bigint;
  retentionWithheldCents: bigint;
  payableCents: bigint;
  netPaidCents: bigint;
  occupiedCents: bigint;
  outstandingCents: bigint;
  advancePaidCents: bigint;
  unsettledAdvanceCents: bigint;
  overpayCents: bigint;
  abnormalOverpayCents: bigint;
  capacityShortfallCents: bigint;
  /** 可为负：实付/审批校验需还原当前申请自身在途后再判断。 */
  rawRemainingCents: bigint;
  remainingCents: bigint;
  /** 合同全部未付占用合计超过可付余额时暂停，后续新结算使余额足够自动解除。 */
  suspended: boolean;
}

export interface SignedSettlementPaymentBasis extends SignedSettlementPaymentCapacity {
  latestConfirmed: ConfirmedSignedSettlementRow & { amountYuan: Prisma.Decimal };
  confirmedContractYuan: Prisma.Decimal;
  payableContractYuan: Prisma.Decimal;
  signedConfirmedYuan: Prisma.Decimal;
  signedRetentionWithheldYuan: Prisma.Decimal;
  signedPayableYuan: Prisma.Decimal;
  legacyConfirmedCents: bigint;
  historicalConfirmedCents: bigint;
}

/** 累计结算按支付口口径先精确汇总到四位，再半入到分；负数按绝对值半入后恢复符号。 */
export function settlementAmountYuanToCents(value: Prisma.Decimal): bigint {
  const negative = value.isNegative();
  const absolute = value.abs().times(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const cents = BigInt(absolute.toFixed(0));
  return negative ? -cents : cents;
}

/**
 * 合同已签结算容量的纯计算：累计结算 - 有效净已付（含预付款、代付）- 全部未付占用。
 * 超付先按预付未结算部分解释，剩余才计异常超付；两者都不改写真实付款事实。
 */
export function calculateSignedSettlementPaymentCapacity(
  facts: SignedSettlementCapacityFacts
): SignedSettlementPaymentCapacity {
  const retentionWithheldCents = facts.retentionWithheldCents ?? 0n;
  const payableCents = facts.confirmedCents - retentionWithheldCents;
  const advancePaidCents = facts.advancePaidCents > facts.paidCents ? facts.paidCents : facts.advancePaidCents;
  const netPaidCents = facts.paidCents + facts.proxyPaidCents;
  const occupiedCents =
    netPaidCents + facts.outstandingCents + facts.historicalOutstandingCents;
  const overpayCents = netPaidCents > payableCents ? netPaidCents - payableCents : 0n;
  const advanceExcessCents =
    advancePaidCents > payableCents ? advancePaidCents - payableCents : 0n;
  const unsettledAdvanceCents = advanceExcessCents < overpayCents ? advanceExcessCents : overpayCents;
  const abnormalOverpayCents = overpayCents - unsettledAdvanceCents;
  const rawRemainingCents = payableCents - occupiedCents;
  const capacityShortfallCents = rawRemainingCents < 0n ? -rawRemainingCents : 0n;

  return {
    confirmedCents: facts.confirmedCents,
    retentionWithheldCents,
    payableCents,
    netPaidCents,
    occupiedCents,
    outstandingCents: facts.outstandingCents,
    advancePaidCents,
    unsettledAdvanceCents,
    overpayCents,
    abnormalOverpayCents,
    capacityShortfallCents,
    rawRemainingCents,
    remainingCents: rawRemainingCents > 0n ? rawRemainingCents : 0n,
    suspended: rawRemainingCents < 0n
  };
}

function amountYuan(value: Prisma.Decimal | string | null | undefined): Prisma.Decimal {
  return new decimal(value === null || value === undefined ? 0 : value.toString());
}

/** 确认序号定义“最近一期”；同毫秒时以复核时间与 id 稳定排序。 */
export function orderConfirmedSignedSettlements<
  T extends { confirmationNo: bigint | null; reviewedAt: Date | null; id: string }
>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => {
    if (
      left.confirmationNo !== null &&
      right.confirmationNo !== null &&
      left.confirmationNo !== right.confirmationNo
    ) {
      return left.confirmationNo > right.confirmationNo ? -1 : 1;
    }
    if (left.confirmationNo === null && right.confirmationNo !== null) return 1;
    if (left.confirmationNo !== null && right.confirmationNo === null) return -1;
    const leftReviewedAt = left.reviewedAt?.valueOf() ?? 0;
    const rightReviewedAt = right.reviewedAt?.valueOf() ?? 0;
    if (leftReviewedAt !== rightReviewedAt) return rightReviewedAt - leftReviewedAt;
    return right.id.localeCompare(left.id);
  });
}

export function paymentRequestOutstandingCents(payment: {
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
}): bigint {
  if (payment.remainingWithdrawnCents != null) return 0n;
  const payableAmountCents = ["approved_pending_payment", "partially_paid", "paid"].includes(
    payment.status
  )
    ? (payment.approvedAmountCents ?? payment.requestedAmountCents)
    : payment.requestedAmountCents;
  const outstanding = payableAmountCents - payment.paidAmountCents;
  return outstanding > 0n ? outstanding : 0n;
}

/**
 * 读取合同级已签结算付款容量：合同累计结算（含负数、旧结算、历史起点）
 * 减去已登记付款、在途申请、代付与历史占用。调用方需在同一事务内使用
 * lock=true，与已签结算提交/复核共享同一条合同级 advisory lock。
 */
export async function loadSignedSettlementPaymentBasis(
  tx: Prisma.TransactionClient,
  contractId: string,
  options: { lock?: boolean } = {}
): Promise<SignedSettlementPaymentBasis> {
  if (options.lock) {
    const lockSql = Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('signed-settlement:' || ${SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND} || ':' || ${contractId}, 0))`;
    const executeRaw = (tx as unknown as {
      $executeRaw?: (query: Prisma.Sql) => Promise<unknown>;
    }).$executeRaw;
    // `pg_advisory_xact_lock` returns void, which Prisma cannot deserialize from
    // $queryRaw on a real database; tests use $queryRaw doubles, production uses execute.
    if (typeof executeRaw === "function") {
      await executeRaw.call(tx, lockSql);
    } else {
      await tx.$queryRaw(lockSql);
    }
  }

  const signedRows = await tx.signedContractSettlement.findMany({
    where: {
      contractKind: SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
      contractId,
      state: "confirmed"
    },
    select: {
      id: true,
      number: true,
      amountYuan: true,
      retentionWithheldYuan: true,
      retentionReleasedYuan: true,
      payableAmountYuan: true,
      confirmationNo: true,
      reviewedAt: true
    }
  });
  const missingConfirmation = signedRows.find(
    (row) =>
      row.number === null ||
      row.amountYuan === null ||
      row.confirmationNo === null ||
      row.reviewedAt === null
  );
  if (missingConfirmation) {
    throw new ConflictException("已确认结算的编号、金额或确认顺序待核对");
  }

  const [legacyRows, takeover, requests, proxyRows, proxyBySource, convertedTempAdvanceCents] = await Promise.all([
    tx.settlement.findMany({
      where: {
        contractId,
        status: { in: [...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES] }
      },
      select: {
        id: true,
        amountCents: true,
        payableAmountCents: true,
        sourceType: true,
        sourceTakeoverId: true
      }
    }),
    tx.contractTakeover.findFirst({
      where: {
        contractId,
        takeoverStatus: "confirmed",
        historicalBalanceConfirmedAt: { not: null }
      },
      select: { ...CONTRACT_TAKEOVER_BALANCE_SELECT, takeoverLevel: true }
    }),
    tx.paymentRequest.findMany({
      where: {
        contractId,
        sourceType: { in: ["settlement", "contract_due", "signed_settlement", "contract_advance"] },
        status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
      },
      select: {
        sourceType: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    }),
    tx.projectProxyPayment.findMany({
      where: { voidedAt: null, contractId },
      select: { amountCents: true }
    }),
    contractProxyPaidForContract(tx, contractId),
    loadConvertedTemporaryAdvanceForContract(tx, contractId)
  ]);

  const historicalBalance = toHistoricalContractPaymentBalance(
    takeover as ContractTakeoverBalanceRow | null
  );
  const nonTakeoverLegacyRows = legacyRows.filter(
    (row) => row.sourceType !== "historical_takeover" && row.sourceTakeoverId === null
  );
  const legacyConfirmedCents = sumMoneyCents(
    nonTakeoverLegacyRows.map((row) => row.amountCents)
  );
  const legacyStoredPayableCents = sumMoneyCents(
    nonTakeoverLegacyRows.map((row) => legacySettlementStoredPayableCents(row))
  );
  const legacyAdvanceDeductions = await loadLegacySettlementAdvanceDeductions(
    tx,
    nonTakeoverLegacyRows,
    historicalBalance ? takeover : null
  );
  // 恒等式：
  //   legacyStoredPayableCents = legacyConfirmedCents - legacyRetentionWithheldCents - D_leg
  //   => legacyPayableBeforeAdvanceCents = legacyStoredPayableCents + D_leg
  //                                      = legacyConfirmedCents - legacyRetentionWithheldCents
  // 这样：
  //   1) 旧结算质保金扣留（legacyConfirmedCents - legacyPayableBeforeAdvanceCents）被严格扣留，不可提前超付；
  //   2) 已付侧统一计入全额历史预付 paidAdvanceOutsideHistoricalPaidCents（NONE 级 = 0，非 NONE 级 = grossAdvance），
  //      无论极简接管 'A'、分级接管 'B'/'C' 还是无等级接管 'NONE'，已抵扣历史预付既不蒸发也不双扣！
  const legacyPayableBeforeAdvanceCents =
    legacyStoredPayableCents + legacyAdvanceDeductions.totalDeductedCents;
  const historicalConfirmedCents = historicalBalance?.settledCents ?? 0n;
  const historicalPaidCents = historicalBalance?.paidCents ?? 0n;
  const historicalProxyPaidCents = historicalBalance?.proxyPaidCents ?? 0n;
  const historicalAdvance = historicalAdvancePaymentBasis(historicalBalance ? takeover : null);
  const withheldCents =
    (historicalBalance?.retentionWithheldCents ?? 0n) -
    (historicalBalance?.retentionReleasedCents ?? 0n);
  const historicalOutstandingCents =
    (historicalBalance?.approvalPendingPaymentCents ?? 0n) +
    (historicalBalance?.approvedPendingPaymentCents ?? 0n) +
    (withheldCents > 0n ? withheldCents : 0n) +
    (historicalBalance?.otherConfirmedOccupancyCents ?? 0n);

  const signedConfirmedYuan = signedRows.reduce(
    (total, row) => total.plus(amountYuan(row.amountYuan)),
    new decimal(0)
  );
  const signedRetentionWithheldYuan = signedRows.reduce((total, row) => {
    const netRetention = amountYuan(row.retentionWithheldYuan).minus(
      amountYuan(row.retentionReleasedYuan)
    );
    return total.plus(netRetention.gt(0) ? netRetention : 0);
  }, new decimal(0));
  const signedPayableYuan = signedRows.reduce((total, row) => {
    if (row.payableAmountYuan !== null && row.payableAmountYuan !== undefined) {
      return total.plus(amountYuan(row.payableAmountYuan));
    }
    return total.plus(
      amountYuan(row.amountYuan)
        .minus(amountYuan(row.retentionWithheldYuan))
        .plus(amountYuan(row.retentionReleasedYuan))
    );
  }, new decimal(0));
  const confirmedContractYuan = signedConfirmedYuan
    .plus(new decimal(legacyConfirmedCents.toString()).div(100))
    .plus(new decimal(historicalConfirmedCents.toString()).div(100));
  const payableContractYuan = signedPayableYuan
    .plus(new decimal(legacyPayableBeforeAdvanceCents.toString()).div(100))
    .plus(new decimal(historicalConfirmedCents.toString()).div(100));
  const confirmedCents = settlementAmountYuanToCents(confirmedContractYuan);
  const payableBeforeHistoricalCents = settlementAmountYuanToCents(payableContractYuan);
  const settlementRetentionWithheldCents = confirmedCents - payableBeforeHistoricalCents;
  const outstandingCents = requests.reduce(
    (total, request) => total + paymentRequestOutstandingCents(request),
    0n
  );
  const proxyPaidCents =
    sumMoneyCents(proxyRows.map((row) => row.amountCents)) +
    proxyBySource +
    historicalProxyPaidCents;
  const recordedPaidCents =
    requests.reduce((total, request) => total + request.paidAmountCents, 0n) +
    convertedTempAdvanceCents +
    historicalPaidCents +
    historicalAdvance.paidAdvanceOutsideHistoricalPaidCents;
  const systemAdvancePaidCents =
    requests.reduce(
      (total, request) =>
        request.sourceType === "contract_advance" ? total + request.paidAmountCents : total,
      0n
    ) + convertedTempAdvanceCents;
  const capacity = calculateSignedSettlementPaymentCapacity({
    confirmedCents,
    retentionWithheldCents: settlementRetentionWithheldCents,
    paidCents: recordedPaidCents,
    advancePaidCents: systemAdvancePaidCents + historicalAdvance.grossAdvanceCents,
    outstandingCents,
    proxyPaidCents,
    historicalOutstandingCents
  });

  const [latestConfirmed] = orderConfirmedSignedSettlements(signedRows);
  if (!latestConfirmed) {
    throw new ConflictException("该合同暂无可付款的已签结算，请先完成主管复核");
  }
  return {
    ...capacity,
    latestConfirmed: { ...latestConfirmed, amountYuan: amountYuan(latestConfirmed.amountYuan) },
    confirmedContractYuan,
    payableContractYuan,
    signedConfirmedYuan,
    signedRetentionWithheldYuan,
    signedPayableYuan,
    legacyConfirmedCents,
    historicalConfirmedCents
  };
}
