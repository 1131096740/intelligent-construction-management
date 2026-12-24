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
  app.component("TTooltip", defineComponent({
    setup(_, { slots }) {
      return () => h("span", slots.default?.());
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
  it("renders structured payer/payee card, contract link, sanitized opening settlement, and zero snapshot/trace-rule noise", async () => {
    const { html } = await renderPaymentComponent(PaymentDetailOverviewTab, {
      overviewMeta: [
        { label: "合同分类", value: "表内合同" },
        { label: "依据合同", value: "原合同" },
        { label: "审批状态", value: "审批中", tone: "warning" }
      ],
      baseInfo: [
        { label: "关联结算", value: "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc · 历史接管期初结算单" },
        { label: "付款约定原文", value: "验收合格后凭增值税专用发票付款" },
        { label: "发票要求", value: "不要求发票" },
        { label: "已付金额", value: "¥0.00" }
      ],
      projectName: "昆明示范项目",
      contractCode: "HT-2026-009",
      contractName: "幕墙分包合同",
      contractRoute: "/合同管理/HT-2026-009",
      payerCompanyName: "云南建工智管建设有限公司",
      payeeName: "渝江建材有限公司",
      payeeAccountName: "渝江建材有限公司专户",
      payeeBankName: "工行昆明分行",
      payeeBankAccount: "6222021234567890",
      applicantName: "李经办",
      submittedAt: "2026-12-20T02:30:00.000Z",
      paymentMatter: "12月幕墙进度款",
      amountCalculationExplanation: "按已审结算80%申请"
    });

    expect(html).toContain("付款核心信息");
    expect(html).toContain("云南建工智管建设有限公司");
    expect(html).toContain("昆明示范项目");
    expect(html).toContain("渝江建材有限公司");
    expect(html).toContain("渝江建材有限公司专户");
    expect(html).toContain("工行昆明分行");
    expect(html).toContain("6222021234567890");
    expect(html).toContain("HT-2026-009 · 幕墙分包合同");
    expect(html).toContain('href="/合同管理/HT-2026-009"');
    expect(html).toContain("HT-2026-009 · 历史期初结算");
    expect(html).not.toContain("HT-OPEN-3448efa2");
    expect(html).toContain("李经办");
    expect(html).toContain("12月幕墙进度款");
    expect(html).toContain("按已审结算80%申请");
    expect(html).toContain("本笔已付金额");
    expect(html).toContain("payment-agreement-text");
    expect(html).toContain("未单独登记结构化要求（请以付款约定原文为准）");

    // 确认已彻底清除冻结快照、追溯规则与重复教学提示
    expect(html).not.toContain("提交冻结核心摘要");
    expect(html).not.toContain("追溯规则");
    expect(html).not.toContain("实付办理说明");
    expect(html).not.toContain("避免把审批通过误解为已付款");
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
});
