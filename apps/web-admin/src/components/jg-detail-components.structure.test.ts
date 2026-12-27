import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import { createMobileShellHeaderController, mobileShellHeaderKey } from "../lib/mobile-shell-header";
import JgDetailHeader from "./JgDetailHeader.vue";
import JgPageHeader from "./JgPageHeader.vue";
import { toJgStatusTagView } from "./jg-status-tag.config";

function source(name: string) {
  return readFileSync(new URL(`./${name}.vue`, import.meta.url), "utf8");
}

function contractDetailSource() {
  return readFileSync(
    new URL("../pages/contracts/ContractDetailPage.vue", import.meta.url),
    "utf8"
  );
}

const PassthroughStub = defineComponent({
  inheritAttrs: false,
  setup(_props, { slots }) {
    return () => h("span", slots.default?.());
  }
});

describe("Jg detail component compatibility layer", () => {
  it("normalizes an empty status label without changing its semantic tone", () => {
    expect(toJgStatusTagView("  ", "warning")).toEqual({
      label: "—",
      tone: "warning"
    });
  });

  it("keeps shared components constrained to their existing TDesign business adapters", () => {
    expect(source("JgDetailHeader")).toContain("jg-detail-header");
    expect(source("JgPageHeader")).toContain("jg-page-header");
    expect(source("JgTaskCard")).toContain("BusinessActionPanel");
    expect(source("ApprovalTimeline")).toContain("approval-timeline");
    expect(source("JgAttachmentPanel")).toContain("EvidenceFileCards");
    expect(source("JgDetailTabs")).toContain("position: sticky");
    expect(source("JgDetailTabs")).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset));"
    );
    expect(source("JgDetailTabs")).toContain("z-index: var(--jg-z-summary-bar);");
    expect(source("JgDetailTabs")).toContain("top: 0;");
    expect(source("JgDetailTabs")).toContain("overflow-x: auto");
    expect(source("JgStatusTag")).toContain("<t-tag");
  });

  it("supports JgDetailHeader V2 single-root two-zone layout, dot status, JgAmount KPI dock, and 48px teleported sticky bar without $attrs spread", async () => {
    const headerSource = source("JgDetailHeader");
    expect(headerSource).toContain("IntersectionObserver");
    expect(headerSource).toContain("rootMargin:");
    expect(headerSource).toContain('<Teleport to="body">');
    expect(headerSource).toContain("position: fixed;");
    expect(headerSource).toContain("min-height: 48px;");
    expect(headerSource).toContain("box-shadow: var(--jg-shadow-sticky);");
    expect(headerSource).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset, 0px));"
    );
    expect(headerSource).toContain("z-index: var(--jg-z-sticky-bar);");
    expect(headerSource).toContain("background: var(--jg-color-bg-muted);");
    expect(headerSource).toContain("column-gap: var(--jg-space-xxl);");
    expect(headerSource).not.toContain("border-inline-start:");
    expect(headerSource).not.toContain("$attrs");
    expect(headerSource).not.toContain("inheritAttrs: false");

    const app = createSSRApp(JgDetailHeader, {
      class: "expense-claim-detail__header",
      businessCode: "FK-2026-088",
      title: "钢材采购合同 · 5月材料结算付款申请",
      subtitle: "按当期已生效结算单 80% 申请进度款",
      status: "审批中",
      statusTone: "primary",
      statusVariant: "dot",
      owner: "李经办",
      currentNode: "总经理审批",
      nextStep: "等待付款审批",
      collapsible: true,
      eyebrowItems: ["昆明示范项目", "合同 HT-2026-018"],
      partyFacts: [
        { label: "甲方", value: "云南滇中建工集团有限公司" },
        { label: "乙方（收款方）", value: "云南滇中建工建材供应链管理有限责任公司昆明分公司" }
      ],
      kpiItems: [
        {
          label: "本次申请金额",
          cents: "25600000",
          subtitle: "人民币大写：贰拾伍万陆仟元整",
          isHero: true
        },
        { label: "已实付", cents: "0" },
        { label: "待付余额", cents: "25600000" },
        { label: "红字冲回", cents: "abc", value: "−¥1,200.50" }
      ]
    });
    app.component("TButton", PassthroughStub);
    app.component("TTooltip", PassthroughStub);
    app.component("TTag", PassthroughStub);
    const html = await renderToString(app);

    expect(html.trim().startsWith("<header")).toBe(true);
    expect(html).toContain("expense-claim-detail__header");
    expect(html).toContain("jg-detail-header");
    expect(html).toContain("昆明示范项目");
    expect(html).toContain("合同 HT-2026-018");
    expect(html).toContain("按当期已生效结算单 80% 申请进度款");
    expect(html).toContain('data-variant="dot"');
    expect(html).toContain("云南滇中建工建材供应链管理有限责任公司昆明分公司");
    expect(html).toContain("jg-detail-header__kpi-dock");
    expect(html).toContain("jg-amount__fraction");
    expect(html).toContain("人民币大写：贰拾伍万陆仟元整");
    expect(html).toContain("待付余额");
    expect(html).toContain("1,200");
    expect(html).toContain(".50");
  });

  it("uses core detail components in the contract detail page without fake task cards or raw fetch", () => {
    const source = contractDetailSource();
    for (const component of [
      "JgDetailHeader",
      "JgDetailTabs",
      "ApprovalProgressPanel",
      "JgAttachmentPanel"
    ]) {
      expect(source).toContain(`<${component}`);
      expect(source).toContain(`import ${component}`);
    }
    expect(source).not.toContain("<JgTaskCard");
    expect(source).toContain("fetchContractDetail");
    expect(source).not.toContain("fetch(");
  });

  it("wires JgPageHeader and JgDetailHeader into mobile shell header with mobile sr-only rules, keep-all title wrapping, and card shadow token", async () => {
    const pageHeaderSource = source("JgPageHeader");
    expect(pageHeaderSource).toContain("useMobileShellHeader");
    expect(pageHeaderSource).toContain("jg-page-header--sr-only-mobile");
    expect(pageHeaderSource).toContain(".jg-page-header h1");
    expect(pageHeaderSource).toContain("clip-path: inset(50%);");
    expect(pageHeaderSource).toContain(".jg-page-header__back");

    const detailHeaderSource = source("JgDetailHeader");
    expect(detailHeaderSource).toContain("useMobileShellHeader");
    expect(detailHeaderSource).toContain("word-break: keep-all;");
    expect(detailHeaderSource).toContain("box-shadow: var(--jg-shadow-card);");
    expect(detailHeaderSource).toContain("border: var(--jg-border-width-base) solid var(--jg-color-border-surface);");
    expect(detailHeaderSource).toContain('"当前待办"');
    expect(detailHeaderSource).not.toContain('"当前节点"');

    // Null-safety guard for runtime null/undefined subtitle, eyebrowItems, and partyFacts
    const nullSafeApp = createSSRApp(JgDetailHeader, {
      businessCode: "HT-NULL-1",
      title: "空值兜底详情页头",
      status: "草稿",
      owner: "经办人",
      currentNode: "待提交",
      nextStep: "补全后提交",
      subtitle: null as unknown as string,
      eyebrowItems: [null as unknown as string, "示例项目", undefined as unknown as string],
      partyFacts: [
        { label: "甲方", value: null as unknown as string },
        { label: "乙方", value: "云南钢材公司" }
      ]
    });
    nullSafeApp.component("TButton", PassthroughStub);
    nullSafeApp.component("TTooltip", PassthroughStub);
    nullSafeApp.component("TTag", PassthroughStub);
    const nullSafeHtml = await renderToString(nullSafeApp);
    expect(nullSafeHtml).toContain("示例项目");
    expect(nullSafeHtml).toContain("云南钢材公司");
    expect(nullSafeHtml).toContain("当前待办");

    const controller = createMobileShellHeaderController();
    const pageApp = createSSRApp(JgPageHeader, {
      title: "集团资金池与项目内部银行总表",
      subtitle: "实时核对各公司账户余额",
      backTo: "/资金账户",
      backLabel: "返回资金账户"
    });
    pageApp.provide(mobileShellHeaderKey, controller);
    pageApp.component("TButton", PassthroughStub);
    pageApp.component("TTooltip", PassthroughStub);
    pageApp.component("TPopup", PassthroughStub);
    await renderToString(pageApp);
    expect(controller.current.value).toMatchObject({
      title: "集团资金池与项目内部银行总表",
      backTo: "/资金账户",
      backLabel: "返回资金账户",
      hasBack: true
    });
  });
});
