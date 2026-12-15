import { readFileSync } from "node:fs";
import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  fetchOptions: vi.fn(),
  fetchDetail: vi.fn(),
  createBackfill: vi.fn(),
  resubmitBackfill: vi.fn(),
  uploadProof: vi.fn(),
  onMountedCb: null as (() => void | Promise<void>) | null
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (cb: () => void | Promise<void>) => {
      runtime.onMountedCb = cb;
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: runtime.params, query: runtime.query }),
  useRouter: () => ({ push: runtime.push }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-fin", name: "财务出纳", roles: ["finance_staff"] }
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}));

vi.mock("../../composables/useServerFormDraft", () => ({
  useServerFormDraft: () => ({
    status: { value: "idle" },
    draftId: { value: null },
    errorMessage: { value: "" },
    saveDraft: vi.fn(async () => true),
    saveDraftAndStartNext: vi.fn(async () => ({ ok: true })),
    consumeDraft: vi.fn(async () => undefined),
    restoreFromDraftId: vi.fn(async () => undefined),
    markBaseline: vi.fn()
  })
}));

vi.mock("../../api/offline-paid-backfill.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/offline-paid-backfill.api")>();
  return {
    ...original,
    fetchOfflinePaidBackfillOptions: (...args: unknown[]) => runtime.fetchOptions(...args),
    fetchOfflinePaidBackfillDetail: (...args: unknown[]) => runtime.fetchDetail(...args),
    createOfflinePaidBackfill: (...args: unknown[]) => runtime.createBackfill(...args),
    resubmitOfflinePaidBackfill: (...args: unknown[]) => runtime.resubmitBackfill(...args),
    uploadOfflinePaidBackfillProofFile: (...args: unknown[]) => runtime.uploadProof(...args)
  };
});

import OfflinePaidBackfillCreatePage from "./OfflinePaidBackfillCreatePage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("OfflinePaidBackfillCreatePage 非系统内暂支借款人补录", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.params = {};
    runtime.query = {};
    runtime.onMountedCb = null;
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.fetchOptions.mockResolvedValue({
      canCreate: true,
      accounts: [
        {
          scopeKey: "company:comp-1",
          name: "宏盛建设基本户",
          kind: "company",
          asOfDate: "2026-12-01",
          currentRegistrationId: "reg-1",
          balanceYuan: "50000.00",
          hasPendingCorrection: false,
          allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
          directConfirm: false,
          requiresPasswordOnSubmit: false,
          sources: [
            {
              id: "src-1",
              sourceStatus: "known",
              sourceName: "自有资金",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "50000.00"
            }
          ]
        }
      ],
      projects: [{ id: "proj-1", code: "XM-01", name: "示范项目" }],
      employees: [{ id: "emp-1", name: "王五" }],
      externalLoanBorrowers: [
        {
          borrowerKey: "external:张三",
          name: "张三",
          phone: "13900139000",
          totalBalanceAmountCents: "100000",
          scopes: []
        },
        {
          borrowerKey: "external:赵六",
          name: "赵六",
          phone: null,
          totalBalanceAmountCents: "50000",
          scopes: []
        }
      ],
      expenseCategories: [{ label: "备用金", costCategoryCode: "OTHER" }]
    });
    runtime.createBackfill.mockResolvedValue({
      id: "bf-1",
      code: "BF-20261215-001",
      status: "pending_review"
    });
  });

  it("支持切换非系统内人员、联想填充电话、同名员工预警、必填校验及正确提交载荷", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      OfflinePaidBackfillCreatePage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        businessType: string;
        scopeKey: string;
        openingTreatment: string;
        paidOn: string;
        paidAmountYuan: string;
        loanBorrowerMode: string;
        loanBorrowerUserId: string;
        loanBorrowerName: string;
        loanBorrowerPhone: string;
        summary: string;
        combinedApprovalAndPaymentProof: boolean;
      };
      approvalProofFile: { value: { id: string; originalName: string; mimeType: string; sizeBytes: number } | null };
      submitError: { value: string };
      sameNameSystemEmployee: { value: { id: string; name: string } | null };
      externalLoanBorrowerOptions: { value: Array<{ text: string; label: string }> };
      handleSelectExternalLoanBorrower: (val: string) => void;
      submit: () => Promise<void>;
    };

    await runtime.onMountedCb?.();
    await flushAll();

    vm.form.businessType = "employee_loan";
    vm.form.openingTreatment = "included_in_opening";
    vm.form.paidOn = "2026-11-20";
    vm.form.paidAmountYuan = "500.00";
    vm.form.summary = "线下暂支补录";
    vm.form.combinedApprovalAndPaymentProof = true;
    vm.approvalProofFile.value = {
      id: "file-1",
      originalName: "领款单.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1024
    };

    // Switch to non-system person mode
    vm.form.loanBorrowerMode = "no_account";
    await flushAll();

    // Validation requires non-blank borrower name
    await vm.submit();
    expect(vm.submitError.value).toBe("请填写非系统内借款人姓名");
    expect(runtime.createBackfill).not.toHaveBeenCalled();

    // Same-name warning when matching system employee
    vm.form.loanBorrowerName = "王五";
    await flushAll();
    expect(vm.sameNameSystemEmployee.value).toEqual({ id: "emp-1", name: "王五" });

    // Autocomplete option fills name & phone
    expect(vm.externalLoanBorrowerOptions.value[0]?.text).toBe("张三");
    vm.handleSelectExternalLoanBorrower("张三");
    await flushAll();
    expect(vm.form.loanBorrowerName).toBe("张三");
    expect(vm.form.loanBorrowerPhone).toBe("13900139000");
    expect(vm.sameNameSystemEmployee.value).toBeNull();

    // Switching to another autocompleted borrower with phone: null clears stale phone
    vm.handleSelectExternalLoanBorrower("赵六");
    await flushAll();
    expect(vm.form.loanBorrowerName).toBe("赵六");
    expect(vm.form.loanBorrowerPhone).toBe("");

    // Switch back to 张三 before submitting
    vm.handleSelectExternalLoanBorrower("张三");
    await flushAll();
    expect(vm.form.loanBorrowerPhone).toBe("13900139000");

    // Submit sends loanBorrowerUserId: null + external name/phone
    await vm.submit();
    expect(runtime.createBackfill).toHaveBeenCalledWith(
      expect.objectContaining({
        businessType: "employee_loan",
        payeeName: null,
        loanBorrowerUserId: null,
        loanBorrowerName: "张三",
        loanBorrowerPhone: "13900139000",
        paidAmountCents: "50000"
      })
    );
    scope.stop();
  });

  it("修改重提时正确回填非系统内借款人模式、姓名与电话", async () => {
    runtime.params = { id: "bf-ret-1" };
    runtime.fetchDetail.mockResolvedValue({
      id: "bf-ret-1",
      code: "BF-20261215-002",
      revision: 2,
      status: "returned",
      businessType: "employee_loan",
      scopeKey: "company:comp-1",
      openingTreatment: "included_in_opening",
      paidOn: "2026-11-20",
      paidAmountYuan: "800.00",
      paidAmountCents: "80000",
      projectId: "proj-1",
      expenseCategory: "备用金",
      costCategoryCode: "OTHER",
      payeeName: "李师傅",
      loanBorrowerUserId: null,
      loanBorrowerName: "李师傅",
      loanBorrowerPhone: "13700137000",
      loanOffsetStatus: "none",
      loanOffsetAmountCents: "0",
      loanOffsetAmountYuan: "0.00",
      loanRepaidAmountCents: "0",
      loanRepaidAmountYuan: "0.00",
      summary: "工地临时备用金",
      reason: "工地临时备用金",
      offlineDocumentNo: null,
      note: null,
      combinedApprovalAndPaymentProof: true,
      approvalProofFile: { id: "f-1", originalName: "proof.jpg", mimeType: "image/jpeg", sizeBytes: 100 },
      paymentVoucherFile: null,
      invoiceFile: null,
      repaymentVoucherFile: null,
      plannedSourceAllocations: [],
      canResubmit: true
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      OfflinePaidBackfillCreatePage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        loanBorrowerMode: string;
        loanBorrowerUserId: string;
        loanBorrowerName: string;
        loanBorrowerPhone: string;
      };
    };

    await runtime.onMountedCb?.();
    await flushAll();

    expect(vm.form.loanBorrowerMode).toBe("no_account");
    expect(vm.form.loanBorrowerUserId).toBe("");
    expect(vm.form.loanBorrowerName).toBe("李师傅");
    expect(vm.form.loanBorrowerPhone).toBe("13700137000");
    scope.stop();
  });

  it("结构守卫：补录新建页与详情页具备非系统内人员切换、联想输入与详情标签展示", () => {
    const createPage = readFileSync(new URL("./OfflinePaidBackfillCreatePage.vue", import.meta.url), "utf8");
    const detailPage = readFileSync(new URL("./OfflinePaidBackfillDetailPage.vue", import.meta.url), "utf8");

    expect(createPage).toContain("<t-auto-complete");
    expect(createPage).toContain("系统内员工");
    expect(createPage).toContain("非系统内人员");
    expect(createPage).toContain("loanBorrowerName");
    expect(createPage).toContain("loanBorrowerPhone");

    expect(detailPage).toContain("detail.businessType === 'employee_loan' && !detail.loanBorrowerUserId");
    expect(detailPage).toContain("非系统内人员");
    expect(detailPage).toContain("detail.loanBorrowerPhone");
  });
});
