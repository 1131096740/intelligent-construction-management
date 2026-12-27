/* eslint-disable vue/one-component-per-file */
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { parse, compileScript } from "vue/compiler-sfc";
import ts from "typescript";
import { readFileSync } from "node:fs";
import * as pdfPreviewHelpers from "./pdf-preview-helpers";

const pdf = { getDocument: vi.fn(), GlobalWorkerOptions: {} };
// Vitest's default SFC import is SSR-compiled; compile the real client setup/render for lifecycle events.
const { descriptor } = parse(readFileSync(new URL("./LayoutPdfPreview.vue", import.meta.url), "utf8"));
const client = compileScript(descriptor, { id: "layout-preview-lifecycle", inlineTemplate: true });
const compiled = ts.transpileModule(client.content.replaceAll("import.meta.url", JSON.stringify(import.meta.url)), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;
const exports = {} as { default: Vue.Component };
new Function("require", "exports", compiled)((name: string) => {
  if (name === "vue") return Vue;
  if (name === "pdfjs-dist/legacy/build/pdf.mjs") return pdf;
  if (name === "./pdf-preview-helpers") return pdfPreviewHelpers;
  throw new Error(`Unexpected preview dependency: ${name}`);
}, exports);
const LayoutPdfPreview = exports.default;

type Node = { tag: string; text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null;
  clientWidth: number; style: Record<string, unknown>; width: number; height: number; getContext: () => object };
const node = (tag: string, text = ""): Node => ({ tag, text, props: {}, children: [], parent: null,
  clientWidth: 600, style: {}, width: 0, height: 0, getContext: () => ({}) });
const renderer = createRenderer<Node, Node>({
  createElement: node, createText: (text) => node("text", text), createComment: (text) => node("comment", text),
  insert: (child, parent) => { child.parent = parent; parent.children.push(child); },
  remove: (child) => { if (child.parent) child.parent.children = child.parent.children.filter((value) => value !== child); },
  setText: (target, text) => { target.text = text; }, setElementText: (target, text) => { target.text = text; },
  parentNode: (target) => target.parent, nextSibling: () => null,
  patchProp: (target, key, _previous, value) => { target.props[key] = value; }
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function documentFixture(delayText: boolean) {
  const text = deferred<{ items: Array<{ str: string }> }>();
  const rendering = deferred<void>();
  const task = { promise: rendering.promise, cancel: vi.fn(() => rendering.reject(new Error("RenderingCancelledException"))) };
  const page = { getViewport: () => ({ width: 600, height: 800 }),
    render: vi.fn(() => task), getTextContent: () => text.promise };
  const document = { numPages: 2, getPage: vi.fn().mockResolvedValue(page) };
  const loading = { promise: Promise.resolve(document), destroy: vi.fn().mockResolvedValue(undefined) };
  if (!delayText) { text.resolve({ items: [{ str: "新文件样张正文" }] }); rendering.resolve(); }
  return { text, task, page, loading };
}
const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).forEach((fn) => fn()); vi.unstubAllGlobals(); vi.resetAllMocks(); });
async function flush() { await nextTick(); await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); }

describe("样张预览关闭与文件切换", () => {
  it.each(["关闭", "切换"])("读取文字期间%s，取消渲染不得留下未处理拒绝", async (action) => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const first = documentFixture(true), second = documentFixture(false);
    pdf.getDocument.mockReturnValueOnce(first.loading as never).mockReturnValueOnce(second.loading as never);
    const url = ref("blob:first");
    const root = node("root");
    const app = renderer.createApp(defineComponent({ setup: () => () => h(LayoutPdfPreview, { url: url.value }) }));
    app.component("TButton", defineComponent({ setup: (_props, { slots }) => () => h("button", slots.default?.()) }));
    app.component("TAlert", defineComponent({ setup: () => () => h("aside") }));
    app.mount(root);
    let mounted = true;
    cleanup.push(() => { if (mounted) app.unmount(); });
    await vi.waitFor(() => expect(first.page.render).toHaveBeenCalledOnce());
    if (action === "关闭") { app.unmount(); mounted = false; }
    else url.value = "blob:second";
    await flush();
    expect(first.task.cancel).toHaveBeenCalled();
    expect(first.loading.destroy).toHaveBeenCalledOnce();
    first.text.resolve({ items: [{ str: "旧文件延迟文字" }] });
    await flush();
    if (action === "切换") {
      expect(second.page.render).toHaveBeenCalledOnce();
      const renderedText = (value: Node): string => value.text + value.children.map(renderedText).join("");
      expect(renderedText(root)).toContain("新文件样张正文");
      expect(renderedText(root)).not.toContain("旧文件延迟文字");
    }
  });

  it("passes offline same-origin CMap/standard font options and classifies InvalidPDFException / PasswordException", async () => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const mountWithError = async (err: Error, label: string) => {
      pdf.getDocument.mockReturnValueOnce({
        promise: Promise.reject(err),
        destroy: vi.fn().mockResolvedValue(undefined)
      });
      const root = node("root");
      const app = renderer.createApp(
        defineComponent({ setup: () => () => h(LayoutPdfPreview, { url: "blob:sample", contextLabel: label }) })
      );
      app.component("TButton", defineComponent({ setup: (_props, { slots }) => () => h("button", slots.default?.()) }));
      app.component("TAlert", defineComponent({
        props: ["message", "theme"],
        setup: (props) => () => h("aside", { class: "pdf-alert", "data-theme": props.theme }, String(props.message ?? ""))
      }));
      app.mount(root);
      let mounted = true;
      cleanup.push(() => { if (mounted) app.unmount(); });
      const findAlert = (target: Node): Node | undefined => {
        if (target.props.class === "pdf-alert") return target;
        for (const child of target.children) {
          const found = findAlert(child);
          if (found) return found;
        }
        return undefined;
      };
      await vi.waitFor(() => expect(findAlert(root)).toBeDefined());
      const alert = findAlert(root)!;
      const result = {
        theme: alert.props["data-theme"],
        text: alert.text + alert.children.map((c) => c.text).join("")
      };
      app.unmount();
      mounted = false;
      await flush();
      return result;
    };

    const invalidErr = new Error("Invalid PDF structure.");
    invalidErr.name = "InvalidPDFException";
    const invalidRes = await mountWithError(invalidErr, "占位样张.pdf");
    expect(pdf.getDocument).toHaveBeenCalledWith({
      url: "blob:sample",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });
    expect(invalidRes.theme).toBe("warning");
    expect(invalidRes.text).toContain("文件格式异常或已损坏");
    expect(invalidRes.text).not.toContain("历史占位存根");

    const pwdErr = new Error("Need password");
    pwdErr.name = "PasswordException";
    const pwdRes = await mountWithError(pwdErr, "加密样张.pdf");
    expect(pwdRes.theme).toBe("warning");
    expect(pwdRes.text).toContain("已加密");
    expect(pwdRes.text).not.toContain("诊断码");
    expect(String((pdf.GlobalWorkerOptions as Record<string, unknown>).workerSrc)).toContain(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs"
    );
  });

  it("loads props.blob via Uint8Array without blob XHR, retries cleanly after detached buffer, logs sanitized diagnostics, and resets canvas on unmount", async () => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bytes = new TextEncoder().encode("%PDF-1.4\nlayout");
    const pdfBlob = new Blob([bytes], { type: "application/pdf" });
    const fixture = documentFixture(false);

    pdf.getDocument
      .mockImplementationOnce((init: { data?: Uint8Array; url?: string }) => {
        expect(init.data).toBeInstanceOf(Uint8Array);
        expect("url" in init).toBe(false);
        structuredClone(init.data!, { transfer: [init.data!.buffer] });
        expect(init.data!.buffer.byteLength).toBe(0);
        return {
          promise: Promise.reject(
            Object.assign(new Error("Unexpected server response (0) https://cos.example.com/x.pdf?token=secret-tok"), {
              name: "ResponseException",
              status: 0
            })
          ),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      })
      .mockImplementationOnce((init: { data?: Uint8Array; url?: string }) => {
        expect(init.data).toBeInstanceOf(Uint8Array);
        expect("url" in init).toBe(false);
        expect(Array.from(init.data!)).toEqual(Array.from(bytes));
        return fixture.loading;
      });

    const root = node("root");
    const app = renderer.createApp(
      defineComponent({
        setup: () => () => h(LayoutPdfPreview, { url: "blob:ignored", blob: pdfBlob, contextLabel: "审批单.pdf" })
      })
    );
    app.component("TButton", defineComponent({
      emits: ["click"],
      setup(_props, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("TAlert", defineComponent({
      props: ["message", "theme"],
      setup(props) {
        return () => h("aside", { class: "pdf-alert", "data-theme": props.theme }, String(props.message ?? ""));
      }
    }));
    app.mount(root);
    let mounted = true;
    cleanup.push(() => { if (mounted) app.unmount(); });

    const walkNodes = (target: Node): Node[] => [target, ...target.children.flatMap(walkNodes)];
    await vi.waitFor(() => {
      expect(walkNodes(root).find((n) => n.props.class === "pdf-alert")).toBeDefined();
    });

    const alert = walkNodes(root).find((n) => n.props.class === "pdf-alert")!;
    expect(alert.text + alert.children.map((c) => c.text).join("")).toContain("网络波动或下载受阻");
    expect(alert.text + alert.children.map((c) => c.text).join("")).not.toContain("诊断码");
    expect(errSpy).toHaveBeenCalledWith("[pdf-preview]", {
      stage: "load",
      code: "PDF_NETWORK_STREAM",
      errorName: "ResponseException",
      errorMessage: "Unexpected server response (0) https://cos.example.com/x.pdf?<redacted>"
    });

    const retryBtn = walkNodes(root).find(
      (n) => n.tag === "button" && (n.text + n.children.map((c) => c.text).join("")).trim() === "重试"
    );
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();
    await vi.waitFor(() => expect(fixture.page.render).toHaveBeenCalledOnce());
    await flush();

    const canvasNode = walkNodes(root).find((n) => n.tag === "canvas")!;
    expect(canvasNode.width).toBeGreaterThan(0);
    expect(canvasNode.height).toBeGreaterThan(0);

    app.unmount();
    mounted = false;
    await flush();
    expect(canvasNode.width).toBe(0);
    expect(canvasNode.height).toBe(0);
    errSpy.mockRestore();
  });

  it("hides desktop fit-width button on <= 767px mobile while keeping pagination and zoom controls", async () => {
    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      innerWidth: 390,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    const fixture = documentFixture(false);
    pdf.getDocument.mockReturnValueOnce(fixture.loading as never);
    const root = node("root");
    const app = renderer.createApp(
      defineComponent({
        setup: () => () => h(LayoutPdfPreview, { url: "blob:mobile-layout", allowZoom: true })
      })
    );
    app.component("TButton", defineComponent({ setup: (_props, { slots }) => () => h("button", slots.default?.()) }));
    app.component("TAlert", defineComponent({ setup: () => () => h("aside") }));
    app.mount(root);
    let mounted = true;
    cleanup.push(() => { if (mounted) app.unmount(); });
    await vi.waitFor(() => expect(fixture.page.render).toHaveBeenCalledOnce());
    await flush();

    const walkNodes = (target: Node): Node[] => [target, ...target.children.flatMap(walkNodes)];
    const btnLabels = walkNodes(root)
      .filter((n) => n.tag === "button")
      .map((n) => (n.text + n.children.map((c) => c.text).join("")).trim());
    expect(btnLabels).toEqual(["上一页", "下一页", "缩小", "放大"]);
    expect(btnLabels).not.toContain("适宽");

    app.unmount();
    mounted = false;
    await flush();
  });
});
