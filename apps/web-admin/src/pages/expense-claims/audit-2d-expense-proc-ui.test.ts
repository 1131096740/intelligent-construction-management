import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";

const PAGES_ROOT = resolve(__dirname, "..");

function readPage(relPath: string): string {
  return readFileSync(resolve(PAGES_ROOT, relPath), "utf8");
}

describe("Audit 2D: Frontend money, refund reconciliation & void-path regression guards", () => {
  it("ExpenseClaimDetailPage reconciles gross/refund/net on payment workbench card, marks reversed executions, and avoids green status tag on voided claims", () => {
    const source = readPage("expense-claims/ExpenseClaimDetailPage.vue");
    expect(source).toContain("workbenchFundsSummary");
    expect(source).toContain("workbenchHasRefund");
    expect(source).toContain("workbenchFundsSummary.value?.refundedCents");
    expect(source).toContain("workbenchFundsSummary?.netPaidCents");
    expect(source).toContain("累计退款");
    expect(source).toContain("净实付");
    expect(source).toContain('label="已冲销"');
    expect(source).toContain("detail.status === 'voided' || detail.status === 'withdrawn' ? 'default'");
    expect(source).toContain("已整单作废（未付）");
  });

  it("SpotProcurementPaymentDetailPage displays cumulative refund, net paid, and canceled amounts on main overview card", () => {
    const source = readPage("spot-procurement/SpotProcurementPaymentDetailPage.vue");
    expect(source).toContain("hasMainCardRefund");
    expect(source).toContain("hasMainCardCanceled");
    expect(source).toContain("<dt>累计退款</dt>");
    expect(source).toContain("<dt>净实付</dt>");
    expect(source).toContain("<dt>已作废未付</dt>");
  });

  it("SpotProcurementPaymentTabPanel falls back legacy approval amounts across display and BigInt sorting", () => {
    const source = readPage("spot-procurement/components/SpotProcurementPaymentTabPanel.vue");
    expect(source).toContain("function resolveApprovalAmountCents(");
    expect(source).toContain("row.effectiveCompanyPaymentAmountCents");
    expect(source).toContain("row.settlementAmountCents");
    expect(source).toContain("parseAmountBigInt(resolveApprovalAmountCents(a))");
    expect(source).toContain("money(resolveApprovalAmountCents(row))");
  });

  it("SpotProcurementWorkbenchPage sums 4-decimal V2 estimated amounts via ten-thousandth BigInt without silently dropping rows", () => {
    const source = readPage("spot-procurement/SpotProcurementWorkbenchPage.vue");
    expect(source).toContain("sumDisplayAmountsScaled");
    expect(source).toContain("formatTenThousandthsBigIntYuan");
    const scaled = sumDisplayAmountsScaled(["123.4567", "0.0033", "100.00"]);
    expect(scaled.count).toBe(3);
    expect(formatTenThousandthsBigIntYuan(scaled.totalTenThousandths)).toBe("¥223.46");
    const scaled4 = sumDisplayAmountsScaled(["123.4567", "100.0001"]);
    expect(formatTenThousandthsBigIntYuan(scaled4.totalTenThousandths)).toBe("¥223.4568");
  });

  it("TemporaryContractAdvanceDetailPage routes approved unpaid voiding through voidTemporaryContractAdvanceRemaining when canVoidRemaining is enabled", () => {
    const source = readPage("temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue");
    expect(source).toContain("if (capabilities.value?.canVoidRemaining)");
    expect(source).toContain("await voidTemporaryContractAdvanceRemaining(targetAdvanceId,");
  });

  it("preserves #1031 BL-20261130-012 offline loan fix in ExpenseClaimWorkbenchPage", () => {
    const source = readPage("expense-claims/ExpenseClaimWorkbenchPage.vue");
    expect(source).toContain("ONLINE_LOAN_DISBURSABLE_STATUSES");
    expect(source).toContain("if (row.isOfflineBackfill)");
  });
});
