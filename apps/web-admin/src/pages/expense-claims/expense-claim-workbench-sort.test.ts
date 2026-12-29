import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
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

describe("ExpenseClaimWorkbenchPage online server sorting & dedicated offline backfill sorting", () => {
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
      view: Ref<string>;
      displayRows: Ref<Array<{ code: string; requestedAmountCents: string; updatedAt: string; createdAt?: string }>>;
      tableSort: Ref<PersonalTableSort | null>;
      visibleTableColumns: Ref<Array<{ colKey?: string; title?: string; ellipsis?: unknown; sorter?: unknown }>>;
      tablePrefs: {
        columnSettingsOptions: Ref<Array<{ key: string; label: string }>>;
        visibleColumnKeys: Ref<string[]>;
        setVisibleColumnKeys: (keys: string[]) => void;
      };
      onSortChange: (context: { sortBy?: string; descending?: boolean }) => void;
      loadWorkbench: (page?: number) => Promise<void>;
    };
    return { scope, vm };
  }

  it("preserves user tableSort (requestedAmount asc/desc & updatedAt asc) cleanly in server tabs and dedicated offline_backfill tab", async () => {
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

    // Server tab shows strictly online rows returned by server without offline splice
    expect(vm.displayRows.value.map((row) => row.code)).toEqual(["BX-HIGH", "BX-LOW"]);

    // Switch to dedicated offline_backfill tab to verify client sort order on offline rows
    vm.view.value = "offline_backfill";
    await flushAll();
    expect(vm.displayRows.value.map((row) => row.code)).toEqual(["XXBL-MID", "XXBL-TINY"]);

    // Sort by updatedAt ASC
    vm.onSortChange({ sortBy: "updatedAt", descending: false });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:asc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual(["XXBL-TINY", "XXBL-MID"]);

    // Sort by requestedAmount ASC: numeric BigInt order (5000 < 50000)
    vm.onSortChange({ sortBy: "requestedAmount", descending: false });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "requestedAmountCents:asc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual(["XXBL-TINY", "XXBL-MID"]);

    // Sort by requestedAmount DESC
    vm.onSortChange({ sortBy: "requestedAmount", descending: true });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "requestedAmountCents:desc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual(["XXBL-MID", "XXBL-TINY"]);

    scope.stop();
  });

  it("uses JgLedgerTable with createdAt DESC default sort, trimmed default columns, zero ellipsis, and supports createdAt sorting", async () => {
    const source = readFileSync(new URL("./ExpenseClaimWorkbenchPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "expense-claim-ledger"');
    expect(source).toContain("schemaVersion: 2");
    expect(source).not.toContain("<LedgerColumnSettings");
    expect(source).not.toContain("ellipsis: true");

    const { scope, vm } = setupPage();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });

    const defaultColKeys = vm.visibleTableColumns.value.map((col) => col.colKey);
    expect(defaultColKeys).toEqual([
      "code",
      "statusLabel",
      "pendingApproverNames",
      "claimTypeLabel",
      "reason",
      "projectName",
      "payeeName",
      "handledByName",
      "requestedAmount",
      "createdAt",
      "operation"
    ]);
    for (const col of vm.visibleTableColumns.value) {
      expect(col.ellipsis).toBe(false);
    }
    expect(vm.visibleTableColumns.value.find((col) => col.colKey === "createdAt")?.sorter).toBe(true);
    expect(vm.visibleTableColumns.value.find((col) => col.colKey === "requestedAmount")?.sorter).toBe(true);
    expect(vm.tablePrefs.columnSettingsOptions.value.map((opt) => opt.key)).toEqual(
      expect.arrayContaining(["companyName", "applicantName", "settledAmount", "outstandingAmount", "returnReason", "updatedAt"])
    );

    const onlineEarlierCreated = makeOnlineRow({
      id: "claim-early",
      code: "BX-EARLY",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-15T08:00:00.000Z"
    });
    const onlineLaterCreated = makeOnlineRow({
      id: "claim-late",
      code: "BX-LATE",
      createdAt: "2026-12-14T08:00:00.000Z",
      updatedAt: "2026-12-14T09:00:00.000Z"
    });
    const offlineMidCreated = makeOfflineItem({
      id: "ob-mid-c",
      code: "XXBL-MID-C",
      updatedAt: "2026-12-10T08:00:00.000Z"
    });

    runtime.fetchLedger.mockResolvedValue(makeLedgerPage([onlineLaterCreated, onlineEarlierCreated], 1));
    runtime.fetchOfflineBackfills.mockResolvedValue({ canCreate: true, items: [offlineMidCreated] });

    await vm.loadWorkbench(1);
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "BX-LATE",
      "BX-EARLY"
    ]);

    vm.onSortChange({ sortBy: "createdAt", descending: false });
    await flushAll();
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );
    expect(vm.displayRows.value.map((row) => row.code)).toEqual([
      "BX-LATE",
      "BX-EARLY"
    ]);

    // Simulate JgLedgerTable default-desc click cycle:
    // createdAt:desc -> TDesign emits undefined (JgLedgerTable sets sort=null first) -> switches to createdAt:asc
    vm.onSortChange({ sortBy: "createdAt", descending: true });
    await flushAll();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    vm.tableSort.value = null; // simulate JgLedgerTable calling preferences.onSortChange(undefined) before emit
    vm.onSortChange({});
    await flushAll();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    // Non-default column cleared -> restores default createdAt:desc
    vm.onSortChange({ sortBy: "requestedAmount", descending: false });
    await flushAll();
    vm.tableSort.value = null;
    vm.onSortChange({});
    await flushAll();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(runtime.fetchLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    scope.stop();
  });

  it("renders proxy applicant subline and external applicant badge in handledByName slot", async () => {
    const pageComponent = ExpenseClaimWorkbenchPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimWorkbenchPage.setup>;
      ssrRender?: unknown;
    };
    const proxyExternalRow = makeOnlineRow({
      id: "claim-ext-1",
      code: "BX-EXT-1",
      applicantUserId: null,
      applicantName: "王外部",
      handledByName: "张经办",
      reason: "外部人员暂支备用金",
      createdAt: "2026-12-15T01:30:00.000Z"
    });
    const selfRow = makeOnlineRow({
      id: "claim-self-1",
      code: "BX-SELF-1",
      applicantUserId: "u-self",
      applicantName: "李本人",
      handledByName: "李本人",
      reason: "差旅报销",
      createdAt: "2026-12-14T01:30:00.000Z"
    });

    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.isCompact.value = false;
        res.rows.value = [proxyExternalRow, selfRow];
        res.total.value = 2;
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });

    const app = createSSRApp(Page);
    app.use(createStoreRegistry());
    app.component("TTable", {
      props: ["data"],
      setup(props: { data?: ExpenseClaimLedgerRow[] }, { slots }: { slots: Slots }) {
        return () =>
          h(
            "div",
            (props.data ?? []).map((row) =>
              h("div", { "data-code": row.code }, [
                slots.handledByName?.({ row }),
                slots.reason?.({ row }),
                slots.createdAt?.({ row })
              ])
            )
          );
      }
    });
    for (const name of [
      "TButton", "TSelect", "TInput", "TInputNumber", "TDatePicker", "TTag", "TSpace", "TPagination",
      "TRadioGroup", "TRadioButton", "TPopup", "TCheckbox", "TCheckboxGroup",
      "LedgerExportDialog", "JgWorkbenchShell", "JgBusinessRecordLink", "JgResultState", "JgStatusTag"
    ]) {
      app.component(name, {
        setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", slots.default?.());
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("张经办");
    expect(html).toContain("申请人：王外部");
    expect(html).toContain("非系统内人员");
    expect(html).toContain("2026-12-15 09:30");
    expect(html).toContain("李本人");
    expect(html).not.toContain("申请人：李本人");
  });
});
