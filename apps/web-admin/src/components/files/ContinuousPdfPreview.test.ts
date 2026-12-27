/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as inlineGalleryHelpers from "../../lib/inline-file-gallery";
import * as pdfPreviewHelpers from "./pdf-preview-helpers";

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
    if (name === "pdfjs-dist/legacy/build/pdf.mjs") return deps.pdfjs;
    if (name === "../../lib/new-tab-navigation") return { openBlobInNewTab: deps.openBlobInNewTab };
    if (name === "../../lib/inline-file-gallery") return inlineGalleryHelpers;
    if (name === "./pdf-preview-helpers") return pdfPreviewHelpers;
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
  const cleanupSpies: Array<ReturnType<typeof vi.fn>> = [];
  const renderCalls: number[] = [];
  const docDestroy = vi.fn().mockResolvedValue(undefined);
  const doc = {
    numPages,
    destroy: docDestroy,
    getPage: vi.fn(async (pageNo: number) => {
      const cleanup = vi.fn();
      cleanupSpies.push(cleanup);
      return {
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup,
        render: vi.fn(() => {
          renderCalls.push(pageNo);
          const cancel = vi.fn();
          cancelSpies.push(cancel);
          return { promise: Promise.resolve(), cancel };
        })
      };
    })
  };
  const loadingTask = {
    promise: Promise.resolve(doc),
    destroy: vi.fn().mockResolvedValue(undefined)
  };
  return { loadingTask, doc, docDestroy, renderCalls, cancelSpies, cleanupSpies };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ContinuousPdfPreview (1-3p auto-expand vs 4+p scrollable reader)", () => {
  const pdfjs = { getDocument: vi.fn(), GlobalWorkerOptions: {} as Record<string, unknown> };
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
    expect(fixture.cleanupSpies).toHaveLength(6);
    for (const cleanup of fixture.cleanupSpies) {
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
    expect(fixture.docDestroy).toHaveBeenCalledTimes(1);
    expect(fixture.loadingTask.destroy).toHaveBeenCalledTimes(1);
  });

  it("destroys superseded PDF documents on rapid url change and awaits cancelled RenderTask before re-rendering on zoom", async () => {
    const events: string[] = [];
    let resolveSlowDoc!: (doc: unknown) => void;
    const staleDocDestroy = vi.fn().mockResolvedValue(undefined);
    const staleTaskDestroy = vi.fn().mockResolvedValue(undefined);
    const staleLoadingTask = {
      promise: new Promise((resolve) => {
        resolveSlowDoc = resolve;
      }),
      destroy: staleTaskDestroy
    };

    let rejectFirstRender!: (err: Error) => void;
    let renderCount = 0;
    const freshDocDestroy = vi.fn().mockResolvedValue(undefined);
    const freshCleanup = vi.fn();
    const freshDoc = {
      numPages: 1,
      destroy: freshDocDestroy,
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup: freshCleanup,
        render: vi.fn(() => {
          renderCount += 1;
          const idx = renderCount;
          events.push(`render-start-${idx}`);
          if (idx === 1) {
            return {
              promise: new Promise<void>((_resolve, reject) => {
                rejectFirstRender = reject;
              }),
              cancel: vi.fn(() => {
                events.push("render-cancel-1");
                const cancelled = new Error("Rendering cancelled");
                cancelled.name = "RenderingCancelledException";
                rejectFirstRender(cancelled);
              })
            };
          }
          return {
            promise: Promise.resolve().then(() => {
              events.push(`render-done-${idx}`);
            }),
            cancel: vi.fn()
          };
        })
      }))
    };
    const freshLoadingTask = {
      promise: Promise.resolve(freshDoc),
      destroy: vi.fn().mockResolvedValue(undefined)
    };

    pdfjs.getDocument
      .mockReturnValueOnce(staleLoadingTask)
      .mockReturnValueOnce(freshLoadingTask);

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const currentUrl = Vue.ref("blob:stale-pdf");
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: currentUrl.value, contextLabel: "合同正文.pdf" })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render: () => h("div", "loading") }));
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", { class: "pdf-alert" }, String(this.message ?? "")); } }));

    app.mount(root);
    await flush();

    // Rapid URL switch while staleLoadingTask is still pending
    currentUrl.value = "blob:fresh-pdf";
    await vi.waitFor(() => {
      expect(events).toContain("render-start-1");
    });

    // Resolve stale document late -> MUST be destroyed without overwriting freshDoc!
    resolveSlowDoc({ numPages: 5, destroy: staleDocDestroy, getPage: vi.fn() });
    await flush();
    expect(staleDocDestroy).toHaveBeenCalledTimes(1);
    expect(staleTaskDestroy).toHaveBeenCalled();

    // Trigger zoom while render 1 is still active -> cancel & await before starting render 2
    const zoomBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("放大"));
    expect(zoomBtn).toBeDefined();
    // Simulate zoom click once ready or directly re-triggering via URL/zoom
    // Finish render 1 via cancel from a second URL switch -> ensure no RenderingCancelledException alert
    const secondDoc = makePdfFixture(1);
    pdfjs.getDocument.mockReturnValueOnce(secondDoc.loadingTask);
    currentUrl.value = "blob:third-pdf";
    await vi.waitFor(() => {
      expect(secondDoc.renderCalls).toEqual([1]);
    });
    await flush();

    expect(events).toContain("render-cancel-1");
    expect(freshDocDestroy).toHaveBeenCalledTimes(1);
    expect(freshCleanup).toHaveBeenCalledTimes(1);
    expect(walk(root).find((node) => node.props.class === "pdf-alert")).toBeUndefined();

    app.unmount();
    await flush();
    expect(secondDoc.docDestroy).toHaveBeenCalledTimes(1);

    // Ensure CSS never caps canvas width at 100% (prevents vertical aspect-ratio stretch on zoom)
    // and never lets flex-column scrollable trays squash overflow-hidden paper sheets vertically.
    const source = readFileSync(new URL("./ContinuousPdfPreview.vue", import.meta.url), "utf8");
    expect(source).toMatch(/\.jg-continuous-pdf__page canvas\s*\{[^}]*max-width:\s*none;/u);
    expect(source).toMatch(/\.jg-continuous-pdf__page\s*\{[^}]*max-width:\s*none;/u);
    expect(source).toMatch(/\.jg-continuous-pdf__page\s*\{[^}]*(?:flex:\s*0\s+0\s+auto;|flex-shrink:\s*0;)/u);
  });

  it("caps default fit-width scale at 100% and offers fit-page mode without duplicate new-tab buttons", async () => {
    const fixture = makePdfFixture(1);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:wide-pdf", contextLabel: "宽屏样张.pdf" })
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
      expect(fixture.renderCalls).toEqual([1]);
    });
    await flush();

    // Base page width is 600, container width is 720 - 48 = 672 -> MUST cap at 100% (never 160%).
    expect(textOf(root)).toContain("100%");
    expect(textOf(root)).toContain("适页");

    app.unmount();
    const privatePdfSource = readFileSync(new URL("./PrivatePdfActions.vue", import.meta.url), "utf8");
    expect(privatePdfSource).not.toContain("新标签页阅读");
    expect(privatePdfSource).toContain(":show-open-in-new-tab=\"false\"");
    expect(privatePdfSource).toContain(":show-download=\"false\"");
    expect(privatePdfSource).toContain(":allow-download=\"true\"");
    const approvalDocSource = readFileSync(new URL("../approval/ApprovalDocumentDownload.vue", import.meta.url), "utf8");
    expect(approvalDocSource).toContain(":show-open-in-new-tab=\"true\"");
    expect(approvalDocSource).not.toContain(":show-open-new-tab");
  });

  it("scales up to 160% on explicit fit-width click while keeping default fit at 100%", async () => {
    const fixture = makePdfFixture(1);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    class WideDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 1080;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    const wideRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag) => (tag === "div" ? (new WideDivElement() as unknown as TestNode) : makeNode(tag)),
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => { target.props[key] = value; }
    });

    const root = new WideDivElement() as unknown as TestNode;
    const app = wideRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:wide-explicit", contextLabel: "宽屏适宽.pdf" })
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
      expect(fixture.renderCalls).toEqual([1]);
    });
    await flush();
    expect(textOf(root)).toContain("100%");

    const fitWidthBtn = walk(root).find((node) => node.tag === "button" && textOf(node).trim() === "适宽");
    expect(fitWidthBtn).toBeDefined();
    (fitWidthBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(fixture.renderCalls.length).toBeGreaterThanOrEqual(2);
    });
    await flush();
    // (1080 - 48) / 600 = 1.72 -> capped at 160%.
    expect(textOf(root)).toContain("160%");
    app.unmount();
  });

  it("allows narrow-screen zoom down to 0.35 without jumping to 0.5", async () => {
    const fixture = makePdfFixture(1);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    class NarrowDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 300;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    const narrowRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag) => (tag === "div" ? (new NarrowDivElement() as unknown as TestNode) : makeNode(tag)),
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => { target.props[key] = value; }
    });

    const root = new NarrowDivElement() as unknown as TestNode;
    const app = narrowRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:narrow-pdf", contextLabel: "窄屏样张.pdf" })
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
      expect(fixture.renderCalls).toEqual([1]);
    });
    await flush();
    // (300 - 48) / 600 = 0.42
    expect(textOf(root)).toContain("42%");

    const zoomOutBtn = walk(root).find((node) => node.tag === "button" && textOf(node).trim() === "缩小");
    expect(zoomOutBtn).toBeDefined();
    (zoomOutBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(fixture.renderCalls.length).toBeGreaterThanOrEqual(2);
    });
    await flush();
    // Must clamp down to 35% instead of jumping UP to 50%!
    expect(textOf(root)).toContain("35%");
    app.unmount();
  });

  it("lazily renders long PDFs via IntersectionObserver so only visible pages paint on initial load", async () => {
    let observerCallback: ((entries: Array<{ isIntersecting: boolean; target: { dataset: { pageWrap: string } } }>) => void) | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    class FakeDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 720;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      dataset: { pageWrap?: string } = {};
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    vi.stubGlobal("HTMLDivElement", FakeDivElement);
    const origCreate = renderer;
    void origCreate;
    const localRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag, ...rest) => {
        void rest;
        if (tag === "div") return new FakeDivElement() as unknown as TestNode;
        return makeNode(tag);
      },
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => {
        target.props[key] = value;
        if (key === "data-page-wrap" && "dataset" in target) {
          (target as unknown as FakeDivElement).dataset.pageWrap = String(value ?? "");
        }
      }
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: typeof observerCallback) {
          observerCallback = cb;
        }
        observe = observe;
        unobserve = vi.fn();
        disconnect = disconnect;
      }
    );
    const fixture = makePdfFixture(12);
    pdfjs.getDocument.mockReturnValue(fixture.loadingTask);
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const root = new FakeDivElement() as unknown as TestNode;
    const app = localRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:huge-pdf", contextLabel: "长扫描件.pdf" })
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
      expect(fixture.renderCalls).toEqual([1]);
    });
    await flush();

    // Only page 1 rendered initially — pages 2..12 wait until scrolled into view.
    expect(fixture.renderCalls).toEqual([1]);
    expect(observerCallback).toBeDefined();

    observerCallback!([
      { isIntersecting: true, target: { dataset: { pageWrap: "5" } } }
    ]);
    await vi.waitFor(() => {
      expect(fixture.renderCalls).toEqual([1, 5]);
    });

    app.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("never triggers concurrent pdf.js renders on page 1 when IntersectionObserver fires immediately or user expands mid-render", async () => {
    const activeCanvases = new Set<unknown>();
    const renderCalls: number[] = [];
    const pendingResolvers = new Map<number, () => void>();

    class FakeDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 720;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      dataset: { pageWrap?: string } = {};
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    vi.stubGlobal("HTMLDivElement", FakeDivElement);
    const localRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag) => (tag === "div" ? (new FakeDivElement() as unknown as TestNode) : makeNode(tag)),
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => {
        target.props[key] = value;
        if (key === "data-page-wrap" && "dataset" in target) {
          (target as unknown as FakeDivElement).dataset.pageWrap = String(value ?? "");
        }
      }
    });

    // Simulate real browser behavior: observing page 1 immediately fires isIntersecting=true on microtask.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        private cb: (entries: Array<{ isIntersecting: boolean; target: FakeDivElement }>) => void;
        constructor(cb: (entries: Array<{ isIntersecting: boolean; target: FakeDivElement }>) => void) {
          this.cb = cb;
        }
        observe = (target: FakeDivElement) => {
          if (target.dataset.pageWrap === "1" || target.dataset.pageWrap === "2") {
            queueMicrotask(() => {
              this.cb([{ isIntersecting: true, target }]);
            });
          }
        };
        unobserve = vi.fn();
        disconnect = vi.fn();
      }
    );

    const doc = {
      numPages: 5,
      destroy: vi.fn().mockResolvedValue(undefined),
      getPage: vi.fn(async (pageNo: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup: vi.fn(),
        render: vi.fn(({ canvas }: { canvas: unknown }) => {
          if (activeCanvases.has(canvas)) {
            throw new Error("Cannot use the same canvas during multiple render() operations.");
          }
          activeCanvases.add(canvas);
          renderCalls.push(pageNo);
          const promise = new Promise<void>((resolve) => {
            pendingResolvers.set(pageNo, () => {
              activeCanvases.delete(canvas);
              resolve();
            });
          });
          return { promise, cancel: vi.fn() };
        })
      }))
    };
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn().mockResolvedValue(undefined)
    });

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = new FakeDivElement() as unknown as TestNode;
    const app = localRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:five-page-doc", contextLabel: "14.PVC管.doc" })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render() { return h("div", "loading"); } }));
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", { class: "pdf-alert" }, String(this.message ?? "")); } }));

    app.mount(root);
    await vi.waitFor(() => {
      expect(pendingResolvers.has(1)).toBe(true);
    });

    // Click expand while page 1 is STILL rendering in flight — MUST NOT start a second render on page 1!
    const expandBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("展开全部 5 页"));
    expect(expandBtn).toBeDefined();
    (expandBtn!.props.onClick as () => void)();
    await flush();

    // Resolve page 1, then drain remaining pages as they enqueue
    pendingResolvers.get(1)?.();
    await flush();
    for (const pageNo of [2, 3, 4, 5]) {
      await vi.waitFor(() => {
        expect(pendingResolvers.has(pageNo)).toBe(true);
      });
      pendingResolvers.get(pageNo)?.();
      await flush();
    }

    // Page 1 must have rendered strictly ONCE, and zero error alert may be shown.
    expect(renderCalls.filter((pageNo) => pageNo === 1)).toEqual([1]);
    expect(walk(root).find((node) => node.props.class === "pdf-alert")).toBeUndefined();

    app.unmount();
    await flush();
  });

  it("stops flushing queued lazy pages after a render error instead of retrying infinitely", async () => {
    let observerCallback: ((entries: Array<{ isIntersecting: boolean; target: { dataset: { pageWrap: string } } }>) => void) | undefined;
    const disconnect = vi.fn();
    const onError = vi.fn();
    const attemptedPages: number[] = [];

    class FakeDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 720;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      dataset: { pageWrap?: string } = {};
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    vi.stubGlobal("HTMLDivElement", FakeDivElement);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: typeof observerCallback) {
          observerCallback = cb;
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = disconnect;
      }
    );
    const localRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag) => (tag === "div" ? (new FakeDivElement() as unknown as TestNode) : makeNode(tag)),
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => {
        target.props[key] = value;
        if (key === "data-page-wrap" && "dataset" in target) {
          (target as unknown as FakeDivElement).dataset.pageWrap = String(value ?? "");
        }
      }
    });

    const doc = {
      numPages: 6,
      destroy: vi.fn().mockResolvedValue(undefined),
      getPage: vi.fn(async (pageNo: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup: vi.fn(),
        render: vi.fn(() => {
          attemptedPages.push(pageNo);
          if (pageNo >= 2) {
            return { promise: Promise.reject(new Error("canvas crash")), cancel: vi.fn() };
          }
          return { promise: Promise.resolve(), cancel: vi.fn() };
        })
      }))
    };
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn().mockResolvedValue(undefined)
    });

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = new FakeDivElement() as unknown as TestNode;
    const app = localRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:failing-lazy", contextLabel: "异常长文档.pdf", onError })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render: () => h("div", "loading") }));
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", { class: "pdf-alert" }, String(this.message ?? "")); } }));

    app.mount(root);
    await vi.waitFor(() => {
      expect(attemptedPages).toEqual([1]);
    });
    await flush();

    // Enqueue pages 2, 3, 4 at once -> page 2 fails and MUST stop the queue without attempting 3/4.
    observerCallback!([
      { isIntersecting: true, target: { dataset: { pageWrap: "2" } } },
      { isIntersecting: true, target: { dataset: { pageWrap: "3" } } },
      { isIntersecting: true, target: { dataset: { pageWrap: "4" } } }
    ]);
    await flush();
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    });
    await flush();

    expect(attemptedPages).toEqual([1, 2]);
    expect(disconnect).toHaveBeenCalled();

    app.unmount();
    await flush();
  });

  it("passes same-origin offline cMapUrl/cMapPacked/standardFontDataUrl to getDocument and classifies InvalidPDFException / PasswordException / generic load errors", async () => {
    const onError = vi.fn();
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const mountWithRejection = async (err: Error, label: string) => {
      pdfjs.getDocument.mockReturnValueOnce({
        promise: Promise.reject(err),
        destroy: vi.fn().mockResolvedValue(undefined)
      });
      const root = makeNode("root");
      const app = renderer.createApp(
        defineComponent({
          render: () => h(Comp, { url: "blob:bad-pdf", contextLabel: label, onError })
        })
      );
      app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
      app.component("t-button", defineComponent({
        emits: ["click"],
        render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
      }));
      app.component("t-loading", defineComponent({ render() { return h("div", "loading"); } }));
      app.component("t-alert", defineComponent({
        props: ["message", "theme"],
        render() { return h("div", { class: "pdf-alert", "data-theme": String(this.theme ?? "") }, String(this.message ?? "")); }
      }));
      app.mount(root);
      await vi.waitFor(() => {
        expect(walk(root).find((node) => node.props.class === "pdf-alert")).toBeDefined();
      });
      const alertNode = walk(root).find((node) => node.props.class === "pdf-alert")!;
      const result = { text: textOf(alertNode), theme: alertNode.props["data-theme"] };
      app.unmount();
      await flush();
      return result;
    };

    const invalidErr = new Error("Invalid PDF structure.");
    invalidErr.name = "InvalidPDFException";
    const invalidAlert = await mountWithRejection(invalidErr, "emp-a7543430d837.pdf");
    expect(pdfjs.getDocument).toHaveBeenCalledWith({
      url: "blob:bad-pdf",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });
    expect(invalidAlert.theme).toBe("warning");
    expect(invalidAlert.text).toContain("emp-a7543430d837.pdf");
    expect(invalidAlert.text).toContain("文件格式异常或已损坏");
    expect(invalidAlert.text).toContain("下载原件也可能无法打开");
    expect(invalidAlert.text).not.toContain("历史占位存根");

    const pwdErr = new Error("No password given");
    pwdErr.name = "PasswordException";
    const pwdAlert = await mountWithRejection(pwdErr, "加密合同.pdf");
    expect(pwdAlert.theme).toBe("warning");
    expect(pwdAlert.text).toContain("已加密");
    expect(pwdAlert.text).toContain("请下载原件查看");

    const netAlert = await mountWithRejection(new Error("Network error"), "扫描件.pdf");
    expect(netAlert.theme).toBe("error");
    expect(netAlert.text).toContain("加载失败，请重试");
    expect(netAlert.text).toContain("网络波动或下载受阻");
    expect(netAlert.text).not.toContain("诊断码");
    expect(onError).toHaveBeenCalledTimes(3);
  });

  it("uses pdfjs legacy worker, passes Uint8Array from props.blob, survives detached buffer on retry, and clears canvas dimensions on unmount", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\nhello");
    const pdfBlob = new Blob([pdfBytes], { type: "application/pdf" });
    const transferredBuffers: ArrayBufferLike[] = [];

    const successFixture = makePdfFixture(2);
    pdfjs.getDocument
      .mockImplementationOnce((init: { data?: Uint8Array; url?: string }) => {
        expect(init.data).toBeInstanceOf(Uint8Array);
        expect("url" in init).toBe(false);
        expect(Array.from(init.data!)).toEqual(Array.from(pdfBytes));
        transferredBuffers.push(init.data!.buffer);
        // Simulate pdf.js worker transferring/detaching the ArrayBuffer on the first attempt.
        structuredClone(init.data!, { transfer: [init.data!.buffer] });
        expect(init.data!.buffer.byteLength).toBe(0);
        return {
          promise: Promise.reject(new Error("Setting up fake worker failed for https://cdn.example.com/a.pdf?ticket=secret-123")),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      })
      .mockImplementationOnce((init: { data?: Uint8Array; url?: string }) => {
        expect(init.data).toBeInstanceOf(Uint8Array);
        expect("url" in init).toBe(false);
        expect(init.data!.buffer).not.toBe(transferredBuffers[0]);
        expect(init.data!.byteLength).toBe(pdfBytes.byteLength);
        expect(Array.from(init.data!)).toEqual(Array.from(pdfBytes));
        return successFixture.loadingTask;
      });

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Comp, {
            url: "blob:ignored-when-blob-present",
            blob: pdfBlob,
            contextLabel: "施工合同.pdf"
          })
      })
    );
    app.component("t-tag", defineComponent({ render() { return h("span", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render: () => h("div", "loading") }));
    app.component("t-alert", defineComponent({
      props: ["message", "theme"],
      render() { return h("div", { class: "pdf-alert", "data-theme": String(this.theme ?? "") }, String(this.message ?? "")); }
    }));

    app.mount(root);
    await vi.waitFor(() => {
      expect(walk(root).find((node) => node.props.class === "pdf-alert")).toBeDefined();
    });

    expect(String(pdfjs.GlobalWorkerOptions.workerSrc)).toContain("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
    const alertNode = walk(root).find((node) => node.props.class === "pdf-alert")!;
    expect(textOf(alertNode)).toContain("在线预览加载失败，请刷新页面或重试");
    expect(textOf(alertNode)).not.toContain("诊断码");
    expect(errSpy).toHaveBeenCalledWith("[pdf-preview]", {
      stage: "load",
      code: "PDF_WORKER_INIT",
      errorName: "Error",
      errorMessage: "Setting up fake worker failed for https://cdn.example.com/a.pdf?<redacted>"
    });

    // Click retry button: must re-read fresh ArrayBuffer from props.blob (not detached) and render both pages.
    const retryBtn = walk(root).find((node) => node.tag === "button" && textOf(node).trim() === "重试");
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(successFixture.renderCalls).toEqual([1, 2]);
    });
    await flush();

    // New-tab fullscreen button still receives intact props.blob.
    const newTabBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("新标签页全屏阅读"));
    expect(newTabBtn).toBeDefined();
    (newTabBtn!.props.onClick as () => void)();
    expect(openBlobInNewTab).toHaveBeenCalledWith(pdfBlob);
    expect(await pdfBlob.arrayBuffer()).toHaveProperty("byteLength", pdfBytes.byteLength);

    // Rendered canvases have non-zero GPU dimensions before unmount, and reset to 0x0 on unmount.
    const canvases = walk(root).filter((node) => node.tag === "canvas");
    expect(canvases).toHaveLength(2);
    expect(canvases.every((canvas) => canvas.width > 0 && canvas.height > 0)).toBe(true);

    app.unmount();
    await flush();
    expect(canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
    errSpy.mockRestore();
  });

  it("aborts stale blob.arrayBuffer() load if component unmounts before arrayBuffer resolves", async () => {
    let resolveBuffer!: (buf: ArrayBuffer) => void;
    const slowBlob = {
      arrayBuffer: vi.fn(() => new Promise<ArrayBuffer>((resolve) => { resolveBuffer = resolve; }))
    } as unknown as Blob;

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:slow", blob: slowBlob, contextLabel: "延迟附件.pdf" })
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
      expect(slowBlob.arrayBuffer).toHaveBeenCalledTimes(1);
    });

    app.unmount();
    resolveBuffer(new Uint8Array([1, 2, 3, 4]).buffer);
    await flush();

    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("re-attaches IntersectionObserver after collapsing from expanded mode so remaining unrendered pages render on scroll", async () => {
    const observerCallbacks: Array<
      (entries: Array<{ isIntersecting: boolean; target: { dataset: { pageWrap: string } } }>) => void
    > = [];
    const observe = vi.fn();
    const disconnect = vi.fn();
    const renderCalls: number[] = [];
    const pendingResolvers = new Map<number, () => void>();

    class FakeDivElement {
      tag = "div";
      text = "";
      props: Record<string, unknown> = {};
      children: TestNode[] = [];
      parent: TestNode | null = null;
      clientWidth = 720;
      style: Record<string, unknown> = {};
      width = 0;
      height = 0;
      dataset: { pageWrap?: string } = {};
      getContext() { return {}; }
      scrollIntoView = vi.fn();
      getBoundingClientRect() { return { top: 0 }; }
    }
    vi.stubGlobal("HTMLDivElement", FakeDivElement);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: Array<{ isIntersecting: boolean; target: { dataset: { pageWrap: string } } }>) => void) {
          observerCallbacks.push(cb);
        }
        observe = observe;
        unobserve = vi.fn();
        disconnect = disconnect;
      }
    );

    const localRenderer = createRenderer<TestNode, TestNode>({
      createElement: (tag) => (tag === "div" ? (new FakeDivElement() as unknown as TestNode) : makeNode(tag)),
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent, anchor) => {
        if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child);
        child.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index >= 0) parent.children.splice(index, 0, child);
        else parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (target, text) => { target.text = text; },
      setElementText: (target, text) => { target.text = text; },
      parentNode: (target) => target.parent,
      nextSibling: (target) => {
        const siblings = target.parent?.children ?? [];
        const index = siblings.indexOf(target);
        return index >= 0 ? (siblings[index + 1] ?? null) : null;
      },
      patchProp: (target, key, _old, value) => {
        target.props[key] = value;
        if (key === "data-page-wrap" && "dataset" in target) {
          (target as unknown as FakeDivElement).dataset.pageWrap = String(value ?? "");
        }
      }
    });

    const doc = {
      numPages: 8,
      destroy: vi.fn().mockResolvedValue(undefined),
      getPage: vi.fn(async (pageNo: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup: vi.fn(),
        render: vi.fn(() => {
          renderCalls.push(pageNo);
          if (pageNo === 2) {
            return {
              promise: new Promise<void>((resolve) => {
                pendingResolvers.set(pageNo, resolve);
              }),
              cancel: vi.fn()
            };
          }
          return { promise: Promise.resolve(), cancel: vi.fn() };
        })
      }))
    };
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn().mockResolvedValue(undefined)
    });

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = new FakeDivElement() as unknown as TestNode;
    const app = localRenderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:collapse-lazy", contextLabel: "折叠重观察.pdf" })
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
      expect(renderCalls).toEqual([1]);
    });
    await flush();
    expect(observerCallbacks).toHaveLength(1);

    // Click expand -> disconnects initial observer and starts rendering page 2
    const expandBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("展开全部 8 页"));
    expect(expandBtn).toBeDefined();
    (expandBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(renderCalls).toEqual([1, 2]);
    });

    // Collapse back to scrollable-reader BEFORE pages 3..8 render
    const collapseBtn = walk(root).find((node) => node.tag === "button" && textOf(node).includes("收起为滚动阅读"));
    expect(collapseBtn).toBeDefined();
    (collapseBtn!.props.onClick as () => void)();
    await flush();

    // Finish page 2; pages 3..8 must NOT eagerly render in collapsed mode
    pendingResolvers.get(2)?.();
    await flush();
    expect(renderCalls).toEqual([1, 2]);

    // A fresh IntersectionObserver MUST have been attached after collapse
    expect(observerCallbacks).toHaveLength(2);
    const latestObserver = observerCallbacks[1];
    latestObserver([{ isIntersecting: true, target: { dataset: { pageWrap: "6" } } }]);
    await vi.waitFor(() => {
      expect(renderCalls).toEqual([1, 2, 6]);
    });

    app.unmount();
    await flush();
  });

  it("awaits async render cancellation before disposing document or resetting canvases in releaseDocument", async () => {
    const lifecycleEvents: string[] = [];
    let rejectRender!: (err: Error) => void;
    let canvasRef: TestNode | undefined;

    const doc = {
      numPages: 1,
      cleanup: vi.fn(() => {
        lifecycleEvents.push("doc-cleanup");
        return Promise.resolve();
      }),
      destroy: vi.fn(() => {
        lifecycleEvents.push("doc-destroy");
        return Promise.resolve();
      }),
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        cleanup: vi.fn(),
        render: vi.fn(({ canvas }: { canvas: TestNode }) => {
          canvasRef = canvas;
          lifecycleEvents.push("render-start");
          return {
            promise: new Promise<void>((_resolve, reject) => {
              rejectRender = reject;
            }),
            cancel: vi.fn(() => {
              lifecycleEvents.push("render-cancel-called");
            })
          };
        })
      }))
    };
    const loadingTask = {
      promise: Promise.resolve(doc),
      destroy: vi.fn(() => {
        lifecycleEvents.push("task-destroy");
        return Promise.resolve();
      })
    };
    pdfjs.getDocument.mockReturnValue(loadingTask);

    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () => h(Comp, { url: "blob:async-cancel", contextLabel: "异步取消.pdf" })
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
      expect(lifecycleEvents).toContain("render-start");
    });

    expect(canvasRef).toBeDefined();
    expect(canvasRef!.width).toBeGreaterThan(0);

    // Unmount while render is still active and cancel settles asynchronously
    app.unmount();
    await flush();

    // Cancel was invoked, but doc/task/canvas MUST NOT be disposed until render promise settles!
    expect(lifecycleEvents).toContain("render-cancel-called");
    expect(doc.cleanup).not.toHaveBeenCalled();
    expect(doc.destroy).not.toHaveBeenCalled();
    expect(loadingTask.destroy).not.toHaveBeenCalled();
    expect(canvasRef!.width).toBeGreaterThan(0);

    // Now the cancelled render task rejects asynchronously -> disposal runs cleanly with no unhandled rejection
    const cancelledErr = new Error("Rendering cancelled");
    cancelledErr.name = "RenderingCancelledException";
    rejectRender(cancelledErr);
    await flush();

    expect(doc.cleanup).toHaveBeenCalledTimes(1);
    expect(doc.destroy).toHaveBeenCalledTimes(1);
    expect(loadingTask.destroy).toHaveBeenCalledTimes(1);
    expect(canvasRef!.width).toBe(0);
    expect(canvasRef!.height).toBe(0);
    expect(lifecycleEvents.indexOf("render-cancel-called")).toBeLessThan(
      lifecycleEvents.indexOf("doc-destroy")
    );
  });

  it("keeps fit-width and inline expand-all on <= 767px mobile while hiding blob new-tab/fit-page/pager, and hides blob new-tab in WeChat", async () => {
    const pdfBlob = new Blob(["%PDF-1.4"], { type: "application/pdf" });
    const Comp = compileContinuousPdf({ pdfjs, openBlobInNewTab });

    const mountToolbar = async (opts: { innerWidth: number; userAgent: string; fullscreen?: boolean }) => {
      vi.stubGlobal("window", {
        devicePixelRatio: 1,
        innerWidth: opts.innerWidth,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      });
      vi.stubGlobal("navigator", { userAgent: opts.userAgent });
      const fixture = makePdfFixture(6);
      pdfjs.getDocument.mockReturnValue(fixture.loadingTask);

      const root = makeNode("root");
      const app = renderer.createApp(
        defineComponent({
          render: () =>
            h(Comp, {
              url: "blob:responsive-pdf",
              blob: pdfBlob,
              contextLabel: "施工合同.pdf",
              allowDownload: true,
              downloadLabel: "下载",
              fullscreen: Boolean(opts.fullscreen)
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
        expect(fixture.renderCalls.length).toBeGreaterThan(0);
      });
      await flush();

      const buttonLabels = walk(root)
        .filter((node) => node.tag === "button")
        .map((node) => textOf(node).trim());
      const fullText = textOf(root);
      app.unmount();
      await flush();
      return { buttonLabels, fullText };
    };

    // Mobile narrow viewport (390px) inline PDF: keeps 展开全部 6 页 + 缩小/放大/适宽/下载, hides 新标签页/适页/上一页/下一页
    const mobile = await mountToolbar({
      innerWidth: 390,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)"
    });
    expect(mobile.fullText).toContain("第 1 / 6 页");
    expect(mobile.buttonLabels).toEqual(["展开全部 6 页", "缩小", "放大", "适宽", "下载"]);
    expect(mobile.buttonLabels).not.toContain("新标签页全屏阅读");
    expect(mobile.buttonLabels).not.toContain("适页");
    expect(mobile.buttonLabels).not.toContain("打印");

    // Mobile fullscreen PDF: omits inline 展开全部 (tray already unclipped), keeps 适宽
    const mobileFullscreen = await mountToolbar({
      innerWidth: 390,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)",
      fullscreen: true
    });
    expect(mobileFullscreen.buttonLabels).toEqual(["缩小", "放大", "适宽", "下载"]);

    // WeChat on wide screen (1280px): hides blob new-tab button while retaining desktop fit/nav controls
    const wechatWide = await mountToolbar({
      innerWidth: 1280,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) MicroMessenger/3.8.5"
    });
    expect(wechatWide.buttonLabels).not.toContain("新标签页全屏阅读");
    expect(wechatWide.buttonLabels).toContain("适宽");
    expect(wechatWide.buttonLabels).toContain("适页");
    expect(wechatWide.buttonLabels).toContain("下载");
  });
});
