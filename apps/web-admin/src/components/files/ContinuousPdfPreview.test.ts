/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as inlineGalleryHelpers from "../../lib/inline-file-gallery";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  clientWidth: number;
  style: Record<string, unknown>;
  width: number;
  height: number;
  getContext: () => object;
  scrollIntoView: () => void;
  getBoundingClientRect: () => { top: number };
}

class FakeCanvasElement {
  tag = "canvas";
  text = "";
  props: Record<string, unknown> = {};
  children: TestNode[] = [];
  parent: TestNode | null = null;
  clientWidth = 720;
  style: Record<string, unknown> = {};
  width = 0;
  height = 0;
  getContext() {
    return {};
  }
  scrollIntoView = vi.fn();
  getBoundingClientRect() {
    return { top: 0 };
  }
}

const makeNode = (tag: string, text = ""): TestNode => {
  if (tag === "canvas") {
    return new FakeCanvasElement() as unknown as TestNode;
  }
  return {
    tag,
    text,
    props: {},
    children: [],
    parent: null,
    clientWidth: 720,
    style: {},
    width: 0,
    height: 0,
    getContext: () => ({}),
    scrollIntoView: vi.fn(),
    getBoundingClientRect: () => ({ top: 0 })
  };
};

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) {
      parent.children.splice(index, 0, child);
    } else {
      parent.children.push(child);
    }
  },
  remove: (child) => {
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
  },
  parentNode: (target) => target.parent,
  nextSibling: (target) => {
    const siblings = target.parent?.children ?? [];
    const index = siblings.indexOf(target);
    return index >= 0 ? (siblings[index + 1] ?? null) : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function walk(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(walk)];
}

function textOf(node: TestNode): string {
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function compileContinuousPdf(deps: {
  pdfjs: { getDocument: ReturnType<typeof vi.fn>; GlobalWorkerOptions: Record<string, unknown> };
  openBlobInNewTab: ReturnType<typeof vi.fn>;
}): Vue.Component {
  const source = readFileSync(new URL("./ContinuousPdfPreview.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "ContinuousPdfPreview.vue" });
  const script = compileScript(descriptor, { id: "continuous-pdf-preview-test", inlineTemplate: true });
  const compiled = ts.transpileModule(
    script.content.replaceAll("import.meta.url", JSON.stringify(import.meta.url)),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  ).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "pdfjs-dist") return deps.pdfjs;
    if (name === "../../lib/new-tab-navigation") return { openBlobInNewTab: deps.openBlobInNewTab };
    if (name === "../../lib/inline-file-gallery") return inlineGalleryHelpers;
    if (name === "../JgNavIcon.vue") {
      return {
        __esModule: true,
        default: defineComponent({ render: () => h("span", { class: "jg-nav-icon-stub" }) })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function makePdfFixture(numPages: number) {
  const cancelSpies: Array<ReturnType<typeof vi.fn>> = [];
  const renderCalls: number[] = [];
  const doc = {
    numPages,
    getPage: vi.fn(async (pageNo: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
      render: vi.fn(() => {
        renderCalls.push(pageNo);
        const cancel = vi.fn();
        cancelSpies.push(cancel);
        return { promise: Promise.resolve(), cancel };
      })
    }))
  };
  const loadingTask = {
    promise: Promise.resolve(doc),
    destroy: vi.fn().mockResolvedValue(undefined)
  };
  return { loadingTask, doc, renderCalls, cancelSpies };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ContinuousPdfPreview (1-3p auto-expand vs 4+p scrollable reader)", () => {
  const pdfjs = { getDocument: vi.fn(), GlobalWorkerOptions: {} };
  const openBlobInNewTab = vi.fn();

  beforeEach(() => {
    pdfjs.getDocument.mockReset();
    openBlobInNewTab.mockReset();
    vi.stubGlobal("HTMLCanvasElement", FakeCanvasElement);
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("auto-expands 1-3 page PDFs inline without a scrollable container cap", async () => {
    const fixture = makePdfFixture(3);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:short-pdf", contextLabel: "结算单.pdf" })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render: () => h("div", "loading") }));
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", String(this.message ?? "")); } }));

    app.mount(root);
    await vi.waitFor(() => {
      expect(fixture.renderCalls).toEqual([1, 2, 3]);
    });
    await flush();

    const section = walk(root).find((node) => node.tag === "section");
    expect(section?.props["data-pdf-mode"]).toBe("inline-all");
    expect(section?.props["data-page-count"]).toBe(3);
    expect(textOf(root)).toContain("共 3 页");
    expect(textOf(root)).not.toContain("展开全部");

    app.unmount();
    await flush();
    expect(fixture.loadingTask.destroy).toHaveBeenCalledTimes(1);
  });

  it("renders 4+ page PDFs in scrollable reader with page indicator, expand toggle, and new-tab fullscreen button", async () => {
    const fixture = makePdfFixture(6);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const pdfBlob = new Blob(["%PDF-1.4"], { type: "application/pdf" });
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Comp, {
            url: "blob:long-pdf",
            blob: pdfBlob,
            contextLabel: "施工总包合同.pdf"
          })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render: () => h("div", "loading") }));
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", String(this.message ?? "")); } }));

    app.mount(root);
    await vi.waitFor(() => {
      expect(fixture.renderCalls).toEqual([1, 2, 3, 4, 5, 6]);
    });
    await flush();

    const section = walk(root).find((node) => node.tag === "section");
    expect(section?.props["data-pdf-mode"]).toBe("scrollable-reader");
    expect(textOf(root)).toContain("第 1 / 6 页");

    const expandBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("展开全部 6 页"));
    expect(expandBtn).toBeDefined();
    (expandBtn!.props.onClick as () => void)();
    await flush();
    expect(section?.props["data-pdf-mode"]).toBe("inline-all");

    const newTabBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("新标签页全屏阅读"));
    expect(newTabBtn).toBeDefined();
    (newTabBtn!.props.onClick as () => void)();
    expect(openBlobInNewTab).toHaveBeenCalledWith(pdfBlob);

    app.unmount();
    await flush();
    expect(fixture.loadingTask.destroy).toHaveBeenCalledTimes(1);
  });
});
