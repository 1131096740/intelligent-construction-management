import type { ExpenseClaim } from "@prisma/client";

type FundingClaim = Pick<
  ExpenseClaim,
  "claimType" | "status" | "requestedAmountCents" | "companyPayableAmountCents" | "fundedAmountCents"
> & {
  loanFundingChannel?: string | null;
  paymentSubject?: string | null;
  refundedAmountCents?: bigint;
};

export const expenseFundingFacets = [
  {
    duty: "payment",
    claimTypes: ["reimbursement", "incidental_expense"],
    initial: "approved_pending_payment",
    partial: "partially_paid",
    action: "expense_claim.payment.execute",
    label: "登记实际付款",
    channel: "company"
  },
  {
    duty: "payment_public_cash",
    claimTypes: ["reimbursement", "incidental_expense"],
    initial: "approved_pending_payment",
    partial: "partially_paid",
    action: "expense_claim.public_cash_payment.execute",
    label: "登记公共现金实付",
    channel: "public_cash"
  },
  {
    duty: "loan_disbursement",
    claimTypes: ["loan"],
    initial: "approved_pending_disbursement",
    partial: "partially_disbursed",
    action: "expense_claim.disburse",
    label: "登记公司放款",
    channel: "company"
  },
  {
    duty: "loan_public_cash_disbursement",
    claimTypes: ["loan"],
    initial: "approved_pending_disbursement",
    partial: "partially_disbursed",
    action: "expense_claim.public_cash_disburse",
    label: "登记现金放款",
    channel: "public_cash"
  }
] as const;

export function expenseClaimFundingDuty(claim: FundingClaim, includePartial: boolean) {
  const effectiveChannel =
    claim.claimType === "loan"
      ? claim.loanFundingChannel === "public_cash"
        ? "public_cash"
        : "company"
      : claim.paymentSubject === "public_cash"
        ? "public_cash"
        : "company";
  const facet = expenseFundingFacets.find(
    ({ claimTypes, initial, partial, channel }) =>
      claimTypes.some((type) => type === claim.claimType) &&
      (claim.status === initial || (includePartial && claim.status === partial)) &&
      channel === effectiveChannel
  );
  if (!facet) return null;
  const targetAmount =
    claim.claimType === "loan" ? claim.requestedAmountCents : claim.companyPayableAmountCents;
  const refunded = claim.claimType === "loan" ? 0n : (claim.refundedAmountCents ?? 0n);
  const netFunded = claim.fundedAmountCents > refunded ? claim.fundedAmountCents - refunded : 0n;
  const remaining = targetAmount - netFunded;
  return remaining > 0n ? { ...facet, remaining } : null;
}
