import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, ref, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpotProcurementPaymentListItemReadModel } from "../../../api/spot-procurement.api";

const runtime = vi.hoisted(() => ({
  isCompact: false,
  fetchSpotProcurementPayments: vi.fn()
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
    useRouter: () => ({ push: vi.fn(), resolve: (to: unknown) => ({ href: String(to) }) })
  };
});

vi.mock("../../../composables/useCompactViewport", () => ({
  useCompactViewport: () => ref(runtime.isCompact)
}));

vi.mock("../../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "spot-pay-user-1", name: "材料员", globalRoleKeys: ["material_staff"] }
  })
}));

vi.mock("../../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementPayments: (...args: unknown[]) => runtime.fetchSpotProcurementPayments(...args)
  };
});

vi.mock("../../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: vi.fn().mockResolvedValue([])
  };
});

import SpotProcurementPaymentTabPanel from "./SpotProcurementPaymentTabPanel.vue";

function makePaymentRow(
  overrides: Partial<SpotProcurementPaymentListItemReadModel> = {}
): SpotProcurementPaymentListItemReadModel {
  return {
    id: "pay-1",
    code: "LXFK-20261215-001",
    procurement: { id: "proc-1", code: "LXCG-20261215-001", supplierName: "昆明建材商行" },
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    merchantName: "昆明建材商行",
    payerCompanyName: "宏盛建设",
    payee: { name: "张经办", accountName: "张经办", accountNumberLast4: "1234" },
    approvalAmountCents: "50000",
    actualPaidAmountCents: "0",
    refundAmountCents: "0",
    netPaidAmountCents: "0",
    remainingAmountCents: "50000",
    status: "approved_pending_payment",
    statusLabel: "已批待付",
    companyPaymentStatusLabel: "已批待付",
    approval: {
      status: "approved",
      statusLabel: "已通过",
      currentNodeName: "已审批",
      currentRoleKeys: []
    },
    handler: { id: "u-1", name: "张经办" },
    voucherStatus: "none",
    voucherStatusLabel: "待上传",
    paymentFactConsistent: true,
    currentTask: {
      key: "record_execution",
      label: "待出纳实付",
      hint: "",
      priority: 300,
      scope: "personal",
      enabled: true,
      disabledReason: null
    },
    createdAt: "2026-12-15T08:00:00.000Z",
    updatedAt: "2026-12-15T08:30:00.000Z",
    ...overrides
  };
}

async function renderTabPanel(items: SpotProcurementPaymentListItemReadModel[], compact: boolean) {
  setActiveStoreRegistry(createStoreRegistry());
  runtime.isCompact = compact;
  const panelComponent = SpotProcurementPaymentTabPanel as Component & {
    setup?: NonNullable<typeof SpotProcurementPaymentTabPanel.setup>;
    ssrRender?: unknown;
  };
  const Wrapper = defineComponent({
    setup() {
      const res = panelComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as Record<string, { value: unknown }>;
      res.loading.value = false;
      res.rows.value = items;
      return res;
    }
  });
  Object.assign(Wrapper, { ssrRender: panelComponent.ssrRender });

  const app = createSSRApp(Wrapper);
  app.use(createStoreRegistry());
  app.component("TTable", {
    props: ["data", "columns"],
    setup(props: { data?: SpotProcurementPaymentListItemReadModel[] }, { slots }: { slots: Slots }) {
      return () =>
        h(
          "div",
          { "data-stub": "TTable" },
          (props.data ?? []).map((row) =>
            h("div", { "data-row-code": row.code }, [
              h("span", { "data-col": "merchantPayee" }, slots.merchantPayee?.({ row })),
              h("span", { "data-col": "procurementSummary" }, slots.procurementSummary?.({ row })),
              h("span", { "data-col": "paymentProgress" }, slots.paymentProgress?.({ row })),
              h("span", { "data-col": "createdAt" }, slots.createdAt?.({ row }))
            ])
          )
        );
    }
  });
  for (const name of [
    "TSelect", "TButton", "TAlert", "TPagination", "TInput", "TInputNumber", "TTag",
    "TRadioGroup", "TRadioButton", "TPopup", "TCheckbox", "TCheckboxGroup", "RouterLink"
  ]) {
    app.component(name, {
      props: ["label", "message"],
      setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () => h("div", { "data-stub": name }, slots.default?.());
      }
    });
  }
  return renderToString(app);
}

describe("SpotProcurementPaymentTabPanel 商户与异名收款对象展示及 JgLedgerTable 改造", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    runtime.fetchSpotProcurementPayments.mockResolvedValue({
      view: "mine",
      items: [],
      viewCounts: { mine: 0, all: 0, closed: 0 },
      amountSummary: null,
      truncated: false,
      limit: 200
    });
  });
  it("异名收款时在桌面表格与移动卡片同时展示实际收款人与关联商户，同名时不重复展示", async () => {
    const rows = [
      makePaymentRow({
        id: "p-diff",
        code: "LXFK-DIFF",
        merchantName: "昆明建材商行",
        payee: { name: "张经办", accountName: "张经办", accountNumberLast4: "1234" }
      }),
      makePaymentRow({
        id: "p-same",
        code: "LXFK-SAME",
        merchantName: "红河五金店",
        payee: { name: "红河五金店", accountName: "红河五金店", accountNumberLast4: "5678" }
      })
    ];

    const desktopHtml = await renderTabPanel(rows, false);
    expect(desktopHtml).not.toContain("当前待办任务");
    expect(desktopHtml).not.toContain("payment-task-item");
    expect(desktopHtml).toContain("待我办理");
    expect(desktopHtml).toContain("全部申请");
    expect(desktopHtml).toContain("已完成");
    expect(desktopHtml).toMatch(
      /data-row-code="LXFK-DIFF"[^>]*>.*?张经办.*?商户：昆明建材商行/
    );
    expect(desktopHtml).toMatch(/data-row-code="LXFK-SAME"[^>]*>.*?红河五金店/);
    expect(desktopHtml).not.toContain("商户：红河五金店");

    const mobileHtml = await renderTabPanel(rows, true);
    expect(mobileHtml).not.toContain("当前待办任务");
    expect(mobileHtml).not.toContain("payment-task-item");
    expect(mobileHtml).toContain("张经办");
    expect(mobileHtml).toContain("关联商户");
    expect(mobileHtml).toContain("昆明建材商行");
    expect(mobileHtml).toContain("红河五金店");
    expect(mobileHtml).not.toContain("商户：红河五金店");
  });

  it("零星采购详情页关联付款表同样复用 resolveSpotPaymentMerchantPayeeDisplay 展示异名收款人与商户", () => {
    const detailPage = readFileSync(
      new URL("../SpotProcurementDetailPage.vue", import.meta.url),
      "utf8"
    );
    expect(detailPage).toContain("resolveSpotPaymentMerchantPayeeDisplay");
    expect(detailPage).toContain("merchantPayeeSubtext");
  });

  it("展示采购材料/付款事由摘要、提交时间与分行实付/退款/剩余排版，并支持表头排序", async () => {
    const rowEarly = makePaymentRow({
      id: "pay-early",
      code: "LXFK-001",
      procurementSummary: "HRB400 螺纹钢 2 吨（基础抢工补料）",
      approvalAmountCents: "100000",
      actualPaidAmountCents: "60000",
      refundAmountCents: "10000",
      remainingAmountCents: "50000",
      createdAt: "2026-12-10T01:30:00.000Z",
      updatedAt: "2026-12-12T01:30:00.000Z"
    });
    const rowLate = makePaymentRow({
      id: "pay-late",
      code: "LXFK-002",
      procurementSummary: "防水卷材 30 卷",
      approvalAmountCents: "30000",
      actualPaidAmountCents: "0",
      refundAmountCents: "0",
      remainingAmountCents: "30000",
      createdAt: "2026-12-15T01:30:00.000Z",
      updatedAt: "2026-12-15T02:30:00.000Z"
    });

    const desktopHtml = await renderTabPanel([rowEarly, rowLate], false);
    expect(desktopHtml).toContain("HRB400 螺纹钢 2 吨（基础抢工补料）");
    expect(desktopHtml).toContain("2026-12-10 09:30");
    expect(desktopHtml).toContain("payment-progress-stack");
    expect(desktopHtml).toContain("¥600.00");
    expect(desktopHtml).toContain("¥100.00");
    expect(desktopHtml).toContain("¥500.00");

    runtime.fetchSpotProcurementPayments.mockResolvedValue({
      view: "mine",
      items: [rowEarly, rowLate],
      viewCounts: { mine: 2, all: 2, closed: 0 },
      amountSummary: null,
      truncated: false,
      limit: 200
    });

    const panelComponent = SpotProcurementPaymentTabPanel as Component & {
      setup?: NonNullable<typeof SpotProcurementPaymentTabPanel.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      panelComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: Ref<SpotProcurementPaymentListItemReadModel[]>;
      pagedRows: Ref<SpotProcurementPaymentListItemReadModel[]>;
      tableSort: Ref<{ key: string; direction: "asc" | "desc" } | null>;
      tablePrefs: {
        resolvedColumns: Ref<Array<{ colKey?: string; ellipsis?: unknown; sorter?: unknown }>>;
      };
      onSortChange: (context?: { sortBy?: string; descending?: boolean }) => void;
    };

    vm.rows.value = [rowEarly, rowLate];
    expect(vm.pagedRows.value.map((row) => row.code)).toEqual(["LXFK-002", "LXFK-001"]);
    for (const col of vm.tablePrefs.resolvedColumns.value) {
      expect(col.ellipsis).toBe(false);
    }
    expect(vm.tablePrefs.resolvedColumns.value.find((col) => col.colKey === "createdAt")?.sorter).toBe(true);
    expect(vm.tablePrefs.resolvedColumns.value.find((col) => col.colKey === "approvalAmount")?.sorter).toBe(true);

    // Default createdAt:desc -> TDesign emits undefined (after JgLedgerTable clears sort) -> switches smoothly to createdAt:asc
    vm.tableSort.value = null;
    vm.onSortChange(undefined);
    await nextTick();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(runtime.fetchSpotProcurementPayments).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );
    expect(vm.pagedRows.value.map((row) => row.code)).toEqual(["LXFK-001", "LXFK-002"]);

    vm.onSortChange({ sortBy: "approvalAmount", descending: false });
    await nextTick();
    expect(runtime.fetchSpotProcurementPayments).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "approvalAmountCents:asc" })
    );
    expect(vm.pagedRows.value.map((row) => row.code)).toEqual(["LXFK-002", "LXFK-001"]);

    vm.onSortChange({ sortBy: "approvalAmount", descending: true });
    await nextTick();
    expect(runtime.fetchSpotProcurementPayments).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "approvalAmountCents:desc" })
    );
    expect(vm.pagedRows.value.map((row) => row.code)).toEqual(["LXFK-001", "LXFK-002"]);

    // Cancelling non-default column restores createdAt:desc
    vm.tableSort.value = null;
    vm.onSortChange(undefined);
    await nextTick();
    expect(vm.tableSort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(runtime.fetchSpotProcurementPayments).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    scope.stop();
  });
});
