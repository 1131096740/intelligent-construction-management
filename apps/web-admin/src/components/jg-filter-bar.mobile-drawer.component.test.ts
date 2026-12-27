import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, type Component } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as useCompactViewportMod from "../composables/useCompactViewport";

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
  insert(el, parent, anchor) {
    if (!el || !parent) return;
    el.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx >= 0) {
        parent.children.splice(idx, 0, el);
        return;
      }
    }
    parent.children.push(el);
  },
  remove(el) {
    if (!el || !el.parent) return;
    el.parent.children = el.parent.children.filter((item) => item !== el);
    el.parent = null;
  },
  setText(el, text) { el.text = text; },
  setElementText(el, text) { el.text = text; },
  parentNode: (el) => el?.parent ?? null,
  nextSibling: (el) => {
    if (!el?.parent) return null;
    const idx = el.parent.children.indexOf(el);
    return idx >= 0 ? (el.parent.children[idx + 1] ?? null) : null;
  },
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function walkNodes(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walkNodes)];
}

function textContent(node: StubNode): string {
  if (node.tag === "text") return node.text;
  return node.children.map(textContent).join("");
}

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots["prefix-icon"]?.(),
          slots.default?.(),
          slots.footer?.()
        ]);
    }
  });
}

function compileFilterBarClient(): Component {
  const IconStub = createPassthroughStub("JgNavIcon", "svg");
  const source = readFileSync(new URL("./JgFilterBar.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgFilterBar.vue" });
  const script = compileScript(descriptor, {
    id: "jg_filter_bar_mobile_drawer_test",
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../composables/useCompactViewport") return useCompactViewportMod;
    if (name === "./JgNavIcon.vue") return { default: IconStub };
    throw new Error(`Unexpected JgFilterBar dep: ${name}`);
  }, exports);
  return exports.default as Component;
}

function stubViewport(isMobile: boolean) {
  let listener: ((event: MediaQueryListEvent) => void) | null = null;
  const mql = {
    matches: isMobile,
    media: "(max-width: 767px)",
    addEventListener: (_event: string, fn: (event: MediaQueryListEvent) => void) => {
      listener = fn;
    },
    removeEventListener: vi.fn()
  };
  vi.stubGlobal("window", {
    matchMedia: () => mql
  });
  return {
    setMobile(next: boolean) {
      mql.matches = next;
      listener?.({ matches: next } as MediaQueryListEvent);
    }
  };
}

describe("JgFilterBar mobileDrawer bottom-sheet mode", () => {
  const JgFilterBarClient = compileFilterBarClient();

  beforeEach(() => {
    useCompactViewportMod.resetCompactViewportCacheForTests();
  });

  afterEach(() => {
    useCompactViewportMod.resetCompactViewportCacheForTests();
    vi.unstubAllGlobals();
  });

  it("keeps desktop layout untouched even when mobileDrawer=true on non-compact viewports", () => {
    stubViewport(false);
    const root = mk("root");
    const app = clientRenderer.createApp(
      defineComponent({
        render: () =>
          h(
            JgFilterBarClient,
            {
              filterMode: "server",
              keyword: "HT-01",
              mobileDrawer: true,
              mobileResultCount: 12,
              activeChips: [{ key: "project", label: "项目", valueLabel: "示范项目" }]
            },
            {
              primary: () => h("span", { "data-slot": "primary" }, "项目选择"),
              advanced: () => h("span", { "data-slot": "advanced" }, "日期范围")
            }
          )
      })
    );
    app.component("TInput", createPassthroughStub("TInput", "input"));
    app.component("TButton", createPassthroughStub("TButton", "button"));
    app.component("TTag", createPassthroughStub("TTag", "span"));
    app.component("TCard", createPassthroughStub("TCard", "section"));
    app.component("TDialog", createPassthroughStub("TDialog", "div"));
    app.mount(root);

    const nodes = walkNodes(root);
    expect(nodes.find((n) => n.props["data-testid"] === "jg-filter-bar-mobile-trigger")).toBeUndefined();
    expect(nodes.find((n) => n.props["data-stub"] === "TDialog")).toBeUndefined();
    expect(nodes.find((n) => n.props["data-slot"] === "primary")).toBeDefined();
    app.unmount();
  });

  it("renders 52px mobile search + 筛选(N) trigger, horizontal quick/chip bar, and bottom sheet with reset/confirm on <=767px", async () => {
    const viewport = stubViewport(true);
    const onReset = vi.fn();
    const onSearch = vi.fn();
    const root = mk("root");

    const app = clientRenderer.createApp(
      defineComponent({
        render: () =>
          h(
            JgFilterBarClient,
            {
              filterMode: "server",
              keyword: "钢筋",
              mobileDrawer: true,
              mobileDrawerTitle: "筛选付款记录",
              mobileResultCount: 18,
              activeChips: [
                { key: "keyword", label: "关键词", valueLabel: "钢筋" },
                { key: "project", label: "项目", valueLabel: "示范项目" },
                { key: "status", label: "状态", valueLabel: "审批中" }
              ],
              onReset,
              onSearch
            },
            {
              "mobile-quick": () => h("span", { "data-quick": "true" }, "审批中快捷"),
              primary: () => h("span", { "data-slot": "primary" }, "项目筛选框"),
              advanced: () => h("span", { "data-slot": "advanced" }, "日期筛选框")
            }
          )
      })
    );
    app.component("TInput", createPassthroughStub("TInput", "input"));
    app.component("TButton", createPassthroughStub("TButton", "button"));
    app.component("TTag", createPassthroughStub("TTag", "span"));
    app.component("TCard", createPassthroughStub("TCard", "section"));
    app.component("TDialog", createPassthroughStub("TDialog", "div"));
    app.mount(root);

    let nodes = walkNodes(root);
    const trigger = nodes.find((n) => n.props["data-testid"] === "jg-filter-bar-mobile-trigger");
    expect(trigger).toBeDefined();
    expect(textContent(trigger!).trim()).toBe("筛选 (2)");
    expect(trigger!.props["aria-expanded"]).toBe(false);

    // Quick slot rendered and keyword chip deduplicated from mobile chip strip
    expect(nodes.find((n) => n.props["data-quick"] === "true")).toBeDefined();
    const chips = nodes.filter((n) => n.props["data-stub"] === "TTag");
    expect(chips).toHaveLength(2);

    // Dialog starts closed with attach="body"
    let dialog = nodes.find((n) => n.props["data-stub"] === "TDialog");
    expect(dialog).toBeDefined();
    expect(dialog!.props.visible).toBe(false);
    expect(dialog!.props.attach).toBe("body");
    expect(dialog!.props.header).toBe("筛选付款记录");

    // Click trigger opens bottom filter sheet
    (trigger!.props.onClick as () => void)();
    await nextTick();
    nodes = walkNodes(root);
    dialog = nodes.find((n) => n.props["data-stub"] === "TDialog");
    expect(dialog!.props.visible).toBe(true);

    // Reset button emits reset; Confirm button shows count, closes drawer, and emits search
    const resetBtn = nodes.find((n) => n.props["data-testid"] === "jg-filter-bar-mobile-reset");
    const confirmBtn = nodes.find((n) => n.props["data-testid"] === "jg-filter-bar-mobile-confirm");
    expect(resetBtn).toBeDefined();
    expect(confirmBtn).toBeDefined();
    expect(textContent(confirmBtn!).trim()).toBe("完成（共 18 条）");

    (resetBtn!.props.onClick as () => void)();
    expect(onReset).toHaveBeenCalledTimes(1);

    (confirmBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onSearch).toHaveBeenCalledTimes(1);
    nodes = walkNodes(root);
    dialog = nodes.find((n) => n.props["data-stub"] === "TDialog");
    expect(dialog!.props.visible).toBe(false);

    // Re-open and resize to desktop -> drawer automatically closes
    (trigger!.props.onClick as () => void)();
    await nextTick();
    viewport.setMobile(false);
    await nextTick();
    nodes = walkNodes(root);
    expect(nodes.find((n) => n.props["data-stub"] === "TDialog")).toBeUndefined();

    app.unmount();
  });

  it("enforces bottom-sheet styling, 44px touch targets, and zero banned <t-drawer>", () => {
    const source = readFileSync(new URL("./JgFilterBar.vue", import.meta.url), "utf8");
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).toContain('attach="body"');
    expect(source).toContain("max-height: min(78dvh, 560px);");
    expect(source).toContain("min-height: 44px;");
    expect(source).toContain("overflow-x: auto;");
  });
});
