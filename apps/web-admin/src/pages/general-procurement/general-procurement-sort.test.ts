import { createPinia, setActivePinia } from "pinia";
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
    setActivePinia(createPinia());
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

  it("exposes sortable createdAt and updatedAt columns and sends expected sort params", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      visibleTableColumns: Ref<Array<{ colKey: string; title: string; sorter?: boolean }>>;
      tableSort: Ref<PersonalTableSort | null>;
      onSortChange: (context: { sortBy?: string; descending?: boolean }) => void;
    };

    const createdAtCol = vm.visibleTableColumns.value.find((col) => col.colKey === "createdAt");
    const updatedAtCol = vm.visibleTableColumns.value.find((col) => col.colKey === "updatedAt");
    expect(createdAtCol).toMatchObject({ colKey: "createdAt", title: "提交时间", sorter: true });
    expect(updatedAtCol).toMatchObject({ colKey: "updatedAt", title: "更新时间", sorter: true });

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

    vm.onSortChange({ sortBy: "createdAt", descending: true });
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    vm.onSortChange({});
    await flushAll();
    expect(runtime.fetchProcurementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: undefined })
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
    app.use(createPinia());
    app.component("TTable", {
      props: ["data"],
      setup(props: { data?: ProcurementListItem[] }, { slots }: { slots: Slots }) {
        return () =>
          h(
            "div",
            (props.data ?? []).map((row) =>
              h("div", { "data-id": row.id }, [
                slots.createdAt?.({ row }),
                slots.updatedAt?.({ row })
              ])
            )
          );
      }
    });
    for (const name of [
      "TButton", "TAlert", "TSelect", "TInput", "TDatePicker", "TCheckbox",
      "TTag", "TSpace", "LedgerExportDialog", "LedgerColumnSettings",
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
