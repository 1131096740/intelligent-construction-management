import { readFileSync } from "node:fs";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CompanyPoolReceiptFormPage from "./CompanyPoolReceiptFormPage.vue";
import FundCashReturnFormPage from "./FundCashReturnFormPage.vue";
import LoanBilateralOffsetFormPage from "../loan-ledger/LoanBilateralOffsetFormPage.vue";
import OutboundLoanFormPage from "../loan-ledger/OutboundLoanFormPage.vue";

const runtime = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  resetSubmitted: vi.fn(),
  markSubmitted: vi.fn(),
  fetchFundAccounts: vi.fn(),
  fetchProjectCashReturnOptions: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchCompanyPoolReceiptOptions: vi.fn(),
  fetchCompanyPoolReceiptDetail: vi.fn(),
  fetchOutboundLoanOptions: vi.fn(),
  fetchOutboundLoanDetail: vi.fn(),
  abandonOutboundLoanDraft: vi.fn(),
  fetchLoanBilateralOffsetOptions: vi.fn(),
  fetchLoanBilateralOffsetDetail: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      void fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ path: "/test", params: runtime.params, query: runtime.query, hash: "" }),
    useRouter: () => ({ push: runtime.push, replace: runtime.replace }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-fin", name: "财务测试", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

vi.mock("../../lib/use-unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    requestLeave: vi.fn(),
    requestClose: vi.fn(),
    markSubmitted: runtime.markSubmitted,
    resetSubmitted: runtime.resetSubmitted,
    allowNextNavigation: vi.fn()
  })
}));

vi.mock("../../api/user-form-draft.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/user-form-draft.api")>();
  return {
    ...original,
    listUserFormDrafts: vi.fn().mockResolvedValue({ items: [], availableActions: [] })
  };
});

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccounts: runtime.fetchFundAccounts
}));

vi.mock("../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile,
  resolveProjectContractingMode: () => "external_construction_enterprise"
}));

vi.mock("../../api/fund-account-cash-return.api", () => ({
  fetchProjectCashReturnOptions: runtime.fetchProjectCashReturnOptions,
  fetchProjectCashReturnDetail: vi.fn(),
  registerProjectCashReturn: vi.fn(),
  resubmitProjectCashReturn: vi.fn(),
  updateProjectCashReturnDraft: vi.fn(),
  uploadProjectCashReturnEvidence: vi.fn()
}));

vi.mock("../../api/company-pool-receipt.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/company-pool-receipt.api")>();
  return {
    ...original,
    fetchCompanyPoolReceiptOptions: runtime.fetchCompanyPoolReceiptOptions,
    fetchCompanyPoolReceiptDetail: runtime.fetchCompanyPoolReceiptDetail
  };
});

vi.mock("../../api/outbound-loan.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/outbound-loan.api")>();
  return {
    ...original,
    fetchOutboundLoanOptions: runtime.fetchOutboundLoanOptions,
    fetchOutboundLoanDetail: runtime.fetchOutboundLoanDetail,
    abandonOutboundLoanDraft: runtime.abandonOutboundLoanDraft,
    fetchLoanBilateralOffsetOptions: runtime.fetchLoanBilateralOffsetOptions,
    fetchLoanBilateralOffsetDetail: runtime.fetchLoanBilateralOffsetDetail
  };
});

const activeScopes: Array<ReturnType<typeof effectScope>> = [];

function mountSetup<T>(component: unknown): T {
  const scope = effectScope();
  activeScopes.push(scope);
  const setupFn = (
    component as {
      setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;
    }
  ).setup;
  return scope.run(() =>
    setupFn({}, { expose: () => undefined, emit: () => undefined, slots: {}, attrs: {} })
  ) as T;
}

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("R1 Audit Wave 5B form state guards, options refresh, and split action bar states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.params = {};
    runtime.query = {};
  });

  afterEach(() => {
    while (activeScopes.length) activeScopes.pop()?.stop();
  });

  it("FundCashReturnFormPage refreshes publicCash options after handleCreateAnother in company_pool mode without deadlocking options=null", async () => {
    runtime.fetchFundAccounts.mockResolvedValue({
      projects: [
        { id: "p-1", name: "项目一" },
        { id: "p-2", name: "项目二" }
      ]
    });
    runtime.fetchProjectCashReturnOptions
      .mockResolvedValueOnce({
        canRegister: true,
        publicCash: {
          currentRegistrationId: "reg-1",
          asOfDate: "2026-12-10",
          balanceYuan: "100000.00",
          pendingReview: false,
          allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
          canRegisterPostOpening: true,
          canRegisterHistorical: true,
          directConfirmForHistorical: true,
          requiresPasswordForHistorical: false,
          needsCustodianSetup: false
        },
        insideContracts: [],
        outsideContracts: [],
        companies: []
      })
      .mockResolvedValueOnce({
        canRegister: true,
        publicCash: {
          currentRegistrationId: "reg-2",
          asOfDate: "2026-12-10",
          balanceYuan: "120000.00",
          pendingReview: false,
          allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
          canRegisterPostOpening: true,
          canRegisterHistorical: true,
          directConfirmForHistorical: true,
          requiresPasswordForHistorical: false,
          needsCustodianSetup: false
        },
        insideContracts: [],
        outsideContracts: [],
        companies: []
      });

    const vm = mountSetup<{
      form: {
        attributionScope: string;
        sourceKind: string;
        reduceOriginalCost: boolean;
        grossReturnedAmountYuan: string;
      };
      options: Ref<{ publicCash: { currentRegistrationId: string; balanceYuan: string } } | null>;
      handleCreateAnother: () => Promise<void>;
    }>(FundCashReturnFormPage);
    await flush();

    // Switch to company_pool mode -> loads reg-1
    vm.form.attributionScope = "company_pool";
    await flush();
    expect(vm.options.value?.publicCash.currentRegistrationId).toBe("reg-1");

    // Simulate continuing to a second entry in company_pool mode
    vm.form.grossReturnedAmountYuan = "20000";
    await vm.handleCreateAnother();
    await flush();

    expect(runtime.resetSubmitted).toHaveBeenCalledTimes(1);
    expect(vm.form.attributionScope).toBe("company_pool");
    expect(vm.form.sourceKind).toBe("other");
    expect(vm.form.reduceOriginalCost).toBe(false);
    expect(vm.form.grossReturnedAmountYuan).toBe("");
    // Must reload fresh options with reg-2 instead of staying permanently null
    expect(vm.options.value?.publicCash.currentRegistrationId).toBe("reg-2");
    expect(vm.options.value?.publicCash.balanceYuan).toBe("120000.00");
  });

  it("CompanyPoolReceiptFormPage refreshes registrationId on handleCreateAnother, avoids empty () title during load, and blocks non-editable resubmit records", async () => {
    runtime.fetchCompanyPoolReceiptOptions
      .mockResolvedValueOnce({
        canCreate: true,
        receiptCategories: [{ value: "legacy_project_collection", label: "老项目回款" }],
        accounts: [
          {
            accountId: "a1",
            scopeKey: "company:c1",
            kind: "company",
            name: "甲公司户",
            companyEntityId: "c1",
            currentRegistrationId: "reg-10",
            asOfDate: "2026-12-10",
            balanceYuan: "50000.00",
            pendingReview: false,
            isCustodian: false,
            allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
            canRegisterPostOpening: true,
            canRegisterHistorical: true,
            directConfirmForPostOpening: true,
            requiresPasswordForPostOpening: false,
            directConfirmForHistorical: true,
            requiresPasswordForHistorical: false
          }
        ]
      })
      .mockResolvedValueOnce({
        canCreate: true,
        receiptCategories: [{ value: "legacy_project_collection", label: "老项目回款" }],
        accounts: [
          {
            accountId: "a1",
            scopeKey: "company:c1",
            kind: "company",
            name: "甲公司户",
            companyEntityId: "c1",
            currentRegistrationId: "reg-11",
            asOfDate: "2026-12-10",
            balanceYuan: "60000.00",
            pendingReview: false,
            isCustodian: false,
            allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
            canRegisterPostOpening: true,
            canRegisterHistorical: true,
            directConfirmForPostOpening: true,
            requiresPasswordForPostOpening: false,
            directConfirmForHistorical: true,
            requiresPasswordForHistorical: false
          }
        ]
      });

    const createVm = mountSetup<{
      options: Ref<{ accounts: Array<{ currentRegistrationId: string }> } | null>;
      handleCreateAnother: () => Promise<void>;
    }>(CompanyPoolReceiptFormPage);
    await flush();
    expect(createVm.options.value?.accounts[0]?.currentRegistrationId).toBe("reg-10");

    await createVm.handleCreateAnother();
    await flush();
    expect(runtime.resetSubmitted).toHaveBeenCalledTimes(1);
    expect(createVm.options.value?.accounts[0]?.currentRegistrationId).toBe("reg-11");

    // Resubmit mode with non-editable confirmed record
    runtime.params = { id: "cpr-locked" };
    runtime.fetchCompanyPoolReceiptOptions.mockResolvedValueOnce({
      canCreate: true,
      receiptCategories: [],
      accounts: []
    });
    runtime.fetchCompanyPoolReceiptDetail.mockResolvedValueOnce({
      id: "cpr-locked",
      code: "TCRZ-001",
      status: "confirmed",
      statusLabel: "已生效",
      revision: 2,
      openingTreatment: "post_opening_add",
      scopeKey: "company:c1",
      receiptCategory: "legacy_project_collection",
      sourceLabel: "老项目",
      payerName: "甲方",
      amountCents: "10000",
      amountYuan: "100.00",
      receivedOn: "2026-12-12",
      evidenceReference: "回单",
      evidenceFile: null,
      note: null,
      returnReason: null,
      canEditDraft: false,
      canResubmit: false
    });

    const lockedVm = mountSetup<{
      pageTitle: Ref<string>;
      isReadonlyResubmitBlocked: Ref<boolean>;
      canShowEditableForm: Ref<boolean>;
    }>(CompanyPoolReceiptFormPage);
    // Before async finishes, editCode is empty -> must NOT flash empty ()
    expect(lockedVm.pageTitle.value).toBe("修改重提统筹资金入账");
    await flush();
    expect(lockedVm.pageTitle.value).toBe("修改重提统筹资金入账（TCRZ-001）");
    expect(lockedVm.isReadonlyResubmitBlocked.value).toBe(true);
    expect(lockedVm.canShowEditableForm.value).toBe(false);
  });

  it("OutboundLoanFormPage blocks non-editable resubmit records and shows abandon errors inside the modal", async () => {
    runtime.params = { id: "ol-locked" };
    runtime.fetchOutboundLoanOptions.mockResolvedValueOnce({
      canApplyApproval: true,
      canApplyCompanyLevel: true,
      canCreateBackfill: true,
      canDisburse: true,
      projects: [],
      constructionEnterprises: [],
      employees: [],
      existingBorrowers: [],
      accounts: [],
      externalChannel: { allowed: false, directConfirm: false, requiresPassword: false }
    });
    runtime.fetchOutboundLoanDetail.mockResolvedValueOnce({
      id: "ol-locked",
      code: "OL-001",
      status: "approved_pending_disbursement",
      statusLabel: "已批待放款",
      revision: 2,
      borrowerKind: "person",
      borrowerNameSnapshot: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: null,
      amountYuan: "5000.00",
      expectedRepayOn: null,
      preferredFundingChannel: "company",
      reason: "测试",
      interestNote: null,
      note: null,
      evidenceFile: null,
      canEditDraft: false,
      canAbandonDraft: true,
      canResubmitApproval: false
    });
    runtime.abandonOutboundLoanDraft.mockRejectedValueOnce(new Error("版本冲突，请刷新"));

    const vm = mountSetup<{
      isReadonlyResubmitBlocked: Ref<boolean>;
      showFooterActionBar: Ref<boolean>;
      canSubmitForm: Ref<boolean>;
      abandonError: Ref<string>;
      submitError: Ref<string>;
      confirmAbandonDraft: () => Promise<void>;
    }>(OutboundLoanFormPage);
    await flush();

    expect(vm.isReadonlyResubmitBlocked.value).toBe(true);
    expect(vm.canSubmitForm.value).toBe(false);
    expect(vm.showFooterActionBar.value).toBe(false);

    // Abandon error must surface in abandonError (inside modal), not hidden in submitError behind overlay
    runtime.fetchOutboundLoanDetail.mockResolvedValueOnce({ canAbandonDraft: true });
    await vm.confirmAbandonDraft();
    expect(vm.abandonError.value).toContain("版本冲突");
    expect(vm.submitError.value).toBe("");
  });

  it("LoanBilateralOffsetFormPage refreshes eligibleCandidates from server on handleCreateAnother", async () => {
    const makeCandidate = (maxYuan: string) => ({
      counterpartyKey: "person:张三",
      counterpartyKind: "person" as const,
      counterpartyId: null,
      counterpartyName: "张三",
      outboundTotalPrincipalYuan: "50000.0000",
      outboundNetRemainingYuan: maxYuan,
      outboundConfirmedBilateralOffsetYuan: "0.0000",
      inboundTotalPrincipalYuan: "50000.0000",
      inboundFormalOccupiedYuan: "0.0000",
      inboundNetRemainingYuan: maxYuan,
      inboundAvailableForOffsetYuan: maxYuan,
      inboundConfirmedBilateralOffsetYuan: "0.0000",
      maxOffsetYuan: maxYuan,
      referenceNetDiffYuan: "0.0000",
      referenceNetDirection: "balanced" as const
    });

    runtime.fetchLoanBilateralOffsetOptions
      .mockResolvedValueOnce({
        defaultOffsetOn: "2026-12-27",
        actorPermissions: { canDirectConfirm: true, canSubmitForReview: true },
        candidates: [makeCandidate("30000.0000")]
      })
      .mockResolvedValueOnce({
        defaultOffsetOn: "2026-12-27",
        actorPermissions: { canDirectConfirm: true, canSubmitForReview: true },
        candidates: [makeCandidate("10000.0000")]
      });

    const vm = mountSetup<{
      eligibleCandidates: Ref<Array<{ maxOffsetYuan: string }>>;
      handleCreateAnother: () => Promise<void>;
    }>(LoanBilateralOffsetFormPage);
    await flush();
    expect(vm.eligibleCandidates.value[0]?.maxOffsetYuan).toBe("30000.0000");

    await vm.handleCreateAnother();
    await flush();
    expect(runtime.resetSubmitted).toHaveBeenCalledTimes(1);
    expect(vm.eligibleCandidates.value[0]?.maxOffsetYuan).toBe("10000.0000");
  });

  it("enforces split draft-disabled/primary-disabled, resetSubmitted, and server options refresh across all audited entry forms", () => {
    const twelveForms = [
      "../contracts/ContractLegacyDebtOffsetFormPage.vue",
      "./BankFeeFormPage.vue",
      "./CompanyPoolReceiptFormPage.vue",
      "./FundAdvanceFormPage.vue",
      "./FundCashReturnFormPage.vue",
      "./NonOperatingIncomeFormPage.vue",
      "./OfflinePaidBackfillCreatePage.vue",
      "./PrincipalRepaymentBackfillFormPage.vue",
      "../loan-ledger/LoanBilateralOffsetFormPage.vue",
      "../loan-ledger/OutboundLoanBackfillFormPage.vue",
      "../loan-ledger/OutboundLoanFormPage.vue",
      "../loan-ledger/OutboundLoanRepaymentFormPage.vue"
    ];

    for (const rel of twelveForms) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src, `${rel} must call resetSubmitted() in handleCreateAnother`).toMatch(
        /handleCreateAnother[\s\S]*?\.resetSubmitted\(\)/u
      );
      expect(src, `${rel} must pass split :draft-disabled`).toContain(":draft-disabled=");
      expect(src, `${rel} must pass split :primary-disabled`).toContain(":primary-disabled=");
      // Primary disabled must NOT depend on formDraft conflict
      const primaryProp = src.match(/:primary-disabled="([^"]+)"/u)?.[1] ?? "";
      expect(primaryProp, `${rel} primary-disabled must not lock on draft conflict`).not.toContain(
        "conflict"
      );
    }

    const nineRefreshForms: Array<[string, string]> = [
      ["./BankFeeFormPage.vue", "fetchBankFeeOptions"],
      ["./CompanyPoolReceiptFormPage.vue", "fetchCompanyPoolReceiptOptions"],
      ["./FundAdvanceFormPage.vue", "fetchFundAdvanceContributorOptions"],
      ["./NonOperatingIncomeFormPage.vue", "fetchNonOperatingIncomeOptions"],
      ["./OfflinePaidBackfillCreatePage.vue", "fetchOfflinePaidBackfillOptions"],
      ["./PrincipalRepaymentBackfillFormPage.vue", "fetchPrincipalRepaymentBackfillOptions"],
      ["../loan-ledger/OutboundLoanBackfillFormPage.vue", "fetchOutboundLoanOptions"],
      ["../loan-ledger/OutboundLoanRepaymentFormPage.vue", "fetchOutboundLoanRepaymentOptions"],
      ["../loan-ledger/LoanBilateralOffsetFormPage.vue", "fetchLoanBilateralOffsetOptions"]
    ];

    for (const [rel, fetchFn] of nineRefreshForms) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      const resetStart = src.indexOf("async function resetFormForNextEntry()");
      expect(resetStart, `${rel} must define resetFormForNextEntry`).toBeGreaterThan(-1);
      const resetSlice = src.slice(resetStart, resetStart + 1800);
      expect(resetSlice, `${rel} resetFormForNextEntry must await ${fetchFn}`).toContain(
        `await ${fetchFn}(`
      );
    }

    // FundAdvanceFormPage deduplicates identical disabled reasons under 余额口径
    const fundAdvanceSrc = readFileSync(new URL("./FundAdvanceFormPage.vue", import.meta.url), "utf8");
    expect(fundAdvanceSrc).toContain(
      "openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value"
    );

    // BusinessPartyCreatePage resets intentFingerprint & disables primary when !draftCreate
    const bpSrc = readFileSync(
      new URL("../business-parties/BusinessPartyCreatePage.vue", import.meta.url),
      "utf8"
    );
    expect(bpSrc).toContain('intentFingerprint.value = "";');
    expect(bpSrc).toContain("!draftCreate || !loadedDefinition || loadingDefinition");
  });
});
