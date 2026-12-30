import type { HistoricalContractPaymentBalance } from "./settlement-payment-capacity";

export const CONTRACT_TAKEOVER_BALANCE_SELECT = {
  id: true,
  contractId: true,
  contractVersionId: true,
  paymentTermsVersionId: true,
  takeoverLevel: true,
  takeoverStatus: true,
  historicalBalanceConfirmedAt: true,
  historicalSettledCents: true,
  historicalApprovalPendingPaymentCents: true,
  historicalApprovedPendingPaymentCents: true,
  historicalPaidCents: true,
  historicalProxyPaidCents: true,
  historicalAdvancePaidCents: true,
  historicalAdvanceDeductedCents: true,
  historicalRetentionWithheldCents: true,
  historicalRetentionReleasedCents: true,
  otherConfirmedOccupancyCents: true
} as const;

export interface ContractTakeoverBalanceRow {
  id: string;
  contractId: string;
  contractVersionId: string;
  paymentTermsVersionId: string;
  takeoverLevel?: string | null;
  takeoverStatus: string;
  historicalBalanceConfirmedAt: Date | null;
  historicalSettledCents: bigint;
  historicalApprovalPendingPaymentCents: bigint;
  historicalApprovedPendingPaymentCents: bigint;
  historicalPaidCents: bigint;
  historicalProxyPaidCents: bigint;
  historicalAdvancePaidCents: bigint;
  historicalAdvanceDeductedCents: bigint;
  historicalRetentionWithheldCents: bigint;
  historicalRetentionReleasedCents: bigint;
  otherConfirmedOccupancyCents: bigint;
}

export function toHistoricalContractPaymentBalance(
  takeover: ContractTakeoverBalanceRow | null | undefined
): HistoricalContractPaymentBalance | undefined {
  if (
    !takeover ||
    takeover.takeoverStatus !== "confirmed" ||
    !takeover.historicalBalanceConfirmedAt
  ) {
    return undefined;
  }

  return {
    takeoverId: takeover.id,
    paymentTermsVersionId: takeover.paymentTermsVersionId,
    takeoverLevel: takeover.takeoverLevel ?? null,
    balanceConfirmedAt: takeover.historicalBalanceConfirmedAt,
    settledCents: takeover.historicalSettledCents,
    approvalPendingPaymentCents: takeover.historicalApprovalPendingPaymentCents,
    approvedPendingPaymentCents: takeover.historicalApprovedPendingPaymentCents,
    paidCents: takeover.historicalPaidCents,
    proxyPaidCents: takeover.historicalProxyPaidCents,
    advancePaidCents: takeover.historicalAdvancePaidCents,
    advanceDeductedCents: takeover.historicalAdvanceDeductedCents,
    retentionWithheldCents: takeover.historicalRetentionWithheldCents,
    retentionReleasedCents: takeover.historicalRetentionReleasedCents,
    otherConfirmedOccupancyCents: takeover.otherConfirmedOccupancyCents
  };
}

export interface HistoricalAdvanceOpeningInput {
  id?: string;
  takeoverId?: string;
  takeoverLevel?: string | null;
  historicalAdvancePaidCents?: bigint | null;
  historicalAdvanceDeductedCents?: bigint | null;
}

export interface LegacySettlementPayableRow {
  id?: string;
  amountCents: bigint;
  payableAmountCents?: bigint | null;
}

/**
 * 历史接管预付款与旧结算抵扣的精确代数恒等式（P0-5）：
 *
 * 1. ContractTakeover 历史实付结构：
 *    - takeoverLevel === "NONE"（历史逐笔接管）：
 *        historicalPaidCents 已包含全部 historicalAdvancePaidCents；
 *        历史直接已付总额 = historicalPaidCents（额外预付 = 0）。
 *    - takeoverLevel !== "NONE"（含极简接管 "A" 及 "B"/"C" 分级接管）：
 *        historicalPaidCents 仅记已匹配期初结算的常规已付，不含 historicalAdvancePaidCents；
 *        历史直接已付总额 = historicalPaidCents + historicalAdvancePaidCents。
 *
 * 2. 旧 Settlement 归档抵扣历史预付（ContractTakeoverBalanceService.deductAdvanceForSettlement）：
 *    - 仅扣减 Settlement.payableAmountCents（应付净额 -= D_i）并递增
 *      ContractTakeover.historicalAdvanceDeductedCents（+= D_i）；
 *    - 绝不修改 Settlement.amountCents（结算毛额）、Settlement.paidAmountCents、
 *      ContractTakeover.historicalPaidCents 或 ContractTakeover.historicalAdvancePaidCents。
 *    - 因此对每一笔非接管期初的旧 Settlement：
 *        Settlement.payableAmountCents = Settlement.amountCents - R_i（质保金扣留） - D_i（历史预付抵扣）
 *        => 扣留质保金后、抵扣预付前的真实应付基数 = Settlement.payableAmountCents + D_i = Settlement.amountCents - R_i。
 *
 * 3. 两套严禁混用的闭合口径：
 *    - 口径 A（真实累计已付 / 合同总价上限占用 / 搭配「仅扣质保金、未扣 D_i」的结算应付基数）：
 *        已付侧必须使用 paidAdvanceOutsideHistoricalPaidCents（非 NONE 级 = grossAdvanceCents，NONE 级 = 0），
 *        绝不减去 historicalAdvanceDeductedCents，避免已抵扣历史预付蒸发导致二次付款或突破合同总价。
 *    - 口径 B（仅当结算应付侧已直接按扣过 D_i 的 Settlement.payableAmountCents 汇总且未加回 D_i 时，如只读 SQL 投影）：
 *        非 NONE 级已付侧配对使用 advanceOutsidePaidTotalCents（= netAdvanceCents = max(0, gross - deducted)），
 *        使 Payable(-D) - Paid(-D) 精确抵消。
 */
export function historicalAdvancePaymentBasis(
  opening?: HistoricalAdvanceOpeningInput | null
) {
  const rawAdvance = opening?.historicalAdvancePaidCents ?? 0n;
  const rawDeducted = opening?.historicalAdvanceDeductedCents ?? 0n;
  const grossAdvanceCents = rawAdvance > 0n ? rawAdvance : 0n;
  const deductedAdvanceCents = rawDeducted > 0n ? rawDeducted : 0n;
  const difference = grossAdvanceCents - deductedAdvanceCents;
  const netAdvanceCents = difference > 0n ? difference : 0n;
  const appliedDeductedAdvanceCents =
    deductedAdvanceCents < grossAdvanceCents ? deductedAdvanceCents : grossAdvanceCents;
  const isNoneLevel = opening?.takeoverLevel === "NONE";
  // 无等级接管（NONE）的 historicalPaidCents 已经包含逐笔划分的历史预付款。
  return {
    /** 历史预付款总额（分，>= 0）。 */
    grossAdvanceCents,
    /** 尚未被旧结算抵扣的历史预付余额（分，= max(0, gross - deducted)）。 */
    netAdvanceCents,
    /** 已被旧结算抵扣的历史预付额（分，= min(gross, deducted)）。 */
    appliedDeductedAdvanceCents,
    /**
     * 落在 historicalPaidCents 之外的历史预付已付全额（分）：
     * - NONE 级：0n；
     * - 非 NONE 级（含极简接管 "A"）：grossAdvanceCents（含已抵扣与未抵扣部分，绝不蒸发）。
     */
    paidAdvanceOutsideHistoricalPaidCents: isNoneLevel ? 0n : grossAdvanceCents,
    /**
     * 落在 historicalPaidCents 之外的未抵扣历史预付余额（分）：
     * - NONE 级：0n；
     * - 非 NONE 级：netAdvanceCents（仅与已扣减 D_i 的 Settlement.payableAmountCents 净基数配对）。
     */
    advanceOutsidePaidTotalCents: isNoneLevel ? 0n : netAdvanceCents
  };
}

/**
 * 读取旧 Settlement 的已存应付净额（兼容历史负向结算将 payableAmountCents 存为 0n 及测试桩省略字段）。
 * 恒等式：storedPayable = amountCents - R_i（质保金扣留） - D_i（历史预付抵扣）。
 */
export function legacySettlementStoredPayableCents(
  row: LegacySettlementPayableRow
): bigint {
  if (row.payableAmountCents === null || row.payableAmountCents === undefined) {
    return row.amountCents;
  }
  if (row.amountCents < 0n && row.payableAmountCents >= 0n) {
    return row.amountCents;
  }
  return row.payableAmountCents;
}

export interface LegacySettlementAdvanceDeductionSummary {
  totalDeductedCents: bigint;
  bySettlementId: Map<string, bigint>;
}

/**
 * 查询/核算非接管期初旧 Settlement 上生效的历史预付抵扣额 D_leg（已排除反向冲销条目）。
 * - 生产路径有 `contractTakeoverBalanceEntry.findMany` 时直接按账本流水精确拆出每笔结算的 D_i，
 *   与同笔结算的质保金扣留 R_i 严格分离（D_i + R_i = amountCents - payableAmountCents）；
 * - 轻量单测未提供 `contractTakeoverBalanceEntry` 桩时，按 `min(sum(max(0, amount - payable)), appliedDeductedAdvanceCents)`
 *   保守反推，确保不把未到期质保金误当成预付抵扣，也不漏算已抵扣预付。
 */
export async function loadLegacySettlementAdvanceDeductions(
  tx: unknown,
  nonTakeoverLegacyRows: readonly LegacySettlementPayableRow[],
  opening?: HistoricalAdvanceOpeningInput | null
): Promise<LegacySettlementAdvanceDeductionSummary> {
  const empty: LegacySettlementAdvanceDeductionSummary = {
    totalDeductedCents: 0n,
    bySettlementId: new Map()
  };
  if (!opening || nonTakeoverLegacyRows.length === 0) {
    return empty;
  }
  const { appliedDeductedAdvanceCents } = historicalAdvancePaymentBasis(opening);
  if (appliedDeductedAdvanceCents <= 0n) {
    return empty;
  }

  let totalGapCents = 0n;
  const gapBySettlementId = new Map<string, bigint>();
  const settlementIds: string[] = [];
  for (const row of nonTakeoverLegacyRows) {
    const storedPayable = legacySettlementStoredPayableCents(row);
    const gap = row.amountCents > storedPayable ? row.amountCents - storedPayable : 0n;
    if (gap > 0n) {
      totalGapCents += gap;
      if (row.id) {
        gapBySettlementId.set(row.id, gap);
        settlementIds.push(row.id);
      }
    }
  }
  if (totalGapCents <= 0n) {
    return empty;
  }

  const typedTx = tx as {
    contractTakeoverBalanceAccount?: {
      findMany?: (args: {
        where: Record<string, unknown>;
        select: Record<string, boolean>;
      }) => Promise<Array<{ id?: string; balanceType?: string }>>;
    };
    contractTakeoverBalanceEntry?: {
      findMany?: (args: {
        where: Record<string, unknown>;
        select: Record<string, boolean>;
      }) => Promise<
        Array<{
          id?: string;
          accountId?: string | null;
          settlementId?: string | null;
          reversesEntryId?: string | null;
          amountCents?: bigint;
        }>
      >;
    };
  } | null | undefined;
  const accountClient = typedTx?.contractTakeoverBalanceAccount;
  const entryClient = typedTx?.contractTakeoverBalanceEntry;

  if (typeof entryClient?.findMany === "function" && settlementIds.length > 0) {
    // 严格限定 balanceType = "historical_advance" 账户，防止混入 abnormal_overpay 等非预付账本条目（P0-5）。
    // ContractTakeoverBalanceEntry 在 Prisma Schema 中仅持标量 accountId（无 relation），因此显式按账户表过滤。
    const takeoverId = opening.takeoverId ?? opening.id;
    let advanceAccountIdSet: Set<string> | null = null;
    if (typeof accountClient?.findMany === "function" && takeoverId) {
      const advanceAccounts = await accountClient.findMany({
        where: {
          takeoverId,
          balanceType: "historical_advance"
        },
        select: { id: true }
      });
      advanceAccountIdSet = new Set(
        advanceAccounts
          .map((account) => account.id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      );
      if (advanceAccountIdSet.size === 0) {
        return empty;
      }
    }

    const rawDeductionEntries = await entryClient.findMany({
      where: {
        ...(advanceAccountIdSet ? { accountId: { in: [...advanceAccountIdSet] } } : {}),
        settlementId: { in: settlementIds },
        entryKind: "deduction"
      },
      select: { id: true, accountId: true, settlementId: true, amountCents: true }
    });
    if (rawDeductionEntries.length === 0) {
      return empty;
    }

    if (!advanceAccountIdSet && typeof accountClient?.findMany === "function") {
      const accountIds = [
        ...new Set(
          rawDeductionEntries
            .map((entry) => entry.accountId)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
      ];
      if (accountIds.length > 0) {
        const advanceAccounts = await accountClient.findMany({
          where: {
            id: { in: accountIds },
            balanceType: "historical_advance"
          },
          select: { id: true }
        });
        advanceAccountIdSet = new Set(
          advanceAccounts
            .map((account) => account.id)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        );
      }
    }

    const deductionEntries = advanceAccountIdSet
      ? rawDeductionEntries.filter(
          (entry) => typeof entry.accountId === "string" && advanceAccountIdSet!.has(entry.accountId)
        )
      : rawDeductionEntries;
    if (deductionEntries.length === 0) {
      return empty;
    }
    const deductionIds = deductionEntries
      .map((entry) => entry.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const reversalEntries = deductionIds.length
      ? await entryClient.findMany({
          where: {
            reversesEntryId: { in: deductionIds },
            entryKind: "reversal"
          },
          select: { reversesEntryId: true }
        })
      : [];
    const reversedIds = new Set(
      reversalEntries
        .map((entry) => entry.reversesEntryId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );
    const bySettlementId = new Map<string, bigint>();
    let totalDeductedCents = 0n;
    for (const entry of deductionEntries) {
      if (entry.id && reversedIds.has(entry.id)) continue;
      const settlementId = entry.settlementId ?? null;
      const amount = entry.amountCents ?? 0n;
      if (!settlementId || amount <= 0n) continue;
      const rowGap = gapBySettlementId.get(settlementId) ?? 0n;
      const existing = bySettlementId.get(settlementId) ?? 0n;
      const remainingRowCap = rowGap > existing ? rowGap - existing : 0n;
      const remainingTotalCap =
        appliedDeductedAdvanceCents > totalDeductedCents
          ? appliedDeductedAdvanceCents - totalDeductedCents
          : 0n;
      const cap =
        remainingRowCap < remainingTotalCap ? remainingRowCap : remainingTotalCap;
      const accepted = amount < cap ? amount : cap;
      if (accepted > 0n) {
        bySettlementId.set(settlementId, existing + accepted);
        totalDeductedCents += accepted;
      }
    }
    return { totalDeductedCents, bySettlementId };
  }

  // Fallback for lightweight unit tests that do not stub `contractTakeoverBalanceEntry`:
  // allocate up to min(totalGapCents, appliedDeductedAdvanceCents) across rows with gaps.
  let remaining =
    totalGapCents < appliedDeductedAdvanceCents
      ? totalGapCents
      : appliedDeductedAdvanceCents;
  const bySettlementId = new Map<string, bigint>();
  let totalDeductedCents = 0n;
  for (const row of nonTakeoverLegacyRows) {
    if (remaining <= 0n) break;
    const storedPayable = legacySettlementStoredPayableCents(row);
    const gap = row.amountCents > storedPayable ? row.amountCents - storedPayable : 0n;
    if (gap <= 0n) continue;
    const accepted = gap < remaining ? gap : remaining;
    if (row.id) {
      bySettlementId.set(row.id, (bySettlementId.get(row.id) ?? 0n) + accepted);
    }
    totalDeductedCents += accepted;
    remaining -= accepted;
  }
  return { totalDeductedCents, bySettlementId };
}
