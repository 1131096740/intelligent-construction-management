/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import LedgerColumnSettings, { type LedgerColumnSettingOption } from "./LedgerColumnSettings.vue";
import { moveVisibleColumnInOrder } from "./jg-ledger-table.config";

function attachClientRender(component: Record<string, unknown>, sfcUrl: URL) {
  if (typeof component.render === "function") return;
  const filename = fileURLToPath(sfcUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({
    source: descriptor.template?.content ?? "",
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings }
  });
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: { render?: unknown } = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

attachClientRender(
  LedgerColumnSettings as unknown as Record<string, unknown>,
  new URL("./LedgerColumnSettings.vue", import.meta.url)
);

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

const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx !== -1) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (!child) return;
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
    target.children = [];
  },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

function registerTDesignStubs(app: ReturnType<typeof testRenderer.createApp>) {
  app.provide(ssrContextKey, { modules: new Set() });
  const createStub = (name: string) =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        return () =>
          h(name, attrs, [slots.default?.(), slots.content?.()]);
      }
    });

  app.component("TButton", createStub("TButton"));
  app.component("TCheckbox", createStub("TCheckbox"));
  app.component("TInputNumber", createStub("TInputNumber"));
  app.component("TPopup", createStub("TPopup"));
}

const COLUMNS: LedgerColumnSettingOption[] = [
  { key: "code", label: "单号", required: true, defaultWidth: 150, fixed: "left" },
  { key: "hiddenA", label: "隐藏列A", defaultWidth: 120 },
  { key: "hiddenB", label: "隐藏列B", defaultWidth: 120 },
  { key: "project", label: "项目名称", defaultWidth: 280 },
  { key: "summary", label: "事由", defaultWidth: 360 }
];

describe("LedgerColumnSettings", () => {
  it("swaps adjacent visible columns across hidden columns in a single move", async () => {
    expect(
      moveVisibleColumnInOrder(
        ["code", "hiddenA", "hiddenB", "project", "summary"],
        ["code", "project", "summary"],
        "project",
        -1
      )
    ).toEqual(["project", "hiddenA", "hiddenB", "code", "summary"]);

    const onOrder = vi.fn();
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(LedgerColumnSettings, {
          columns: COLUMNS,
          visibleColumnKeys: ["code", "project", "summary"],
          columnOrder: ["code", "hiddenA", "hiddenB", "project", "summary"],
          columnWidths: {},
          "onUpdate:columnOrder": onOrder
        })
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const listItems = findNodes(container, (node) => node.tag === "li");
    expect(listItems).toHaveLength(3);
    expect(collectText(listItems[0])).toContain("单号");
    expect(collectText(listItems[1])).toContain("项目名称");
    expect(collectText(listItems[2])).toContain("事由");

    const moveUpBtn = findNodes(
      listItems[1],
      (node) => node.tag === "TButton" && collectText(node).trim() === "上移"
    )[0];
    expect(moveUpBtn).toBeTruthy();
    (moveUpBtn.props.onClick as () => void)();
    expect(onOrder).toHaveBeenCalledWith(["project", "hiddenA", "hiddenB", "code", "summary"]);
  });

  it("keeps required columns visible in both checkboxes and ordered list even if omitted from visibleColumnKeys", async () => {
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(LedgerColumnSettings, {
          columns: COLUMNS,
          visibleColumnKeys: ["project"],
          columnOrder: ["code", "project", "summary"],
          columnWidths: {}
        })
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const checkboxes = findNodes(container, (node) => node.tag === "TCheckbox");
    const codeCheckbox = checkboxes.find((node) => collectText(node).includes("单号"));
    expect(codeCheckbox?.props.checked).toBe(true);
    expect(codeCheckbox?.props.disabled).toBe(true);

    const listItems = findNodes(container, (node) => node.tag === "li");
    expect(listItems.map((li) => collectText(li))).toEqual([
      expect.stringContaining("单号"),
      expect.stringContaining("项目名称")
    ]);
  });

  it("supports width up to 800px, shows defaultWidth placeholder, and clears custom width on empty input", async () => {
    const onWidths = vi.fn();
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(LedgerColumnSettings, {
          columns: COLUMNS,
          visibleColumnKeys: ["code", "project", "summary"],
          columnOrder: ["code", "project", "summary"],
          columnWidths: { project: 300 },
          "onUpdate:columnWidths": onWidths
        })
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const inputs = findNodes(container, (node) => node.tag === "TInputNumber");
    expect(inputs).toHaveLength(3);
    expect(inputs[0].props.max).toBe(800);
    expect(inputs[0].props.placeholder).toBe("150");
    expect(inputs[2].props.placeholder).toBe("360");

    (inputs[2].props.onChange as (val: number | string) => void)(760);
    expect(onWidths).toHaveBeenLastCalledWith({ project: 300, summary: 760 });

    (inputs[2].props.onChange as (val: number | string) => void)(1200);
    expect(onWidths).toHaveBeenLastCalledWith({ project: 300, summary: 800 });

    (inputs[1].props.onChange as (val: number | string) => void)("");
    expect(onWidths).toHaveBeenLastCalledWith({});
  });

  it("renders self-contained popover trigger and built-in reset button when triggerMode is popover", async () => {
    const onReset = vi.fn();
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(LedgerColumnSettings, {
          triggerMode: "popover",
          columns: COLUMNS,
          visibleColumnKeys: ["code", "project"],
          columnOrder: ["code", "project", "summary"],
          columnWidths: {},
          onReset
        })
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const popups = findNodes(container, (node) => node.tag === "TPopup");
    expect(popups).toHaveLength(1);
    expect(popups[0].props.attach).toBe("body");
    expect(popups[0].props["z-index"]).toBeUndefined();
    expect(popups[0].props["popper-options"]).toBeTruthy();

    const buttons = findNodes(container, (node) => node.tag === "TButton");
    const triggerBtn = buttons.find((node) => collectText(node).trim() === "列设置");
    const resetBtn = buttons.find((node) => collectText(node).trim() === "恢复默认");
    const closeBtn = buttons.find((node) => collectText(node).trim() === "关闭");
    expect(triggerBtn).toBeTruthy();
    expect(resetBtn).toBeTruthy();
    expect(closeBtn).toBeTruthy();

    (resetBtn!.props.onClick as () => void)();
    expect(onReset).toHaveBeenCalledTimes(1);

    const sfcSource = readFileSync(
      fileURLToPath(new URL("./LedgerColumnSettings.vue", import.meta.url)),
      "utf8"
    );
    expect(sfcSource).toContain("useFocusTrap");
    expect(sfcSource).toContain('role="dialog"');
    expect(sfcSource).not.toContain('aria-modal="true"');
    expect(sfcSource).not.toContain("returnFocusRef");
    expect(sfcSource).toContain("focusTrap.deactivate(false)");
    expect(sfcSource).toContain('placement="bottom-right"');
    expect(sfcSource).toMatch(/name:\s*"flip",\s*enabled:\s*true/);
    expect(sfcSource).toContain("top: 64");
    expect(sfcSource).toContain("bottom: 16");
    expect(sfcSource).toContain("var(--jg-visible-height, 100dvh)");
    expect(sfcSource).toContain("min-height: 44px;");
  });
});
