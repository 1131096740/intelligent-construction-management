import { createPinia, setActivePinia } from "pinia";
import { effectScope, nextTick, reactive, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExpenseClaimLedgerPage,
  ExpenseClaimLedgerRow
} from "../../api/expense-claim.api";
import type { OfflineBackfillListItem } from "../../api/offline-paid-backfill.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";

const runtime = vi.hoisted(() => ({
  path: "/费用与报销工作台",
  push: vi.fn(),
  replace: vi.fn(),
  user: {
    id: "finance-sort-1",
    name: "财务主管",
    globalRoleKeys: ["finance_director"],
    roleKeys: ["finance_director"]
  },
  fetchLedger: vi.fn(),
  fetchOfflineBackfills: vi.fn(),
  fetchProjects: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: runtime.path,
  query: {},
  params: {}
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
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      back: vi.fn(),
      options: { history: { state: {} } }
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user
  })
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    fetchExpenseClaimLedger: (...args: unknown[]) => runtime.fetchLedger(...args)
  };
});

vi.mock("../../api/offline-paid-backfill.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/offline-paid-backfill.api")>();
  return {
    ...original,
    fetchOfflinePaidBackfills: (...args: unknown[]) => runtime.fetchOfflineBackfills(...args)
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: (...args: unknown[]) => runtime.fetchProjects(...args)
  };
});

import ExpenseClaimWorkbenchPage from "./ExpenseClaimWorkbenchPage.vue";

function makeOnlineRow(overrides: Partial<ExpenseClaimLedgerRow>): ExpenseClaimLedgerRow {
  return {
    id: "claim-1",
    code: "BX-001",
    claimType: "reimbursement",
    claimTypeLabel: "员工报销",
    categoryLabel: "差旅费",
    status: "approval_pending",
    statusLabel: "审批中",
    projectId: "proj-1",
    projectName: "测试项目",
    companyName: "宏盛建设",
    applicantName: "李四",
    handledByName: "李四",
    reason: "线上费用",
    payeeName: "李四",
    requestedAmountCents: "20000",
    requestedAmountYuan: "200.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "20000",
    fundedAmountCents: "0",
    updatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides
  };
}

function makeOfflineItem(overrides: Partial<OfflineBackfillListItem>): OfflineBackfillListItem {
  return {
    id: "ob-1",
    code: "XXBL-001",
    businessType: "expense_reimbursement",
    businessTypeLabel: "费用报销",
    status: "pending_review",
    statusLabel: "待财务主管复核",
    projectId: "proj-1",
    projectName: "测试项目",
    scopeKey: "company:1",
    accountName: "宏盛建设",
    accountKind: "company",
    openingTreatment: "post_opening_deduct",
    payeeName: "张三",
    expenseCategory: "办公费",
    paidAmountCents: "5000",
    paidAmountYuan: "50.00",
    loanOffsetStatus: null,
    loanOffsetAmountCents: "0",
    loanRepaidAmountCents: "0",
    remainingLoanAmountCents: "0",
    paidOn: "2026-12-11",
    reason: "线下补录",
    summary: "",
    offlineDocumentNo: null,
    createdByUserId: "user-1",
    createdByName: "财务甲",
    confirmedByName: null,
    confirmedAt: null,
    reversedAt: null,
    updatedAt: "2026-12-12T10:00:00.000Z",
    revision: 1,
    canConfirm: false,
    canReturn: false,
    canResubmit: false,
    canReverse: false,
    ...overrides
  };
}

function makeLedgerPage(rows: ExpenseClaimLedgerRow[], page = 1): ExpenseClaimLedgerPage {
  return {
    rows,
    pagination: { page, pageSize: 20, total: rows.length, totalPages: Math.max(1, page) },
    summary: {
      total: rows.length,
      drafts: 0,
      inProgress: rows.length,
      pendingFunds: 0,
      completed: 0,
      ended: 0,
      knownAmountRows: rows.length
    },
    filters: {},
    columns: []
  };
}

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimWorkbenchPage merged offline backfill sorting", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    reactiveRoute.query = {};
    Object.defineProperty(globalThis, "window", {
      value: {
        history: { state: {} },
        matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        setTimeout: globalThis.setTimeout
      },
      configurable: true,
      writable: true
    });
    runtime.fetchProjects.mockResolvedValue([]);
  });

  function setupPage() {
    const pageComponent = ExpenseClaimWorkbenchPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      displayRows: Ref<Array<{ code: string; requestedAmountCents: string; updatedAt: string }>>;
      tableSort: Ref<PersonalTableSort | null>;
      onSortChange: (context: { sortBy?: string; descending?: boolean }) => void;
      loadWorkbench: (page?: number) => Promise<void>;
    };
    return { scope, vm };
  }

  it("preserves user tableSort (requestedAmount asc/desc & updatedAt asc) when merging offline backfills on page 1", async () => {
    const onlineLow = makeOnlineRow({
      id: "claim-low",
      code: "BX-LOW",
      requestedAmountCents: "10000", // 100.00
      updatedAt: "2026-12-09T08:00:00.000Z"
    });
    const onlineHigh = makeOnlineRow({
      id: "claim-high",
      code: "BX-HIGH",
      requestedAmountCents: "120000", // 1200.00
      updatedAt: "2026-12-11T08:00:00.000Z"
    });
    const offlineMid = makeOfflineItem({
      id: "ob-mid",
      code: "XXBL-MID",
      paidAmountCents: "50000", // 500.00
      paidAmountYuan: "500.00",
      updatedAt: "2026-12-12T08:00:00.000Z"
    });
    const offlineTiny = makeOfflineItem({
      id: "ob-tiny",
      code: "XXBL-TINY",
      paidAmountCents: "5000", // 50.00
      paidAmountYuan: "50.00",
      updatedAt: "2026-12-10T08:00:00.000Z"
    });

    runtime.fetchLedger.mockResolvedValue(makeLedgerPage([onlineHigh, onlineLow], 1));
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: [offlineMid, offlineTiny]
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    // Default (tableSort = null): updatedAt DESC
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "XXBL-MID",
      "BX-HIGH",
      "XXBL-TINY",
      "BX-LOW"
    ]);

    // Sort by updatedAt ASC: offline rows must not override ascending order
    vm.onSortChange({ sortBy: "updatedAt", descending: false });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:asc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "BX-LOW",
      "XXBL-TINY",
      "BX-HIGH",
      "XXBL-MID"
    ]);

    // Sort by requestedAmount ASC: numeric BigInt order (5000 < 10000 < 50000 < 120000)
    vm.onSortChange({ sortBy: "requestedAmount", descending: false });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "requestedAmountCents:asc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "XXBL-TINY",
      "BX-LOW",
      "XXBL-MID",
      "BX-HIGH"
    ]);

    // Sort by requestedAmount DESC
    vm.onSortChange({ sortBy: "requestedAmount", descending: true });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "requestedAmountCents:desc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "BX-HIGH",
      "XXBL-MID",
      "BX-LOW",
      "XXBL-TINY"
    ]);

    scope.stop();
  });
});
