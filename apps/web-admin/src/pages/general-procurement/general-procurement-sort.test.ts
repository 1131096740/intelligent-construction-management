import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementListItem } from "../../api/general-procurement.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";

const runtime = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  fetchProcurementList: vi.fn(),
  fetchProcurementOptions: vi.fn()
}));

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
    useRoute: () => ({ query: {}, params: {} }),
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "gp-sort-user-1", name: "综合员", globalRoleKeys: ["comprehensive_staff"] }
  })
}));

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementList: (...args: unknown[]) => runtime.fetchProcurementList(...args),
    fetchProcurementOptions: (...args: unknown[]) => runtime.fetchProcurementOptions(...args)
  };
});

import GeneralProcurementWorkbenchPage from "./GeneralProcurementWorkbenchPage.vue";

function makeItem(overrides: Partial<ProcurementListItem> = {}): ProcurementListItem {
  return {
    id: "gp-1",
    code: "ZHCG-20261215-001",
    scope: "project",
    projectId: "proj-1",
    projectName: "测试项目A",
    companyName: "宏盛建设",
    applicantName: "李综合",
    categoryLabel: "办公用品",
    reason: "办公耗材",
    requestedAmountCents: null,
    estimatedAmount: "100.00",
    requestProtocolVersion: 2,
    status: "approval_pending",
    statusLabel: "审批中",
    createdAt: "2026-12-10T01:30:00.000Z",
    updatedAt: "2026-12-15T02:45:00.000Z",
    actualAmountCents: null,
    canAdvanceReimburse: false,
    advanceReimburseBlockedReason: null,
    mergedReimbursement: null,
    ...overrides
  };
}

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("GeneralProcurementWorkbenchPage sorting and createdAt column", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn()
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      configurable: true,
      writable: true
    });
    runtime.fetchProcurementList.mockResolvedValue({
      items: [makeItem()],
      total: 1,
      page: 1,
      pageSize: 20
    });
    runtime.fetchProcurementOptions.mockResolvedValue({
      canCreate: true,
      projects: [],
      companies: []
    });
  });

  it("uses JgLedgerTable with createdAt DESC default sort, trimmed default columns, zero ellipsis, and sends all sort params", async () => {
    const source = readFileSync(new URL("./GeneralProcurementWorkbenchPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "general-procurement-ledger"');
    expect(source).toContain("schemaVersion: 2");
    expect(source).not.toContain("<LedgerColumnSettings");
    expect(source).not.toContain("ellipsis: true");

    const scope = effectScope();
    const vm = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      visibleTableColumns: Ref<Array<{ colKey?: string; title?: string; sorter?: boolean; ellipsis?: unknown }>>;
      tableSort: Ref<PersonalTableSort | null>;
      tablePrefs: {
        visibleColumnKeys: Ref<string[]>;
        setVisibleColumnKeys: (keys: string[]) => void;
      };
      onSortChange: (context: { sortBy?: string; descending?: boolean }) => void;
    };

    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(vm.visibleTableColumns.value.map((col) => col.colKey)).toEqual([
      "selection",
      "code",
      "statusLabel",
      "pendingApproverNames",
      "reason",
      "projectName",
      "supplierName",
      "applicantName",
      "estimatedAmount",
      "createdAt",
      "operation"
    ]);
    for (const col of vm.visibleTableColumns.value) {
      expect(col.ellipsis).toBe(false);
    }

    const createdAtCol = vm.visibleTableColumns.value.find((col) => col.colKey === "createdAt");
    const estimatedCol = vm.visibleTableColumns.value.find((col) => col.colKey === "estimatedAmount");
    const codeCol = vm.visibleTableColumns.value.find((col) => col.colKey === "code");
    expect(createdAtCol).toMatchObject({ colKey: "createdAt", title: "提交时间", sorter: true });
    expect(estimatedCol).toMatchObject({ colKey: "estimatedAmount", title: "预计金额（元）", sorter: true });
    expect(codeCol).toMatchObject({ colKey: "code", title: "采购编号", sorter: true });

    // Optional column updatedAt can be enabled via column settings and is also sortable
    vm.tablePrefs.setVisibleColumnKeys([...vm.tablePrefs.visibleColumnKeys.value, "updatedAt"]);
    const updatedAtCol = vm.visibleTableColumns.value.find((col) => col.colKey === "updatedAt");
    expect(updatedAtCol).toMatchObject({ colKey: "updatedAt", title: "更新时间", sorter: true, ellipsis: false });

    // Default createdAt:desc -> TDesign emits undefined (after JgLedgerTable clears sort) -> switches to createdAt:asc
    vm.tableSort.value = null;
    vm.onSortChange({});
    await flushAll();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    vm.onSortChange({ sortBy: "updatedAt", descending: false });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:asc" })
    );

    vm.onSortChange({ sortBy: "updatedAt", descending: true });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:desc" })
    );

    vm.onSortChange({ sortBy: "createdAt", descending: false });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    vm.onSortChange({ sortBy: "estimatedAmount", descending: false });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "estimatedAmount:asc" })
    );

    vm.onSortChange({ sortBy: "code", descending: false });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "code:asc" })
    );

    // Cancelling non-default column restores default createdAt:desc
    vm.tableSort.value = null;
    vm.onSortChange({});
    await flushAll();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    scope.stop();
  });

  it("renders formatted Beijing createdAt timestamp in the table slot", async () => {
    const pageComponent = GeneralProcurementWorkbenchPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementWorkbenchPage.setup>;
      ssrRender?: unknown;
    };
    const rowWithCreatedAt = makeItem({
      id: "gp-c1",
      createdAt: "2026-12-10T01:30:00.000Z" // Beijing 2026-12-10 09:30
    });
    const rowWithoutCreatedAt = makeItem({
      id: "gp-c2",
      createdAt: undefined
    });

    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.isCompact.value = false;
        res.rows.value = [rowWithCreatedAt, rowWithoutCreatedAt];
        res.total.value = 2;
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });

    const app = createSSRApp(Page);
    app.use(createStoreRegistry());
    app.component("TTable", {
      props: ["data"],
      setup(props: { data?: ProcurementListItem[] }, { slots }: { slots: Slots }) {
        return () =>
          h(
            "div",
            (props.data ?? []).map((row) =>
              h("div", { "data-id": row.id }, [
                slots.reason?.({ row }),
                slots.createdAt?.({ row }),
                slots.updatedAt?.({ row })
              ])
            )
          );
      }
    });
    for (const name of [
      "TButton", "TAlert", "TSelect", "TInput", "TInputNumber", "TDatePicker", "TCheckbox", "TCheckboxGroup",
      "TTag", "TSpace", "TRadioGroup", "TRadioButton", "TPopup", "LedgerExportDialog",
      "BatchSelectionActionBar", "ProcurementDraftDrawer"
    ]) {
      app.component(name, {
        setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", slots.default?.());
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("2026-12-10 09:30");
    expect(html).toContain("—");
  });
});
