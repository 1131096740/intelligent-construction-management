import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(import.meta.dirname, "../..");

function readSrc(relativePath: string): string {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("Epic #707 Phase 2 batch payment web-admin structure & #704 parity", () => {
  const batchPage = readSrc("pages/funds/ExpenseClaimBatchPaymentPage.vue");
  const fundsWorkbench = readSrc("pages/funds/FundsWorkbenchPage.vue");
  const expenseWorkbench = readSrc("pages/expense-claims/ExpenseClaimWorkbenchPage.vue");
  const expenseDetail = readSrc("pages/expense-claims/ExpenseClaimDetailPage.vue");
  const nonLoanFundsCard = readSrc("pages/expense-claims/components/ExpenseClaimNonLoanFundsCard.vue");
  const routeRecords = readSrc("routes/route-records.ts");
  const expenseClaimApi = readSrc("api/expense-claim.api.ts");
  const fundsWorkbenchApi = readSrc("api/funds-workbench.api.ts");

  it("registers the dedicated fullscreen batch payment route with cashier, finance_director, and comprehensive_director roles", () => {
    expect(routeRecords).toContain('path: "费用与报销/合并登记实付"');
    expect(routeRecords).toContain("ExpenseClaimBatchPaymentPage.vue");
    expect(routeRecords).toContain('requiredRoleKeys: ["finance_staff", "finance_director", "comprehensive_director"]');
  });

  it("uses fullscreen JgActionPageShell with zero drawers, capability-checked upload/submit, sessionStorage freeze, and password confirmation dialog", () => {
    for (const source of [batchPage, fundsWorkbench, expenseWorkbench, expenseDetail, nonLoanFundsCard]) {
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
    }
    expect(batchPage).toContain("<JgActionPageShell");
    expect(batchPage).toContain("<JgImageCompressToggle");
    expect(batchPage).toContain("<t-dialog");
    expect(batchPage).toContain("confirmationPassword");
    expect(batchPage).toContain("sessionStorage");
    expect(batchPage).toContain("idempotencyKey");
    expect(batchPage).toContain("uploadExpenseClaimPaymentBatchVoucherWithCapability");
    expect(batchPage).toContain("recordExpenseClaimPaymentBatchWithCapability");
    expect(batchPage).not.toContain("uploadPrivateFile");
  });

  it("enforces #704 opening treatment parity and never pre-populates raw public_cash before accounts load", () => {
    expect(batchPage).toContain("Boolean(account.asOfDate)");
    expect(batchPage).toContain("account.currentRegistrationId");
    expect(batchPage).toContain("<OperationalPaymentOpeningFieldset");
    expect(batchPage).toContain("resolveOperationalPaymentOpeningPolicy");
    expect(batchPage).toContain("validateOperationalPaymentOpeningSelection");
    expect(batchPage).toContain("formatPayerAccountOptionLabel");
    expect(batchPage).toContain('effectiveOpeningTreatment === \'included_in_opening\'');
    expect(batchPage).toContain('v-if="!fundingLoading && !fundingError && !payerAccounts.length"');
    expect(batchPage).not.toContain('scopeKey.value = "public_cash"');
    expect(batchPage).not.toContain("scopeKey = ref(\"public_cash\")");
  });

  it("provides payee quick-select, account/holder conflict disabling, and BatchSelectionActionBar on FundsWorkbenchPage", () => {
    expect(fundsWorkbench).toContain("BatchSelectionActionBar");
    expect(fundsWorkbench).toContain("按收款人一键全选");
    expect(fundsWorkbench).toContain("合并登记实付");
    expect(fundsWorkbench).toContain("仅支持同一收款人合并实付");
    expect(fundsWorkbench).toContain("收款账号不一致，不可合并实付");
    expect(fundsWorkbench).toContain("收款户名不一致，不可合并实付");
    expect(fundsWorkbench).toContain('row.source !== "expense_reimbursement"');
    expect(fundsWorkbench).toContain("/费用与报销/合并登记实付");
  });

  it("provides auxiliary pending_funds batch-payment entry on ExpenseClaimWorkbenchPage", () => {
    expect(expenseWorkbench).toContain("去合并登记报销实付");
    expect(expenseWorkbench).toContain("view === 'pending_funds'");
    expect(expenseWorkbench).toContain("/统一资金办理工作台");
  });

  it("displays batch payment badge, shared voucher download, and sibling claim links on detail & non-loan funds card", () => {
    expect(nonLoanFundsCard).toContain("合并实付（{{ payment.paymentBatch.code }}，共 {{ payment.paymentBatch.claimCount }} 张");
    expect(nonLoanFundsCard).toContain("formatAmount(payment.paymentBatch.totalAmountCents)");
    expect(nonLoanFundsCard).toContain("下载共同回单");
    expect(nonLoanFundsCard).toContain("同批合并报销单");
    expect(expenseDetail).toContain("下载共同回单");
    expect(expenseDetail).toContain("同批合并报销单");
  });

  it("exposes aligned batch payment and payee snapshot types on frontend API wrappers", () => {
    expect(fundsWorkbenchApi).toContain("payeeIdentityKey");
    expect(fundsWorkbenchApi).toContain("effectivePayeeName");
    expect(fundsWorkbenchApi).toContain("payeeAccountNameSnapshot");
    expect(fundsWorkbenchApi).toContain("payeeBankNameSnapshot");
    expect(fundsWorkbenchApi).toContain("payeeBankAccountSnapshot");

    expect(expenseClaimApi).toContain("export async function previewExpenseClaimPaymentBatch(");
    expect(expenseClaimApi).toContain("export function uploadExpenseClaimPaymentBatchVoucherFile(");
    expect(expenseClaimApi).toContain("export async function recordExpenseClaimPaymentBatch(");
    expect(expenseClaimApi).toContain("paymentBatch?:");
    expect(expenseClaimApi).toContain("openingTreatment?: OperationalOpeningTreatment");
  });
});
