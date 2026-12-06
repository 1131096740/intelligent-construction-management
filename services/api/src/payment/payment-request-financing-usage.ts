import { Prisma } from "@prisma/client";
import { dbMoneyToBigInt } from "../money/decimal-money";
import { type PaymentRequestDependencies } from "./payment-request-common";

export async function releaseFinancingQuotaUsage(
  deps: Pick<PaymentRequestDependencies, "audit">,
  tx: Prisma.TransactionClient,
  paymentRequestId: string,
  actorUserId: string,
  action: string
) {
  const releasedAmountCents = await moveFinancingQuotaUsage(
    tx,
    paymentRequestId,
    undefined,
    "released"
  );

  if (releasedAmountCents > 0n) {
    await deps.audit.record(tx, {
      actorUserId,
      action,
      businessType: "payment_request",
      businessId: paymentRequestId,
      metadata: { releasedAmountCents: releasedAmountCents.toString() }
    });
  }
}

export async function shrinkFinancingQuotaUsageToApprovedAmount(
  deps: Pick<PaymentRequestDependencies, "audit">,
  tx: Prisma.TransactionClient,
  payment: {
    id: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
  },
  approvedAmountCents: bigint,
  actorUserId: string
) {
  const usageTotals = await financingUsageTotals(tx, payment.id);
  const cashAllocatedCents = payment.requestedAmountCents - usageTotals.occupied - usageTotals.used;
  const targetFinancingCents =
    approvedAmountCents > cashAllocatedCents
      ? approvedAmountCents - cashAllocatedCents
      : 0n;
  const activeFinancingCents = usageTotals.occupied + usageTotals.used;
  const amountToRelease =
    activeFinancingCents > targetFinancingCents ? activeFinancingCents - targetFinancingCents : 0n;
  if (amountToRelease === 0n) {
    return;
  }

  const releasedAmountCents = await moveFinancingQuotaUsage(
    tx,
    payment.id,
    amountToRelease,
    "released"
  );
  if (releasedAmountCents > 0n) {
    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.financing_quota.release.approval_amount_reduced",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: { releasedAmountCents: releasedAmountCents.toString() }
    });
  }
}

export async function financingUsageTotals(tx: Prisma.TransactionClient, paymentRequestId: string) {
  const usages = await tx.projectFinancingQuotaUsage.findMany({
    where: { paymentRequestId, status: { in: ["occupied", "used"] } },
    select: { amountCents: true, status: true }
  });
  return usages.reduce(
    (totals, usage) => ({
      occupied:
        totals.occupied +
        (usage.status === "occupied"
          ? dbMoneyToBigInt(usage.amountCents, "垫资额度占用金额")
          : 0n),
      used:
        totals.used +
        (usage.status === "used"
          ? dbMoneyToBigInt(usage.amountCents, "垫资额度使用金额")
          : 0n)
    }),
    { occupied: 0n, used: 0n }
  );
}

async function moveFinancingQuotaUsage(
  tx: Prisma.TransactionClient,
  paymentRequestId: string,
  amountCents: bigint | undefined,
  status: "released" | "used"
) {
  let remaining = amountCents;
  let moved = 0n;
  const occupiedUsages = await tx.projectFinancingQuotaUsage.findMany({
    where: { paymentRequestId, status: "occupied" },
    select: {
      id: true,
      quotaId: true,
      projectId: true,
      amountCents: true
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });

  for (const usage of occupiedUsages) {
    if (remaining !== undefined && remaining <= 0n) {
      break;
    }

    const available = dbMoneyToBigInt(usage.amountCents, "垫资额度占用金额");
    const amount = remaining === undefined || available <= remaining ? available : remaining;
    if (amount <= 0n) {
      continue;
    }

    if (amount === available) {
      await tx.projectFinancingQuotaUsage.update({
        where: { id: usage.id },
        data: { status }
      });
    } else {
      await tx.projectFinancingQuotaUsage.update({
        where: { id: usage.id },
        data: { amountCents: available - amount }
      });
      await tx.projectFinancingQuotaUsage.create({
        data: {
          quotaId: usage.quotaId,
          paymentRequestId,
          projectId: usage.projectId,
          amountCents: amount,
          status
        }
      });
    }

    moved += amount;
    if (remaining !== undefined) {
      remaining -= amount;
    }
  }

  return moved;
}
