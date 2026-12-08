import type { ExpenseClaim } from "@prisma/client";

type FundingClaim = Pick<
  ExpenseClaim,
  "claimType" | "status" | "requestedAmountCents" | "companyPayableAmountCents" | "fundedAmountCents"
> & { loanFundingChannel?: string | null };

export const expenseFundingFacets = [
  {
    duty: "payment",
    claimTypes: ["reimbursement", "incidental_expense"],
    initial: "approved_pending_payment",
    partial: "partially_paid",
    action: "expense_claim.payment.execute",
    label: "登记实际付款",
    loanChannel: null
  },
  {
    duty: "loan_disbursement",
    claimTypes: ["loan"],
    initial: "approved_pending_disbursement",
    partial: "partially_disbursed",
    action: "expense_claim.disburse",
    label: "登记公司放款",
    loanChannel: "company"
  },
  {
    duty: "loan_public_cash_disbursement",
    claimTypes: ["loan"],
    initial: "approved_pending_disbursement",
    partial: "partially_disbursed",
    action: "expense_claim.public_cash_disburse",
    label: "登记现金放款",
    loanChannel: "public_cash"
  }
] as const;

export function expenseClaimFundingDuty(claim: FundingClaim, includePartial: boolean) {
  const effectiveChannel =
    claim.claimType === "loan" ? (claim.loanFundingChannel === "public_cash" ? "public_cash" : "company") : null;
  const facet = expenseFundingFacets.find(
    ({ claimTypes, initial, partial, loanChannel }) =>
      claimTypes.some((type) => type === claim.claimType) &&
      (claim.status === initial || (includePartial && claim.status === partial)) &&
      (loanChannel === null || loanChannel === effectiveChannel)
  );
  if (!facet) return null;
  const targetAmount =
    claim.claimType === "loan" ? claim.requestedAmountCents : claim.companyPayableAmountCents;
  const remaining = targetAmount - claim.fundedAmountCents;
  return remaining > 0n ? { ...facet, remaining } : null;
}
