import { readFileSync } from "node:fs";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BankFeeDetailPage from "./BankFeeDetailPage.vue";
import BankFeeFormPage from "./BankFeeFormPage.vue";

const runtime = vi.hoisted(() => ({
  params: { id: "bf-w3-1" } as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  fetchBankFeeDetail: vi.fn(),
  fetchBankFeeSummary: vi.fn(),
  fetchBankFeeOptions: vi.fn(),
  withdrawBankFee: vi.fn(),
  updateBankFeeDraft: vi.fn(),
  resubmitBankFee: vi.fn(),
  cancelBankFee: vi.fn(),
  broadcastWorkItemsMutated: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({
      path: "/资金账户/银行扣费/bf-w3-1",
      params: runtime.params,
      query: runtime.query,
      hash: ""
    }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "u-cashier",
      name: "出纳测试",
      globalRoleKeys: ["finance_staff"],
      roleKeys: ["finance_staff"]
    }
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

vi.mock("../../app/work-item-sync", () => ({
  broadcastWorkItemsMutated: runtime.broadcastWorkItemsMutated
}));

vi.mock("../../api/bank-fee.api", () => ({
  fetchBankFeeDetail: runtime.fetchBankFeeDetail,
  fetchBankFeeSummary: runtime.fetchBankFeeSummary,
  fetchBankFeeOptions: runtime.fetchBankFeeOptions,
  registerBankFee: vi.fn(),
  confirmBankFee: vi.fn(),
  returnBankFee: vi.fn(),
  reverseBankFee: vi.fn(),
  uploadBankFeeEvidenceFile: vi.fn(),
  withdrawBankFee: runtime.withdrawBankFee,
  updateBankFeeDraft: runtime.updateBankFeeDraft,
  resubmitBankFee: runtime.resubmitBankFee,
  cancelBankFee: runtime.cancelBankFee
}));

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccount: vi.fn()
}));

vi.mock("../../api/user-form-draft.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/user-form-draft.api")>();
  return {
    ...original,
    listUserFormDrafts: vi.fn().mockResolvedValue({ items: [], availableActions: [] })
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

async function flushPromises(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const pendingRecord = {
  id: "bf-w3-1",
  code: "SXF20261214-001",
  status: "pending_review",
  statusLabel: "待财务主管复核",
  revision: 1,
  entryMode: "standalone",
  entryModeLabel: "独立登记银行扣费",
  feeCategory: "account_management_fee",
  feeCategoryLabel: "账户管理月费",
  costAttributionLabel: "公司财务费用",
  accountId: "acc-1",
  scopeKey: "company:co-1",
  companyEntityId: "co-1",
  companyName: "建工甲公司",
  accountNameSnapshot: "建工甲公司",
  openingTreatment: "included_in_opening",
  openingTreatmentLabel: "核对日前已含期初",
  anchorAsOfDate: "2026-12-10",
  amountCents: "2500",
  amountYuan: "25.00",
  amountYuan4: "25.0000",
  occurredOn: "2026-12-05",
  sourceBusinessType: null,
  sourceBusinessTypeLabel: null,
  sourceBusinessId: null,
  sourceBusinessCodeSnapshot: null,
  evidenceReference: "12月账户管理费",
  evidenceFileId: null,
  evidenceFile: null,
  note: null,
  registrationId: null,
  registrationVersion: null,
  reversalRegistrationId: null,
  reversalRegistrationVersion: null,
  createdBy: { id: "u-cashier", name: "出纳", phone: "13800000001" },
  confirmedAt: null,
  confirmedBy: null,
  reviewNote: null,
  returnedAt: null,
  returnedBy: null,
  returnReason: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  reversedAt: null,
  reversedBy: null,
  reversalReason: null,
  createdAt: "2026-12-14T08:00:00.000Z",
  updatedAt: "2026-12-14T08:00:00.000Z",
  sourceAllocations: [],
  availableActions: {
    canConfirm: false,
    canReturn: false,
    canWithdraw: true,
    canEditDraft: false,
    canResubmit: false,
    canCancel: false,
    canReverse: false,
    reverseBlockedReason: null
  }
};

const draftRecord = {
  ...pendingRecord,
  status: "draft",
  statusLabel: "草稿",
  availableActions: {
    canConfirm: false,
    canReturn: false,
    canWithdraw: false,
    canEditDraft: true,
    canResubmit: true,
    canCancel: true,
    canReverse: false,
    reverseBlockedReason: null
  }
};

describe("Wave 3 D1 BankFee frontend withdraw & draft lifecycle", () => {
  beforeEach(() => {
    runtime.params = { id: "bf-w3-1" };
    runtime.query = {};
    runtime.push.mockReset();
    runtime.replace.mockReset();
    runtime.fetchBankFeeDetail.mockReset();
    runtime.fetchBankFeeSummary.mockReset().mockResolvedValue(null);
    runtime.fetchBankFeeOptions.mockReset();
    runtime.withdrawBankFee.mockReset();
    runtime.updateBankFeeDraft.mockReset();
    runtime.resubmitBankFee.mockReset();
    runtime.cancelBankFee.mockReset();
    runtime.broadcastWorkItemsMutated.mockReset();
  });

  afterEach(() => {
    while (activeScopes.length) activeScopes.pop()?.stop();
  });

  it("BankFeeDetailPage supports withdraw via ApprovalWithdrawDialog, draft resubmit, and draft cancel with jg-work-items-sync", async () => {
    runtime.fetchBankFeeDetail
      .mockResolvedValueOnce(pendingRecord)
      .mockResolvedValueOnce(pendingRecord)
      .mockResolvedValueOnce(draftRecord)
      .mockResolvedValueOnce(draftRecord);
    runtime.withdrawBankFee.mockResolvedValue(draftRecord);
    runtime.resubmitBankFee.mockResolvedValue({ ...pendingRecord, revision: 2 });
    runtime.cancelBankFee.mockResolvedValue({ ...draftRecord, status: "cancelled", cancelReason: "发起人放弃草稿" });

    const page = mountSetup<{
      detail: Ref<typeof pendingRecord | null>;
      openWithdrawDialog: () => void;
      submitWithdraw: (reason: string) => Promise<void>;
      submitDraftResubmit: () => Promise<void>;
      submitCancel: () => Promise<void>;
    }>(BankFeeDetailPage);
    await flushPromises();

    page.openWithdrawDialog();
    await page.submitWithdraw("金额重核");
    expect(runtime.withdrawBankFee).toHaveBeenCalledWith("bf-w3-1", {
      expectedRevision: 1,
      reason: "金额重核"
    });
    expect(page.detail.value?.status).toBe("draft");
    expect(runtime.broadcastWorkItemsMutated).toHaveBeenCalledWith(
      "u-cashier",
      "/bank-fees/bf-w3-1/withdraw"
    );

    // Direct resubmit from draft
    await page.submitDraftResubmit();
    expect(runtime.resubmitBankFee).toHaveBeenCalledWith(
      "bf-w3-1",
      expect.objectContaining({
        expectedRevision: 1,
        amountYuan: "25.00"
      })
    );

    // Switch back to draft and test optional-reason cancel
    page.detail.value = draftRecord;
    await page.submitCancel();
    expect(runtime.cancelBankFee).toHaveBeenCalledWith("bf-w3-1", {
      expectedRevision: 1
    });
    expect(page.detail.value?.status).toBe("cancelled");
  });

  it("BankFeeFormPage loads entity draft, supports saveEntityDraft and resubmit without enabling UserFormDraft", async () => {
    runtime.fetchBankFeeOptions.mockResolvedValue({
      costAttributionLabel: "公司财务费用",
      feeCategories: [{ value: "account_management_fee", label: "账户管理月费" }],
      openingTreatments: [],
      accounts: [
        {
          accountId: "acc-1",
          scopeKey: "company:co-1",
          companyEntityId: "co-1",
          companyName: "建工甲公司",
          unifiedSocialCreditCode: null,
          currentRegistrationId: "reg-1",
          currentVersion: 1,
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          currentBalanceYuan: "50000.0000",
          availableBalanceYuan: "50000.0000",
          hasPendingCorrection: false,
          hasAmbiguousTransferHold: false,
          governance: {
            allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
            canRegisterPostOpening: true,
            canRegisterHistorical: true,
            directConfirmForPostOpening: true,
            directConfirmForHistorical: false,
            requiresPasswordForHistorical: false
          },
          sources: []
        }
      ]
    });
    runtime.fetchBankFeeDetail.mockResolvedValue(draftRecord);
    runtime.updateBankFeeDraft.mockResolvedValue({ ...draftRecord, amountYuan: "32.00" });
    runtime.resubmitBankFee.mockResolvedValue({ ...pendingRecord, revision: 2 });

    const page = mountSetup<{
      form: { amountYuan: string; evidenceReference: string };
      isEntityDraft: Ref<boolean>;
      formDraft: { enabled: Ref<boolean> };
      saveEntityDraft: () => Promise<void>;
      submit: () => Promise<void>;
    }>(BankFeeFormPage);
    await flushPromises();

    expect(page.isEntityDraft.value).toBe(true);
    expect(page.formDraft.enabled.value).toBe(false);
    expect(page.form.amountYuan).toBe("25.00");

    page.form.amountYuan = "32.00";
    await page.saveEntityDraft();
    expect(runtime.updateBankFeeDraft).toHaveBeenCalledWith(
      "bf-w3-1",
      expect.objectContaining({ expectedRevision: 1, amountYuan: "32.00" })
    );

    await page.submit();
    expect(runtime.resubmitBankFee).toHaveBeenCalledWith(
      "bf-w3-1",
      expect.objectContaining({ expectedRevision: 1, amountYuan: "32.00" })
    );
  });

  it("BankFeeDetailPage & BankFeeFormPage integrate ApprovalWithdrawDialog and draft UI markers", () => {
    const detailSrc = readFileSync(new URL("./BankFeeDetailPage.vue", import.meta.url), "utf8");
    const formSrc = readFileSync(new URL("./BankFeeFormPage.vue", import.meta.url), "utf8");
    expect(detailSrc).toContain("ApprovalWithdrawDialog");
    expect(detailSrc).toContain("broadcastWorkItemsMutated");
    expect(detailSrc).toContain("detail.availableActions.canWithdraw");
    expect(detailSrc).toContain("detail.availableActions.canEditDraft");
    expect(detailSrc).toContain("编辑草稿");
    expect(detailSrc).toContain("重新提交");
    expect(detailSrc).toContain("放弃草稿");
    expect(formSrc).toContain("saveEntityDraft");
    expect(formSrc).toContain("isEntityDraft");
  });
});
