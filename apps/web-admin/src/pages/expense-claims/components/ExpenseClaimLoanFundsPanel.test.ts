import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import { createSSRApp, defineComponent, h, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";

vi.mock("../../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "cashier-1",
      name: "出纳甲",
      globalRoleKeys: ["finance_staff"],
      roleKeys: ["finance_staff"]
    }
  })
}));

import ExpenseClaimLoanFundsPanel from "./ExpenseClaimLoanFundsPanel.vue";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

function makeLoanDetail(
  overrides: Partial<ExpenseClaimDetailReadModel> = {}
): ExpenseClaimDetailReadModel {
  return {
    id: "loan-1",
    code: "JK-20261215-001",
    claimType: "loan",
    incidentalExpenseCategory: null,
    status: "approved_pending_disbursement",
    loanFundingChannel: "company",
    projectId: "proj-1",
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    companyEntityNameSnapshot: "宏盛建设",
    paymentSubject: "company",
    paymentSubjectNameSnapshot: "宏盛建设",
    applicantNameSnapshot: "赵借款",
    handledByNameSnapshot: "路代办",
    reason: "现场备用金暂支",
    requestedAmountCents: "300000",
    requestedAmountYuan: "3000.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "0",
    fundedAmountCents: "0",
    updatedAt: "2026-12-15T08:00:00.000Z",
    entrySnapshots: [],
    applicantPhoneSnapshot: null,
    proxyReason: null,
    factWitnessNameSnapshot: null,
    paymentMethod: "bank_transfer",
    payeeNameSnapshot: "赵借款",
    payeeAccountNameSnapshot: "赵借款账户",
    payeeBankNameSnapshot: "中国建设银行昆明支行",
    payeeBankAccountSnapshot: "6217000011112222",
    paymentSubjectCompanyEntityId: "comp-1",
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    loanExpectedClearanceAt: null,
    submittedAt: "2026-12-15T07:00:00.000Z",
    approvedAt: "2026-12-15T07:30:00.000Z",
    lines: [],
    sourcePurchase: null,
    attachments: [],
    attachmentPermissions: { canAppendEvidence: false },
    paymentSubjectPermissions: { canAdjust: false },
    paymentSubjectCompanyEntities: [],
    fundsPermissions: {
      canRecordPayment: false,
      canRecordReimbursementPayment: false,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false,
      canRecordLoanDisbursement: true,
      canRecordLoanRepayment: false,
      canConfirmLoanRepayment: false,
      canReverseLoanRepayment: false
    },
    paymentExecutions: [],
    loanAccount: null,
    loanDisbursements: [],
    loanRepayments: [],
    finalPaymentPdf: null,
    approval: null,
    ...overrides
  };
}

async function renderLoanPanel(detail: ExpenseClaimDetailReadModel) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const app = createSSRApp(
    defineComponent({
      render() {
        return h(ExpenseClaimLoanFundsPanel, { detail, mode: "ledger" });
      }
    })
  );
  app.use(storeRegistry);
  for (const name of [
    "TDialog",
    "TLoading",
    "TAlert",
    "TButton",
    "TDescriptions",
    "TDescriptionsItem",
    "TForm",
    "TFormItem",
    "TInput",
    "TTextarea",
    "TSelect",
    "TRadio",
    "TRadioGroup",
    "TUpload"
  ]) {
    app.component(name, {
      props: ["header", "label", "message"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name, "data-header": props.header }, [
            props.header ? h("span", String(props.header)) : null,
            props.label ? h("span", String(props.label)) : null,
            props.message ? h("span", String(props.message)) : null,
            slots.default?.()
          ]);
      }
    });
  }
  return renderToString(app);
}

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

  it("资金账户页完整展示暂支放款、退回与冲销流水中文名称", async () => {
    const { formatFundRegistrationKindLabel } = await import("../../funds/fund-account-ledger.helpers");
    expect(fundAccountsPage).toContain("formatFundRegistrationKindLabel");
    expect(formatFundRegistrationKindLabel("employee_loan_disbursement")).toBe("暂支放款扣减");
    expect(formatFundRegistrationKindLabel("employee_loan_repayment")).toBe("暂支退回入账");
    expect(formatFundRegistrationKindLabel("employee_loan_repayment_reversal")).toBe("暂支退回冲销");
  });

  it("账户读取报错时隐藏未完成期初核对的空态提示", () => {
    expect(loanPanel).toContain("v-if=\"!accountsLoading && !accountsError && !eligibleDisburseAccounts.length\"");
    expect(loanPanel).toContain("v-if=\"!accountsLoading && !accountsError && !eligibleRepayAccounts.length\"");
  });

  it("暂支放款弹窗清晰回显借款人、收款方、收款方式及银行收款三要素，便于出纳放款前二次核对", async () => {
    const fullHtml = await renderLoanPanel(makeLoanDetail());
    expect(fullHtml).toContain("放款收款信息核对");
    expect(fullHtml).toMatch(/<dt[^>]*>借款人<\/dt><dd[^>]*>赵借款（路代办代办）<\/dd>/);
    expect(fullHtml).toMatch(/<dt[^>]*>收款方<\/dt><dd[^>]*>赵借款<\/dd>/);
    expect(fullHtml).toMatch(/<dt[^>]*>收款方式<\/dt><dd[^>]*>银行转账<\/dd>/);
    expect(fullHtml).toMatch(/<dt[^>]*>收款户名<\/dt><dd[^>]*>赵借款账户<\/dd>/);
    expect(fullHtml).toMatch(/<dt[^>]*>开户银行<\/dt><dd[^>]*>中国建设银行昆明支行<\/dd>/);
    expect(fullHtml).toContain("6217000011112222");

    // 现金放款且未填银行三要素时，收款方按统一口径兜底至借款人，不展示空白银行项
    const cashHtml = await renderLoanPanel(
      makeLoanDetail({
        loanFundingChannel: "public_cash",
        applicantNameSnapshot: "周现场",
        handledByNameSnapshot: "周现场",
        paymentMethod: "cash",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: null,
        payeeBankNameSnapshot: null,
        payeeBankAccountSnapshot: null
      })
    );
    expect(cashHtml).toMatch(/<dt[^>]*>借款人<\/dt><dd[^>]*>周现场<\/dd>/);
    expect(cashHtml).toMatch(/<dt[^>]*>收款方<\/dt><dd[^>]*>周现场<\/dd>/);
    expect(cashHtml).toMatch(/<dt[^>]*>收款方式<\/dt><dd[^>]*>现金<\/dd>/);
    expect(cashHtml).not.toContain("<dt>收款户名</dt>");
    expect(cashHtml).not.toContain("<dt>开户银行</dt>");
    expect(cashHtml).not.toContain("<dt>银行账号</dt>");
  });

  it("放款与退还日期选择器在手机端禁用 allow-input 避免软键盘与日历同时弹出，桌面端仍保留", () => {
    const dynamicAllowInputMatches = loanPanel.match(/:allow-input="!isCompact"/g) ?? [];
    expect(dynamicAllowInputMatches).toHaveLength(2);
    expect(loanPanel).not.toMatch(/\n\s+allow-input\s*\n/);
    expect(loanPanel).toContain("useCompactViewport");
  });
});
