import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");

function read(relativePath: string) {
  return readFileSync(path.join(root, relativePath), "utf8");
}

describe("public cash workbench direct payment entry & custodian setup UX", () => {
  it("provides direct payment-registration jump and custodian setup banner in FundsWorkbenchPage", () => {
    const source = read("pages/funds/FundsWorkbenchPage.vue");
    expect(source).toContain("PublicCashCustodianSetupAlert");
    expect(source).toContain("publicCashCustodySetupRequired");
    expect(source).toContain("row.canRecordPayment");
    expect(source).toContain("登记实付");
    expect(source).toContain('openPayment: "1"');
  });

  it("guides non-contract payers from PaymentWorkbenchListPage and FullPaymentLedgerPanel to FundsWorkbenchPage with navigation access guard", () => {
    for (const rel of [
      "pages/payments/PaymentWorkbenchListPage.vue",
      "pages/payments/components/FullPaymentLedgerPanel.vue"
    ]) {
      const source = read(rel);
      expect(source, rel).toContain("hasNavigationEntryAccess(");
      expect(source, rel).toContain('"fund_handling_workbench"');
      expect(source, rel).toContain("/统一资金办理工作台");
      expect(source, rel).toContain("前往资金办理工作台");
    }
  });

  it("supports query tab jump, custodian setup alert, and opening auto-claim option in FundAccountsPage", () => {
    const source = read("pages/funds/FundAccountsPage.vue");
    expect(source).toContain("VALID_FUND_TABS");
    expect(source).toContain("route.query.tab");
    expect(source).toContain("claimInitialCustody");
    expect(source).toContain("同步登记本人为公共现金首任保管人");
    expect(source).toContain("PublicCashCustodianSetupAlert");
  });

  it("supports ?openPayment=1 auto-open and custodian setup alerts in expense, spot, cash-return, and contract payment detail pages", () => {
    const expense = read("pages/expense-claims/ExpenseClaimDetailPage.vue");
    const loanPanel = read("pages/expense-claims/components/ExpenseClaimLoanFundsPanel.vue");
    const spot = read("pages/spot-procurement/SpotProcurementPaymentDetailPage.vue");
    const payment = read("pages/payments/PaymentDetailPage.vue");
    const cashReturn = read("pages/funds/FundProjectCashReturns.vue");

    expect(expense).toContain("route.query.openPayment");
    expect(expense).toContain("needsPublicCashCustodianSetup");
    expect(expense).toContain("PublicCashCustodianSetupAlert");
    expect(loanPanel).toContain("autoOpenDisburse");

    expect(spot).toContain("route.query.openPayment");
    expect(spot).toContain("needsPublicCashCustodianSetup");
    expect(spot).toContain("PublicCashCustodianSetupAlert");

    expect(payment).toContain("route.query?.openPayment");
    expect(payment).toContain("registered-payment-entry");

    expect(cashReturn).toContain("PublicCashCustodianSetupAlert");
    expect(cashReturn).toContain("listNeedsCustodianSetup");
  });

  it("never pre-populates raw public_cash code into unloaded payer account selects and aligns expense public-cash copy", () => {
    const expense = read("pages/expense-claims/ExpenseClaimDetailPage.vue");
    const loanPanel = read("pages/expense-claims/components/ExpenseClaimLoanFundsPanel.vue");
    const spot = read("pages/spot-procurement/SpotProcurementPaymentDetailPage.vue");

    expect(expense).not.toContain('fundingScopeKey.value = preferPublicCash ? "public_cash" : ""');
    expect(spot).not.toContain('fundingScopeKey.value = preferPublicCash ? "public_cash" : ""');
    expect(loanPanel).not.toContain('scopeKey: effectiveChannel.value === "public_cash" ? "public_cash" : ""');

    expect(expense).toContain("待公共现金付款");
    expect(expense).toContain("登记费用报销公共现金实付");
    expect(expense).toContain("仅登记本次真实公共现金实付");
    expect(spot).toContain("displayFundingScopeKey");
  });
});
