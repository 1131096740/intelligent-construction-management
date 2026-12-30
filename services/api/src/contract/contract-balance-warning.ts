import type { Prisma } from "@prisma/client";
import { businessAmountFromLegacyCents, businessAmountToLegacyCents } from "@jiangkong/shared-domain";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";

/** Same settled-status set used by the contract detail financial summary. */
export const CONTRACT_BALANCE_SETTLED_STATUSES = ["effective", "partially_paid", "paid"] as const;

export interface ContractBalancePosition {
  totalEffectiveSettlementCents: bigint;
  /** Settled-basis paid total: system executions (net of refunds/corrections) + converted temp advances + proxy payments + takeover historical paid & proxy paid (excludes advance paid). */
  settledPaidCents: bigint;
  /** Historical advance paid outside settled paid (0n for takeoverLevel === "NONE"; full gross advance for non-NONE so legacy settlement deductions never evaporate paid cash). */
  historicalAdvancePaidCents: bigint;
  /** Total cumulative paid including historical advance payments outside historicalPaidCents. */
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
 * not double-count with `takeover.historicalSettledCents`, including confirmed
 * `SignedContractSettlement`, converted temporary contract advances, payment
 * execution refunds/corrections, and adding outside historical advance payments
 * via `historicalAdvancePaymentBasis`) so registration and post-review warnings agree.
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
  // 仅收录旧 Settlement 编号用于跨表镜像去重；严禁在 SignedContractSettlement 内按手填编号去重，
  // 避免静默吞掉同号负向红冲结算（P0-6）。
  const legacySettlementCodes = new Set(
    systemSettlements
      .map((row) => row.code?.trim())
      .filter((code): code is string => Boolean(code))
  );
  const paymentRequests = await tx.paymentRequest.findMany({
    where: { contractId },
    select: { id: true }
  });
  const paymentRequestIds = paymentRequests.map(row => row.id);
  const [executions, takeover, signedSettlements, convertedTempAdvanceCents] = await Promise.all([
    paymentRequestIds.length
      ? tx.paymentExecution.findMany({
          where: { paymentRequestId: { in: paymentRequestIds } },
          select: { id: true, amountCents: true }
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
    }),
    typeof (tx as unknown as { signedContractSettlement?: { findMany?: unknown } })
      .signedContractSettlement?.findMany === "function"
      ? tx.signedContractSettlement.findMany({
          where: { contractId, state: "confirmed" },
          select: { id: true, number: true, amountYuan: true }
        })
      : Promise.resolve([]),
    loadConvertedTemporaryAdvanceForContract(tx, contractId)
  ]);
  const executionIds = executions
    .map((row) => (row as { id?: string }).id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const [executionRefunds, executionCorrections] = await Promise.all([
    executionIds.length &&
    typeof (tx as unknown as { paymentExecutionRefund?: { findMany?: unknown } })
      .paymentExecutionRefund?.findMany === "function"
      ? tx.paymentExecutionRefund.findMany({
          where: { paymentExecutionId: { in: executionIds }, executionType: "payment_execution" },
          select: { paymentExecutionId: true, amountCents: true }
        })
      : Promise.resolve([]),
    executionIds.length &&
    typeof (tx as unknown as { paymentExecutionCorrection?: { findMany?: unknown } })
      .paymentExecutionCorrection?.findMany === "function"
      ? tx.paymentExecutionCorrection.findMany({
          where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
          select: { paymentExecutionId: true, amountDeltaCents: true }
        })
      : Promise.resolve([])
  ]);
  const proxySettlementIds = [
    ...new Set([
      ...settlementIds,
      ...(takeover?.historicalInitialSettlementId ? [takeover.historicalInitialSettlementId] : [])
    ])
  ];
  const [proxyPayments, contractProxyExecutionPaidCents] = await Promise.all([
    typeof (tx as unknown as { projectProxyPayment?: { findMany?: unknown } })
      .projectProxyPayment?.findMany === "function"
      ? tx.projectProxyPayment.findMany({
          where: {
            voidedAt: null,
            OR: [
              { contractId },
              ...(proxySettlementIds.length > 0
                ? [{ settlementId: { in: proxySettlementIds } }]
                : [])
            ]
          },
          select: { amountCents: true }
        })
      : Promise.resolve([]),
    typeof (tx as unknown as { contractProxyExecution?: { findMany?: unknown } })
      .contractProxyExecution?.findMany === "function" &&
    typeof tx.settlement?.findMany === "function"
      ? contractProxyPaidForContract(tx, contractId)
      : Promise.resolve(0n)
  ]);
  const systemSettledCents = systemSettlements.reduce((total, row) => total + row.amountCents, 0n);
  const seenSignedSettlementIds = new Set<string>();
  let signedSettledCents = 0n;
  for (const row of signedSettlements) {
    if (row.id) {
      if (seenSignedSettlementIds.has(row.id)) continue;
      seenSignedSettlementIds.add(row.id);
    }
    const number = row.number?.trim();
    if (number && legacySettlementCodes.has(number)) continue;
    if (row.amountYuan == null) continue;
    const rawYuan =
      typeof row.amountYuan === "string"
        ? row.amountYuan
        : typeof row.amountYuan.toFixed === "function"
          ? row.amountYuan.toFixed(4)
          : String(row.amountYuan);
    const cents = businessAmountToLegacyCents(rawYuan);
    if (cents !== null) signedSettledCents += BigInt(cents);
  }
  const refundByExecutionId = new Map<string, bigint>();
  for (const refund of executionRefunds) {
    if (!refund.paymentExecutionId) continue;
    refundByExecutionId.set(
      refund.paymentExecutionId,
      (refundByExecutionId.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents
    );
  }
  const correctionDeltaByExecutionId = new Map<string, bigint>();
  for (const correction of executionCorrections) {
    correctionDeltaByExecutionId.set(
      correction.paymentExecutionId,
      (correctionDeltaByExecutionId.get(correction.paymentExecutionId) ?? 0n) + correction.amountDeltaCents
    );
  }
  const systemPaidCents = executions.reduce((total, row) => {
    const execId = (row as { id?: string }).id;
    const delta = execId ? (correctionDeltaByExecutionId.get(execId) ?? 0n) : 0n;
    const refund = execId ? (refundByExecutionId.get(execId) ?? 0n) : 0n;
    const net = row.amountCents + delta - refund;
    return total + (net > 0n ? net : 0n);
  }, 0n);
  const proxyPaidCents =
    proxyPayments.reduce((total, row) => total + row.amountCents, 0n) +
    contractProxyExecutionPaidCents;
  const settledPaidCents =
    systemPaidCents +
    convertedTempAdvanceCents +
    proxyPaidCents +
    (takeover?.historicalPaidCents ?? 0n) +
    (takeover?.historicalProxyPaidCents ?? 0n);
  const historicalAdvancePaidCents =
    historicalAdvancePaymentBasis(takeover).paidAdvanceOutsideHistoricalPaidCents;
  return {
    totalEffectiveSettlementCents:
      systemSettledCents + signedSettledCents + (takeover?.historicalSettledCents ?? 0n),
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
