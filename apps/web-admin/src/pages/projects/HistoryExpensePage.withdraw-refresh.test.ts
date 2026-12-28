import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { useAuthStore } from "../../auth/auth.store";

const mocks = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchCompanyEntityManagement: vi.fn(),
  fetchHistoryExpenseCapability: vi.fn(),
  fetchHistoryExpenseBatches: vi.fn(),
  fetchCompanyHistoryExpenseLedger: vi.fn(),
  fetchHistoryExpenseBatch: vi.fn(),
  confirmHistoryExpenseBatch: vi.fn(),
  activateHistoryExpenseBatch: vi.fn(),
  withdrawHistoryExpenseBatch: vi.fn(),
  updateHistoryExpenseDraftRow: vi.fn(),
  resubmitHistoryExpenseBatch: vi.fn(),
  abandonHistoryExpenseBatch: vi.fn(),
  routerReplace: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
    handledAsStolen: false,
    errorMessage: "操作失败"
  })
}));

const route = reactive<{ path: string; fullPath: string; query: Record<string, string>; hash: string }>({
  path: "/公司历史费用",
  fullPath: "/公司历史费用",
  query: {},
  hash: ""
});

vi.mock("vue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ replace: mocks.routerReplace, push: vi.fn() }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: (...args: unknown[]) => mocks.fetchProjects(...args)
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchCompanyEntityManagement: (...args: unknown[]) =>
    mocks.fetchCompanyEntityManagement(...args)
}));

vi.mock("../../api/history-expense.api", () => ({
  abandonHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.abandonHistoryExpenseBatch(...args),
  activateHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.activateHistoryExpenseBatch(...args),
  confirmHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.confirmHistoryExpenseBatch(...args),
  correctHistoryExpenseRow: vi.fn(),
  createHistoryExpenseBatch: vi.fn(),
  downloadHistoryExpenseTemplate: vi.fn(),
  fetchCompanyHistoryExpenseLedger: (...args: unknown[]) =>
    mocks.fetchCompanyHistoryExpenseLedger(...args),
  fetchHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.fetchHistoryExpenseBatch(...args),
  fetchHistoryExpenseBatches: (...args: unknown[]) =>
    mocks.fetchHistoryExpenseBatches(...args),
  fetchHistoryExpenseCapability: (...args: unknown[]) =>
    mocks.fetchHistoryExpenseCapability(...args),
  parseHistoryExpenseExcel: vi.fn(),
  precheckHistoryExpenseRows: vi.fn(),
  resubmitHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.resubmitHistoryExpenseBatch(...args),
  updateHistoryExpenseDraftRow: (...args: unknown[]) =>
    mocks.updateHistoryExpenseDraftRow(...args),
  verifyHistoryExpenseBatch: vi.fn(),
  withdrawHistoryExpenseBatch: (...args: unknown[]) =>
    mocks.withdrawHistoryExpenseBatch(...args)
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: mocks.notifyActionCompleted,
    handleActionErrorAndCheckStolen: mocks.handleActionErrorAndCheckStolen
  })
}));

import HistoryExpensePage from "./HistoryExpensePage.vue";

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("HistoryExpensePage safe refresh after withdraw/resubmit/abandon (Wave 4B Item 8c)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const auth = useAuthStore();
    auth.user = {
      id: "u-fin",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    } as never;

    mocks.fetchHistoryExpenseCapability.mockResolvedValue({
      actions: { manage: true, confirm: true }
    });
    mocks.fetchHistoryExpenseBatches.mockResolvedValue([]);
    mocks.fetchCompanyHistoryExpenseLedger.mockResolvedValue({
      summary: { totalCents: "0", paidCents: "0", unpaidCents: "0" },
      rows: []
    });
  });

  it("keeps detail open without blank screen after withdraw and resubmit, and safely returns to batches after abandon", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      (HistoryExpensePage as unknown as {
        setup: (p: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup({}, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
    ) as unknown as {
      scopeKind: Ref<"project" | "company">;
      selectedCompanyId: Ref<string>;
      historyTab: Ref<"batches" | "import" | "detail">;
      detail: Ref<Record<string, unknown> | null>;
      submitWithdraw: (reason: string) => Promise<void>;
      submitResubmit: () => Promise<void>;
      submitAbandon: () => Promise<void>;
    };

    vm.scopeKind.value = "company";
    vm.selectedCompanyId.value = "co-1";

    const initialBatch = {
      id: "batch-1",
      batchNo: "GSFY-2026-001",
      status: "pending_confirm",
      revision: 1,
      totalRows: 1,
      canWithdraw: true,
      canEditDraft: false,
      canResubmit: false,
      canAbandon: false,
      rows: []
    };
    const withdrawnBatch = {
      ...initialBatch,
      status: "draft",
      revision: 2,
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canAbandon: true
    };
    const resubmittedBatch = {
      ...withdrawnBatch,
      status: "pending_confirm",
      revision: 3,
      canWithdraw: true,
      canEditDraft: false,
      canResubmit: false,
      canAbandon: false
    };
    const abandonedBatch = {
      ...withdrawnBatch,
      status: "abandoned",
      revision: 3,
      canWithdraw: false,
      canEditDraft: false,
      canResubmit: false,
      canAbandon: false
    };

    vm.detail.value = initialBatch;
    vm.historyTab.value = "detail";

    // 1) Withdraw -> refreshes list AND reopens updated draft detail (never historyTab === 'detail' && detail === null)
    mocks.fetchHistoryExpenseBatch
      .mockResolvedValueOnce(initialBatch) // capability preflight
      .mockResolvedValueOnce(withdrawnBatch); // openBatch reload
    mocks.withdrawHistoryExpenseBatch.mockResolvedValue(withdrawnBatch);

    await vm.submitWithdraw("金额录入有误");
    await flush();
    expect(vm.historyTab.value).toBe("detail");
    expect(vm.detail.value).toMatchObject({ id: "batch-1", status: "draft", revision: 2 });

    // 2) Resubmit -> refreshes list AND keeps detail non-null
    mocks.fetchHistoryExpenseBatch
      .mockResolvedValueOnce(withdrawnBatch)
      .mockResolvedValueOnce(resubmittedBatch);
    mocks.resubmitHistoryExpenseBatch.mockResolvedValue(resubmittedBatch);

    await vm.submitResubmit();
    await flush();
    expect(vm.historyTab.value).toBe("detail");
    expect(vm.detail.value).toMatchObject({ id: "batch-1", status: "pending_confirm", revision: 3 });

    // 3) Abandon -> refreshes list and cleanly returns to 'batches' tab (never blank screen)
    vm.detail.value = withdrawnBatch;
    mocks.fetchHistoryExpenseBatch.mockResolvedValueOnce(withdrawnBatch);
    mocks.abandonHistoryExpenseBatch.mockResolvedValue(abandonedBatch);

    await vm.submitAbandon();
    await flush();
    expect(vm.historyTab.value).toBe("batches");
    expect(vm.detail.value).toBeNull();
    scope.stop();
  });

  it("reports scope-matched businessType (operating_takeover_batch for project vs company_history_expense_batch for company) on confirm/activate completion and stolen checks", async () => {
    const auth = useAuthStore();
    auth.verifyUnlockPassword = vi.fn().mockResolvedValue(undefined) as never;

    const scope = effectScope();
    const vm = scope.run(() =>
      (HistoryExpensePage as unknown as {
        setup: (p: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup({}, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
    ) as unknown as {
      scopeKind: Ref<"project" | "company">;
      selectedProjectId: Ref<string>;
      selectedCompanyId: Ref<string>;
      capability: Ref<{ actions: { confirm?: boolean; activate?: boolean } } | null>;
      detail: Ref<Record<string, unknown> | null>;
      submitConfirm: (values: { reason: string }) => Promise<void>;
      submitActivate: (values: { password: string }) => Promise<void>;
    };

    const batch = {
      id: "batch-proj-1",
      batchNo: "XMFY-2026-001",
      status: "pending_confirm",
      revision: 1,
      rows: []
    };
    vm.capability.value = { actions: { confirm: true, activate: true } };
    vm.detail.value = batch;

    // 1) Project scope -> operating_takeover_batch (confirm + activate success)
    vm.scopeKind.value = "project";
    vm.selectedProjectId.value = "proj-1";
    mocks.confirmHistoryExpenseBatch.mockResolvedValueOnce(batch);
    mocks.fetchHistoryExpenseBatch.mockResolvedValueOnce(batch);
    await vm.submitConfirm({ reason: "核对无误" });
    expect(mocks.notifyActionCompleted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "confirm",
        businessType: "operating_takeover_batch",
        businessId: "batch-proj-1"
      }),
      expect.any(Object)
    );

    mocks.activateHistoryExpenseBatch.mockResolvedValueOnce({ ...batch, status: "activated" });
    await vm.submitActivate({ password: "secret" });
    expect(mocks.notifyActionCompleted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "activate",
        businessType: "operating_takeover_batch",
        businessId: "batch-proj-1"
      }),
      expect.any(Object)
    );

    // 2) Project scope error -> handleActionErrorAndCheckStolen also uses operating_takeover_batch
    mocks.confirmHistoryExpenseBatch.mockRejectedValueOnce(new Error("409 conflict"));
    await vm.submitConfirm({ reason: "核对无误" });
    expect(mocks.handleActionErrorAndCheckStolen).toHaveBeenLastCalledWith(
      expect.any(Error),
      expect.objectContaining({
        action: "confirm",
        businessType: "operating_takeover_batch",
        businessId: "batch-proj-1"
      })
    );

    mocks.activateHistoryExpenseBatch.mockRejectedValueOnce(new Error("409 conflict"));
    await vm.submitActivate({ password: "secret" });
    expect(mocks.handleActionErrorAndCheckStolen).toHaveBeenLastCalledWith(
      expect.any(Error),
      expect.objectContaining({
        action: "activate",
        businessType: "operating_takeover_batch",
        businessId: "batch-proj-1"
      })
    );

    // 3) Company scope -> company_history_expense_batch
    vm.scopeKind.value = "company";
    vm.selectedCompanyId.value = "co-1";
    vm.detail.value = { ...batch, id: "batch-co-1" };
    mocks.confirmHistoryExpenseBatch.mockResolvedValueOnce({ ...batch, id: "batch-co-1" });
    mocks.fetchHistoryExpenseBatch.mockResolvedValueOnce({ ...batch, id: "batch-co-1" });
    await vm.submitConfirm({ reason: "公司费用复核" });
    expect(mocks.notifyActionCompleted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "confirm",
        businessType: "company_history_expense_batch",
        businessId: "batch-co-1"
      }),
      expect.any(Object)
    );

    scope.stop();
  });
});
