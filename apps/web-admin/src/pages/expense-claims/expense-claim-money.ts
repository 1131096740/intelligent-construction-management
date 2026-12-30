import { normalizeBusinessAmount, normalizeExpenseQuantity } from "@jiangkong/shared-domain";
import { centsTextToYuanText, formatYuanDisplay } from "../../lib/money";

export function parseExpenseAmountYuan(input: string, label: string): string {
  let amount: string | null;
  try {
    amount = normalizeBusinessAmount(input.trim());
  } catch (error) {
    throw new Error(`${label}：${(error as Error).message}`);
  }
  if (amount === null || amount === "0.0000") throw new Error(`${label}必须大于 0`);
  return amount;
}

export function validateExpenseQuantity(input: string, label: string): void {
  try {
    normalizeExpenseQuantity(input);
  } catch (error) {
    throw new Error(`${label}：${(error as Error).message}`);
  }
}

export function displayExpenseAmount(amountYuan: string | null | undefined, amountCents: string) {
  return amountYuan != null
    ? formatYuanDisplay(amountYuan)
    : `¥${centsTextToYuanText(amountCents)}`;
}

function parseNonNegativeBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  const trimmed = value.trim();
  if (!/^-?\d+$/u.test(trimmed)) return 0n;
  try {
    const parsed = BigInt(trimmed);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

export interface ExpenseClaimFundsSummary {
  payableCents: string;
  grossFundedCents: string;
  refundedCents: string;
  netPaidCents: string;
  remainingPayableCents: string;
}

const NON_DISBURSABLE_LOAN_STATUSES = new Set([
  "draft",
  "approval_pending",
  "rejected",
  "withdrawn",
  "voided",
  "abandoned"
]);

export function computeExpenseClaimFundsSummary(claim: {
  claimType?: string;
  status?: string;
  requestedAmountCents?: string;
  companyPayableAmountCents: string;
  fundedAmountCents: string;
  voidedRemainingAmountCents?: string | null;
  refundedAmountCents?: string | null;
  paymentCapacity?: {
    payableCents?: string;
    fundedAmountCents?: string;
    refundedCents?: string;
    netPaidCents?: string;
    remainingPayableCents?: string;
  } | null;
  paymentRefunds?: ReadonlyArray<{ amountCents: string }> | null;
}): ExpenseClaimFundsSummary {
  if (claim.claimType === "loan") {
    const requested = parseNonNegativeBigInt(claim.requestedAmountCents ?? claim.companyPayableAmountCents);
    const voided = parseNonNegativeBigInt(claim.voidedRemainingAmountCents);
    const payable = requested > voided ? requested - voided : 0n;
    const funded = parseNonNegativeBigInt(claim.fundedAmountCents);
    const remaining =
      claim.status && NON_DISBURSABLE_LOAN_STATUSES.has(claim.status)
        ? 0n
        : payable > funded
          ? payable - funded
          : 0n;
    return {
      payableCents: payable.toString(),
      grossFundedCents: funded.toString(),
      refundedCents: "0",
      netPaidCents: funded.toString(),
      remainingPayableCents: remaining.toString()
    };
  }

  const payable = parseNonNegativeBigInt(
    claim.paymentCapacity?.payableCents ?? claim.companyPayableAmountCents
  );
  const grossFunded = parseNonNegativeBigInt(
    claim.paymentCapacity?.fundedAmountCents ?? claim.fundedAmountCents
  );
  const refunded =
    claim.paymentCapacity?.refundedCents != null
      ? parseNonNegativeBigInt(claim.paymentCapacity.refundedCents)
      : claim.refundedAmountCents != null
        ? parseNonNegativeBigInt(claim.refundedAmountCents)
        : Array.isArray(claim.paymentRefunds)
          ? claim.paymentRefunds.reduce((sum, item) => sum + parseNonNegativeBigInt(item.amountCents), 0n)
          : 0n;
  const netPaid =
    claim.paymentCapacity?.netPaidCents != null
      ? parseNonNegativeBigInt(claim.paymentCapacity.netPaidCents)
      : grossFunded > refunded
        ? grossFunded - refunded
        : 0n;
  const remaining =
    claim.paymentCapacity?.remainingPayableCents != null
      ? parseNonNegativeBigInt(claim.paymentCapacity.remainingPayableCents)
      : payable > netPaid
        ? payable - netPaid
        : 0n;

  return {
    payableCents: payable.toString(),
    grossFundedCents: grossFunded.toString(),
    refundedCents: refunded.toString(),
    netPaidCents: netPaid.toString(),
    remainingPayableCents: remaining.toString()
  };
}

export function resolveExpenseClaimHeaderCurrentNode(claim: {
  status: string;
  paymentSubject?: string | null;
  loanFundingChannel?: string | null;
  approval?: { currentNodeName?: string | null } | null;
  latestRejection?: { nodeName: string; actorName: string } | null;
}): string {
  if (claim.approval?.currentNodeName) {
    return claim.approval.currentNodeName;
  }
  if (claim.latestRejection) {
    return `${claim.latestRejection.nodeName}·${claim.latestRejection.actorName}已驳回`;
  }
  if (claim.status === "draft") {
    return "待提交";
  }
  if (claim.status === "approved_pending_payment") {
    return claim.paymentSubject === "public_cash"
      ? "待公共现金付款 / 已批待付"
      : "待财务付款 / 已批待付";
  }
  if (claim.status === "partially_paid") {
    return claim.paymentSubject === "public_cash"
      ? "待公共现金继续付款 / 部分实付"
      : "待财务继续付款 / 部分实付";
  }
  if (claim.status === "approved_pending_disbursement") {
    return claim.loanFundingChannel === "public_cash"
      ? "待公共现金放款 / 已批待放"
      : "待财务放款 / 已批待放";
  }
  if (claim.status === "partially_disbursed") {
    return claim.loanFundingChannel === "public_cash"
      ? "待公共现金继续放款 / 部分放款"
      : "待财务继续放款 / 部分放款";
  }
  return "流程已结束";
}

export function resolveExpenseClaimHeaderNextStep(claim: {
  status: string;
  paymentSubject?: string | null;
  loanFundingChannel?: string | null;
  latestRejection?: { nodeName: string; actorName: string } | null;
}): string {
  if (claim.status === "draft") {
    return claim.latestRejection ? "修改并重新提交" : "经办人提交";
  }
  if (claim.status === "approved_pending_payment" || claim.status === "partially_paid") {
    return claim.paymentSubject === "public_cash"
      ? "待公共现金保管人办理实付"
      : "待财务办理实付";
  }
  if (claim.status === "approved_pending_disbursement" || claim.status === "partially_disbursed") {
    return claim.loanFundingChannel === "public_cash"
      ? "待公共现金保管人办理放款"
      : "待财务办理放款";
  }
  return "";
}
