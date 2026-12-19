import type { Prisma } from "@prisma/client";
import { businessAmountFromLegacyCents } from "@jiangkong/shared-domain";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";

/** Same settled-status set used by the contract detail financial summary. */
export const CONTRACT_BALANCE_SETTLED_STATUSES = ["effective", "partially_paid", "paid"] as const;

export interface ContractBalancePosition {
  totalEffectiveSettlementCents: bigint;
  /** Settled-basis paid total: system executions + proxy payments + takeover historical paid & proxy paid (excludes advance paid). */
  settledPaidCents: bigint;
  /** Un-deducted historical advance paid outside settled paid (0n for takeoverLevel === "NONE"). */
  historicalAdvancePaidCents: bigint;
  /** Total cumulative paid including un-deducted historical advance payments. */
  cumulativePaidCents: bigint;
}

export interface ContractBalanceAssessment {
  belowSettled: boolean;
  belowPaid: boolean;
  labels: string[];
}

function isHistoricalOpeningSettlement(row: {
  code?: string | null;
  sourceType?: string | null;
  sourceTakeoverId?: string | null;
}): boolean {
  return (
    row.sourceType === "historical_takeover" ||
    Boolean(row.sourceTakeoverId) ||
    (typeof row.code === "string" && row.code.startsWith("HT-OPEN-"))
  );
}

/**
 * Read the contract-level settled/paid position used by the contract detail
 * warning. The query set deliberately mirrors `ContractReadService.settlementPayment`
 * (excluding synthetic HT-OPEN-* / historical_takeover settlements so they do
 * not double-count with `takeover.historicalSettledCents`, and adding outside
 * historical advance payments via `historicalAdvancePaymentBasis`) so
 * registration and post-review warnings agree.
 */
export async function readContractBalancePosition(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<ContractBalancePosition> {
  const settlements = await tx.settlement.findMany({
    where: { contractId, status: { in: [...CONTRACT_BALANCE_SETTLED_STATUSES] } },
    select: { id: true, code: true, sourceType: true, sourceTakeoverId: true, amountCents: true }
  });
  const systemSettlements = settlements.filter((row) => !isHistoricalOpeningSettlement(row));
  const settlementIds = settlements.map((row) => row.id);
  const paymentRequests = await tx.paymentRequest.findMany({
    where: { contractId },
    select: { id: true }
  });
  const paymentRequestIds = paymentRequests.map(row => row.id);
  const [executions, takeover] = await Promise.all([
    paymentRequestIds.length
      ? tx.paymentExecution.findMany({
          where: { paymentRequestId: { in: paymentRequestIds } },
          select: { amountCents: true }
        })
      : Promise.resolve([]),
    tx.contractTakeover.findFirst({
      where: { contractId, takeoverStatus: "confirmed", historicalBalanceConfirmedAt: { not: null } },
      select: {
        takeoverLevel: true,
        historicalInitialSettlementId: true,
        historicalSettledCents: true,
        historicalPaidCents: true,
        historicalAdvancePaidCents: true,
        historicalAdvanceDeductedCents: true,
        historicalProxyPaidCents: true
      }
    })
  ]);
  const proxySettlementIds = [
    ...new Set([
      ...settlementIds,
      ...(takeover?.historicalInitialSettlementId ? [takeover.historicalInitialSettlementId] : [])
    ])
  ];
  const proxyPayments = proxySettlementIds.length
    ? await tx.projectProxyPayment.findMany({
        where: { settlementId: { in: proxySettlementIds }, voidedAt: null },
        select: { amountCents: true }
      })
    : [];
  const systemSettledCents = systemSettlements.reduce((total, row) => total + row.amountCents, 0n);
  const systemPaidCents = executions.reduce((total, row) => total + row.amountCents, 0n);
  const proxyPaidCents = proxyPayments.reduce((total, row) => total + row.amountCents, 0n);
  const settledPaidCents =
    systemPaidCents +
    proxyPaidCents +
    (takeover?.historicalPaidCents ?? 0n) +
    (takeover?.historicalProxyPaidCents ?? 0n);
  const historicalAdvancePaidCents = historicalAdvancePaymentBasis(takeover).advanceOutsidePaidTotalCents;
  return {
    totalEffectiveSettlementCents: systemSettledCents + (takeover?.historicalSettledCents ?? 0n),
    settledPaidCents,
    historicalAdvancePaidCents,
    cumulativePaidCents: settledPaidCents + historicalAdvancePaidCents
  };
}

/** Compare a prospective effective contract amount against the balance position. */
export function assessContractBalance(
  effectiveAmountYuan: string | null,
  position: Pick<ContractBalancePosition, "totalEffectiveSettlementCents" | "cumulativePaidCents">
): ContractBalanceAssessment {
  if (effectiveAmountYuan === null) return { belowSettled: false, belowPaid: false, labels: [] };
  const effectiveTenThousandths = businessAmountToTenThousandths(effectiveAmountYuan);
  const belowSettled = effectiveTenThousandths < position.totalEffectiveSettlementCents * 100n;
  const belowPaid = effectiveTenThousandths < position.cumulativePaidCents * 100n;
  return {
    belowSettled,
    belowPaid,
    labels: [
      ...(belowSettled ? ["累计生效结算"] : []),
      ...(belowPaid ? ["累计实付"] : [])
    ]
  };
}

export function formatContractBalanceYuan(cents: bigint): string {
  return businessAmountFromLegacyCents(cents) ?? "0.0000";
}

function businessAmountToTenThousandths(value: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u.test(value)) throw new Error("合同金额格式不正确");
  const [integer, fraction = ""] = value.split(".");
  return BigInt(integer) * 10_000n + BigInt(fraction.padEnd(4, "0"));
}
