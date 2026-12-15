import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h, ref, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { SpotProcurementPaymentListItemReadModel } from "../../../api/spot-procurement.api";

const runtime = vi.hoisted(() => ({
  isCompact: false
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

vi.mock("../../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementPayments: vi.fn()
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
  app.component("TTable", {
    props: ["data", "columns"],
    setup(props: { data?: SpotProcurementPaymentListItemReadModel[] }, { slots }: { slots: Slots }) {
      return () =>
        h(
          "div",
          { "data-stub": "TTable" },
          (props.data ?? []).map((row) =>
            h("div", { "data-row-code": row.code }, [
              h("span", { "data-col": "merchantPayee" }, slots.merchantPayee?.({ row }))
            ])
          )
        );
    }
  });
  for (const name of ["TSelect", "TButton", "TAlert", "TPagination", "TInput", "TTag", "RouterLink"]) {
    app.component(name, {
      props: ["label", "message"],
      setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () => h("div", { "data-stub": name }, slots.default?.());
      }
    });
  }
  return renderToString(app);
}

describe("SpotProcurementPaymentTabPanel 商户与异名收款对象展示", () => {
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
    expect(desktopHtml).toMatch(
      /data-row-code="LXFK-DIFF"[^>]*>.*?张经办.*?商户：昆明建材商行/
    );
    expect(desktopHtml).toMatch(/data-row-code="LXFK-SAME"[^>]*>.*?红河五金店/);
    expect(desktopHtml).not.toContain("商户：红河五金店");

    const mobileHtml = await renderTabPanel(rows, true);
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
});
