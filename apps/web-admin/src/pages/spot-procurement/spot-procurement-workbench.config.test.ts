import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { SpotProcurementListItemReadModel } from "../../api/spot-procurement.api";
import { resolveSpotProcurementLegacySupplier } from "./spot-procurement-workbench.config";

const runtime = vi.hoisted(() => ({
  fetchSpotProcurements: vi.fn(),
  fetchProjects: vi.fn(),
  fetchSpotProcurementCreateProjectOptions: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/零星采购工作台",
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
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "spot-sort-user-1", name: "材料员", globalRoleKeys: ["material_staff"] }
  })
}));

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurements: (...args: unknown[]) => runtime.fetchSpotProcurements(...args),
    fetchSpotProcurementCreateProjectOptions: (...args: unknown[]) =>
      runtime.fetchSpotProcurementCreateProjectOptions(...args)
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: (...args: unknown[]) => runtime.fetchProjects(...args)
  };
});

import SpotProcurementWorkbenchPage from "./SpotProcurementWorkbenchPage.vue";

describe("SpotProcurementWorkbenchPage JgLedgerTable & sorting", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    reactiveRoute.query = {};
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      configurable: true,
      writable: true
    });
    runtime.fetchProjects.mockResolvedValue([]);
    runtime.fetchSpotProcurementCreateProjectOptions.mockResolvedValue([]);
    runtime.fetchSpotProcurements.mockResolvedValue({
      items: [],
      view: "active",
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      statistics: { total: 0, byStatus: {} }
    });
  });

  it("defaults to createdAt DESC, exposes zero ellipsis, and sends createdAt/updatedAt sort params", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      SpotProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      columns: Ref<Array<{ colKey?: string; ellipsis?: unknown; sorter?: unknown }>>;
      tableSort: Ref<PersonalTableSort | null>;
      onSortChange: (context: { sortBy?: string; descending?: boolean }) => void;
    };

    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    const colKeys = vm.columns.value.map((col) => col.colKey);
    expect(colKeys).toContain("createdAt");
    expect(colKeys).not.toContain("updatedAt");
    expect(colKeys).not.toContain("legacySupplier");
    for (const col of vm.columns.value) {
      expect(col.ellipsis).toBe(false);
    }
    expect(vm.columns.value.find((col) => col.colKey === "createdAt")?.sorter).toBe(true);

    // Default createdAt:desc -> TDesign emits undefined (after JgLedgerTable sets sort=null) -> createdAt:asc
    vm.tableSort.value = null;
    vm.onSortChange({});
    await nextTick();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(runtime.fetchSpotProcurements).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    vm.onSortChange({ sortBy: "updatedAt", descending: true });
    await nextTick();
    expect(runtime.fetchSpotProcurements).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:desc" })
    );

    // Cancelling non-default column restores createdAt:desc
    vm.tableSort.value = null;
    vm.onSortChange({});
    await nextTick();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(runtime.fetchSpotProcurements).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    scope.stop();
  });

  it("resolves legacy supplier safely without leaking supplier assumptions onto V2 requests", () => {
    expect(
      resolveSpotProcurementLegacySupplier({
        form: "real_application",
        supplierName: ""
      } as SpotProcurementListItemReadModel)
    ).toBe("付款阶段确定");
    expect(
      resolveSpotProcurementLegacySupplier({
        form: "legacy",
        supplierName: "昆明钢材经销部"
      } as SpotProcurementListItemReadModel)
    ).toBe("昆明钢材经销部");
  });
});
