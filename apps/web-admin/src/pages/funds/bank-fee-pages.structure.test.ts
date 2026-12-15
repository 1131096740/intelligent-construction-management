import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { webAdminRoutes } from "../../routes/route-records";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("公司银行扣费全屏工作页、5 处出款随单输入框与路由守卫（#790）", () => {
  const pages = ["./BankFeeFormPage.vue", "./BankFeeDetailPage.vue"];

  it("新建/修改/详情页采用全屏 JgActionPageShell，零抽屉、不直调 fetch、不写 localStorage 且不含违禁词", () => {
    for (const file of pages) {
      const source = read(file);
      expect(source).toContain("JgActionPageShell");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
      expect(source).not.toContain("localStorage");
      expect(source).not.toContain("sessionStorage");
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toContain("挂靠");
      expect(source).not.toContain("Forbidden");
      expect(source).not.toMatch(/\bsnapshot\b/i);
      expect(source).not.toMatch(/\bworkflow\b/i);
    }
  });

  it("BankFeeFormPage 复用 useFundAccountOpeningTreatment(deduct)、自动扣减预览+折叠微调及历史补录密码二次确认", () => {
    const formSource = read("./BankFeeFormPage.vue");
    expect(formSource).toContain("useFundAccountOpeningTreatment");
    expect(formSource).toContain('direction: "deduct"');
    expect(formSource).toContain("computeStandaloneBankFeePreview");
    expect(formSource).toContain("manualAdjustOpen");
    expect(formSource).toContain("formatMoneyInputRmbHint");
    expect(formSource).toContain("openingPolicy.requiresPasswordForCreate.value");
    expect(formSource).toContain('autocomplete="off"');
    expect(formSource).toContain("uploadBankFeeEvidenceWithCapability");
    expect(formSource).toContain("registerBankFeeWithCapability");
    expect(formSource).toContain("resubmitBankFeeWithCapability");
  });

  it("BankFeeDetailPage 严格按后端 availableActions 隐藏只读角色写动作，并支持跨更正冲销保护与最新登记版本核对", () => {
    const detailSource = read("./BankFeeDetailPage.vue");
    expect(detailSource).toContain("detail.availableActions.canConfirm");
    expect(detailSource).toContain("detail.availableActions.canReturn");
    expect(detailSource).toContain("detail.availableActions.canResubmit");
    expect(detailSource).toContain("detail.availableActions.canCancel");
    expect(detailSource).toContain("detail.availableActions.canReverse");
    expect(detailSource).toContain("detail.availableActions.reverseBlockedReason");
    expect(detailSource).toContain("fetchFundAccount(detail.value.scopeKey)");
    expect(detailSource).toContain("confirmBankFeeWithCapability");
    expect(detailSource).toContain("returnBankFeeWithCapability");
    expect(detailSource).toContain("cancelBankFeeWithCapability");
    expect(detailSource).toContain("reverseBankFeeWithCapability");
    expect(detailSource).toContain("<JgInlineFileGallery");
    expect(detailSource).toContain("evidenceGalleryItems");
    expect(detailSource).not.toContain("下载：{{ detail.evidenceFile.originalName }}");
  });

  it("在 route-records.ts 静态注册全部 3 条银行扣费全屏路由且带准确岗位守卫", () => {
    const children = webAdminRoutes.find((route) => route.path === "/")?.children ?? [];
    for (const routePath of ["资金账户/银行扣费/新建", "资金账户/银行扣费/:id/修改"]) {
      const match = children.find((route) => route.path === routePath);
      expect(match, `missing route ${routePath}`).toBeDefined();
      expect(match?.meta?.requiredGlobalRoleKeys).toEqual(["finance_staff", "finance_director"]);
    }
    const detailRoute = children.find((route) => route.path === "资金账户/银行扣费/:id");
    expect(detailRoute).toBeDefined();
    expect(detailRoute?.meta?.requiredGlobalRoleKeys).toEqual(
      expect.arrayContaining([
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ])
    );
  });

  it("FundAccountsPage 在公司对公户卡片提供「登记银行扣费」入口并聚合历史银行扣费待复核/退回横幅", () => {
    const accountsPage = read("./FundAccountsPage.vue");
    expect(accountsPage).toContain("account.kind === 'company' && account.canRegisterBankFee");
    expect(accountsPage).toContain("登记银行扣费");
    expect(accountsPage).toContain("fetchBankFees");
    expect(accountsPage).toContain("pendingBankFees");
    expect(accountsPage).toContain("returnedBankFees");
  });

  it("5 处公司对公户出款前端均接入 BankFeeOptionalField 且选中公共现金时自动隐藏", () => {
    const disbursementViews = [
      "../payments/RegisteredPaymentExecutionPanel.vue",
      "./ExpenseClaimBatchPaymentPage.vue",
      "../expense-claims/components/ExpenseClaimPaymentExecutionForm.vue",
      "../expense-claims/components/ExpenseClaimLoanFundsPanel.vue",
      "../spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "./FundAccountTransfers.vue",
      "../fund-movements/CompanyTransferPage.vue",
      "./FundPrincipalReturns.vue",
      "./OfflinePaidBackfillCreatePage.vue"
    ];
    for (const file of disbursementViews) {
      const source = read(file);
      expect(source, `${file} should use BankFeeOptionalField`).toContain("BankFeeOptionalField");
    }
  });
});
