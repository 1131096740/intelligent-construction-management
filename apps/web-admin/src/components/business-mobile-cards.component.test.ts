import * as Vue from "vue";
import { createRenderer, defineComponent, h } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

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

function compileCards(): Vue.Component {
  const source = readFileSync(new URL("./BusinessMobileCards.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "BusinessMobileCards.vue" });
  const script = compileScript(descriptor, { id: "BusinessMobileCards.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const LinkStub = defineComponent({
    props: ["to", "label", "newTab", "appearance"],
    setup(props) {
      return () => h("jg-business-record-link", { ...props });
    }
  });
  const deps: Record<string, unknown> = {
    vue: Vue,
    "./JgBusinessRecordLink.vue": { default: LinkStub }
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

describe("BusinessMobileCards", () => {
  it("defaults newTab to false for same-tab intra-domain navigation and respects explicit newTab=true", () => {
    const Comp = compileCards();
    const items = [
      { id: "1", title: "测试合同", nextAction: "查看详情", to: "/contracts/1" }
    ];

    const defaultRoot = mk("root");
    const defaultApp = renderer.createApp(defineComponent({ render: () => h(Comp, { items }) }));
    defaultApp.component("TEmpty", defineComponent({ render: () => null }));
    defaultApp.component("TTag", defineComponent({ render: () => null }));
    defaultApp.component("TButton", defineComponent({ render: () => null }));
    defaultApp.mount(defaultRoot);
    const defaultLinks = walk(defaultRoot).filter((n) => n.tag === "jg-business-record-link");
    expect(defaultLinks).toHaveLength(2);
    expect(defaultLinks.every((l) => l.props.newTab === false)).toBe(true);
    defaultApp.unmount();

    const optInRoot = mk("root");
    const optInApp = renderer.createApp(defineComponent({ render: () => h(Comp, { items, newTab: true }) }));
    optInApp.component("TEmpty", defineComponent({ render: () => null }));
    optInApp.component("TTag", defineComponent({ render: () => null }));
    optInApp.component("TButton", defineComponent({ render: () => null }));
    optInApp.mount(optInRoot);
    const optInLinks = walk(optInRoot).filter((n) => n.tag === "jg-business-record-link");
    expect(optInLinks.every((l) => l.props.newTab === true)).toBe(true);
    optInApp.unmount();
  });
});
