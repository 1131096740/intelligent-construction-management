import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as pdfPreviewHelpers from "./pdf-preview-helpers";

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

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (text) => mk("text", text),
  createComment: (text) => mk("comment", text),
  insert(el, parent, anchor) {
    if (!el || !parent) return;
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) {
    if (el?.parent) el.parent.children = el.parent.children.filter((item) => item !== el);
  },
  setText(el, text) {
    el.text = text;
  },
  setElementText(el, text) {
    el.text = text;
  },
  parentNode: (el) => el?.parent ?? null,
  nextSibling: (el) => {
    if (!el?.parent) return null;
    const idx = el.parent.children.indexOf(el);
    return idx >= 0 ? el.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) {
    el.props[key] = next;
  }
});

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function textOf(node: StubNode): string {
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function compilePreviewDialog(deps: {
  openBlobInNewTab: ReturnType<typeof vi.fn>;
  printPdfBlob: ReturnType<typeof vi.fn>;
}): Vue.Component {
  const source = readFileSync(new URL("./JgPdfPreviewDialog.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgPdfPreviewDialog.vue" });
  const script = compileScript(descriptor, { id: "JgPdfPreviewDialog.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const moduleMap: Record<string, unknown> = {
    vue: Vue,
    "../../lib/new-tab-navigation": { openBlobInNewTab: deps.openBlobInNewTab },
    "../../lib/pdf-print": { printPdfBlob: deps.printPdfBlob },
    "./pdf-preview-helpers": pdfPreviewHelpers
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(moduleMap, name)) return moduleMap[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

describe("JgPdfPreviewDialog", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders full-screen t-dialog with canonical toolbar buttons and default blob actions", async () => {
    const openBlobInNewTab = vi.fn();
    const printPdfBlob = vi.fn();
    const onDownload = vi.fn();
    const onClose = vi.fn();
    const blob = new Blob(["pdf"], { type: "application/pdf" });
    const Comp = compilePreviewDialog({ openBlobInNewTab, printPdfBlob });

    const root = mk("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Comp, {
            visible: true,
            title: "审批单在线预览",
            url: "blob:test-pdf",
            blob,
            onDownload,
            onClose
          })
      })
    );
    app.component("TDialog", defineComponent({
      props: ["visible", "mode", "attach", "zIndex"],
      emits: ["close"],
      setup(props, { slots }) {
        return () =>
          h(
            "t-dialog",
            {
              visible: props.visible,
              mode: props.mode,
              attach: props.attach,
              zIndex: props.zIndex
            },
            slots.default?.()
          );
      }
    }));
    app.component("TButton", defineComponent({
      props: ["disabled", "loading", "theme", "variant"],
      emits: ["click"],
      setup(props, { slots, emit }) {
        return () =>
          h(
            "t-button",
            {
              disabled: props.disabled,
              theme: props.theme,
              variant: props.variant,
              onClick: () => emit("click")
            },
            slots.default?.()
          );
      }
    }));
    app.component("TAlert", defineComponent({
      props: ["message"],
      setup(props) {
        return () => h("t-alert", { message: props.message });
      }
    }));
    app.mount(root);
    await nextTick();

    const dialog = walk(root).find((n) => n.tag === "t-dialog")!;
    expect(dialog.props.mode).toBe("full-screen");
    expect(dialog.props.attach).toBe("body");
    expect(dialog.props.zIndex).toBe(2550);
    expect(Number(dialog.props.zIndex)).toBeLessThan(2600);

    const buttons = walk(root).filter((n) => n.tag === "t-button");
    expect(buttons.map(textOf)).toEqual(["关闭预览", "新标签页阅读", "打印", "下载 PDF"]);
    expect(buttons.map((btn) => [btn.props.theme, btn.props.variant])).toEqual([
      ["default", "outline"],
      ["default", "outline"],
      ["default", "outline"],
      ["primary", "base"]
    ]);

    (buttons[0].props.onClick as () => void)();
    (buttons[1].props.onClick as () => void)();
    (buttons[2].props.onClick as () => void)();
    (buttons[3].props.onClick as () => void)();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openBlobInNewTab).toHaveBeenCalledWith(blob);
    expect(printPdfBlob).toHaveBeenCalledWith(blob);
    expect(onDownload).toHaveBeenCalledTimes(1);
    app.unmount();

    const approvalPreviewSource = readFileSync(
      new URL("../../pages/approval-center/ApprovalDocumentPreview.vue", import.meta.url),
      "utf8"
    );
    expect(approvalPreviewSource.match(/theme="primary"/g)).toHaveLength(1);
    expect(approvalPreviewSource).toMatch(/theme="primary"\s+variant="base"[\s\S]*?下载 PDF/);
  });

  it("shows loading and error + retry states and is reused by ApprovalDocumentDownload and PrivatePdfActions", async () => {
    const onRetry = vi.fn();
    const Comp = compilePreviewDialog({ openBlobInNewTab: vi.fn(), printPdfBlob: vi.fn() });
    const root = mk("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Comp, {
            visible: true,
            error: "预览读取失败",
            showRetry: true,
            onRetry
          })
      })
    );
    app.component("TDialog", defineComponent({
      setup(_, { slots }) {
        return () => h("t-dialog", {}, slots.default?.());
      }
    }));
    app.component("TButton", defineComponent({
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () => h("t-button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("TAlert", defineComponent({
      props: ["message"],
      setup(props) {
        return () => h("t-alert", { message: props.message });
      }
    }));
    app.mount(root);
    await nextTick();

    const alert = walk(root).find((n) => n.tag === "t-alert")!;
    expect(alert.props.message).toBe("预览读取失败");
    const retryBtn = walk(root).find((n) => n.tag === "t-button" && textOf(n).trim() === "重试");
    expect(retryBtn, `buttons: ${JSON.stringify(walk(root).filter((n) => n.tag === "t-button").map(textOf))}`).toBeDefined();
    (retryBtn!.props.onClick as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
    app.unmount();

    const approvalSource = readFileSync(
      new URL("../approval/ApprovalDocumentDownload.vue", import.meta.url),
      "utf8"
    );
    const privateSource = readFileSync(new URL("./PrivatePdfActions.vue", import.meta.url), "utf8");
    expect(approvalSource).toContain("<JgPdfPreviewDialog");
    expect(approvalSource).not.toContain("<t-dialog");
    expect(privateSource).toContain("<JgPdfPreviewDialog");
    expect(privateSource).not.toContain("<t-dialog");

    const dialogSource = readFileSync(new URL("./JgPdfPreviewDialog.vue", import.meta.url), "utf8");
    const continuousSource = readFileSync(new URL("./ContinuousPdfPreview.vue", import.meta.url), "utf8");
    expect(dialogSource).toContain('attach="body"');
    expect(dialogSource).toContain("env(safe-area-inset-top)");
    expect(dialogSource).toContain("env(safe-area-inset-bottom)");
    expect(dialogSource).toContain("var(--jg-visible-height, 100dvh)");
    expect(dialogSource).toContain('provide("jg-pdf-preview-fullscreen", true)');
    expect(continuousSource).toContain("jg-continuous-pdf--fullscreen");
    expect(continuousSource).toContain("max-height: none;");
  });

  it("hides blob new-tab button and desktop print button on <= 767px mobile, and hides blob new-tab button in WeChat", async () => {
    const Comp = compilePreviewDialog({ openBlobInNewTab: vi.fn(), printPdfBlob: vi.fn() });
    const blob = new Blob(["pdf"], { type: "application/pdf" });

    const mountAndListButtons = async () => {
      const root = mk("root");
      const app = renderer.createApp(
        defineComponent({
          render: () =>
            h(Comp, {
              visible: true,
              title: "合同原件预览",
              url: "blob:mobile-pdf",
              blob
            })
        })
      );
      app.component("TDialog", defineComponent({ setup(_, { slots }) { return () => h("t-dialog", {}, slots.default?.()); } }));
      app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("t-button", {}, slots.default?.()); } }));
      app.component("TAlert", defineComponent({ setup() { return () => h("t-alert"); } }));
      app.mount(root);
      await nextTick();
      const labels = walk(root).filter((n) => n.tag === "t-button").map((n) => textOf(n).trim());
      app.unmount();
      return labels;
    };

    vi.stubGlobal("window", { innerWidth: 390, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" });
    expect(await mountAndListButtons()).toEqual(["关闭预览", "下载 PDF"]);

    vi.stubGlobal("window", { innerWidth: 1280, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 MicroMessenger/8.0.47" });
    expect(await mountAndListButtons()).toEqual(["关闭预览", "打印", "下载 PDF"]);
  });
});
