import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  fetchOptions: vi.fn(),
  createBackfill: vi.fn()
}));

const reactiveRoute = reactive<{ params: Record<string, string>; query: Record<string, string> }>({
  params: {},
  query: {}
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => reactiveRoute,
    useRouter: () => ({ push: runtime.push, replace: runtime.replace })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-cashier", name: "出纳甲", globalRoleKeys: ["finance_staff"], roleKeys: ["finance_staff"] }
  })
}));

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({ markSubmitted: vi.fn(), resetSubmitted: vi.fn() })
}));

vi.mock("../../composables/useServerFormDraft", () => ({
  useServerFormDraft: () => ({
    status: { value: "idle" },
    draftId: { value: null },
    errorMessage: { value: "" },
    saveDraft: vi.fn(),
    saveDraftAndStartNext: vi.fn(),
    consumeDraft: vi.fn(),
    restoreFromDraftId: vi.fn(),
    markBaseline: vi.fn()
  })
}));

vi.mock("../../api/offline-paid-backfill.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/offline-paid-backfill.api")>();
  return {
    ...original,
    fetchOfflinePaidBackfillOptions: (...args: unknown[]) => runtime.fetchOptions(...args),
    createOfflinePaidBackfill: (...args: unknown[]) => runtime.createBackfill(...args)
  };
});

import OfflinePaidBackfillCreatePage from "./OfflinePaidBackfillCreatePage.vue";

describe("Wave 4A Item 2: OfflinePaidBackfillCreatePage forbids included_in_opening when paidOn > asOfDate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("disables included_in_opening radio, auto-locks post_opening_deduct, and rejects payload if forced to included_in_opening when paidOn > asOfDate", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      OfflinePaidBackfillCreatePage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      options: { value: Record<string, unknown> | null };
      form: {
        scopeKey: string;
        paidOn: string;
        openingTreatment: string;
        paidAmountYuan: string;
        payeeName: string;
        summary: string;
        combinedApprovalAndPaymentProof: boolean;
      };
      approvalProofFile: { value: Record<string, unknown> | null };
      isAfterOpeningDate: { value: boolean };
      includedInOpeningDisabled: { value: boolean };
      submitError: { value: string };
      submit: () => Promise<void>;
    };

    vm.options.value = {
      accounts: [
        {
          scopeKey: "company:c1",
          name: "建工一公司",
          kind: "company",
          asOfDate: "2026-12-10",
          currentRegistrationId: "reg-1",
          balanceYuan: "50000.0000",
          hasPendingCorrection: false,
          allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
          directConfirm: false,
          requiresPasswordOnSubmit: false,
          sources: [
            {
              id: "src-1",
              sourceStatus: "known",
              sourceName: "公司自有",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "50000.0000"
            }
          ]
        },
        {
          scopeKey: "public_cash",
          name: "公共现金",
          kind: "public_cash",
          asOfDate: "2026-12-10",
          currentRegistrationId: "reg-pc-1",
          balanceYuan: "10000.0000",
          hasPendingCorrection: false,
          allowedOpeningTreatments: ["included_in_opening"],
          directConfirm: false,
          requiresPasswordOnSubmit: false,
          sources: []
        }
      ],
      projects: [],
      employees: [],
      externalLoanBorrowers: [],
      expenseCategories: [],
      canCreate: true
    };

    // Case 1: company account, paidOn > asOfDate
    vm.form.scopeKey = "company:c1";
    vm.form.openingTreatment = "included_in_opening";
    vm.form.paidOn = "2026-12-15";
    await nextTick();

    expect(vm.isAfterOpeningDate.value).toBe(true);
    expect(vm.includedInOpeningDisabled.value).toBe(true);
    expect(vm.form.openingTreatment).toBe("post_opening_deduct");

    // Force-mutating openingTreatment back to included_in_opening must be blocked on submit
    vm.form.openingTreatment = "included_in_opening";
    vm.form.paidAmountYuan = "1000.00";
    vm.form.payeeName = "张三";
    vm.form.summary = "核对日后线下支出";
    vm.form.combinedApprovalAndPaymentProof = true;
    vm.approvalProofFile.value = { id: "file-1", originalName: "proof.pdf", mimeType: "application/pdf", sizeBytes: 100 };

    await vm.submit();
    expect(runtime.createBackfill).not.toHaveBeenCalled();
    expect(vm.submitError.value).toContain("不能选择「已含在当前核对余额内（不动余额）」");

    // Case 2: public_cash as finance_staff (cannot deduct) + paidOn > asOfDate -> still disables included_in_opening & blocks submit
    vm.form.scopeKey = "public_cash";
    vm.form.openingTreatment = "included_in_opening";
    vm.form.paidOn = "2026-12-15";
    await nextTick();
    expect(vm.includedInOpeningDisabled.value).toBe(true);
    await vm.submit();
    expect(runtime.createBackfill).not.toHaveBeenCalled();
    expect(vm.submitError.value).toContain("晚于该账户最近余额核对日");

    scope.stop();
  });
});
