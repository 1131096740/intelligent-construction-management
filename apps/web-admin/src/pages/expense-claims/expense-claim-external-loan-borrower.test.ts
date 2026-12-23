import { readFileSync } from "node:fs";
import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalLoanOffsetPreview } from "../../lib/external-loan-borrower";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn(),
  createExpenseClaim: vi.fn(),
  submitExpenseClaim: vi.fn(),
  fetchCapability: vi.fn(),
  uploadPreCreateAttachment: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: runtime.query }),
  useRouter: () => ({ push: runtime.push, replace: runtime.replace }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-admin", name: "综合部主管", roles: ["comprehensive_director"] }
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    createExpenseClaim: (...args: unknown[]) => runtime.createExpenseClaim(...args),
    submitExpenseClaim: (...args: unknown[]) => runtime.submitExpenseClaim(...args),
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    fetchExpenseClaimCreateOptions: (...args: unknown[]) => runtime.fetchCreateOptions(...args),
    fetchExpenseClaimExpenseCategories: (...args: unknown[]) => runtime.fetchExpenseCategories(...args),
    fetchExpenseClaimSelectableProcurements: (...args: unknown[]) => runtime.fetchSelectableProcurements(...args),
    fetchExpenseClaimSelectablePurchaseBatches: (...args: unknown[]) => runtime.fetchSelectableBatches(...args),
    uploadExpenseClaimPreCreateDraftAttachmentFile: (...args: unknown[]) =>
      runtime.uploadPreCreateAttachment(...args)
  };
});

import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimCreatePage 非系统内人员暂支借款与报销自动冲抵预览", () => {
  let localStorageMap: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    runtime.query = {};
    localStorageMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => localStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => localStorageMap.set(key, value),
      removeItem: (key: string) => localStorageMap.delete(key),
      clear: () => localStorageMap.clear()
    });
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, callback: () => Promise<unknown>) => callback()
      }
    });
    vi.stubGlobal("window", {
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.fetchExpenseCategories.mockResolvedValue({
      categories: [{ name: "交通费", isDefault: true, usageCount: 2 }]
    });
    runtime.fetchSelectableBatches.mockResolvedValue({ batches: [] });
    runtime.fetchSelectableProcurements.mockResolvedValue({ items: [] });
    runtime.fetchCreateOptions.mockResolvedValue({
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-admin",
      selfProjectIds: ["proj-1"],
      canProxy: true,
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [{ id: "proj-1", code: "XM-01", name: "测试项目" }],
      applicantUsers: [
        { id: "user-admin", name: "综合部主管" },
        { id: "user-2", name: "王五" }
      ],
      externalLoanBorrowers: [
        {
          borrowerKey: "external:张三",
          name: "张三",
          phone: "13800138000",
          totalBalanceAmountCents: "200000",
          scopes: [
            {
              scopeKey: "project:proj-1",
              projectId: "proj-1",
              companyEntityId: null,
              balanceAmountCents: "200000",
              reservedOffsetAmountCents: "50000",
              availableOffsetAmountCents: "150000"
            },
            {
              scopeKey: "general",
              projectId: null,
              companyEntityId: null,
              balanceAmountCents: "30000",
              reservedOffsetAmountCents: "0",
              availableOffsetAmountCents: "30000"
            }
          ]
        },
        {
          borrowerKey: "external:赵六",
          name: "赵六",
          phone: null,
          totalBalanceAmountCents: "50000",
          scopes: []
        }
      ],
      factWitnessUsers: [{ id: "user-admin", name: "综合部主管" }],
      expenseCategories: [{ name: "交通费", isDefault: true, usageCount: 2 }],
      entryDefinition: { fields: [] },
      incidentalExpenseCategories: []
    });
    runtime.createExpenseClaim.mockResolvedValue({
      id: "claim-ext-1",
      code: "JK-20261215-001",
      status: "draft",
      requestedAmountCents: "100000"
    });
  });

  it("暂支备用金支持非系统内人员、自动填充电话、同名同事预警，并正确上送借款载荷", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        claimType: string;
        applicantMode: string;
        applicantName: string;
        applicantPhone: string;
        projectId: string;
        reason: string;
        requestedAmountYuan: string;
      };
      error: { value: string };
      sameNameSystemColleague: { value: { id: string; name: string } | null };
      externalLoanBorrowerOptions: { value: Array<{ text: string; label: string }> };
      handleClaimTypeSelect: (val: unknown) => void;
      handleSelectExternalLoanBorrower: (val: string) => void;
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await vm.loadOptions();
    await flushAll();

    // Switch to no_account first, then switch claimType to loan: must preserve no_account!
    vm.form.applicantMode = "no_account";
    vm.handleClaimTypeSelect("loan");
    await flushAll();
    expect(vm.form.claimType).toBe("loan");
    expect(vm.form.applicantMode).toBe("no_account");

    // Autocomplete options render phone + unpaid balance
    expect(vm.externalLoanBorrowerOptions.value[0]?.text).toBe("张三");
    expect(vm.externalLoanBorrowerOptions.value[0]?.label).toContain("未清备用金 ¥2,000.00");

    // Empty name validation uses 借款人姓名 for loan
    vm.form.reason = "工地零星采买备用金";
    vm.form.requestedAmountYuan = "1000.00";
    await vm.save(false);
    expect(vm.error.value).toBe("请填写借款人姓名");
    expect(runtime.createExpenseClaim).not.toHaveBeenCalled();

    // Same-name colleague triggers non-blocking warning
    vm.form.applicantName = "  王五 ";
    await flushAll();
    expect(vm.sameNameSystemColleague.value).toEqual({ id: "user-2", name: "王五" });

    // Selecting existing external borrower fills name + phone and clears warning
    vm.handleSelectExternalLoanBorrower("张三");
    await flushAll();
    expect(vm.form.applicantName).toBe("张三");
    expect(vm.form.applicantPhone).toBe("13800138000");
    expect(vm.sameNameSystemColleague.value).toBeNull();

    // Switching to another autocompleted borrower with phone: null clears stale phone
    vm.handleSelectExternalLoanBorrower("赵六");
    await flushAll();
    expect(vm.form.applicantName).toBe("赵六");
    expect(vm.form.applicantPhone).toBe("");

    // Switch back to 张三 before submitting
    vm.handleSelectExternalLoanBorrower("张三");
    await flushAll();
    expect(vm.form.applicantPhone).toBe("13800138000");

    // Submit loan claim with external borrower payload
    vm.form.projectId = "proj-1";
    await vm.save(false);
    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        claimType: "loan",
        projectId: "proj-1",
        applicantUserId: undefined,
        applicantName: "张三",
        applicantPhone: "13800138000",
        requestedAmountCents: "100000"
      })
    );
    scope.stop();
  });

  it("员工报销选择非系统内人员时，按所属项目/公司日常实时预览未清备用金自动冲抵金额与剩余应付", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        claimType: string;
        applicantMode: string;
        applicantName: string;
        projectId: string;
        lines: Array<{ expenseCategory: string; purpose: string; amountYuan: string }>;
      };
      externalLoanOffsetPreview: { value: ExternalLoanOffsetPreview | null };
      externalLoanOffsetPreviewMessage: { value: string };
      loadOptions: () => Promise<void>;
    };

    await vm.loadOptions();
    await flushAll();

    vm.form.claimType = "reimbursement";
    vm.form.applicantMode = "no_account";
    vm.form.projectId = "proj-1";
    vm.form.applicantName = "张三";
    await flushAll();

    // Before filling line amount: shows available balance for project:proj-1 (¥1,500.00)
    expect(vm.externalLoanOffsetPreview.value?.availableOffsetAmountCents).toBe("150000");
    expect(vm.externalLoanOffsetPreviewMessage.value).toContain("¥1,500.00");

    // Fill line amount ¥2,000.00 -> offset ¥1,500.00, remaining payable ¥500.00
    vm.form.lines[0]!.amountYuan = "2000.00";
    await flushAll();
    expect(vm.externalLoanOffsetPreview.value).toEqual({
      borrowerName: "张三",
      availableOffsetAmountCents: "150000",
      requestedAmountCents: "200000",
      estimatedOffsetAmountCents: "150000",
      estimatedPayableAmountCents: "50000"
    });
    expect(vm.externalLoanOffsetPreviewMessage.value).toContain("预计自动冲抵 ¥1,500.00");
    expect(vm.externalLoanOffsetPreviewMessage.value).toContain("预计剩余应付 ¥500.00");

    // Switch to company daily (projectId = "") -> switches to general scope (¥300.00)
    vm.form.projectId = "";
    await flushAll();
    expect(vm.externalLoanOffsetPreview.value?.availableOffsetAmountCents).toBe("30000");
    expect(vm.externalLoanOffsetPreview.value?.estimatedOffsetAmountCents).toBe("30000");
    expect(vm.externalLoanOffsetPreview.value?.estimatedPayableAmountCents).toBe("170000");

    scope.stop();
  });

  it("结构守卫：新建、详情、审批核对与工作台一致标注非系统内人员且放款面板不门控 applicantUserId", () => {
    const createPage = readFileSync(new URL("./ExpenseClaimCreatePage.vue", import.meta.url), "utf8");
    const detailPage = readFileSync(new URL("./ExpenseClaimDetailPage.vue", import.meta.url), "utf8");
    const reviewView = readFileSync(new URL("./components/ExpenseClaimReviewView.vue", import.meta.url), "utf8");
    const workbenchPage = readFileSync(new URL("./ExpenseClaimWorkbenchPage.vue", import.meta.url), "utf8");
    const loanPanel = readFileSync(new URL("./components/ExpenseClaimLoanFundsPanel.vue", import.meta.url), "utf8");

    expect(createPage).toContain("<t-auto-complete");
    expect(createPage).toContain("非系统内人员");
    expect(createPage).toContain("借款人姓名");
    expect(createPage).not.toContain("暂支备用金的借款人须选择系统内在职员工");

    expect(detailPage).toContain("detail.applicantUserId === null");
    expect(detailPage).toContain("非系统内人员");
    expect(reviewView).toContain("detail.applicantUserId === null");
    expect(reviewView).toContain("非系统内人员");
    expect(workbenchPage).toContain("非系统内人员");
    expect(loanPanel).not.toContain("applicantUserId");
  });
});
