import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import type { FundAccount } from "../../../api/fund-account.api";
import ExpenseClaimPaymentExecutionForm from "./ExpenseClaimPaymentExecutionForm.vue";
import ExpenseClaimDraftEditView, { type ExpenseClaimReturnedDraftForm } from "./ExpenseClaimDraftEditView.vue";
import ExpenseClaimPaymentSubjectView from "./ExpenseClaimPaymentSubjectView.vue";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

function registerTDesignStubs(app: ReturnType<typeof createSSRApp>) {
  for (const name of [
    "TForm",
    "TFormItem",
    "TAlert",
    "TButton",
    "TTag",
    "TInput",
    "TTextarea",
    "TSelect",
    "TCheckbox",
    "TUpload",
    "TDatePicker",
    "TRadio",
    "TRadioGroup"
  ]) {
    app.component(name, {
      props: ["label", "message", "title", "placeholder", "modelValue", "value"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name }, [
            props.label ? h("span", String(props.label)) : null,
            props.message ? h("span", String(props.message)) : null,
            props.title ? h("span", String(props.title)) : null,
            slots["prefix-icon"]?.(),
            slots.default?.(),
            slots.suffix?.()
          ]);
      }
    });
  }
}

function makeDetail(overrides: Partial<ExpenseClaimDetailReadModel> = {}): ExpenseClaimDetailReadModel {
  return {
    id: "claim-pay-1",
    code: "BX-20261211-101",
    claimType: "reimbursement",
    incidentalExpenseCategory: null,
    status: "approved_pending_payment",
    projectId: "proj-1",
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    companyEntityNameSnapshot: "宏盛建设",
    paymentSubject: "public_cash",
    paymentSubjectNameSnapshot: "公共现金（现金账户）",
    applicantNameSnapshot: "张三",
    handledByNameSnapshot: "李四",
    reason: "项目材料零星垫付报销",
    requestedAmountCents: "150000",
    requestedAmountYuan: "1500.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "150000",
    fundedAmountCents: "0",
    updatedAt: "2026-12-11T08:00:00.000Z",
    canEditReturnedDraft: true,
    entrySnapshots: [],
    applicantPhoneSnapshot: null,
    proxyReason: null,
    factWitnessNameSnapshot: null,
    paymentMethod: "bank_transfer",
    payeeNameSnapshot: "张三",
    payeeAccountNameSnapshot: "张三",
    payeeBankNameSnapshot: "中国工商银行",
    payeeBankAccountSnapshot: "6222000011112222",
    paymentSubjectCompanyEntityId: null,
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    loanExpectedClearanceAt: null,
    submittedAt: "2026-12-11T07:00:00.000Z",
    approvedAt: "2026-12-11T07:30:00.000Z",
    lines: [],
    sourcePurchase: null,
    attachments: [],
    attachmentPermissions: { canAppendEvidence: false },
    paymentSubjectPermissions: { canAdjust: true },
    paymentSubjectCompanyEntities: [{ id: "comp-1", name: "宏盛建设" }],
    fundsPermissions: {
      canRecordPayment: true,
      canRecordPublicCashPayment: true,
      canRecordReimbursementPayment: true,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false,
      canRecordLoanDisbursement: false,
      canRecordLoanRepayment: false,
      canConfirmLoanRepayment: false,
      canReverseLoanRepayment: false
    },
    cashCostAllocationOptions: [
      {
        costImpactId: "impact-1",
        lineNumber: "1",
        description: "现场工具费",
        availableAmountCents: "150000"
      }
    ],
    paymentExecutions: [],
    loanAccount: null,
    loanDisbursements: [],
    loanRepayments: [],
    finalPaymentPdf: null,
    approval: null,
    ...overrides
  };
}

function makePublicCashAccount(): FundAccount {
  return {
    scopeKey: "public_cash",
    kind: "public_cash",
    name: "公共现金",
    companyEntityId: null,
    active: true,
    currentRegistrationId: "reg-1",
    asOfDate: "2026-12-01",
    balanceYuan: "50000.00",
    sources: [
      {
        id: "src-1",
        amountYuan: "50000.00",
        label: "期初现金",
        sourceType: "opening"
      }
    ]
  } as unknown as FundAccount;
}

describe("ExpenseClaimPaymentExecutionForm 与报销详情拆解视图", () => {
  it("渲染统一的付款分摊表单：包含收款人信息、右对齐金额录入、来源分摊、公共现金费用分摊且不含内嵌密码框", async () => {
    const account = makePublicCashAccount();
    const detail = makeDetail();
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimPaymentExecutionForm, {
            detail,
            amountCents: "150000",
            paidAt: "2026-12-11",
            paymentMethod: "现金",
            note: "现金结清",
            voucherFiles: [],
            registeredFundingMode: true,
            fundingScopeKey: "public_cash",
            fundingOpeningTreatment: "not_included",
            fundingOpeningReason: "",
            fundingOpeningEvidence: "",
            fundingAllocations: { "src-1": "150000" },
            cashCostAllocations: { "impact-1": "150000" },
            frozenPayment: false,
            actionError: "",
            remainingHint: "仅登记本次真实公共现金实付；当前剩余待付 ¥1,500.00",
            canToggleRegisteredFunding: true,
            payerAccounts: [account],
            payer: account,
            fundingSources: account.sources,
            fundingLoading: false,
            fundingError: "",
            emptyFundingAccountsHint: "暂无可用资金账户",
            formatPaymentMethodLabel: () => "银行转账",
            formatPayerAccountOptionLabel: (acc: FundAccount) => acc.name,
            fundingSourceLabel: () => "期初现金"
          });
        }
      })
    );
    registerTDesignStubs(app);

    const html = await renderToString(app);
    expect(html).toContain("仅登记本次真实公共现金实付；当前剩余待付 ¥1,500.00");
    expect(html).toContain("6222000011112222");
    expect(html).toContain("复制账号");
    expect(html).toContain("本次实际付款金额（元）");
    expect(html).toContain("公共现金当前可用余额 ¥50,000.00");
    expect(html).toContain("查看/微调来源明细");
    expect(html).not.toContain("期初现金 · 可用 ¥50000.00");
    expect(html).toContain("第 1 行 · 现场工具费 · 可分摊 ¥1,500.00");
    expect(html).toContain("jg-money-input__control--right");
    expect(html).toContain("点击确认登记后将弹出资金核对卡，需输入当前登录密码完成实付写入。");
    expect(html).not.toContain('type="password"');

    const manualApp = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimPaymentExecutionForm, {
            detail,
            amountCents: "150000",
            paidAt: "2026-12-11",
            paymentMethod: "现金",
            note: "现金结清",
            voucherFiles: [],
            registeredFundingMode: true,
            fundingScopeKey: "public_cash",
            fundingOpeningTreatment: "not_included",
            fundingOpeningReason: "",
            fundingOpeningEvidence: "",
            manualSourceMode: true,
            fundingAllocations: { "src-1": "150000" },
            cashCostAllocations: { "impact-1": "150000" },
            frozenPayment: false,
            actionError: "",
            remainingHint: "仅登记本次真实公共现金实付；当前剩余待付 ¥1,500.00",
            canToggleRegisteredFunding: true,
            payerAccounts: [account],
            payer: account,
            fundingSources: account.sources,
            fundingLoading: false,
            fundingError: "",
            emptyFundingAccountsHint: "暂无可用资金账户",
            formatPaymentMethodLabel: () => "银行转账",
            formatPayerAccountOptionLabel: (acc: FundAccount) => acc.name,
            fundingSourceLabel: () => "期初现金"
          });
        }
      })
    );
    registerTDesignStubs(manualApp);
    const manualHtml = await renderToString(manualApp);
    expect(manualHtml).toContain("收起并恢复自动扣减");
    expect(manualHtml).toContain("期初现金 · 可用 ¥50,000.00");
  });

  it("仅填写收款户名而未填收款对象时，实付收款条兜底展示收款户名而不显示未填写", async () => {
    const account = makePublicCashAccount();
    const detail = makeDetail({
      applicantNameSnapshot: "丁文锦",
      handledByNameSnapshot: "路雪娟",
      payeeNameSnapshot: null,
      payeeAccountNameSnapshot: "丁文锦",
      payeeBankNameSnapshot: "中国建设银行",
      payeeBankAccountSnapshot: "6217000011112222"
    });
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimPaymentExecutionForm, {
            detail,
            amountCents: "150000",
            paidAt: "2026-12-15",
            paymentMethod: "银行转账",
            note: "",
            voucherFiles: [],
            registeredFundingMode: false,
            fundingScopeKey: "",
            fundingOpeningTreatment: "not_included",
            fundingOpeningReason: "",
            fundingOpeningEvidence: "",
            fundingAllocations: {},
            cashCostAllocations: {},
            frozenPayment: false,
            actionError: "",
            canToggleRegisteredFunding: false,
            payerAccounts: [account],
            payer: account,
            fundingSources: [],
            fundingLoading: false,
            fundingError: "",
            emptyFundingAccountsHint: "",
            formatPaymentMethodLabel: () => "银行转账",
            formatPayerAccountOptionLabel: (acc: FundAccount) => acc.name,
            fundingSourceLabel: () => "期初现金"
          });
        }
      })
    );
    registerTDesignStubs(app);

    const html = await renderToString(app);
    expect(html).toMatch(/<dt[^>]*>收款对象<\/dt><dd[^>]*>丁文锦<\/dd>/);
    expect(html).not.toMatch(/<dt[^>]*>收款对象<\/dt><dd[^>]*>未填写<\/dd>/);
    expect(html).toContain("中国建设银行");
  });

  it("在冻结未确认付款态显示原款项核对告警并隐藏重复凭证上传", async () => {
    const account = makePublicCashAccount();
    const detail = makeDetail();
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimPaymentExecutionForm, {
            detail,
            amountCents: "150000",
            paidAt: "2026-12-11",
            paymentMethod: "现金",
            note: "",
            voucherFiles: [],
            registeredFundingMode: true,
            fundingScopeKey: "public_cash",
            fundingOpeningTreatment: "not_included",
            fundingOpeningReason: "",
            fundingOpeningEvidence: "",
            fundingAllocations: {},
            cashCostAllocations: {},
            frozenPayment: true,
            actionError: "",
            canToggleRegisteredFunding: false,
            payerAccounts: [account],
            payer: account,
            fundingSources: account.sources,
            fundingLoading: false,
            fundingError: "",
            emptyFundingAccountsHint: "",
            formatPaymentMethodLabel: () => "银行转账",
            formatPayerAccountOptionLabel: (acc: FundAccount) => acc.name,
            fundingSourceLabel: () => "期初现金"
          });
        }
      })
    );
    registerTDesignStubs(app);

    const html = await renderToString(app);
    expect(html).toContain("原款项尚未确认。请核对后使用原付款凭证继续，不会重新上传或另起一笔。");
    expect(html).toContain("人民币大写：壹仟伍佰元整");
    expect(html).not.toContain('data-stub="TUpload"');
  });

  it("账户列表加载报错时仅展示错误提示，不误弹尚未完成期初核对告警", async () => {
    const detail = makeDetail();
    const hint = "当前尚未在「资金账户」完成公司或公共现金余额核对登记；请先登记期初核对。";
    const renderWith = (fundingError: string) => {
      const app = createSSRApp(
        defineComponent({
          render() {
            return h(ExpenseClaimPaymentExecutionForm, {
              detail,
              amountCents: "20000",
              paidAt: "2026-12-14",
              paymentMethod: "现金",
              note: "",
              voucherFiles: [],
              registeredFundingMode: true,
              fundingScopeKey: "",
              fundingOpeningTreatment: "not_included",
              fundingOpeningReason: "",
              fundingOpeningEvidence: "",
              fundingAllocations: {},
              cashCostAllocations: {},
              frozenPayment: false,
              actionError: "",
              canToggleRegisteredFunding: false,
              payerAccounts: [],
              payer: undefined,
              fundingSources: [],
              fundingLoading: false,
              fundingError,
              emptyFundingAccountsHint: hint,
              formatPaymentMethodLabel: () => "现金",
              formatPayerAccountOptionLabel: (acc: FundAccount) => acc.name,
              fundingSourceLabel: () => "期初现金"
            });
          }
        })
      );
      registerTDesignStubs(app);
      return renderToString(app);
    };

    const errorHtml = await renderWith("系统暂时无法完成操作，请稍后重试或联系管理员。");
    expect(errorHtml).toContain("系统暂时无法完成操作，请稍后重试或联系管理员。");
    expect(errorHtml).not.toContain(hint);

    const emptyHtml = await renderWith("");
    expect(emptyHtml).toContain(hint);
  });

  it("渲染 ExpenseClaimDraftEditView 与 ExpenseClaimPaymentSubjectView 并采用 JgMoneyInput 与 t-date-picker", async () => {
    const detail = makeDetail({ claimType: "loan" });
    const draftModel: ExpenseClaimReturnedDraftForm = {
      reason: "项目备用金暂支",
      paymentSubjectChoice: "public_cash",
      costBearingCompany: "pending",
      amountYuan: "3000.00",
      incidentalExpenseCategory: "",
      loanFundingChannel: "public_cash",
      loanExpectedClearanceOn: "2026-12-31",
      paymentMethod: "bank_transfer",
      payeeName: "张三",
      payeeAccountName: "张三",
      payeeBankName: "工商银行",
      payeeBankAccount: "6222000011112222",
      linkedProcurementKeys: [],
      lines: []
    };
    const draftApp = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimDraftEditView, {
            detail,
            modelValue: draftModel,
            submitting: false,
            draftWriteError: "",
            draftSelectableProcurements: [],
            draftSelectableProcurementsLoading: false,
            draftSelectableProcurementsError: "",
            draftProcurementLinksChanged: false,
            paymentSubjectAdjustOptions: [{ label: "公共现金（现金账户）", value: "public_cash" }],
            showDraftCostBearingField: false,
            returnedBearingOptions: [],
            standaloneIncidentalCategoryOptions: []
          });
        }
      })
    );
    registerTDesignStubs(draftApp);
    const draftHtml = await renderToString(draftApp);
    expect(draftHtml).toContain("申请金额");
    expect(draftHtml).toContain("jg-money-input__control--right");
    expect(draftHtml).toContain("预计清账日期（选填）");
    expect(draftHtml).toContain("「收款对象」指实际收款人或收款单位");
    expect(draftHtml).toContain("普通报销若只填了收款户名，审批单和出纳付款也会自动识别该户名为收款方");

    const subjectApp = createSSRApp(
      defineComponent({
        render() {
          return h(ExpenseClaimPaymentSubjectView, {
            detail: makeDetail({ claimType: "reimbursement" }),
            isProjectBorneClaim: false,
            paymentSubjectAdjustOptions: [
              { label: "公共现金（现金账户）", value: "public_cash" },
              { label: "待付款时确定", value: "pending" }
            ],
            modelValue: { choice: "public_cash", costBearingToProject: true, reason: "改由公共现金出款" },
            actionError: ""
          });
        }
      })
    );
    registerTDesignStubs(subjectApp);
    const subjectHtml = await renderToString(subjectApp);
    expect(subjectHtml).toContain("拟付款主体");
    expect(subjectHtml).toContain("同步将成本归属调整为「归属本项目」");
    expect(subjectHtml).toContain("调整原因");
  });

  it("ExpenseClaimDetailPage 收口双份付款表单、修复重提按钮主题、统一壳层并按 L1–L3 分级确认", () => {
    const detailPage = read("../ExpenseClaimDetailPage.vue");
    const paymentForm = read("./ExpenseClaimPaymentExecutionForm.vue");
    const draftView = read("./ExpenseClaimDraftEditView.vue");
    const reviewView = read("./ExpenseClaimReviewView.vue");
    const subjectView = read("./ExpenseClaimPaymentSubjectView.vue");

    // 消灭双份复制付款分摊表单与废弃 YuanMoneyInput
    const paymentFormMounts = detailPage.match(/<ExpenseClaimPaymentExecutionForm/gu) ?? [];
    expect(paymentFormMounts).toHaveLength(2);
    expect(detailPage).not.toContain("YuanMoneyInput");
    expect(detailPage).not.toContain("InlinePaymentForm");
    expect(paymentForm).toContain("<JgMoneyInput");
    expect(paymentForm).toContain('unit="cents"');
    expect(paymentForm).toContain('align="right"');
    expect(paymentForm).not.toContain("YuanMoneyInput");

    // 修复重提按钮主题误标 danger -> primary
    const resubmitAnchor = detailPage.indexOf("立即修改草稿并重提");
    expect(resubmitAnchor).toBeGreaterThan(-1);
    const resubmitSlice = detailPage.slice(Math.max(0, resubmitAnchor - 200), resubmitAnchor);
    expect(resubmitSlice).toContain('theme="primary"');
    expect(resubmitSlice).not.toContain('theme="danger"');

    // 统一页头壳层，消除原生 workbench header 与 3 个拆出视图
    expect(detailPage).not.toContain("expense-payment-workbench__header");
    expect(detailPage).toContain("<ExpenseClaimDraftEditView");
    expect(detailPage).toContain("<ExpenseClaimReviewView");
    expect(detailPage).toContain("<ExpenseClaimPaymentSubjectView");
    expect(detailPage).toContain("headerPrimaryAction");

    // L1–L3 确认收口：撤回走统一 TDesign 确认弹窗（原因选填、无密码），审批走页内 JgInlineApprovalPanel（零弹窗），放弃/调主体走 L2，实付走 L3 密码 + facts
    expect(detailPage).not.toContain("withdrawalVisible");
    expect(detailPage).toContain('header="确认撤回审批"');
    expect(detailPage).toContain("仅在第一位审批人同意前可撤回。撤回后单据将变回草稿状态");
    expect(detailPage).toContain("撤回原因（选填）");
    expect(detailPage).toContain("确认撤回");
    const sensitiveDialogs = detailPage.match(/<SensitiveActionDialog/gu) ?? [];
    expect(sensitiveDialogs).toHaveLength(3);
    expect(detailPage).toContain(':facts="paymentConfirmFacts"');
    expect(detailPage).toContain(':require-password="true"');
    expect(detailPage).toContain(':facts="abandonConfirmFacts"');
    expect(detailPage).toContain(':facts="paymentSubjectConfirmFacts"');
    expect(detailPage).not.toContain("reviewConfirmVisible");
    expect(detailPage).toContain("<JgInlineApprovalPanel");
    expect(reviewView).toContain("<JgInlineApprovalPanel");

    // 全部拆分视图与主文件 0 原生表单控件
    for (const source of [detailPage, paymentForm, draftView, reviewView, subjectView]) {
      expect(source).not.toMatch(/<(?:input|button|select|table|textarea|dialog)\b/iu);
    }
  });
});
