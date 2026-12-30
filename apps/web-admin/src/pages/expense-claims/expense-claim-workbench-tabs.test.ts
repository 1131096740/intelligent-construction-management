import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExpenseClaimLedgerPage,
  ExpenseClaimLedgerRow,
  ExpenseClaimWorkbenchView
} from "../../api/expense-claim.api";
import type { OfflineBackfillListItem } from "../../api/offline-paid-backfill.api";

type ExpenseClaimWorkbenchTab = ExpenseClaimWorkbenchView | "offline_backfill";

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

function makeOnlineRow(index: number, overrides: Partial<ExpenseClaimLedgerRow> = {}): ExpenseClaimLedgerRow {
  return {
    id: `claim-${index}`,
    code: `BX-${String(index).padStart(3, "0")}`,
    claimType: "reimbursement",
    claimTypeLabel: "员工报销",
    categoryLabel: "差旅费",
    status: "approval_pending",
    statusLabel: "审批中",
    projectId: "proj-1",
    projectName: "测试项目",
    companyName: "建工主体",
    applicantName: "李四",
    handledByName: "李四",
    reason: `线上费用 #${index}`,
    payeeName: "李四",
    requestedAmountCents: "10000",
    requestedAmountYuan: "100.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "10000",
    fundedAmountCents: "0",
    createdAt: `2026-12-10T${String(index % 24).padStart(2, "0")}:00:00.000Z`,
    updatedAt: `2026-12-10T${String(index % 24).padStart(2, "0")}:00:00.000Z`,
    ...overrides
  };
}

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

describe("ExpenseClaimWorkbenchPage dedicated offline_backfill tab & server pagination isolation", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    reactiveRoute.query = {};
    runtime.user = {
      id: "finance-1",
      name: "财务主管甲",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    };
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
      view: Ref<ExpenseClaimWorkbenchTab>;
      projectId: Ref<string>;
      keyword: Ref<string>;
      dateFrom: Ref<string>;
      dateTo: Ref<string>;
      status: Ref<string>;
      currentPage: Ref<number>;
      displayTotal: Ref<number>;
      totalPages: Ref<number>;
      loadError: Ref<string>;
      offlineLoadError: Ref<string>;
      activeLoadError: Ref<string>;
      canViewOfflineBackfills: Ref<boolean>;
      canCreateOfflineBackfill: Ref<boolean>;
      displayRows: Ref<Array<{ code: string; status: string; isOfflineBackfill?: boolean; applicantName: string; handledByName: string; payeeName: string }>>;
      viewOptions: Ref<ReadonlyArray<{ label: string; value: ExpenseClaimWorkbenchTab }>>;
      statusOptions: ReadonlyArray<{ label: string; value: string }>;
      filteredOfflineRows: Ref<Array<{ code: string; status: string; applicantName: string; handledByName: string; payeeName: string }>>;
      viewCountByKey: Ref<Record<ExpenseClaimWorkbenchTab, number>>;
      statusTone: (value: string, hasRejection?: boolean) => string;
      handlePageChange: (page: number) => void;
      loadWorkbench: (page?: number) => Promise<void>;
    };
    return { scope, vm };
  }

  it("exposes 6 server tabs plus dedicated 线下已付补录 tab for offline-readable roles, and hides it for regular employees", () => {
    const { scope, vm } = setupPage();
    expect(vm.viewOptions.value).toEqual([
      { label: "当前", value: "all" },
      { label: "我的草稿", value: "drafts" },
      { label: "审批中", value: "in_progress" },
      { label: "待付款 / 待冲销", value: "pending_funds" },
      { label: "已完成", value: "completed" },
      { label: "已放弃", value: "ended" },
      { label: "线下已付补录", value: "offline_backfill" }
    ]);
    expect(vm.statusOptions.map((item) => item.value)).toEqual(
      expect.arrayContaining(["草稿", "已生效", "公司补付完成", "审批通过，无需付款"])
    );
    expect(vm.statusTone("paid")).toBe("success");
    expect(vm.statusTone("offset_completed")).toBe("success");
    expect(vm.statusTone("disbursed")).toBe("success");
    scope.stop();

    runtime.user = {
      id: "emp-1",
      name: "普通员工",
      globalRoleKeys: [],
      roleKeys: ["employee"]
    };
    const empSetup = setupPage();
    expect(empSetup.vm.viewOptions.value.map((opt) => opt.value)).toEqual([
      "all",
      "drafts",
      "in_progress",
      "pending_funds",
      "completed",
      "ended"
    ]);
    empSetup.scope.stop();
  });

  it("keeps server views strictly server-paginated (never splicing offline rows into page 1) and isolates offline records into 线下已付补录 with client pagination", async () => {
    const page1OnlineRows = Array.from({ length: 20 }, (_, i) => makeOnlineRow(i + 1));
    const page2OnlineRows = Array.from({ length: 5 }, (_, i) => makeOnlineRow(i + 21));
    runtime.fetchLedger.mockImplementation(async (q: { page?: number }) => {
      const page = q.page ?? 1;
      return makeLedgerPage({
        rows: page === 2 ? page2OnlineRows : page1OnlineRows,
        pagination: { page, pageSize: 20, total: 25, totalPages: 2 },
        summary: {
          total: 25,
          drafts: 1,
          inProgress: 1,
          pendingFunds: 2,
          completed: 3,
          ended: 1,
          knownAmountRows: 25
        }
      });
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    // Server tab "all": exact 20 rows on page 1, exact server total=25, zero offline rows spliced in!
    expect(vm.displayRows.value).toHaveLength(20);
    expect(vm.displayRows.value.every((row) => !row.isOfflineBackfill)).toBe(true);
    expect(vm.displayTotal.value).toBe(25);
    expect(vm.totalPages.value).toBe(2);

    // Server tab counts strictly equal server summary; offline_backfill count equals visible offline rows (6, excluding other user's draft/returned)
    expect(vm.viewCountByKey.value).toEqual({
      all: 25,
      drafts: 1,
      in_progress: 1,
      pending_funds: 2,
      completed: 3,
      ended: 1,
      offline_backfill: 6
    });

    // Server page 2 shows remaining 5 online rows cleanly
    vm.handlePageChange(2);
    await flushAll();
    expect(vm.currentPage.value).toBe(2);
    expect(vm.displayRows.value).toHaveLength(5);
    expect(vm.displayTotal.value).toBe(25);

    // Switching to offline_backfill tab shows visible offline items only, excluding other users' private drafts/returned
    vm.view.value = "offline_backfill";
    await flushAll();
    expect(vm.currentPage.value).toBe(1);
    expect(vm.displayTotal.value).toBe(6);
    expect(vm.totalPages.value).toBe(1);
    const offlineCodes = vm.displayRows.value.map((row) => row.code);
    expect(offlineCodes).toEqual(
      expect.arrayContaining([
        "XXBL-RET",
        "XXBL-REV",
        "XXBL-LOAN-OPEN",
        "XXBL-LOAN-DONE",
        "XXBL-REIMB-DONE",
        "XXBL-VOID"
      ])
    );
    expect(offlineCodes).not.toContain("XXBL-RET-OTHER");
    expect(offlineCodes).not.toContain("XXBL-DRAFT-OTHER");

    scope.stop();
  });

  it("paginates 25 offline backfill items cleanly at 20 per page inside 线下已付补录 without calling server for page 2", async () => {
    const twentyFiveOffline = Array.from({ length: 25 }, (_, i) =>
      makeOfflineItem({
        id: `ob-p-${i + 1}`,
        code: `XXBL-${String(i + 1).padStart(3, "0")}`,
        updatedAt: `2026-12-${String(Math.floor(i / 2) + 1).padStart(2, "0")}T${String((i % 2) * 10 + 1).padStart(2, "0")}:00:00.000Z`
      })
    );
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: twentyFiveOffline
    });

    const { scope, vm } = setupPage();
    await vm.loadWorkbench(1);
    await flushAll();

    vm.view.value = "offline_backfill";
    await flushAll();
    const fetchCallsBeforePaginate = runtime.fetchLedger.mock.calls.length;

    expect(vm.displayTotal.value).toBe(25);
    expect(vm.totalPages.value).toBe(2);
    expect(vm.currentPage.value).toBe(1);
    expect(vm.displayRows.value).toHaveLength(20);

    vm.handlePageChange(2);
    await flushAll();
    expect(vm.currentPage.value).toBe(2);
    expect(vm.displayRows.value).toHaveLength(5);
    expect(runtime.fetchLedger.mock.calls.length).toBe(fetchCallsBeforePaginate);

    // Zero overlap and zero missing items across pages 1 + 2
    const page2Codes = vm.displayRows.value.map((r) => r.code);
    vm.handlePageChange(1);
    await flushAll();
    const page1Codes = vm.displayRows.value.map((r) => r.code);
    expect(new Set([...page1Codes, ...page2Codes]).size).toBe(25);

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

  it("matches offline backfill records accurately when filtering by workbench statusOptions inside 线下已付补录 tab", async () => {
    runtime.fetchOfflineBackfills.mockResolvedValue({
      canCreate: true,
      items: [
        makeOfflineItem({
          id: "ob-draft-own",
          code: "XXBL-DRAFT-OWN",
          status: "draft",
          statusLabel: "草稿",
          createdByUserId: "finance-1"
        }),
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
    vm.view.value = "offline_backfill";
    await flushAll();
    expect(vm.filteredOfflineRows.value).toHaveLength(8);

    // Unsubmitted status change must NOT prematurely mutate filteredOfflineRows or badge before clicking 查询 (loadWorkbench(1))
    vm.status.value = "草稿";
    await flushAll();
    expect(vm.filteredOfflineRows.value).toHaveLength(8);
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-DRAFT-OWN"]);

    vm.status.value = "已生效";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(
      expect.arrayContaining(["XXBL-REIMB-OK", "XXBL-LOAN-OPEN-S", "XXBL-LOAN-OFFSET-S"])
    );
    expect(vm.filteredOfflineRows.value).toHaveLength(3);

    vm.status.value = "审批中";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REV-S"]);

    vm.status.value = "已驳回";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-RET-S"]);

    vm.status.value = "已放弃";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(
      expect.arrayContaining(["XXBL-CAN-S", "XXBL-RVS-S"])
    );
    expect(vm.filteredOfflineRows.value).toHaveLength(2);

    vm.status.value = "公司补付完成";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REIMB-OK"]);

    vm.status.value = "已放款";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(
      expect.arrayContaining(["XXBL-LOAN-OPEN-S", "XXBL-LOAN-OFFSET-S"])
    );
    expect(vm.filteredOfflineRows.value).toHaveLength(2);

    vm.status.value = "借款冲销完成";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-LOAN-OFFSET-S"]);

    vm.status.value = "待公司付款";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value).toEqual([]);

    vm.status.value = "待财务主管复核";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.filteredOfflineRows.value.map((row) => row.code)).toEqual(["XXBL-REV-S"]);

    scope.stop();
  });

  it("enforces global-only roles for offline backfill, reloads fresh project/keyword data on tab switch, surfaces errors instead of fake empty state, and resets page on filter apply", async () => {
    // (2a) Project-scoped finance_staff / finance_accountant without globalRoleKeys must NOT see offline_backfill tab or create button
    runtime.user = {
      id: "proj-finance-1",
      name: "项目级出纳",
      globalRoleKeys: [],
      roleKeys: ["finance_staff", "finance_accountant"]
    };
    const projOnly = setupPage();
    expect(projOnly.vm.canViewOfflineBackfills.value).toBe(false);
    expect(projOnly.vm.canCreateOfflineBackfill.value).toBe(false);
    expect(projOnly.vm.viewOptions.value.map((o) => o.value)).not.toContain("offline_backfill");
    await projOnly.vm.loadWorkbench(1);
    expect(runtime.fetchOfflineBackfills).not.toHaveBeenCalled();
    projOnly.scope.stop();

    // (2b) Switching away, changing projectId/keyword, and switching back to offline_backfill always reloads fresh server data
    runtime.user = {
      id: "finance-1",
      name: "财务主管甲",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    };
    runtime.fetchOfflineBackfills.mockImplementation(async (params: { projectId?: string; keyword?: string }) => ({
      canCreate: true,
      items:
        params?.projectId === "proj-B"
          ? [makeOfflineItem({ id: "ob-b", code: "XXBL-PROJ-B", projectId: "proj-B", projectName: "项目B" })]
          : [makeOfflineItem({ id: "ob-a", code: "XXBL-PROJ-A", projectId: "proj-A", projectName: "项目A" })]
    }));

    const { scope, vm } = setupPage();
    vm.projectId.value = "proj-A";
    await vm.loadWorkbench(1);
    vm.view.value = "offline_backfill";
    await flushAll();
    expect(vm.displayRows.value.map((r) => r.code)).toEqual(["XXBL-PROJ-A"]);

    vm.view.value = "in_progress";
    await flushAll();
    vm.projectId.value = "proj-B";
    vm.keyword.value = "关键词B";
    vm.view.value = "offline_backfill";
    await flushAll();
    expect(runtime.fetchOfflineBackfills).toHaveBeenLastCalledWith({
      projectId: "proj-B",
      keyword: "关键词B"
    });
    expect(vm.displayRows.value.map((r) => r.code)).toEqual(["XXBL-PROJ-B"]);

    // (2c) Offline API error must surface explicit error state rather than swallowing into fake empty state
    runtime.fetchOfflineBackfills.mockRejectedValueOnce(new Error("线下补录服务暂时不可用"));
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.offlineLoadError.value).toContain("线下补录服务暂时不可用");
    expect(vm.activeLoadError.value).toContain("线下补录服务暂时不可用");
    // Online tabs stay clean when only offline fetch failed
    vm.view.value = "all";
    await flushAll();
    expect(vm.loadError.value).toBe("");

    // (2d) Page resets to 1 when applying filters from page 2 on offline_backfill tab
    const twentyFive = Array.from({ length: 25 }, (_, i) =>
      makeOfflineItem({
        id: `ob-pg-${i + 1}`,
        code: `XXBL-PG-${i + 1}`,
        projectId: "proj-B",
        paidOn: i < 3 ? "2026-12-20" : "2026-12-01"
      })
    );
    runtime.fetchOfflineBackfills.mockResolvedValue({ canCreate: true, items: twentyFive });
    vm.view.value = "offline_backfill";
    await flushAll();
    vm.handlePageChange(2);
    expect(vm.currentPage.value).toBe(2);
    vm.dateFrom.value = "2026-12-15";
    await vm.loadWorkbench(1);
    await flushAll();
    expect(vm.currentPage.value).toBe(1);
    expect(vm.displayTotal.value).toBe(3);

    scope.stop();
  });
});
