import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, type Component } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { renderToString } from "vue/server-renderer";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import JgPartyPair, { normalizePartyDisplayValue } from "./JgPartyPair.vue";

type StubNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: StubNode[];
  parent: StubNode | null;
};

const mk = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const clientRenderer = createRenderer<StubNode, StubNode>({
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

function walkNodes(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walkNodes)];
}

function compilePartyPairClient(): Component {
  const source = readFileSync(new URL("./JgPartyPair.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgPartyPair.vue" });
  const script = compileScript(descriptor, {
    id: "jg_party_pair_test",
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected JgPartyPair dep: ${name}`);
  }, exports);
  return exports.default as Component;
}

async function renderPair(props: Record<string, unknown>) {
  const app = createSSRApp({
    render: () => h(JgPartyPair, props)
  });
  return renderToString(app);
}

describe("JgPartyPair", () => {
  it("normalizes empty strings and dash placeholders while preserving explicit values like 待确定", () => {
    expect(normalizePartyDisplayValue(null)).toBe("");
    expect(normalizePartyDisplayValue(undefined)).toBe("");
    expect(normalizePartyDisplayValue("")).toBe("");
    expect(normalizePartyDisplayValue("   ")).toBe("");
    expect(normalizePartyDisplayValue("-")).toBe("");
    expect(normalizePartyDisplayValue("—")).toBe("");
    expect(normalizePartyDisplayValue("待确定")).toBe("待确定");
    expect(normalizePartyDisplayValue("  云南建工总公司  ")).toBe("云南建工总公司");
  });

  it("renders both payer and payee with equal primary prominence and role labels in stack, inline, and detail layouts", async () => {
    for (const layout of ["stack", "inline", "detail"] as const) {
      const html = await renderPair({
        payerName: "云南建工集团有限公司",
        payeeName: "云南昆钢建材供应链股份有限公司昆明分公司",
        payerLabel: "甲方",
        payeeLabel: "乙方",
        payeeSubtext: "尾号 6789",
        layout
      });
      expect(html).toContain(`jg-party-pair--${layout}`);
      expect(html).toContain(`data-layout="${layout}"`);
      expect(html).toContain('data-party-role="payer"');
      expect(html).toContain('data-party-role="payee"');
      expect(html).toContain("甲方");
      expect(html).toContain("云南建工集团有限公司");
      expect(html).toContain("乙方");
      expect(html).toContain("云南昆钢建材供应链股份有限公司昆明分公司");
      expect(html).toContain("尾号 6789");
      // Both sides share the exact same primary name class
      const nameMatches = html.match(/class="jg-party-pair__name"/g) ?? [];
      expect(nameMatches).toHaveLength(2);
      expect(html).not.toContain("→");
      expect(html).not.toContain("<t-tag");
    }
  });

  it("renders single-line emptyText when both sides are empty or dash placeholders", async () => {
    const htmlDefault = await renderPair({
      payerName: "—",
      payeeName: "-"
    });
    expect(htmlDefault).toContain('data-testid="jg-party-pair-empty"');
    expect(htmlDefault).toContain("—");
    expect(htmlDefault).not.toContain('data-party-role="payer"');
    expect(htmlDefault).not.toContain('data-party-role="payee"');

    const htmlCustom = await renderPair({
      payerName: "",
      payeeName: null,
      emptyText: "暂无双方信息"
    });
    expect(htmlCustom).toContain("暂无双方信息");
  });

  it("renders both rows with explicit fallback text when only one side is present or when payerName is 待确定", async () => {
    const onlyPayee = await renderPair({
      payerName: "—",
      payeeName: "顺丰速运有限公司"
    });
    expect(onlyPayee).toContain('data-party-role="payer"');
    expect(onlyPayee).toContain("付款方");
    expect(onlyPayee).toContain("待确定");
    expect(onlyPayee).toContain('data-fallback="true"');
    expect(onlyPayee).toContain('data-party-role="payee"');
    expect(onlyPayee).toContain("收款方");
    expect(onlyPayee).toContain("顺丰速运有限公司");

    const onlyPayerCustomFallback = await renderPair({
      payerName: "云南建工集团有限公司",
      payeeName: "",
      payerLabel: "甲方",
      payeeLabel: "乙方",
      emptyFallback: "未登记"
    });
    expect(onlyPayerCustomFallback).toContain('data-party-role="payer"');
    expect(onlyPayerCustomFallback).toContain("云南建工集团有限公司");
    expect(onlyPayerCustomFallback).toContain('data-party-role="payee"');
    expect(onlyPayerCustomFallback).toContain("乙方");
    expect(onlyPayerCustomFallback).toContain("未登记");

    const pendingPayer = await renderPair({
      payerName: "待确定",
      payeeName: "云南钢材供应有限公司",
      payerLabel: "付款方",
      payeeLabel: "收款方"
    });
    expect(pendingPayer).toContain('data-party-role="payer"');
    expect(pendingPayer).toContain("付款方");
    expect(pendingPayer).toContain("待确定");
    expect(pendingPayer).toContain('data-party-role="payee"');
    expect(pendingPayer).toContain("收款方");
    expect(pendingPayer).toContain("云南钢材供应有限公司");
  });

  it("enforces visual iron rules: primary ink + medium weight on both sides, 12px tertiary role labels, natural wrap, zero tags/arrows/shadows/hardcoded colors", () => {
    const source = readFileSync(new URL("./JgPartyPair.vue", import.meta.url), "utf8");
    const template = source.match(/<template[^>]*>([\s\S]*?)<\/template>/i)?.[1] ?? "";
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

    expect(template).not.toMatch(/<t-tag\b/i);
    expect(template).not.toContain("→");
    expect(style).not.toMatch(/box-shadow\s*:/i);
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(style).not.toMatch(/\brgba?\s*\(/i);
    expect(style).toContain("color: var(--jg-color-text-primary);");
    expect(style).toContain("font-weight: var(--jg-font-weight-medium);");
    expect(style).toContain("overflow-wrap: anywhere;");
    expect(style).toContain("color: var(--jg-color-text-tertiary);");
    expect(style).toContain("font-size: var(--jg-font-size-meta);");
  });

  it("supports layout='compact' with single-line ellipsis, accessible title, fixed-width aligned labels, and click/keyboard expand toggle", async () => {
    const html = await renderPair({
      payerName: "云南建工集团有限公司第一建筑工程分公司",
      payeeName: "云南昆钢建材供应链股份有限公司昆明高新区分公司",
      payerLabel: "甲方",
      payeeLabel: "乙方",
      layout: "compact"
    });
    expect(html).toContain("jg-party-pair--compact");
    expect(html).toContain('data-layout="compact"');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(
      'title="甲方：云南建工集团有限公司第一建筑工程分公司 / 乙方：云南昆钢建材供应链股份有限公司昆明高新区分公司"'
    );

    const JgPartyPairClient = compilePartyPairClient();
    const root = mk("root");
    const app = clientRenderer.createApp(
      defineComponent({
        render: () =>
          h(JgPartyPairClient, {
            payerName: "云南建工集团有限公司第一建筑工程分公司",
            payeeName: "云南昆钢建材供应链股份有限公司昆明高新区分公司",
            layout: "compact"
          })
      })
    );
    app.mount(root);
    const pairNode = walkNodes(root).find((n) => n.props["data-testid"] === "jg-party-pair");
    expect(pairNode).toBeDefined();
    expect(pairNode!.props["data-expanded"]).toBe("false");

    const stopPropagation = vi.fn();
    (pairNode!.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation });
    await Vue.nextTick();
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(pairNode!.props["data-expanded"]).toBe("true");
    expect(pairNode!.props["aria-expanded"]).toBe("true");

    const preventDefault = vi.fn();
    (pairNode!.props.onKeydown as (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void)({
      key: "Enter",
      preventDefault,
      stopPropagation
    });
    await Vue.nextTick();
    expect(pairNode!.props["data-expanded"]).toBe("false");
    app.unmount();

    const source = readFileSync(new URL("./JgPartyPair.vue", import.meta.url), "utf8");
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    expect(style).toContain(".jg-party-pair--compact");
    expect(style).toContain("text-overflow: ellipsis;");
    expect(style).toContain("white-space: nowrap;");
    expect(style).not.toMatch(/box-shadow\s*:/i);
  });

  it("adapts compact label column width for long labels like 付款/承担方 and 收款/报销人 without hardcoded 3.2em overlap", async () => {
    const html = await renderPair({
      payerName: "昆明市西山区市政建设工程有限公司",
      payeeName: "李建国",
      payerLabel: "付款/承担方",
      payeeLabel: "收款/报销人",
      payeeSubtext: "尾号 4321",
      layout: "compact"
    });
    expect(html).toContain("jg-party-pair--compact");
    expect(html).toContain('data-layout="compact"');
    expect(html).toContain("付款/承担方");
    expect(html).toContain("昆明市西山区市政建设工程有限公司");
    expect(html).toContain("收款/报销人");
    expect(html).toContain("李建国");
    expect(html).toContain("尾号 4321");
    expect(html).toContain(
      'title="付款/承担方：昆明市西山区市政建设工程有限公司 / 收款/报销人：李建国 尾号 4321"'
    );

    const source = readFileSync(new URL("./JgPartyPair.vue", import.meta.url), "utf8");
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    expect(style).toContain("display: grid;");
    expect(style).toContain("grid-template-columns: minmax(3.2em, max-content) minmax(0, 1fr);");
    expect(style).toContain("display: contents;");
    expect(style).toContain("grid-column: 1 / -1;");
    expect(style).toContain("min-width: 3.2em;");
    expect(style).not.toMatch(/(?:^|[^\w-])width\s*:\s*3\.2em\b/);
    expect(style).not.toMatch(/\bflex\s*:\s*0\s+0\s+3\.2em\b/);
    expect(style).toMatch(/\.jg-party-pair--compact:not\(\.is-expanded\)\s+\.jg-party-pair__name\s*\{[^}]*min-width:\s*0;/);
    expect(style).toMatch(/\.jg-party-pair--compact:not\(\.is-expanded\)\s+\.jg-party-pair__value\s*\{[^}]*overflow:\s*hidden;/);
    expect(style).toContain("white-space: normal;");
    expect(style).toContain("overflow-wrap: anywhere;");
  });

  it("omits empty side without fallback when allowSingleSide is enabled for unilateral records", async () => {
    const html = await renderPair({
      payerName: null,
      payeeName: "昆明宏达五金建材经营部",
      payeeLabel: "供应商",
      allowSingleSide: true
    });
    expect(html).not.toContain('data-party-role="payer"');
    expect(html).not.toContain("待确定");
    expect(html).toContain('data-party-role="payee"');
    expect(html).toContain("供应商");
    expect(html).toContain("昆明宏达五金建材经营部");
  });
});
