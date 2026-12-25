import { BadRequestException, NotFoundException } from "@nestjs/common";
import { isDirectPaymentContract } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { contractProxyPaid } from "../contract-ledger/contract-proxy-capacity";
import { formatMoneyCentsAsYuan, moneyCentsToApi } from "../money/decimal-money";
import {
  orderConfirmedSignedSettlements,
  settlementAmountYuanToCents
} from "./signed-settlement-payment-capacity";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "./settlement-payment-capacity";

const decimal = Prisma.Decimal.clone({ precision: 50 });

export interface AffiliateSettlementFactSummary {
  settlementFactId: string;
  settlementLedgerId: string;
  periodLabel: string;
  settledAt: string;
  netConfirmedCents: bigint;
}

export interface AffiliateContractPaymentCapacitySnapshot {
  projectId: string;
  originalFactId: string;
  ledgerId: string;
  contractType: string;
  externalContractReference: string;
  counterpartyName: string;
  affiliateNameSnapshot: string;
  sourceMode: string;
  approvalApplicationId: string | null;
  amountNature: "fixed" | "uncapped";
  effectiveContractAmountCents: bigint | null;
  isDirectPaymentContract: boolean;
  /** Cumulative confirmed settlements from ProjectAffiliateSettlementFact + SignedContractSettlement(outside_fact). */
  confirmedAffiliateSettlementFactsCents: bigint;
  confirmedSignedSettlementsYuan: Prisma.Decimal;
  confirmedSignedSettlementsCents: bigint;
  confirmedSignedRetentionWithheldCents: bigint;
  totalConfirmedSettledCents: bigint;
  totalConfirmedPayableCents: bigint;
  /** Cumulative confirmed actual payments by construction enterprise + proxy payments. */
  actualPaidCents: bigint;
  proxyPaidCents: bigint;
  /** In-flight & approved unpaid occupancy across PaymentRequests targeting this affiliate contract ledger. */
  outstandingPaymentRequestCents: bigint;
  /** Remaining requestable amount under settlement basis. */
  remainingSettlementPayableCents: bigint;
  /** Remaining requestable amount under contract-limit basis (for general_direct_payment fixed contracts; null when uncapped). */
  remainingDirectPaymentCents: bigint | null;
  settlementFacts: AffiliateSettlementFactSummary[];
  latestConfirmedSignedSettlement: {
    id: string;
    number: string | null;
    amountYuan: Prisma.Decimal;
    confirmationNo: bigint | null;
    reviewedAt: Date | null;
  } | null;
}

export async function lockAffiliateContractPaymentCapacityRows(
  tx: Prisma.TransactionClient,
  projectId: string,
  affiliateContractLedgerId: string
): Promise<void> {
  if (typeof tx.$queryRaw !== "function") return;
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "ProjectAffiliateContractFact"
    WHERE "projectId" = ${projectId} AND "ledgerId" = ${affiliateContractLedgerId}
    ORDER BY "id"
    FOR UPDATE
  `);
}

function signedFactAmount(amountCents: bigint, effectDirection: string): bigint {
  return effectDirection === "decrease" ? -amountCents : amountCents;
}

const AFFILIATE_ACTIVE_PAYMENT_STATUSES = new Set<string>(
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES
);

export function paymentRequestOutstandingCents(row: {
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
}): bigint {
  if (!AFFILIATE_ACTIVE_PAYMENT_STATUSES.has(row.status)) {
    return 0n;
  }
  if (row.remainingWithdrawnCents != null && row.remainingWithdrawnCents > 0n) {
    return 0n;
  }
  const target =
    row.status === "approved_pending_payment" || row.status === "partially_paid"
      ? (row.approvedAmountCents ?? row.requestedAmountCents)
      : row.requestedAmountCents;
  const remaining = target - row.paidAmountCents;
  return remaining > 0n ? remaining : 0n;
}

export async function loadAffiliateContractPaymentCapacity(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    affiliateContractLedgerId: string;
    excludePaymentRequestId?: string;
  }
): Promise<AffiliateContractPaymentCapacitySnapshot> {
  const [contractFacts, settlementFacts, signedSettlements, paymentFacts, activeRequests] =
    await Promise.all([
      tx.projectAffiliateContractFact.findMany({
        where: {
          projectId: input.projectId,
          ledgerId: input.affiliateContractLedgerId,
          status: "confirmed"
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      tx.projectAffiliateSettlementFact.findMany({
        where: {
          projectId: input.projectId,
          contractLedgerId: input.affiliateContractLedgerId,
          status: "confirmed",
          affiliateCompanyContractId: null
        },
        orderBy: [{ settledAt: "asc" }, { id: "asc" }]
      }),
      typeof tx.signedContractSettlement?.findMany === "function"
        ? tx.signedContractSettlement.findMany({
            where: {
              projectId: input.projectId,
              contractKind: "outside_fact",
              contractId: input.affiliateContractLedgerId,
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
          })
        : Promise.resolve([]),
      tx.projectAffiliatePaymentFact.findMany({
        where: {
          projectId: input.projectId,
          contractLedgerId: input.affiliateContractLedgerId,
          status: "confirmed"
        },
        select: {
          amountCents: true,
          effectDirection: true
        }
      }),
      tx.paymentRequest.findMany({
        where: {
          projectId: input.projectId,
          affiliateContractLedgerId: input.affiliateContractLedgerId,
          status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] },
          ...(input.excludePaymentRequestId
            ? { id: { not: input.excludePaymentRequestId } }
            : {})
        },
        select: {
          status: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          remainingWithdrawnCents: true
        }
      })
    ]);

  const original = contractFacts.find((fact) => fact.entryKind === "original");
  if (!original) {
    throw new NotFoundException("未找到已确认的表外合同，请刷新合同台账后重试");
  }

  const amountNature: "fixed" | "uncapped" =
    original.amountNature === "uncapped" ? "uncapped" : "fixed";
  const effectiveContractAmountCents =
    amountNature === "uncapped"
      ? null
      : contractFacts.reduce(
          (sum, fact) =>
            sum + signedFactAmount(fact.amountCents ?? 0n, fact.effectDirection),
          0n
        );

  // Group confirmed ProjectAffiliateSettlementFact by settlement ledgerId
  const settlementByLedger = new Map<
    string,
    {
      originalFactId: string;
      ledgerId: string;
      periodLabel: string;
      settledAt: Date;
      netConfirmedCents: bigint;
    }
  >();
  for (const row of settlementFacts) {
    const existing = settlementByLedger.get(row.ledgerId);
    const delta = signedFactAmount(row.amountCents, row.effectDirection);
    if (!existing) {
      settlementByLedger.set(row.ledgerId, {
        originalFactId: row.id,
        ledgerId: row.ledgerId,
        periodLabel: row.periodLabel,
        settledAt: row.settledAt,
        netConfirmedCents: delta
      });
    } else {
      if (row.entryKind === "original") {
        existing.originalFactId = row.id;
        existing.periodLabel = row.periodLabel;
        existing.settledAt = row.settledAt;
      }
      existing.netConfirmedCents += delta;
    }
  }
  const summarizedSettlementFacts: AffiliateSettlementFactSummary[] = [
    ...settlementByLedger.values()
  ]
    .filter((item) => item.netConfirmedCents > 0n)
    .sort((a, b) => b.settledAt.getTime() - a.settledAt.getTime())
    .map((item) => ({
      settlementFactId: item.originalFactId,
      settlementLedgerId: item.ledgerId,
      periodLabel: item.periodLabel,
      settledAt: item.settledAt.toISOString(),
      netConfirmedCents: item.netConfirmedCents
    }));

  const confirmedAffiliateSettlementFactsCents = [...settlementByLedger.values()].reduce(
    (sum, item) => sum + item.netConfirmedCents,
    0n
  );

  const orderedSigned = orderConfirmedSignedSettlements(signedSettlements);
  const confirmedSignedSettlementsYuan = orderedSigned.reduce(
    (sum, item) => sum.plus(new decimal(item.amountYuan?.toString() ?? "0")),
    new decimal(0)
  );
  const confirmedSignedPayableYuan = orderedSigned.reduce((sum, item) => {
    if (item.payableAmountYuan !== null && item.payableAmountYuan !== undefined) {
      return sum.plus(new decimal(item.payableAmountYuan.toString()));
    }
    const amount = new decimal(item.amountYuan?.toString() ?? "0");
    const withheld = new decimal(item.retentionWithheldYuan?.toString() ?? "0");
    const released = new decimal(item.retentionReleasedYuan?.toString() ?? "0");
    return sum.plus(amount.minus(withheld).plus(released));
  }, new decimal(0));
  const confirmedSignedSettlementsCents = settlementAmountYuanToCents(
    confirmedSignedSettlementsYuan
  );
  const confirmedSignedPayableCents = settlementAmountYuanToCents(
    confirmedSignedPayableYuan
  );
  const confirmedSignedRetentionWithheldCents =
    confirmedSignedSettlementsCents - confirmedSignedPayableCents;
  const totalConfirmedSettledCents =
    confirmedAffiliateSettlementFactsCents + confirmedSignedSettlementsCents;
  const totalConfirmedPayableCents =
    confirmedAffiliateSettlementFactsCents + confirmedSignedPayableCents;

  const actualPaidCents = paymentFacts.reduce(
    (sum, row) => sum + signedFactAmount(row.amountCents, row.effectDirection),
    0n
  );

  let proxyPaidCents = 0n;
  if (typeof tx.contractProxyExecution?.findMany === "function") {
    proxyPaidCents += await contractProxyPaid(
      tx,
      `affiliate:${input.affiliateContractLedgerId}`,
      false,
      true
    );
    for (const s of settlementByLedger.values()) {
      proxyPaidCents += await contractProxyPaid(
        tx,
        `affiliate_settlement:${s.ledgerId}`,
        false,
        true
      );
    }
  }

  const outstandingPaymentRequestCents = activeRequests.reduce(
    (sum, row) => sum + paymentRequestOutstandingCents(row),
    0n
  );

  const totalOccupiedCents =
    actualPaidCents + proxyPaidCents + outstandingPaymentRequestCents;
  const rawSettlementRemaining = totalConfirmedPayableCents - totalOccupiedCents;
  const remainingSettlementPayableCents =
    rawSettlementRemaining > 0n ? rawSettlementRemaining : 0n;

  const isDirectPayment = isDirectPaymentContract(original.contractType);
  const remainingDirectPaymentCents =
    isDirectPayment && effectiveContractAmountCents !== null
      ? effectiveContractAmountCents - totalOccupiedCents > 0n
        ? effectiveContractAmountCents - totalOccupiedCents
        : 0n
      : null;

  const latestSigned = orderedSigned[0] ?? null;
  const latestConfirmedSignedSettlement =
    latestSigned && latestSigned.amountYuan !== null
      ? {
          id: latestSigned.id,
          number: latestSigned.number,
          amountYuan: new decimal(latestSigned.amountYuan.toString()),
          confirmationNo: latestSigned.confirmationNo,
          reviewedAt: latestSigned.reviewedAt
        }
      : null;

  return {
    projectId: original.projectId,
    originalFactId: original.id,
    ledgerId: original.ledgerId,
    contractType: original.contractType,
    externalContractReference: original.externalContractReference,
    counterpartyName: original.counterpartyName,
    affiliateNameSnapshot: original.affiliateNameSnapshot,
    sourceMode: original.sourceMode,
    approvalApplicationId: original.approvalApplicationId ?? null,
    amountNature,
    effectiveContractAmountCents,
    isDirectPaymentContract: isDirectPayment,
    confirmedAffiliateSettlementFactsCents,
    confirmedSignedSettlementsYuan,
    confirmedSignedSettlementsCents,
    confirmedSignedRetentionWithheldCents,
    totalConfirmedSettledCents,
    totalConfirmedPayableCents,
    actualPaidCents,
    proxyPaidCents,
    outstandingPaymentRequestCents,
    remainingSettlementPayableCents,
    remainingDirectPaymentCents,
    settlementFacts: summarizedSettlementFacts,
    latestConfirmedSignedSettlement
  };
}

export function assertAffiliateSettlementPaymentCapacity(
  snapshot: AffiliateContractPaymentCapacitySnapshot,
  requestedAmountCents: bigint,
  actionVerb = "申请"
): void {
  if (snapshot.totalConfirmedSettledCents <= 0n) {
    throw new BadRequestException(
      "该表外合同尚未确认有效结算，不能发起施工企业付款需求审批"
    );
  }
  if (requestedAmountCents > snapshot.remainingSettlementPayableCents) {
    const retentionDetail =
      snapshot.confirmedSignedRetentionWithheldCents > 0n
        ? `，已扣留质保金 ${formatMoneyCentsAsYuan(snapshot.confirmedSignedRetentionWithheldCents)} 元，累计应付 ${formatMoneyCentsAsYuan(snapshot.totalConfirmedPayableCents)} 元`
        : "";
    throw new BadRequestException(
      `施工企业付款需求超过当前表外合同累计可付余额，当前最多可${actionVerb} ${formatMoneyCentsAsYuan(
        snapshot.remainingSettlementPayableCents
      )} 元（累计已确认结算 ${formatMoneyCentsAsYuan(
        snapshot.totalConfirmedSettledCents
      )} 元${retentionDetail}，已实付及代付 ${formatMoneyCentsAsYuan(
        snapshot.actualPaidCents + snapshot.proxyPaidCents
      )} 元，在途及已批待付占用 ${formatMoneyCentsAsYuan(
        snapshot.outstandingPaymentRequestCents
      )} 元）`
    );
  }
}

export function assertAffiliateDirectPaymentCapacity(
  snapshot: AffiliateContractPaymentCapacitySnapshot,
  requestedAmountCents: bigint,
  actionVerb = "申请"
): void {
  if (!snapshot.isDirectPaymentContract) {
    throw new BadRequestException(
      "只有通用直接付款类表外合同支持无结算直接发起施工企业付款需求，其余表外合同请先完成结算确认"
    );
  }
  if (snapshot.remainingDirectPaymentCents !== null && requestedAmountCents > snapshot.remainingDirectPaymentCents) {
    throw new BadRequestException(
      `施工企业直接付款需求超过表外合同剩余额度，当前最多可${actionVerb} ${formatMoneyCentsAsYuan(
        snapshot.remainingDirectPaymentCents
      )} 元`
    );
  }
}

export function serializeAffiliateContractPaymentPreview(
  snapshot: AffiliateContractPaymentCapacitySnapshot
) {
  return {
    projectId: snapshot.projectId,
    affiliateContractFactId: snapshot.originalFactId,
    affiliateContractLedgerId: snapshot.ledgerId,
    contractType: snapshot.contractType,
    externalContractReference: snapshot.externalContractReference,
    counterpartyName: snapshot.counterpartyName,
    affiliateNameSnapshot: snapshot.affiliateNameSnapshot,
    sourceMode: snapshot.sourceMode,
    approvalApplicationId: snapshot.approvalApplicationId,
    amountNature: snapshot.amountNature,
    effectiveContractAmountCents:
      snapshot.effectiveContractAmountCents !== null
        ? moneyCentsToApi(snapshot.effectiveContractAmountCents)
        : null,
    isDirectPaymentContract: snapshot.isDirectPaymentContract,
    paymentSubjectType: "affiliate" as const,
    executionNotice: "施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）",
    totalConfirmedSettledCents: moneyCentsToApi(snapshot.totalConfirmedSettledCents),
    confirmedSignedRetentionWithheldCents: moneyCentsToApi(snapshot.confirmedSignedRetentionWithheldCents),
    totalConfirmedPayableCents: moneyCentsToApi(snapshot.totalConfirmedPayableCents),
    actualPaidCents: moneyCentsToApi(snapshot.actualPaidCents),
    proxyPaidCents: moneyCentsToApi(snapshot.proxyPaidCents),
    outstandingPaymentRequestCents: moneyCentsToApi(snapshot.outstandingPaymentRequestCents),
    remainingSettlementPayableCents: moneyCentsToApi(snapshot.remainingSettlementPayableCents),
    remainingDirectPaymentCents:
      snapshot.remainingDirectPaymentCents !== null
        ? moneyCentsToApi(snapshot.remainingDirectPaymentCents)
        : null,
    settlementFacts: snapshot.settlementFacts.map((item) => ({
      settlementFactId: item.settlementFactId,
      settlementLedgerId: item.settlementLedgerId,
      periodLabel: item.periodLabel,
      settledAt: item.settledAt,
      netConfirmedCents: moneyCentsToApi(item.netConfirmedCents)
    })),
    latestConfirmedSignedSettlement: snapshot.latestConfirmedSignedSettlement
      ? {
          id: snapshot.latestConfirmedSignedSettlement.id,
          number: snapshot.latestConfirmedSignedSettlement.number,
          amountYuan: snapshot.latestConfirmedSignedSettlement.amountYuan.toFixed(4),
          confirmationNo: snapshot.latestConfirmedSignedSettlement.confirmationNo?.toString() ?? null,
          reviewedAt: snapshot.latestConfirmedSignedSettlement.reviewedAt?.toISOString() ?? null
        }
      : null
  };
}
