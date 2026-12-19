/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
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
    props: { href: String, target: String, rel: String },
    emits: ["click"],
    setup(linkProps, { slots, emit }) {
      clicks.push(() => emit("click"));
      return () => h("a", { href: linkProps.href, target: linkProps.target, rel: linkProps.rel }, slots.default?.());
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

  it("renders related chain links and audit mode as new-tab business links", async () => {
    const related = await renderPaymentComponent(PaymentDetailRelatedAuditSection, {
      mode: "related",
      chainLinks: [{ label: "查看关联合同", to: "/合同管理/HT-001" }],
      approvalTimeline: []
    });
    expect(related.html).toContain("查看关联合同");
    expect(related.html).toContain('href="/合同管理/HT-001"');
    expect(related.html).toContain('target="_blank"');
    expect(related.html).toContain('rel="noopener noreferrer"');

    const audit = await renderPaymentComponent(PaymentDetailRelatedAuditSection, {
      mode: "audit",
      chainLinks: [],
      approvalTimeline: []
    });
    expect(audit.html).toContain("打开审计台账");
    expect(audit.html).toContain('href="/audit"');
    expect(audit.html).toContain('target="_blank"');
    expect(audit.html).toContain('rel="noopener noreferrer"');
  });

  it("replaces placeholder snapshot options with a compact summary and fixes invoice requirement contradiction", async () => {
    const { html } = await renderPaymentComponent(PaymentDetailOverviewTab, {
      businessEntryHistory: [
        {
          sceneKey: "payment_request",
          definitionVersion: 1,
          revision: 1,
          frozenAt: "2026-12-19T10:00:00.000Z",
          target: { entityType: "payment_request", entityId: "p-1" },
          definition: {
            key: "payment_request",
            entityType: "payment_request",
            version: 1,
            name: "付款申请",
            description: "",
            rules: [],
            fields: [
              { key: "code", label: "付款编号", type: "text", order: 1, required: true, scope: "header" },
              {
                key: "settlementId",
                label: "关联结算",
                type: "single_select",
                order: 2,
                required: true,
                scope: "header",
                options: [{ value: "s-1", label: "已选已签结算" }]
              },
              {
                key: "contractId",
                label: "关联合同",
                type: "single_select",
                order: 3,
                required: true,
                scope: "header",
                options: [{ value: "c-1", label: "已选合同" }]
              },
              {
                key: "requestedAmountYuan",
                label: "申请金额",
                type: "money",
                order: 4,
                required: true,
                scope: "header"
              }
            ]
          },
          values: {
            code: "FK-2026-0393",
            settlementId: "s-1",
            contractId: "c-1",
            requestedAmountYuan: "10000.00"
          }
        }
      ],
      overviewMeta: [{ label: "审批状态", value: "已通过", tone: "success" }],
      baseInfo: [
        { label: "付款约定原文", value: "验收合格后凭增值税专用发票付款" },
        { label: "发票要求", value: "不要求发票" }
      ],
      traceRules: ["审批通过不等于已付款"],
      executionBlockMessage: "请由出纳登记实付"
    });

    expect(html).toContain("提交冻结核心摘要");
    expect(html).toContain("FK-2026-0393");
    expect(html).toContain("¥10,000.00");
    expect(html).not.toContain("已选已签结算");
    expect(html).not.toContain("已选合同");
    expect(html).toContain("未单独登记结构化要求（请以付款约定原文为准）");
  });
});
