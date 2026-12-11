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

export function historicalAdvancePaymentBasis(opening?: {
  takeoverLevel?: string | null;
  historicalAdvancePaidCents?: bigint | null;
  historicalAdvanceDeductedCents?: bigint | null;
} | null) {
  const difference = (opening?.historicalAdvancePaidCents ?? 0n) -
    (opening?.historicalAdvanceDeductedCents ?? 0n);
  const netAdvanceCents = difference > 0n ? difference : 0n;
  // 无等级接管的历史实付总额已经包含逐笔划分的预付款。
  return {
    netAdvanceCents,
    advanceOutsidePaidTotalCents: opening?.takeoverLevel === "NONE" ? 0n : netAdvanceCents
  };
}
