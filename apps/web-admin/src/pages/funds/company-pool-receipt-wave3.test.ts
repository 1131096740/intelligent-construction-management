import { readFileSync } from "node:fs";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiFetchModule from "../../api/api-fetch";
import {
  updateCompanyPoolReceiptDraft,
  withdrawCompanyPoolReceipt
} from "../../api/company-pool-receipt.api";
import CompanyPoolReceiptDetailPage from "./CompanyPoolReceiptDetailPage.vue";
import CompanyPoolReceiptFormPage from "./CompanyPoolReceiptFormPage.vue";
import CompanyPoolReceiptsPanel from "./CompanyPoolReceiptsPanel.vue";

const runtime = vi.hoisted(() => ({
  params: { id: "cpr-w3-1" } as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  fetchCompanyPoolReceiptDetail: vi.fn(),
  fetchCompanyPoolReceiptOptions: vi.fn(),
  fetchCompanyPoolReceipts: vi.fn(),
  withdrawCompanyPoolReceipt: vi.fn(),
  updateCompanyPoolReceiptDraft: vi.fn(),
  resubmitCompanyPoolReceipt: vi.fn(),
  cancelCompanyPoolReceipt: vi.fn(),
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
      path: "/资金账户/统筹资金入账/cpr-w3-1",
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
      id: "u-staff",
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

vi.mock("../../api/company-pool-receipt.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/company-pool-receipt.api")>();
  return {
    ...original,
    fetchCompanyPoolReceiptDetail: runtime.fetchCompanyPoolReceiptDetail,
    fetchCompanyPoolReceiptOptions: runtime.fetchCompanyPoolReceiptOptions,
    fetchCompanyPoolReceipts: runtime.fetchCompanyPoolReceipts,
    withdrawCompanyPoolReceipt: (...args: Parameters<typeof original.withdrawCompanyPoolReceipt>) =>
      runtime.withdrawCompanyPoolReceipt.getMockImplementation()
        ? runtime.withdrawCompanyPoolReceipt(...args)
        : original.withdrawCompanyPoolReceipt(...args),
    updateCompanyPoolReceiptDraft: (
      ...args: Parameters<typeof original.updateCompanyPoolReceiptDraft>
    ) =>
      runtime.updateCompanyPoolReceiptDraft.getMockImplementation()
        ? runtime.updateCompanyPoolReceiptDraft(...args)
        : original.updateCompanyPoolReceiptDraft(...args),
    resubmitCompanyPoolReceipt: runtime.resubmitCompanyPoolReceipt,
    cancelCompanyPoolReceipt: runtime.cancelCompanyPoolReceipt
  };
});

vi.mock("../../api/user-form-draft.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/user-form-draft.api")>();
  return {
    ...original,
    listUserFormDrafts: vi.fn().mockResolvedValue({ items: [], availableActions: [] })
  };
});

const activeScopes: Array<ReturnType<typeof effectScope>> = [];

function mountSetup<T>(component: unknown, props: Record<string, unknown> = {}): T {
  const scope = effectScope();
  activeScopes.push(scope);
  const setupFn = (
    component as {
      setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;
    }
  ).setup;
  return scope.run(() =>
    setupFn(props, { expose: () => undefined, emit: () => undefined, slots: {}, attrs: {} })
  ) as T;
}

async function flushPromises(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const pendingRecord = {
  id: "cpr-w3-1",
  code: "TCRZ-20261212-001",
  status: "pending_review" as const,
  statusLabel: "待财务主管复核",
  revision: 1,
  openingTreatment: "included_in_opening" as const,
  openingTreatmentLabel: "已含当前核对余额",
  anchorAsOfDate: "2026-12-10",
  accountId: "acc-co-1",
  scopeKey: "company:co-1",
  accountKind: "company" as const,
  accountName: "建工甲公司",
  companyEntityId: "co-1",
  receiptCategory: "legacy_project_collection" as const,
  receiptCategoryLabel: "系统外老项目回款",
  sourceLabel: "2020年老公路项目尾款",
  payerName: "老甲方建设局",
  amountCents: "12500000",
  amountYuan: "125000.0000",
  receivedOn: "2026-12-05",
  evidenceReference: "回单号 POOL-1",
  evidenceFile: null,
  note: null,
  registrationId: null,
  sourceBatchId: null,
  currentAccountRegistrationId: "reg-co-1",
  createdByUserId: "u-staff",
  createdByName: "出纳",
  createdAt: "2026-12-10T02:00:00.000Z",
  confirmedAt: null,
  confirmedByName: null,
  reviewNote: null,
  returnedAt: null,
  returnedByName: null,
  returnReason: null,
  cancelledAt: null,
  cancelledByName: null,
  cancelReason: null,
  reversedAt: null,
  reversedByName: null,
  reversalReason: null,
  canConfirm: false,
  canReturn: false,
  canWithdraw: true,
  canEditDraft: false,
  canResubmit: false,
  canCancel: false,
  canReverse: false,
  reversible: false,
  reverseBlockedReason: null
};

const draftRecord = {
  ...pendingRecord,
  status: "draft" as const,
  statusLabel: "草稿",
  canWithdraw: false,
  canEditDraft: true,
  canResubmit: true,
  canCancel: true
};

describe("Wave 3 D3 CompanyPoolReceipt frontend withdraw & draft lifecycle", () => {
  beforeEach(() => {
    runtime.params = { id: "cpr-w3-1" };
    runtime.query = {};
    runtime.push.mockReset();
    runtime.replace.mockReset();
    runtime.fetchCompanyPoolReceiptDetail.mockReset();
    runtime.fetchCompanyPoolReceiptOptions.mockReset();
    runtime.fetchCompanyPoolReceipts.mockReset();
    runtime.withdrawCompanyPoolReceipt.mockReset();
    runtime.updateCompanyPoolReceiptDraft.mockReset();
    runtime.resubmitCompanyPoolReceipt.mockReset();
    runtime.cancelCompanyPoolReceipt.mockReset();
    runtime.broadcastWorkItemsMutated.mockReset();
  });

  afterEach(() => {
    while (activeScopes.length) activeScopes.pop()?.stop();
    vi.restoreAllMocks();
  });

  it("API client calls POST /company-pool-receipts/:id/withdraw and PATCH /company-pool-receipts/:id/draft", async () => {
    const spy = vi
      .spyOn(apiFetchModule, "apiFetch")
      .mockImplementation(async () =>
        new Response(JSON.stringify(draftRecord), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      );

    await withdrawCompanyPoolReceipt("cpr-w3-1", { expectedRevision: 1, reason: "核对" });
    await updateCompanyPoolReceiptDraft("cpr-w3-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      receiptCategory: "company_pool_injection",
      sourceLabel: "统筹注入",
      payerName: "股东",
      amountYuan: "50000.00",
      receivedOn: "2026-12-05",
      evidenceReference: "回单"
    });

    expect(spy).toHaveBeenNthCalledWith(
      1,
      "/company-pool-receipts/cpr-w3-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      "/company-pool-receipts/cpr-w3-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("CompanyPoolReceiptDetailPage supports withdraw -> draft -> resubmit/cancel with jg-work-items-sync", async () => {
    runtime.fetchCompanyPoolReceiptDetail
      .mockResolvedValueOnce(pendingRecord)
      .mockResolvedValueOnce(pendingRecord)
      .mockResolvedValueOnce(draftRecord)
      .mockResolvedValueOnce(draftRecord);
    runtime.withdrawCompanyPoolReceipt.mockResolvedValue(draftRecord);
    runtime.resubmitCompanyPoolReceipt.mockResolvedValue({ ...pendingRecord, revision: 2 });
    runtime.cancelCompanyPoolReceipt.mockResolvedValue({ ...draftRecord, status: "cancelled" });

    const page = mountSetup<{
      detail: Ref<typeof pendingRecord | typeof draftRecord | null>;
      submitWithdraw: (reason: string) => Promise<void>;
      submitDraftResubmit: () => Promise<void>;
      submitCancel: () => Promise<void>;
    }>(CompanyPoolReceiptDetailPage);
    await flushPromises();

    await page.submitWithdraw("金额修改");
    expect(page.detail.value?.status).toBe("draft");
    expect(runtime.broadcastWorkItemsMutated).toHaveBeenCalledWith(
      "u-staff",
      "/company-pool-receipts/cpr-w3-1/withdraw"
    );

    await page.submitDraftResubmit();
    expect(runtime.resubmitCompanyPoolReceipt).toHaveBeenCalledWith(
      "cpr-w3-1",
      expect.objectContaining({ amountYuan: "125000.00" })
    );

    page.detail.value = draftRecord;
    await page.submitCancel();
    expect(runtime.cancelCompanyPoolReceipt).toHaveBeenCalledWith("cpr-w3-1", {
      expectedRevision: 1
    });
  });

  it("CompanyPoolReceiptFormPage edits entity draft without enabling UserFormDraft", async () => {
    runtime.fetchCompanyPoolReceiptOptions.mockResolvedValue({
      canCreate: true,
      receiptCategories: [{ value: "legacy_project_collection", label: "系统外老项目回款" }],
      accounts: [
        {
          accountId: "acc-co-1",
          scopeKey: "company:co-1",
          kind: "company",
          name: "建工甲公司",
          companyEntityId: "co-1",
          currentRegistrationId: "reg-co-1",
          asOfDate: "2026-12-10",
          balanceYuan: "100000.0000",
          pendingReview: false,
          isCustodian: false,
          allowedOpeningTreatments: ["included_in_opening", "post_opening_add"],
          canRegisterPostOpening: true,
          canRegisterHistorical: true,
          directConfirmForPostOpening: false,
          requiresPasswordForPostOpening: false,
          directConfirmForHistorical: false,
          requiresPasswordForHistorical: false
        }
      ]
    });
    runtime.fetchCompanyPoolReceiptDetail.mockResolvedValue(draftRecord);
    runtime.updateCompanyPoolReceiptDraft.mockResolvedValue({
      ...draftRecord,
      sourceLabel: "老公路项目尾款（修订）"
    });

    const page = mountSetup<{
      form: { sourceLabel: string; amountYuan: string };
      isEntityDraft: Ref<boolean>;
      formDraft: { enabled: Ref<boolean> };
      saveEntityDraft: () => Promise<void>;
    }>(CompanyPoolReceiptFormPage);
    await flushPromises();

    expect(page.isEntityDraft.value).toBe(true);
    expect(page.formDraft.enabled.value).toBe(false);
    expect(page.form.amountYuan).toBe("125000.00");

    page.form.sourceLabel = "老公路项目尾款（修订）";
    await page.saveEntityDraft();
    expect(runtime.updateCompanyPoolReceiptDraft).toHaveBeenCalledWith(
      "cpr-w3-1",
      expect.objectContaining({
        sourceLabel: "老公路项目尾款（修订）",
        amountYuan: "125000.00"
      })
    );
  });

  it("CompanyPoolReceiptsPanel includes draft filter, ApprovalWithdrawDialog, and draft actions", async () => {
    runtime.fetchCompanyPoolReceipts.mockResolvedValue({ items: [pendingRecord, draftRecord] });
    runtime.fetchCompanyPoolReceiptDetail.mockResolvedValue(pendingRecord);
    runtime.withdrawCompanyPoolReceipt.mockResolvedValue(draftRecord);

    const panel = mountSetup<{
      statusOptions: Array<{ label: string; value: string }>;
      openWithdrawDialog: (row: typeof pendingRecord) => void;
      submitWithdraw: (reason: string) => Promise<void>;
    }>(CompanyPoolReceiptsPanel, { accounts: [] });
    await flushPromises();

    expect(panel.statusOptions).toContainEqual({ label: "草稿", value: "draft" });
    panel.openWithdrawDialog(pendingRecord);
    await panel.submitWithdraw("重改");
    expect(runtime.withdrawCompanyPoolReceipt).toHaveBeenCalledWith("cpr-w3-1", {
      expectedRevision: 1,
      reason: "重改"
    });
    expect(runtime.broadcastWorkItemsMutated).toHaveBeenCalledWith(
      "u-staff",
      "/company-pool-receipts/cpr-w3-1/withdraw"
    );

    const panelSrc = readFileSync(new URL("./CompanyPoolReceiptsPanel.vue", import.meta.url), "utf8");
    expect(panelSrc).toContain("ApprovalWithdrawDialog");
    expect(panelSrc).toContain("编辑草稿");
    expect(panelSrc).toContain("重新提交");
  });
});
