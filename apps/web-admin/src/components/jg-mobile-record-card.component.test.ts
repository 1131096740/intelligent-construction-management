import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it } from "vitest";
import JgMobileRecordCard, { normalizeMobileCardAmount } from "./JgMobileRecordCard.vue";

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

async function renderCard(
  props: { title: string } & Record<string, unknown>,
  slots: Record<string, () => unknown> = {}
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { render: () => h("div") } }]
  });
  await router.push("/");
  await router.isReady();

  const app = createSSRApp({
    render() {
      return h(JgMobileRecordCard, props, slots);
    }
  });
  app.use(router);
  app.component("TTag", createPassthroughStub("TTag", "span"));
  app.component("TTooltip", createPassthroughStub("TTooltip", "span"));
  app.component("TLink", createPassthroughStub("TLink", "a"));
  app.component("TButton", createPassthroughStub("TButton", "button"));
  return renderToString(app);
}

describe("JgMobileRecordCard", () => {
  it("renders header title, code, JgStatusTag, formatted JgAmount, 2-column facts grid, and primary route action", async () => {
    const html = await renderCard({
      title: "云南钢材供应有限公司",
      code: "FK-2026-001",
      subtitle: "西山区示范项目 · 主体钢筋合同",
      statusLabel: "已批待付",
      statusTone: "warning",
      amount: "120000.5",
      amountLabel: "申请金额",
      facts: [
        { key: "initiator", label: "经办人", value: "王经办" },
        { key: "paid", label: "已实付", amountCents: "5000000" },
        { key: "matter", label: "付款事由", value: "支付第 2 期钢筋进度款", fullWidth: true }
      ],
      primaryActionLabel: "查看原单",
      primaryActionTo: "/付款管理/FK-2026-001",
      primaryActionNewTab: true
    });

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("云南钢材供应有限公司");
    expect(html).toContain("FK-2026-001");
    expect(html).toContain("西山区示范项目 · 主体钢筋合同");
    expect(html).toContain("jg-status-tag--warning");
    expect(html).toContain("已批待付");
    expect(html).toContain("jg-amount__symbol");
    expect(plainText).toContain("¥120,000.50");
    expect(plainText).toContain("¥50,000.00");
    expect(html).toContain("jg-mobile-record-card__fact--full");
    expect(html).toContain("查看原单");
    expect(html).toContain('href="/付款管理/FK-2026-001"');
  });

  it("renders custom tags, extra slot, and button-mode action when no route link is provided", async () => {
    const html = await renderCard(
      {
        title: "测试往来单位",
        statusLabel: "待核对",
        statusTone: "default",
        primaryActionLabel: "查看明细"
      },
      {
        tags: () => h("span", { class: "extra-tag" }, "双向往来"),
        extra: () => h("p", { class: "extra-note" }, "当前待办人：财务总监")
      }
    );

    expect(html).toContain("测试往来单位");
    expect(html).toContain("双向往来");
    expect(html).toContain("当前待办人：财务总监");
    expect(html).toContain("查看明细");
    expect(html).toContain("jg-mobile-record-card__action");
  });

  it("preserves thousand separators and signs for preformatted yuan strings without duplicating ¥", async () => {
    expect(normalizeMobileCardAmount("¥1,234,567.89")).toBe("1,234,567.89");
    expect(normalizeMobileCardAmount("-¥5,000.00")).toBe("-5,000.00");
    expect(normalizeMobileCardAmount("−¥5,000.00")).toBe("-5,000.00");
    expect(normalizeMobileCardAmount("¥-5,000.00")).toBe("-5,000.00");
    expect(normalizeMobileCardAmount("—")).toBe("—");

    const html = await renderCard({
      title: "预格式化金额回归",
      amount: "¥1,234,567.89",
      amountLabel: "合同金额",
      facts: [
        { key: "offset", label: "扣减金额", amount: "-¥5,000.00" },
        { key: "empty", label: "未定价", amount: "—" }
      ]
    });

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(plainText).toContain("¥1,234,567.89");
    expect(plainText).not.toContain("¥¥");
    expect(plainText).not.toContain("¥1234567.89");
    expect(plainText).toContain("\u2212¥5,000.00");
    expect(plainText).toContain("—");
  });

  it("supports summary-sized JgAmount, yuan-suffix normalization, risk highlight, custom prefix/tone, and title/code/footer-lead/facts slots", async () => {
    expect(normalizeMobileCardAmount("12,345.67 元")).toBe("12,345.67");
    expect(normalizeMobileCardAmount("-12,345.67 元")).toBe("-12,345.67");

    const html = await renderCard(
      {
        title: "风险款项卡片",
        amount: "12,345.67 元",
        amountLabel: "本次申请",
        amountPrefix: "+¥",
        amountTone: "inflow",
        risk: true,
        facts: [
          { key: "handler", label: "经办人", value: "李经办", subtext: "申请人：张申请" }
        ]
      },
      {
        title: () => h("span", { class: "custom-title" }, "自定义标题槽"),
        code: () => h("span", { class: "jg-mono-code" }, "HT-2026-999"),
        "footer-lead": () => h("span", { class: "lead-owner" }, "当前待办人：财务主管"),
        actions: () => h("button", { class: "custom-action" }, "办理")
      }
    );

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("jg-mobile-record-card--risk");
    expect(html).toContain("jg-amount--size-summary");
    expect(html).toContain("jg-amount--inflow");
    expect(plainText).toContain("+¥12,345.67");
    expect(html).toContain("自定义标题槽");
    expect(html).toContain("HT-2026-999");
    expect(html).toContain("jg-mobile-record-card__fact-subtext");
    expect(html).toContain("申请人：张申请");
    expect(html).toContain("jg-mobile-record-card__footer-lead");
    expect(html).toContain("当前待办人：财务主管");
    expect(html).toContain("办理");
  });

  it("supports V2 flat bottom-hairline amount strip and statusVariant='dot' while preserving default light variant", async () => {
    const defaultHtml = await renderCard({
      title: "默认轻量胶囊兼容",
      statusLabel: "审批中",
      statusTone: "primary"
    });
    expect(defaultHtml).toContain("jg-status-tag--light");

    const dotHtml = await renderCard({
      title: "样板间圆点状态卡片",
      statusLabel: "部分付款",
      statusTone: "warning",
      statusVariant: "dot",
      amount: "88000.00",
      amountLabel: "申请金额"
    });
    expect(dotHtml).toContain('data-variant="dot"');
    expect(dotHtml).toContain("jg-status-tag--dot");
    expect(dotHtml).toContain("jg-status-tag--warning");
    expect(dotHtml).not.toContain('data-stub="TTag"');

    const source = readFileSync(new URL("./JgMobileRecordCard.vue", import.meta.url), "utf8");
    const amountBoxBlock = source.match(/\.jg-mobile-record-card__amount-box\s*\{[^}]*\}/)?.[0] ?? "";
    expect(amountBoxBlock).toContain("border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);");
    expect(amountBoxBlock).not.toContain("background: var(--jg-color-bg-muted)");
    expect(amountBoxBlock).not.toContain("border-radius:");
  });

  it("supports 3-second compact card props: parties (JgPartyPair compact), secondaryAmounts (max 2), inline facts, footerMeta, and B9 title clamp", async () => {
    const html = await renderCard({
      title: "支付主体结构钢筋第二期进度款及验收资料核销申请单超长标题验证",
      subtitle: "FK-2026-088 · 西山区示范项目 · 表内材料采购",
      statusLabel: "部分付款",
      statusTone: "primary",
      statusVariant: "dot",
      amount: "¥120,000.00",
      secondaryAmounts: [
        { label: "已实付", value: "¥50,000.00" },
        { label: "余额", value: "¥70,000.00", tone: "risk" },
        { label: "超出忽略项", value: "¥999.00" }
      ],
      parties: {
        payerName: "云南建工集团有限公司",
        payeeName: "云南钢材供应有限公司",
        payerLabel: "付款方",
        payeeLabel: "收款方"
      },
      facts: [
        { key: "pending", label: "当前待办", value: "财务总监" },
        { key: "empty", label: "忽略项", value: "—" }
      ],
      factsLayout: "inline",
      footerMeta: "王经办 · 2026-12-10 10:00",
      primaryActionLabel: "查看原单",
      primaryActionTo: "/付款管理/pay-88"
    });

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("jg-mobile-record-card--compact");
    expect(html).toContain('data-testid="jg-mobile-record-card-parties"');
    expect(html).toContain('data-layout="compact"');
    expect(html).toContain("云南建工集团有限公司");
    expect(html).toContain("云南钢材供应有限公司");
    expect(html).toContain('data-testid="jg-mobile-record-card-secondary-amounts"');
    expect(plainText).toContain("已实付");
    expect(plainText).toContain("¥50,000.00");
    expect(plainText).toContain("余额");
    expect(plainText).toContain("¥70,000.00");
    expect(plainText).not.toContain("超出忽略项");
    expect(html).toContain('data-testid="jg-mobile-record-card-facts-inline"');
    expect(plainText).toContain("当前待办 财务总监");
    expect(plainText).not.toContain("忽略项");
    expect(html).not.toContain('class="jg-mobile-record-card__facts"');
    expect(html).toContain('data-testid="jg-mobile-record-card-footer-meta"');
    expect(plainText).toContain("王经办 · 2026-12-10 10:00");

    const source = readFileSync(new URL("./JgMobileRecordCard.vue", import.meta.url), "utf8");
    expect(source).toContain("flex: 1 1 0;");
    expect(source).toContain("-webkit-line-clamp: 2;");
    expect(source).toContain("flex: 0 0 auto;");
    expect(source).toContain("max-width: 44%;");
  });
});
