/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import ContractDetailFundsTab from "./ContractDetailFundsTab.vue";
import ContractDetailVersionsTab from "./ContractDetailVersionsTab.vue";

async function renderWithStubs(component: Component, props: Record<string, unknown>) {
  const linkClicks: Array<() => void> = [];
  const app = createSSRApp({
    render: () => h(component, props)
  });
  app.component("TTag", defineComponent({
    props: { theme: String },
    setup(tagProps, { slots }) {
      return () => h("span", { "data-theme": tagProps.theme }, slots.default?.());
    }
  }));
  app.component("TLink", defineComponent({
    props: { href: String, target: String, rel: String },
    emits: ["click"],
    setup(linkProps, { slots, emit }) {
      linkClicks.push(() => emit("click"));
      return () => h("a", { href: linkProps.href, target: linkProps.target, rel: linkProps.rel }, slots.default?.());
    }
  }));
  app.component("TTable", defineComponent({
    props: {
      columns: Array<{ colKey: string; title: string }>,
      data: Array<Record<string, unknown>>
    },
    setup(tableProps, { slots }) {
      return () => h("table", [
        h("tbody", tableProps.data?.map((row) =>
          h("tr", tableProps.columns?.map((column) =>
            h("td", slots[column.colKey]?.({ row }) ?? String(row[column.colKey] ?? ""))
          ))
        ))
      ]);
    }
  }));
  app.component("TAlert", defineComponent({
    props: { title: String, message: String },
    setup(alertProps) {
      return () => h("div", `${alertProps.title ?? ""}${alertProps.message ?? ""}`);
    }
  }));
  app.component("TEmpty", defineComponent({
    props: { description: String },
    setup(emptyProps) {
      return () => h("div", emptyProps.description);
    }
  }));
  const html = await renderToString(app);
  return { html, linkClicks };
}

describe("contract detail extracted read-only tabs", () => {
  it("renders change versions, payment terms, notice and emits show-notice", async () => {
    const onShowNotice = vi.fn();
    const { html, linkClicks } = await renderWithStubs(ContractDetailVersionsTab, {
      versions: [
        {
          versionNo: 2,
          versionLabel: "合同 v2",
          reasonText: "增补主体工程量",
          status: "effective",
          statusLabel: "已生效",
          approvalRouteText: "董事长/总经理",
          archiveEffectText: "已完成替代合同 v1"
        }
      ],
      paymentTermStages: [
        {
          id: "stage-1",
          version: "v2",
          status: "已生效",
          contractVersion: "合同 v2",
          basis: "进度款",
          ratio: "80%",
          accountPeriod: "30 天",
          triggerEvent: "按月结算"
        }
      ],
      notice: "已定位至条款区",
      onShowNotice
    });

    expect(html).toContain("合同 v2");
    expect(html).toContain("增补主体工程量");
    expect(html).toContain("董事长/总经理");
    expect(html).toContain("已完成替代合同 v1");
    expect(html).toContain("进度款");
    expect(html).toContain("已定位至条款区");
    expect(linkClicks).toHaveLength(1);
    linkClicks[0]!();
    expect(onShowNotice).toHaveBeenCalledWith("对应付款约定（合同 v2）已在当前表格展示。");
  });

  it("renders contract fund facts, timeline, ledgers and emits chain links", async () => {
    const { html } = await renderWithStubs(ContractDetailFundsTab, {
      summary: [{ label: "累计结算", value: "¥120,000.00", tone: "primary" }],
      calculationNote: "以生效结算为准。",
      fundTimeline: [
        {
          id: "tl-1",
          title: "一期结算生效",
          date: "2026-12-08",
          description: "归档生效",
          amount: "¥120,000.00",
          tone: "success"
        }
      ],
      settlementRows: [
        {
          id: "s-1",
          settlementNo: "JS-2026-001",
          periodName: "第 1 期",
          contractVersion: "合同 v2",
          amount: "¥120,000.00",
          approvalStatus: "已审批",
          effectiveStatus: "已生效"
        }
      ],
      paymentRows: [
        {
          id: "p-1",
          paymentNo: "FK-2026-001",
          settlementNo: "JS-2026-001",
          approvedAmount: "¥80,000.00",
          paidAmount: "¥80,000.00",
          voucherStatus: "已上传",
          executionStatus: "已实付"
        }
      ]
    });

    expect(html).toContain("¥120,000.00");
    expect(html).toContain("以生效结算为准。");
    expect(html).toContain("一期结算生效");
    expect(html).toContain("JS-2026-001");
    expect(html).toContain("FK-2026-001");
    expect(html).not.toContain("后端");
    expect(html).toContain('href="/结算管理/JS-2026-001"');
    expect(html).toContain('href="/付款管理/FK-2026-001"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
