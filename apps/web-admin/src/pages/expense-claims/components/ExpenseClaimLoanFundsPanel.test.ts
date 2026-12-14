import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("暂支备用金 / 借款前端页面与资金办理组件约束", () => {
  const createPage = read("../ExpenseClaimCreatePage.vue");
  const detailPage = read("../ExpenseClaimDetailPage.vue");
  const loanPanel = read("./ExpenseClaimLoanFundsPanel.vue");
  const fundAccountsPage = read("../../funds/FundAccountsPage.vue");

  it("新建页面支持暂支备用金/借款、隐藏使用单位、提供放款渠道与无项目选项", () => {
    expect(createPage).toContain('value="loan"');
    expect(createPage).toContain("暂支备用金 / 借款");
    expect(createPage).toContain("loanFundingChannel");
    expect(createPage).toContain("现金（综合部主管现金放款）");
    expect(createPage).toContain("公司（财务/出纳公司放款）");
    expect(createPage).toContain("v-if=\"form.claimType !== 'loan'\"");
    expect(createPage).toContain("无项目（免项目经理审批）");
  });

  it("详情页挂载暂支资金面板且允许暂支草稿提交、修改、删除及附件维护", () => {
    expect(detailPage).toContain("ExpenseClaimLoanFundsPanel");
    expect(detailPage).not.toContain("isRetiredLoanDraft");
    expect(detailPage).not.toContain("保留旧借款及附件供查阅");
    expect(detailPage).toContain("loanChannelLabel");
    expect(detailPage).toContain('mode="actions"');
    expect(detailPage).toContain('mode="ledger"');
  });

  it("暂支资金办理面板在放款、改换渠道、一步退还和冲销前均二次核对服务端能力", () => {
    expect(loanPanel).toContain("fetchExpenseClaimActionCapability");
    expect(loanPanel).toContain("fetchExpenseClaimRepaymentActionCapability");
    expect(loanPanel).toContain("adjustLoanFundingChannelWithCapability");
    expect(loanPanel).toContain("uploadLoanDisbursementVoucherWithCapability");
    expect(loanPanel).toContain("recordLoanDisbursementWithCapability");
    expect(loanPanel).toContain("uploadLoanRepaymentVoucherWithCapability");
    expect(loanPanel).toContain("recordLoanRepaymentWithCapability");
    expect(loanPanel).toContain("reverseLoanRepaymentWithCapability");
    expect(loanPanel).toContain("generateLoanFinalDisbursementPdfWithCapability");
    expect(loanPanel).toContain("adjust_expense_claim_loan_funding_channel");
    expect(loanPanel).toContain("record_expense_claim_loan_disbursement");
    expect(loanPanel).toContain("record_expense_claim_loan_repayment");
    expect(loanPanel).toContain("reverse_expense_claim_loan_repayment");
    expect(loanPanel).toContain("generate_expense_claim_loan_final_disbursement_pdf");
  });

  it("资金账户页完整展示暂支放款、退回与冲销流水中文名称", () => {
    expect(fundAccountsPage).toContain("employee_loan_disbursement: '暂支放款扣减'");
    expect(fundAccountsPage).toContain("employee_loan_repayment: '暂支退回入账'");
    expect(fundAccountsPage).toContain("employee_loan_repayment_reversal: '暂支退回冲销'");
  });

  it("账户读取报错时隐藏未完成期初核对的空态提示", () => {
    expect(loanPanel).toContain("v-if=\"!accountsLoading && !accountsError && !eligibleDisburseAccounts.length\"");
    expect(loanPanel).toContain("v-if=\"!accountsLoading && !accountsError && !eligibleRepayAccounts.length\"");
  });
});
