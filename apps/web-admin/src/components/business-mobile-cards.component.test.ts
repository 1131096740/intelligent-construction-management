import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, type Component } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as jgAmountConfig from "./jg-amount.config";
import * as jgStatusTagConfig from "./jg-status-tag.config";
import BusinessMobileCards, {
  mapBusinessMobileCardFacts,
  parseBusinessMobileCardAmount,
  type BusinessMobileCard
} from "./BusinessMobileCards.vue";

type StubNode = {
  tag: string;
  text: string;
  style: Record<string, string>;
  props: Record<string, unknown>;
  children: StubNode[];
  parent: StubNode | null;
};

const mk = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  style: {},
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (text) => mk("text", text),
  createComment: (text) => mk("comment", text),
  insert(el, parent) {
    el.parent = parent;
    parent.children.push(el);
  },
  remove(el) {
    if (el.parent) el.parent.children = el.parent.children.filter((item) => item !== el);
  },
  setText(el, text) { el.text = text; },
  setElementText(el, text) { el.text = text; },
  parentNode: (el) => el.parent,
  nextSibling: () => null,
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

function compileClientSfc(
  relativeFile: string,
  resolveDep?: (name: string) => unknown
): Record<string, unknown> {
  const source = readFileSync(new URL(relativeFile, import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: relativeFile });
  const script = compileScript(descriptor, {
    id: relativeFile.replace(/[^a-zA-Z0-9_-]/g, "_"),
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (resolveDep) return resolveDep(name);
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports;
}

function compileBusinessMobileCardsClient(): Component {
  const LinkStub = createPassthroughStub("JgBusinessRecordLink", "a");
  const CopyTextStub = createPassthroughStub("JgCopyText", "span");
  const JgAmountMod = compileClientSfc("./JgAmount.vue", (name) => {
    if (name === "./jg-amount.config") return jgAmountConfig;
    if (name === "./JgCopyText.vue") return { default: CopyTextStub };
    throw new Error(`Unexpected JgAmount dep: ${name}`);
  });
  const JgStatusTagMod = compileClientSfc("./JgStatusTag.vue", (name) => {
    if (name === "./jg-status-tag.config") return jgStatusTagConfig;
    throw new Error(`Unexpected JgStatusTag dep: ${name}`);
  });
  const JgPartyPairMod = compileClientSfc("./JgPartyPair.vue");
  const JgMobileRecordCardMod = compileClientSfc("./JgMobileRecordCard.vue", (name) => {
    if (name === "./JgAmount.vue") return JgAmountMod;
    if (name === "./JgBusinessRecordLink.vue") return { default: LinkStub };
    if (name === "./JgPartyPair.vue") return JgPartyPairMod;
    if (name === "./JgStatusTag.vue") return JgStatusTagMod;
    throw new Error(`Unexpected JgMobileRecordCard dep: ${name}`);
  });
  const BusinessMobileCardsMod = compileClientSfc("./BusinessMobileCards.vue", (name) => {
    if (name === "./JgBusinessRecordLink.vue") return { default: LinkStub };
    if (name === "./JgMobileRecordCard.vue") return JgMobileRecordCardMod;
    throw new Error(`Unexpected BusinessMobileCards dep: ${name}`);
  });
  return BusinessMobileCardsMod.default as Component;
}

async function renderCardsHtml(
  props: {
    items: BusinessMobileCard[];
    loading?: boolean;
    emptyText?: string;
    newTab?: boolean;
  },
  slots: Record<string, (slotProps: { item: BusinessMobileCard }) => unknown> = {}
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { render: () => h("div") } }]
  });
  await router.push("/");
  await router.isReady();

  const app = createSSRApp({
    render() {
      return h(BusinessMobileCards, props, slots);
    }
  });
  app.use(router);
  app.component("TEmpty", createPassthroughStub("TEmpty", "div"));
  app.component("TTag", createPassthroughStub("TTag", "span"));
  app.component("TTooltip", createPassthroughStub("TTooltip", "span"));
  app.component("TLink", createPassthroughStub("TLink", "a"));
  app.component("TButton", createPassthroughStub("TButton", "button"));
  return renderToString(app);
}

describe("BusinessMobileCards", () => {
  it("defaults newTab to false for same-tab intra-domain navigation and respects explicit newTab=true", async () => {
    const items: BusinessMobileCard[] = [
      { id: "1", title: "测试合同", nextAction: "查看详情", to: "/contracts/1" }
    ];

    const defaultHtml = await renderCardsHtml({ items });
    expect(defaultHtml).toContain('class="jg-mobile-record-card business-mobile-card"');
    const defaultAnchors = defaultHtml.match(/<a\b[^>]*href="\/contracts\/1"[^>]*>/g) ?? [];
    expect(defaultAnchors).toHaveLength(2);
    expect(defaultAnchors.every((tag) => !tag.includes('target="_blank"'))).toBe(true);

    const optInHtml = await renderCardsHtml({ items, newTab: true });
    const optInAnchors = optInHtml.match(/<a\b[^>]*href="\/contracts\/1"[^>]*>/g) ?? [];
    expect(optInAnchors).toHaveLength(2);
    expect(optInAnchors.every((tag) => tag.includes('target="_blank"'))).toBe(true);
  });

  it("parses preformatted, labeled, signed, yuan-suffix, and fallback amounts across all 17 callers", () => {
    expect(parseBusinessMobileCardAmount("¥120,000.00")).toEqual({
      amount: "120,000.00",
      amountLabel: "",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount("-¥5,000.00")).toEqual({
      amount: "-5,000.00",
      amountLabel: "",
      amountPrefix: "¥",
      amountTone: "outflow"
    });
    expect(parseBusinessMobileCardAmount("+¥100,000.00")).toEqual({
      amount: "100,000.00",
      amountLabel: "",
      amountPrefix: "+¥",
      amountTone: "inflow"
    });
    expect(parseBusinessMobileCardAmount("流入 ¥88,000.00")).toEqual({
      amount: "88,000.00",
      amountLabel: "流入",
      amountPrefix: "¥",
      amountTone: "inflow"
    });
    expect(parseBusinessMobileCardAmount("流出 ¥32,000.00")).toEqual({
      amount: "32,000.00",
      amountLabel: "流出",
      amountPrefix: "¥",
      amountTone: "outflow"
    });
    expect(parseBusinessMobileCardAmount("审批金额 ¥12,000.00")).toEqual({
      amount: "12,000.00",
      amountLabel: "审批金额",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount("表内 ¥100,000.00")).toEqual({
      amount: "100,000.00",
      amountLabel: "表内",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount("申请 ¥500.00")).toEqual({
      amount: "500.00",
      amountLabel: "申请",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount("12,345.67 元")).toEqual({
      amount: "12,345.67",
      amountLabel: "",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount("预计金额待明确")).toEqual({
      amount: "预计金额待明确",
      amountLabel: "",
      amountPrefix: "¥",
      amountTone: "neutral"
    });
    expect(parseBusinessMobileCardAmount(undefined)).toBeNull();
  });

  it("maps currency facts to full-width JgAmount facts and preserves selection/actions slots with primary action", async () => {
    const facts = mapBusinessMobileCardFacts([
      { label: "经办人", value: "王经办" },
      { label: "应付", value: "¥1,200,000.00" },
      { label: "退回原因", value: "缺少签字附件" }
    ]);
    expect(facts[0]).toMatchObject({ label: "经办人", value: "王经办", fullWidth: false });
    expect(facts[1]).toMatchObject({ label: "应付", amount: "1,200,000.00", amountPrefix: "¥" });
    expect(facts[2]).toMatchObject({ label: "退回原因", value: "缺少签字附件", fullWidth: true });

    const html = await renderCardsHtml(
      {
        items: [
          {
            id: "row-1",
            title: "零星钢筋付款",
            code: "LXFK-2026-001",
            meta: "GC-001 · 西山区项目",
            status: "审批中",
            tone: "primary",
            amount: "审批金额 ¥12,000.00",
            facts: [
              { label: "应付", value: "¥12,000.00" },
              { label: "经办人", value: "陈经办" }
            ],
            nextAction: "查看原单",
            to: "/payments/row-1"
          }
        ]
      },
      {
        selection: ({ item }) => h("input", { type: "checkbox", "data-id": item.id }),
        actions: ({ item }) => h("span", { class: "extra-slot-action" }, `快捷-${item.id}`)
      }
    );

    const plainText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("jg-mobile-record-card business-mobile-card");
    expect(html).toContain("jg-amount--size-summary");
    expect(html).toContain("jg-mobile-record-card__fact--money");
    expect(html).toContain('data-id="row-1"');
    expect(html).toContain("快捷-row-1");
    expect(html).toContain("查看原单");
    expect(plainText).toContain("审批金额");
    expect(plainText).toContain("¥12,000.00");
  });

  it("emits open on title and footer button click when item.to is omitted and keeps a single button per article", () => {
    const BusinessMobileCardsClient = compileBusinessMobileCardsClient();
    const onOpen = vi.fn();
    const root = mk("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(BusinessMobileCardsClient, {
            items: [
              {
                id: "claim-9",
                title: "差旅报销申请",
                amount: "申请 ¥860.00",
                nextAction: "查看详情"
              }
            ],
            onOpen
          })
      })
    );
    app.component("TEmpty", createPassthroughStub("TEmpty", "div"));
    app.component("TTag", createPassthroughStub("TTag", "span"));
    app.component("TTooltip", createPassthroughStub("TTooltip", "span"));
    app.component("TLink", createPassthroughStub("TLink", "a"));
    app.component("TButton", createPassthroughStub("TButton", "button"));
    app.mount(root);

    const nodes = walk(root);
    const buttons = nodes.filter((node) => node.tag === "button");
    expect(buttons).toHaveLength(1);
    (buttons[0].props.onClick as (() => void) | undefined)?.();
    expect(onOpen).toHaveBeenCalledWith("claim-9");

    const titleTrigger = nodes.find(
      (node) => node.props.class === "business-mobile-card__title-trigger"
    );
    expect(titleTrigger).toBeDefined();
    (titleTrigger!.props.onClick as (() => void) | undefined)?.();
    expect(onOpen).toHaveBeenCalledTimes(2);
    app.unmount();
  });

  it("renders loading status and empty state cleanly", async () => {
    const loadingHtml = await renderCardsHtml({ items: [], loading: true });
    expect(loadingHtml).toContain("正在读取记录，请稍候…");

    const emptyHtml = await renderCardsHtml({ items: [], loading: false, emptyText: "暂无记录" });
    expect(emptyHtml).toContain("暂无记录");
  });
});
