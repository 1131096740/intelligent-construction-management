/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import PaymentDetailOverviewTab from "./PaymentDetailOverviewTab.vue";
import PaymentDetailRelatedAuditSection from "./PaymentDetailRelatedAuditSection.vue";

async function renderPaymentComponent(component: Component, props: Record<string, unknown>) {
  const clicks: Array<() => void> = [];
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
    emits: ["click"],
    setup(_, { slots, emit }) {
      clicks.push(() => emit("click"));
      return () => h("a", slots.default?.());
    }
  }));
  app.component("TButton", defineComponent({
    emits: ["click"],
    setup(_, { slots, emit }) {
      clicks.push(() => emit("click"));
      return () => h("button", slots.default?.());
    }
  }));
  app.component("TEmpty", defineComponent({
    props: { description: String },
    setup(emptyProps) {
      return () => h("div", emptyProps.description);
    }
  }));
  const html = await renderToString(app);
  return { html, clicks };
}

describe("payment detail extracted read-only tabs", () => {
  it("renders overview metadata, base info, trace rules and execution boundary", async () => {
    const { html } = await renderPaymentComponent(PaymentDetailOverviewTab, {
      businessEntryHistory: [],
      overviewMeta: [
        { label: "依据合同", value: "合同 v1" },
        { label: "审批状态", value: "待审批", tone: "warning" }
      ],
      baseInfo: [
        { label: "收款单位", value: "渝江建材有限公司" },
        { label: "合同付款约定", value: "验收后 30 日付款" }
      ],
      traceRules: ["审批通过后进入待付款，由出纳登记实付。"],
      executionBlockMessage: "当前尚未完成审批，暂不可登记实付。"
    });

    expect(html).toContain("合同 v1");
    expect(html).toContain('data-theme="warning"');
    expect(html).toContain("渝江建材有限公司");
    expect(html).toContain("payment-agreement-text");
    expect(html).toContain("审批通过后进入待付款，由出纳登记实付。");
    expect(html).toContain("当前尚未完成审批，暂不可登记实付。");
  });

  it("renders related chain links and audit mode emitting open-chain-link", async () => {
    const onOpenChainLink = vi.fn();
    const related = await renderPaymentComponent(PaymentDetailRelatedAuditSection, {
      mode: "related",
      chainLinks: [{ label: "查看关联合同", to: "/合同管理/HT-001" }],
      approvalTimeline: [],
      onOpenChainLink
    });
    expect(related.html).toContain("查看关联合同");
    related.clicks[0]!();
    expect(onOpenChainLink).toHaveBeenCalledWith("/合同管理/HT-001");

    const audit = await renderPaymentComponent(PaymentDetailRelatedAuditSection, {
      mode: "audit",
      chainLinks: [],
      approvalTimeline: [],
      onOpenChainLink
    });
    expect(audit.html).toContain("打开审计台账");
    audit.clicks[0]!();
    expect(onOpenChainLink).toHaveBeenCalledWith("/audit");
  });
});
