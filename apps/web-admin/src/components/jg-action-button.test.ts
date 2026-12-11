import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function compileClientSfc(relativeFile: string): Vue.Component {
  const { descriptor } = parse(readFileSync(new URL(relativeFile, import.meta.url), "utf8"));
  const compiledScript = compileScript(descriptor, { id: relativeFile, inlineTemplate: true });
  const js = ts.transpileModule(compiledScript.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const JgActionButtonClient = compileClientSfc("./JgActionButton.vue");

function findNodes(root: TestNode, predicate: (node: TestNode) => boolean): TestNode[] {
  const result = predicate(root) ? [root] : [];
  for (const child of root.children) {
    result.push(...findNodes(child, predicate));
  }
  return result;
}

const TTooltipStub = defineComponent({
  name: "TTooltip",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-tooltip", attrs, slots.default?.());
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-button", attrs, [slots.icon?.(), slots.default?.(), slots.suffix?.()]);
  }
});

function mountButton(props: Record<string, unknown>, label = "确认提交") {
  const root = makeNode("root");
  const app = renderer.createApp({
    render: () => h(JgActionButtonClient, props, { default: () => label })
  });
  app.component("TTooltip", TTooltipStub);
  app.component("TButton", TButtonStub);
  app.mount(root);
  return { root, app };
}

describe("JgActionButton disabled transparency & touch targets", () => {
  it("wraps disabled buttons with disabledReason in a focusable tooltip that responds to hover and keyboard focus", async () => {
    const onClick = vi.fn();
    const { root, app } = mountButton({
      theme: "primary",
      disabled: true,
      disabledReason: "请先完成合同归档确认",
      onClick
    });

    const tooltip = findNodes(root, (n) => n.tag === "t-tooltip")[0];
    expect(tooltip).toBeDefined();
    expect(tooltip.props.content).toBe("请先完成合同归档确认");
    expect(tooltip.props.visible).toBe(false);

    const wrap = findNodes(
      root,
      (n) => n.tag === "span" && String(n.props.class ?? "").includes("jg-disabled-btn-wrap")
    )[0];
    expect(wrap).toBeDefined();
    expect(wrap.props.tabindex).toBe("0");
    expect(wrap.props["aria-label"]).toBe("请先完成合同归档确认");

    // Keyboard Tab focus reveals tooltip, blur hides it
    (wrap.props.onFocus as () => void)();
    await nextTick();
    expect(tooltip.props.visible).toBe(true);

    (wrap.props.onBlur as () => void)();
    await nextTick();
    expect(tooltip.props.visible).toBe(false);

    // Mouse hover reveals tooltip, mouseleave hides it
    (wrap.props.onMouseenter as () => void)();
    await nextTick();
    expect(tooltip.props.visible).toBe(true);

    (wrap.props.onMouseleave as () => void)();
    await nextTick();
    expect(tooltip.props.visible).toBe(false);

    expect(onClick).not.toHaveBeenCalled();
    app.unmount();
  });

  it("emits click when enabled and omits tooltip wrapper", () => {
    const onClick = vi.fn();
    const { root, app } = mountButton({
      theme: "primary",
      disabled: false,
      disabledReason: "不应显示",
      onClick
    });

    expect(findNodes(root, (n) => n.tag === "t-tooltip")).toHaveLength(0);
    const btn = findNodes(root, (n) => n.tag === "t-button")[0];
    expect(btn).toBeDefined();
    (btn.props.onClick as (event: MouseEvent) => void)({} as MouseEvent);
    expect(onClick).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it("blocks clicks while loading and omits tooltip when disabledReason is blank", () => {
    const onClick = vi.fn();
    const { root, app } = mountButton({
      loading: true,
      disabled: true,
      disabledReason: "   ",
      onClick
    });

    expect(findNodes(root, (n) => n.tag === "t-tooltip")).toHaveLength(0);
    const btn = findNodes(root, (n) => n.tag === "t-button")[0];
    expect(btn).toBeDefined();
    (btn.props.onClick as (event: MouseEvent) => void)({} as MouseEvent);
    expect(onClick).not.toHaveBeenCalled();
    app.unmount();
  });

  it("enforces >= 44px mobile/coarse touch targets across JgActionButton, JgBusinessHelp, and JgBusinessRecordLink", () => {
    const actionBtn = readFileSync(new URL("./JgActionButton.vue", import.meta.url), "utf8");
    const help = readFileSync(new URL("./JgBusinessHelp.vue", import.meta.url), "utf8");
    const link = readFileSync(new URL("./JgBusinessRecordLink.vue", import.meta.url), "utf8");

    expect(actionBtn).toContain("@media (max-width: 767px), (pointer: coarse)");
    expect(actionBtn).toContain("min-height: 44px");
    expect(help).toContain("@media (max-width: 767px)");
    expect(help).toContain("@media (pointer: coarse)");
    expect(help).toContain("height: 44px");
    expect(link).toContain("@media (max-width: 767px), (pointer: coarse)");
    expect(link).toContain(".jg-business-link--button-text");
    expect(link).toContain("min-height: 44px");
  });
});
