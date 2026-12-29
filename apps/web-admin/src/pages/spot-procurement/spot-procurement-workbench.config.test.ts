import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { SpotProcurementListItemReadModel } from "../../api/spot-procurement.api";
import { resolveSpotProcurementLegacySupplier } from "./spot-procurement-workbench.config";
import { defaultSpotPaymentExecutionDraft } from "./spot-payment-detail.config";
import PaymentCompositionCard from "./components/PaymentCompositionCard.vue";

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

  it("renders legacy rows with approvedAmountCents as '—' or null without throwing and computes clean footer totals", async () => {
    const makeLegacyRow = (
      id: string,
      approvedAmountCents: string | null
    ): SpotProcurementListItemReadModel =>
      ({
        id,
        code: `LXCG-${id}`,
        form: "legacy",
        requestProtocolVersion: 1,
        project: { id: "proj-1", code: "XM-01", name: "示范项目" },
        supplierPartyId: null,
        supplierName: "合成供应商",
        applicant: { id: "u-1", name: "张三" },
        handler: { id: "u-2", name: "李四" },
        applicationName: "张三",
        purchaserName: "李四",
        requestedArrivalAt: "2026-12-20T00:00:00.000Z",
        reason: "现场零星补料",
        status: "approval_pending",
        statusLabel: "审批中",
        approvedAmountCents: approvedAmountCents as unknown as string,
        currentTotalAmountCents: "—",
        estimatedTotalAmount: null,
        mergedReimbursement: null,
        mergedReimbursements: [],
        receiptWorkbench: { materialSummary: "水泥等 1 项" },
        payment: {
          paymentId: null,
          status: "none",
          statusLabel: "待付款"
        },
        approval: {
          status: "approval_pending",
          statusLabel: "审批中",
          currentNodeName: "项目经理审批",
          currentRoleKeys: ["project_manager"],
          currentHandlerNames: ["王经理"]
        },
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z"
      }) as unknown as SpotProcurementListItemReadModel;

    const dashRow = makeLegacyRow("dash-1", "—");
    const nullRow = makeLegacyRow("null-1", null);
    const pricedRow = makeLegacyRow("priced-1", "12345");
    const v2Row = {
      ...makeLegacyRow("v2-1", null),
      form: "real_application",
      requestProtocolVersion: 2,
      estimatedTotalAmount: "50.00"
    } as unknown as SpotProcurementListItemReadModel;

    const pageComponent = SpotProcurementWorkbenchPage as Component & {
      setup?: NonNullable<typeof SpotProcurementWorkbenchPage.setup>;
      ssrRender?: unknown;
    };

    const renderRows = async (items: SpotProcurementListItemReadModel[]) => {
      let footData: Array<Record<string, unknown>> = [];
      const Wrapper = defineComponent({
        setup() {
          const bindings = pageComponent.setup!(
            {} as never,
            { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
          ) as Record<string, { value: unknown }>;
          bindings.loading.value = false;
          bindings.rows.value = items;
          footData = bindings.spotPageFootData.value as Array<Record<string, unknown>>;
          return bindings;
        },
        ssrRender: pageComponent.ssrRender as never
      });

      const app = createSSRApp(Wrapper);
      const stub = defineComponent({
        setup(_props, { slots }: { slots: Slots }) {
          return () => h("div", slots.default ? slots.default() : []);
        }
      });
      const tableStub = defineComponent({
        props: { data: { type: Array, default: () => [] }, footData: { type: Array, default: () => [] } },
        setup(props, { slots }: { slots: Slots }) {
          return () =>
            h("div", [
              ...(props.data as Array<Record<string, unknown>>).map((row) =>
                h("div", { class: "stub-row" }, [
                  slots.estimatedAmount ? slots.estimatedAmount({ row }) : null,
                  slots.fulfillment ? slots.fulfillment({ row }) : null
                ])
              ),
              ...(props.footData as Array<Record<string, unknown>>).map((foot) =>
                h("div", { class: "stub-foot" }, String(foot.estimatedAmount ?? ""))
              )
            ]);
        }
      });
      for (const name of [
        "JgPageLayout",
        "JgPageHeader",
        "JgWorkspaceToolbar",
        "JgFilterBar",
        "JgFilterField",
        "JgStatusTag",
        "JgPendingHandlerCell",
        "JgBusinessRecordLink",
        "JgLedgerSummaryCell",
        "JgSlideDrawer",
        "JgMoneyInput",
        "JgAsyncSelect",
        "ProcurementBusinessNav",
        "ProcurementLineEditor",
        "SpotProcurementPaymentTabPanel",
        "LedgerExportDialog",
        "t-tabs",
        "t-tab-panel",
        "t-button",
        "t-select",
        "t-option",
        "t-input",
        "t-alert",
        "t-checkbox",
        "t-tag",
        "t-dialog",
        "t-date-picker",
        "t-textarea",
        "t-upload"
      ]) {
        app.component(name, stub);
      }
      app.component("t-table", tableStub);
      const html = await renderToString(app);
      return { html, footData };
    };

    const emptyOnly = await renderRows([dashRow, nullRow]);
    expect(emptyOnly.footData).toHaveLength(1);
    expect(emptyOnly.footData[0]!.estimatedAmount).toBe("—");
    expect((emptyOnly.html.match(/待确定/gu) ?? []).length).toBeGreaterThanOrEqual(2);

    const mixed = await renderRows([dashRow, nullRow, pricedRow, v2Row]);
    expect(mixed.footData).toHaveLength(1);
    expect(mixed.footData[0]!.estimatedAmount).toBe("¥173.45");
    expect(mixed.html).toContain("¥123.45");
    expect(mixed.html).toContain("50.00 元");
    expect(mixed.html).toContain("待确定");

    // Sibling helpers must also never crash on em-dash placeholders from moneyText(null)
    const draft = defaultSpotPaymentExecutionDraft({
      remainingAmountCents: "—",
      paymentMethods: [{ value: "bank_transfer", label: "银行转账" }],
      paymentChannels: []
    });
    expect(draft.amountYuan).toBe("");

    const cardApp = createSSRApp(PaymentCompositionCard, {
      approvalAmountCents: "—",
      actualPaidAmountCents: null,
      refundAmountCents: "0",
      netPaidAmountCents: "—",
      remainingAmountCents: "12345"
    });
    cardApp.component("t-card", defineComponent({ setup(_p, { slots }: { slots: Slots }) { return () => h("div", slots.default?.()); } }));
    cardApp.component("t-alert", defineComponent({ setup() { return () => h("div"); } }));
    const cardHtml = await renderToString(cardApp);
    expect(cardHtml).toContain("待确定");
    expect(cardHtml).toContain("¥123.45");
  });
});
