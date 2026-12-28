import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseClaimLedgerPage, ExpenseClaimWorkbenchView } from "../../api/expense-claim.api";
import type { OfflineBackfillListItem } from "../../api/offline-paid-backfill.api";

const runtime = vi.hoisted(() => ({
  path: "/费用与报销工作台",
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  user: {
    id: "finance-1",
    name: "财务主管甲",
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

function makeOfflineItem(overrides: Partial<OfflineBackfillListItem>): OfflineBackfillListItem {
  return {
    id: "ob-default",
    code: "XXBL-001",
    businessType: "expense_reimbursement",
    businessTypeLabel: "费用报销",
    status: "confirmed",
    statusLabel: "已复核确认",
    projectId: "proj-1",
    projectName: "测试项目",
    scopeKey: "company:1",
    accountName: "建工主体",
    accountKind: "company",
    openingTreatment: "post_opening_deduct",
    payeeName: "张三",
    expenseCategory: "差旅费",
    paidAmountCents: "10000",
    paidAmountYuan: "100.00",
    loanOffsetStatus: null,
    loanOffsetAmountCents: "0",
    loanRepaidAmountCents: "0",
    remainingLoanAmountCents: "0",
    paidOn: "2026-12-10",
    reason: "线下补录测试",
    summary: "",
    offlineDocumentNo: null,
    createdByUserId: "user-1",
    createdByName: "财务甲",
    confirmedByName: "财务主管甲",
    confirmedAt: "2026-12-10T08:30:00.000Z",
    reversedAt: null,
    updatedAt: "2026-12-10T09:00:00.000Z",
    revision: 1,
    canConfirm: false,
    canReturn: false,
    canResubmit: false,
    canReverse: false,
    ...overrides
  };
}

function makeLedgerPage(overrides: Partial<ExpenseClaimLedgerPage> = {}): ExpenseClaimLedgerPage {
  return {
    rows: [],
    pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
    summary: {
      total: 4,
      drafts: 1,
      inProgress: 1,
      pendingFunds: 2,
      completed: 3,
      ended: 1,
      knownAmountRows: 0
    },
    filters: {},
    columns: [],
    ...overrides
  };
}

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimWorkbenchPage 6-tab split & offline backfill routing", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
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
    runtime.fetchLedger.mockResolvedValue(makeLedgerPage());
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: [
        makeOfflineItem({
          id: "ob-returned",
          code: "XXBL-RET",
          status: "returned",
          statusLabel: "已退回修改",
          createdByUserId: "finance-1",
          createdByName: "财务主管甲"
        }),
        makeOfflineItem({
          id: "ob-returned-other",
          code: "XXBL-RET-OTHER",
          status: "returned",
          statusLabel: "已退回修改",
          createdByUserId: "other-user-9",
          createdByName: "其他同事"
        }),
        makeOfflineItem({
          id: "ob-draft-other",
          code: "XXBL-DRAFT-OTHER",
          status: "draft",
          statusLabel: "草稿",
          createdByUserId: "other-user-9",
          createdByName: "其他同事"
        }),
        makeOfflineItem({
          id: "ob-review",
          code: "XXBL-REV",
          status: "pending_review",
          statusLabel: "待财务主管复核"
        }),
        makeOfflineItem({
          id: "ob-loan-pending",
          code: "XXBL-LOAN-OPEN",
          businessType: "employee_loan",
          businessTypeLabel: "员工暂支借款",
          status: "confirmed",
          statusLabel: "已复核确认",
          remainingLoanAmountCents: "5000"
        }),
        makeOfflineItem({
          id: "ob-loan-done",
          code: "XXBL-LOAN-DONE",
          businessType: "employee_loan",
          businessTypeLabel: "员工暂支借款",
          status: "confirmed",
          statusLabel: "已复核确认",
          remainingLoanAmountCents: "0"
        }),
        makeOfflineItem({
          id: "ob-reimb-done",
          code: "XXBL-REIMB-DONE",
          businessType: "expense_reimbursement",
          status: "confirmed",
          statusLabel: "已复核确认"
        }),
        makeOfflineItem({
          id: "ob-reversed",
          code: "XXBL-VOID",
          status: "reversed",
          statusLabel: "已作废冲红"
        })
      ]
    });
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
      view: Ref<ExpenseClaimWorkbenchView>;
      status: Ref<string>;
      viewOptions: ReadonlyArray<{ label: string; value: ExpenseClaimWorkbenchView }>;
      statusOptions: ReadonlyArray<{ label: string; value: string }>;
      filteredOfflineRows: Ref<Array<{ code: string; status: string; applicantName: string; handledByName: string; payeeName: string }>>;
      summaryItems: Ref<Array<{ label: string; value: string }>>;
      statusTone: (value: string, hasRejection?: boolean) => string;
      loadWorkbench: (page?: number) => Promise<void>;
    };
    return { scope, vm };
  }

  it("exposes 6 tabs, updated statusOptions, and success tone for paid", () => {
    const { scope, vm } = setupPage();
    expect(vm.viewOptions).toEqual([
      { label: "当前", value: "all" },
      { label: "我的草稿", value: "drafts" },
      { label: "审批中", value: "in_progress" },
      { label: "待付款 / 待冲销", value: "pending_funds" },
      { label: "已完成", value: "completed" },
      { label: "已放弃", value: "ended" }
    ]);
    expect(vm.statusOptions.map((item) => item.value)).toEqual(
      expect.arrayContaining(["公司补付完成", "审批通过，无需付款"])
    );
    expect(vm.statusTone("paid")).toBe("success");
    expect(vm.statusTone("offset_completed")).toBe("success");
    expect(vm.statusTone("disbursed")).toBe("success");
    scope.stop();
  });

  it("routes offline backfills across all 6 views and excludes completed/reversed items from 当前记录", async () => {
    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    // 当前 (all): only own returned + pending_review + open loan; others' returned/draft & completed & reversed must NOT leak in
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual([
      "XXBL-RET",
      "XXBL-REV",
      "XXBL-LOAN-OPEN"
    ]);
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).not.toContain("XXBL-RET-OTHER");
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).not.toContain("XXBL-DRAFT-OTHER");

    // Summary chips: online(4 active, 1 draft, 1 inProgress, 2 pendingFunds, 3 completed, 1 ended)
    // + offline(3 active [excluding other user's returned/draft], 1 own returned, 1 pending_review, 1 open loan, 2 completed, 1 reversed)
    expect(vm.summaryItems.value).toEqual([
      { label: "当前记录", value: "7 条" },
      { label: "草稿", value: "2 条" },
      { label: "审批中", value: "2 条" },
      { label: "待付款 / 待冲销", value: "3 条", tone: "primary" },
      { label: "已完成", value: "5 条" },
      { label: "已放弃", value: "2 条" }
    ]);

    vm.view.value = "drafts";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-RET"]);
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).not.toContain("XXBL-RET-OTHER");
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).not.toContain("XXBL-DRAFT-OTHER");

    vm.view.value = "in_progress";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REV"]);

    vm.view.value = "pending_funds";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-LOAN-OPEN"]);

    vm.view.value = "completed";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual([
      "XXBL-LOAN-DONE",
      "XXBL-REIMB-DONE"
    ]);
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "completed" })
    );

    vm.view.value = "ended";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-VOID"]);
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "ended" })
    );

    scope.stop();
  });

  it("maps offline reimbursement applicantName to payeeName and keeps createdByName as handledByName", async () => {
    runtime.fetchOfflineBackfills.mockResolvedValueOnce({
      canCreate: true,
      items: [
        makeOfflineItem({
          id: "ob-reimb-proxy",
          code: "XXBL-REIMB-PROXY",
          businessType: "expense_reimbursement",
          businessTypeLabel: "费用报销",
          status: "pending_review",
          statusLabel: "待财务主管复核",
          payeeName: "丁文锦",
          createdByName: "路雪娟"
        }),
        makeOfflineItem({
          id: "ob-loan-proxy",
          code: "XXBL-LOAN-PROXY",
          businessType: "employee_loan",
          businessTypeLabel: "员工暂支借款",
          status: "confirmed",
          statusLabel: "已复核确认",
          remainingLoanAmountCents: "3000",
          payeeName: "王五",
          createdByName: "路雪娟"
        }),
        makeOfflineItem({
          id: "ob-incidental",
          code: "XXBL-INC-1",
          businessType: "incidental_expense",
          businessTypeLabel: "零星费用",
          status: "pending_review",
          statusLabel: "待财务主管复核",
          payeeName: "外部劳务队",
          createdByName: "路雪娟"
        })
      ]
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    const byCode = new Map(vm.filteredOfflineRows.value.map((row) => [row.code, row]));
    expect(byCode.get("XXBL-REIMB-PROXY")).toMatchObject({
      applicantName: "丁文锦",
      handledByName: "路雪娟",
      payeeName: "丁文锦"
    });
    expect(byCode.get("XXBL-LOAN-PROXY")).toMatchObject({
      applicantName: "王五",
      handledByName: "路雪娟",
      payeeName: "王五"
    });
    expect(byCode.get("XXBL-INC-1")).toMatchObject({
      applicantName: "路雪娟",
      handledByName: "路雪娟",
      payeeName: "外部劳务队"
    });
    scope.stop();
  });

  it("shows cancelled offline backfills in 已放弃 tab and counts them in 已放弃 summary without leaking into other tabs", async () => {
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: [
        makeOfflineItem({
          id: "ob-cancelled",
          code: "XXBL-CANCELLED",
          status: "cancelled",
          statusLabel: "已放弃"
        }),
        makeOfflineItem({
          id: "ob-reversed-2",
          code: "XXBL-REV-2",
          status: "reversed",
          statusLabel: "已冲销作废"
        })
      ]
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    // Must not leak into 当前 / 草稿 / 审批中 / 待付款 / 已完成
    for (const nonEndedView of ["all", "drafts", "in_progress", "pending_funds", "completed"] as const) {
      vm.view.value = nonEndedView;
      await flushAll();
      expect(vm.filteredOfflineRows.value.map((row) => row.code)).not.toContain("XXBL-CANCELLED");
    }

    // Visible in 已放弃 tab alongside reversed
    vm.view.value = "ended";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual([
      "XXBL-CANCELLED",
      "XXBL-REV-2"
    ]);
    expect(vm.filteredOfflineRows.value[0]?.status).toBe("voided");

    // Summary chip 已放弃 includes online ended (1) + offline cancelled & reversed (2) = 3
    expect(vm.summaryItems.value.find((chip) => chip.label === "已放弃")).toEqual({
      label: "已放弃",
      value: "3 条"
    });
    scope.stop();
  });

  it("matches offline backfill records accurately when filtering by workbench statusOptions", async () => {
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: [
        makeOfflineItem({
          id: "ob-review-s",
          code: "XXBL-REV-S",
          status: "pending_review",
          statusLabel: "待财务主管复核"
        }),
        makeOfflineItem({
          id: "ob-returned-s",
          code: "XXBL-RET-S",
          status: "returned",
          statusLabel: "已退回待修改",
          createdByUserId: "finance-1"
        }),
        makeOfflineItem({
          id: "ob-reimb-ok",
          code: "XXBL-REIMB-OK",
          businessType: "expense_reimbursement",
          status: "confirmed",
          statusLabel: "已生效"
        }),
        makeOfflineItem({
          id: "ob-loan-open-s",
          code: "XXBL-LOAN-OPEN-S",
          businessType: "employee_loan",
          status: "confirmed",
          statusLabel: "已生效",
          remainingLoanAmountCents: "4000",
          loanOffsetStatus: "partial",
          loanOffsetAmountCents: "6000"
        }),
        makeOfflineItem({
          id: "ob-loan-offset-s",
          code: "XXBL-LOAN-OFFSET-S",
          businessType: "employee_loan",
          status: "confirmed",
          statusLabel: "已生效",
          remainingLoanAmountCents: "0",
          loanOffsetStatus: "full",
          loanOffsetAmountCents: "10000"
        }),
        makeOfflineItem({
          id: "ob-cancelled-s",
          code: "XXBL-CAN-S",
          status: "cancelled",
          statusLabel: "已放弃"
        }),
        makeOfflineItem({
          id: "ob-reversed-s",
          code: "XXBL-RVS-S",
          status: "reversed",
          statusLabel: "已冲销作废"
        })
      ]
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    // 审批中 -> matches pending_review ("待财务主管复核")
    vm.view.value = "in_progress";
    vm.status.value = "审批中";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REV-S"]);

    // 已驳回 -> matches returned ("已退回待修改")
    vm.view.value = "drafts";
    vm.status.value = "已驳回";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-RET-S"]);

    // 已放弃 -> matches both cancelled ("已放弃") and reversed ("已冲销作废")
    vm.view.value = "ended";
    vm.status.value = "已放弃";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual([
      "XXBL-CAN-S",
      "XXBL-RVS-S"
    ]);

    // 公司补付完成 -> matches confirmed non-loan reimbursements, excludes loans
    vm.view.value = "completed";
    vm.status.value = "公司补付完成";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REIMB-OK"]);

    // 已放款 -> matches confirmed employee loans (open in pending_funds, closed in completed)
    vm.view.value = "pending_funds";
    vm.status.value = "已放款";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-LOAN-OPEN-S"]);

    vm.view.value = "completed";
    vm.status.value = "已放款";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-LOAN-OFFSET-S"]);

    // 借款冲销完成 -> matches fully offset employee loan only
    vm.status.value = "借款冲销完成";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-LOAN-OFFSET-S"]);

    // 待公司付款 -> excludes offline backfills (already paid offline)
    vm.view.value = "all";
    vm.status.value = "待公司付款";
    await flushAll();
    expect(vm.filteredOfflineRows.value).toEqual([]);

    // Exact offline statusLabel still matches directly
    vm.view.value = "in_progress";
    vm.status.value = "待财务主管复核";
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REV-S"]);

    scope.stop();
  });
});
