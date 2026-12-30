import { createHash } from "node:crypto";

/** 退款、更正共用的纯计算：不依赖 Prisma，便于用独立手算例验证。 */

export function remainingRefundableCents(
  executionAmountCents: bigint,
  refundedCents: bigint
): bigint {
  return executionAmountCents - refundedCents;
}

export function netPaidAfterRefund(paidAmountCents: bigint, amountCents: bigint): bigint {
  return paidAmountCents - amountCents;
}

export function netPaidAfterCorrection(
  currentPaidAmountCents: bigint,
  originalAmountCents: bigint,
  correctedAmountCents: bigint
): bigint {
  return currentPaidAmountCents - originalAmountCents + correctedAmountCents;
}

export function correctionDeltaCents(
  originalAmountCents: bigint,
  correctedAmountCents: bigint
): bigint {
  return correctedAmountCents - originalAmountCents;
}

export type PaymentRequestNetPaidStatus =
  | "approved_pending_payment"
  | "partially_paid"
  | "paid";

/** 计算考虑余款撤回后的有效可实付上限（分）。 */
export function effectiveApprovedPayableCents(
  approvedAmountCents: bigint,
  remainingWithdrawnCents?: bigint | null
): bigint {
  const withdrawn = remainingWithdrawnCents ?? 0n;
  if (withdrawn <= 0n) return approvedAmountCents;
  const effective = approvedAmountCents - withdrawn;
  return effective > 0n ? effective : 0n;
}

/**
 * 已付按净额推进；退款后未付部分重新出现，但不伪造新的付款事实。
 *
 * 余款撤回（`remainingWithdrawnCents > 0n`）与状态机口径（与 `withdrawRemainder`、
 * `syncAffiliatePaymentRequest` 及 F11 状态机不变量 3/4 保持一致）：
 * - `remainingWithdrawnCents` 收紧可实付上限至 `approvedAmountCents - remainingWithdrawnCents`，
 *   由 `remainingWithdrawnCents != null` 独立承载“余款已撤回 / 禁止继续实付”的终结语义；
 * - 撤回余款的申请并未按原批复额全额付清，因此 `remainingWithdrawnCents > 0n` 时：
 *   - `netPaidCents <= 0n` -> `"approved_pending_payment"`；
 *   - `netPaidCents > 0n` -> `"partially_paid"`（无论日期更正、部分退款还是上调回有效上限，都不误标为 `"paid"`）。
 */
export function paymentStatusForNetPaid(
  netPaidCents: bigint,
  approvedAmountCents: bigint,
  remainingWithdrawnCents?: bigint | null
): PaymentRequestNetPaidStatus {
  if (netPaidCents <= 0n) return "approved_pending_payment";
  if ((remainingWithdrawnCents ?? 0n) > 0n) return "partially_paid";
  return netPaidCents >= approvedAmountCents ? "paid" : "partially_paid";
}

export type SettlementNetPaidStatus = "effective" | "partially_paid" | "paid";

export function settlementStatusForNetPaid(
  netPaidCents: bigint,
  payableAmountCents: bigint,
  extraCoveredCents: bigint = 0n
): SettlementNetPaidStatus {
  const effectiveCoveredCents =
    netPaidCents + (extraCoveredCents > 0n ? extraCoveredCents : 0n);
  if (effectiveCoveredCents <= 0n) return "effective";
  return effectiveCoveredCents >= payableAmountCents ? "paid" : "partially_paid";
}

export function centsFingerprint(value: {
  kind: "refund" | "correction";
  idempotencyKey: string;
  paymentExecutionId: string;
  amountCents: string;
  occurredAt: string;
  actorUserId: string;
  [key: string]: unknown;
}): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}
