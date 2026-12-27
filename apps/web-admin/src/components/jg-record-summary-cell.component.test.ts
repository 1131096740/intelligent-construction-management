import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it } from "vitest";
import JgRecordSummaryCell from "./JgRecordSummaryCell.vue";

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

async function renderSummaryCell(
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
      return h(JgRecordSummaryCell, props, slots);
    }
  });
  app.use(router);
  app.component("TLink", createPassthroughStub("TLink", "a"));
  return renderToString(app);
}

describe("JgRecordSummaryCell", () => {
  it("renders dual-track title, warning eyebrow, full clickable mono code, subtitle, and gap-separated secondary items without literal middots", async () => {
    const html = await renderSummaryCell(
      {
        title: "支付第 2 期主体钢筋进度款",
        eyebrow: "历史接管期初",
        eyebrowTone: "warning",
        code: "FK-2026-000128",
        codeBusinessType: "payment",
        codeRecordId: "pay-128",
        subtitle: "西山区示范项目",
        secondaryItems: ["主体结构钢筋采购合同", "  ", "—", "主材批次"]
      },
      {
        "eyebrow-extra": () => h("span", { class: "custom-rel" }, "表内采购合同"),
        extra: () => [
          h("span", { class: "plan-ref" }, "来自资金计划：ZJ-2026-01"),
          h("span", { class: "acct-ref" }, "原计划拟出款账户（参考）：建工基本户")
        ]
      }
    );

    expect(html).toContain("jg-record-summary-cell__title");
    expect(html).toContain("支付第 2 期主体钢筋进度款");
    expect(html).toContain("jg-record-summary-cell__eyebrow--warning");
    expect(html).toContain("历史接管期初");
    expect(html).toContain("表内采购合同");
    expect(html).toContain("FK-2026-000128");
    expect(html).toContain('href="/付款管理/pay-128"');
    expect(html).toContain("jg-mono-code");
    expect(html).toContain("西山区示范项目");
    expect(html).toContain("主体结构钢筋采购合同");
    expect(html).toContain("主材批次");
    expect(html).toContain("来自资金计划：ZJ-2026-01");
    expect(html).toContain("原计划拟出款账户（参考）：建工基本户");
    expect(html).not.toContain("·");
  });

  it("supports direct codeTo links with codeNewTab and degrades cleanly to plain mono code when no link props are provided", async () => {
    const linkedHtml = await renderSummaryCell({
      title: "表外施工付款需求",
      eyebrow: "表外",
      eyebrowTone: "primary",
      code: "BW-2026-09",
      codeTo: "/合同工作台/表外对上/ext-9",
      codeNewTab: true
    });
    expect(linkedHtml).toContain("jg-record-summary-cell__eyebrow--primary");
    expect(linkedHtml).toContain('href="/合同工作台/表外对上/ext-9"');
    expect(linkedHtml).toContain('target="_blank"');
    expect(linkedHtml).toContain('rel="noopener noreferrer"');
    expect(linkedHtml).toContain("BW-2026-09");

    const plainHtml = await renderSummaryCell({
      title: "   ",
      code: "FK-PLAIN-001"
    });
    expect(plainHtml).toContain("jg-record-summary-cell__title--muted");
    expect(plainHtml).toContain("—");
    expect(plainHtml).toContain("FK-PLAIN-001");
    expect(plainHtml).not.toContain("<a ");
  });

  it("enforces top alignment, CSS column-gap separation, and tokenized typography in source CSS", () => {
    const source = readFileSync(new URL("./JgRecordSummaryCell.vue", import.meta.url), "utf8");
    expect(source).toContain("vertical-align: top;");
    expect(source).toContain("column-gap: var(--jg-space-sm);");
    expect(source).toContain("font-size: var(--jg-font-size-body);");
    expect(source).toContain("font-size: var(--jg-font-size-meta);");
    expect(source).not.toContain("word-break: break-all");
    expect(source).not.toContain("word-break: break-word");
  });
});
