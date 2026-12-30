/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ProjectDirectPaymentUnconfirmedCostSummaryReadModel } from "@jiangkong/shared-domain";
import ProjectDirectPaymentCostAlert from "./ProjectDirectPaymentCostAlert.vue";

function renderAlert(summary: ProjectDirectPaymentUnconfirmedCostSummaryReadModel | null | undefined) {
  const app = createSSRApp({
    render: () => h(ProjectDirectPaymentCostAlert, { summary })
  });
  app.component(
    "TAlert",
    defineComponent({
      props: { theme: String, title: String },
      setup(props, { attrs, slots }) {
        return () =>
          h(
            "div",
            {
              "data-t-alert": "1",
              "data-theme": props.theme,
              "data-title": props.title,
              ...attrs
            },
            slots.default?.()
          );
      }
    })
  );
  app.component(
    "TLink",
    defineComponent({
      props: { href: String, target: String, rel: String },
      setup(props, { slots }) {
        return () =>
          h("a", { href: props.href, target: props.target, rel: props.rel }, slots.default?.());
      }
    })
  );
  return renderToString(app);
}

describe("ProjectDirectPaymentCostAlert", () => {
  it("renders nothing when summary is null, undefined, or count is 0", async () => {
    expect(await renderAlert(null)).not.toContain("data-t-alert");
    expect(await renderAlert(undefined)).not.toContain("data-t-alert");
    expect(
      await renderAlert({
        count: 0,
        totalUnconfirmedPaidCents: "0",
        items: []
      })
    ).not.toContain("data-t-alert");
  });

  it("renders warning alert with total unconfirmed amount and new-tab links for affected direct-payment contracts", async () => {
    const html = await renderAlert({
      count: 2,
      totalUnconfirmedPaidCents: "3500000",
      items: [
        {
          contractId: "c-1",
          contractVersionId: "cv-1",
          contractCode: "HT-2026-088",
          contractName: "法务咨询服务协议",
          counterpartyName: "昆明律所",
          paidCents: "2000000",
          confirmedWorkCompletionCents: "500000",
          unconfirmedPaidCents: "1500000",
          detailPath: "/合同管理/c-1"
        },
        {
          contractId: "c-2",
          contractVersionId: "cv-2",
          contractCode: "HT-2026-099",
          contractName: "监理检测直付协议",
          counterpartyName: "检测中心",
          paidCents: "2000000",
          confirmedWorkCompletionCents: "0",
          unconfirmedPaidCents: "2000000",
          detailPath: "/合同管理/c-2"
        }
      ]
    });

    expect(html).toContain('data-theme="warning"');
    expect(html).toContain('data-testid="project-direct-payment-cost-alert"');
    expect(html).toContain("本项目有 2 份直接付款合同已实付但尚未确认项目成本");
    expect(html).toContain("¥35,000.00");
    expect(html).toContain("实付不会自动入成本，请及时补办履约确认");
    expect(html).toContain("HT-2026-088 · 法务咨询服务协议（昆明律所）");
    expect(html).toContain("HT-2026-099 · 监理检测直付协议（检测中心）");
    expect(html).toContain('href="/合同管理/c-1"');
    expect(html).toContain('href="/合同管理/c-2"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("未确认 ¥15,000.00");
    expect(html).toContain("未确认 ¥20,000.00");
  });
});
