import { createRenderer, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractRichBodyDocument } from "../../../api/contract-workbench.api";
import { useContractWordEditor } from "./use-contract-word-editor";
import { readFileSync } from "node:fs";

const editorSource = readFileSync(new URL("./ContractWordEditor.vue", import.meta.url), "utf8");

const harness = vi.hoisted(() => ({
  fetch: vi.fn(),
  generate: vi.fn(),
  save: vi.fn(),
  pdf: vi.fn(),
  generatePdf: vi.fn(),
  download: vi.fn(),
  action: vi.fn(),
  update: (html: string) => { void html; },
  editable: vi.fn()
}));

vi.mock("../../../api/simple-contract-workbench.api", () => ({
  getRichBody: harness.fetch,
  generateRichBody: harness.generate,
  saveRichBody: harness.save,
  generateRichBodyPdf: harness.generatePdf,
  readRichBodyPdf: harness.pdf
}));

vi.mock("../../../api/core-flow-read.api", () => ({ saveBlob: harness.download }));

vi.mock("@tiptap/vue-3", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tiptap/vue-3")>();
  const { EditorState } = await import("@tiptap/pm/state");
  const { defineComponent: define, h: render, shallowRef } = await import("vue");
  return {
    ...original,
    EditorContent: define({ setup: () => () => render("div", "编辑画布") }),
    useEditor: (options: Parameters<typeof original.useEditor>[0]) => {
      let html = "";
      let pending = "";
      const chain = {
        focus: () => chain,
        toggleBold: () => { pending = "加粗"; return chain; },
        run: () => {
          harness.action(pending);
          harness.update("<p><strong>双方确认</strong></p>");
          return true;
        }
      };
      const instance = {
        state: EditorState.create({ schema: original.getSchema(options?.extensions ?? []) }),
        unregisterPlugin: vi.fn(),
        registerPlugin: vi.fn(),
        getHTML: () => html,
        setEditable: harness.editable,
        isActive: () => false,
        commands: { setContent: (input: string) => { html = input; return true; } },
        chain: () => chain,
        can: () => ({ undo: () => false, redo: () => false, addRowAfter: () => false, addColumnAfter: () => false,
          deleteRow: () => false, deleteColumn: () => false, deleteTable: () => false })
      };
      harness.update = (input) => {
        html = input;
        options?.onUpdate?.({ editor: instance } as never);
      };
      return shallowRef(instance);
    }
  };
});

class HostNode {
  readonly props: Record<string, unknown> = {};
  readonly children: HostNode[] = [];
  readonly style: Record<string, string> = {};
  parent: HostNode | null = null;
  constructor(readonly tag: string, public text = "") {}
}

const renderer = createRenderer<HostNode, HostNode>({
  createElement: (tag) => new HostNode(tag),
  createText: (text) => new HostNode("#text", text),
  createComment: (text) => new HostNode("#comment", text),
  setText: (node, value) => { node.text = value; },
  setElementText: (node, value) => { node.text = value; },
  parentNode: (node) => node.parent,
  nextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _previous, value) => { node.props[key] = value; },
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = parent;
    const position = anchor ? parent.children.indexOf(anchor) : -1;
    if (position < 0) parent.children.push(node);
    else parent.children.splice(position, 0, node);
  },
  remove(node) {
    if (!node.parent) return;
    node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  }
});

function find(node: HostNode, predicate: (child: HostNode) => boolean): HostNode | undefined {
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
}

function text(node: HostNode): string {
  return node.text + node.children.map(text).join("");
}

function click(root: HostNode, label: string) {
  const button = find(root, (node) => node.tag === "button" && text(node).trim() === label);
  expect(button, label).toBeDefined();
  expect(button?.props.disabled).not.toBe(true);
  (button?.props.onClick as () => void)();
}

const original: ContractRichBodyDocument = {
  schemaVersion: 1, templateKey: "material_purchase", title: "材料合同", html: "<p>初稿</p>",
  plainTextExcerpt: "初稿", sourceFormSha256: "source", contentSha256: "first", revision: 2,
  pdfFileId: null, pdfSha256: null, pdfFileName: null, pdfSizeBytes: null,
  generatedAt: "2026-12-05T01:00:00.000Z", updatedAt: "2026-12-05T01:00:00.000Z", updatedByUserId: "经办人"
};

function mount(disabled = false) {
  const root = new HostNode("root");
  const prepareForm = vi.fn(async () => true);
  let capturedState: ReturnType<typeof useContractWordEditor> | undefined;
  const app = renderer.createApp(defineComponent({
    setup() {
      const state = useContractWordEditor({ disabled, contractVersionId: "draft-1", formRevision: 1, prepareForm }, () => {});
      capturedState = state;
      const button = (label: string, onClick: () => unknown, disabled = false) => h("button", { onClick, disabled }, label);
      return () => h("section", { onKeydown: state.handleShortcut }, [
        button(state.body.value ? "重新生成正文" : "生成合同正文", state.requestGenerate, !state.editable.value || state.busy.value),
        button("保存正文", state.saveBody, !state.editable.value || !state.dirty.value),
        button("预览 PDF", () => state.requestPdf(false), !state.body.value || state.busy.value),
        button("下载正文 PDF", () => state.requestPdf(true), !state.body.value || state.busy.value),
        state.editable.value ? state.toolbar.value.flat().map((control) => button(control.label, control.run, control.available === false)) : null,
        state.dirty.value ? "正文有未保存修改" : `第 ${state.body.value?.revision} 版`,
        state.confirmGenerate.value ? button("确认重新生成", state.generateBody) : null,
        state.previewUrl.value ? h("iframe", { src: state.previewUrl.value }) : null,
        state.previewUrl.value ? button("关闭预览", state.closePreview) : null,
        state.pdfDownloaded.value ? "可打印并交由乙方盖章后回传" : ""
      ]);
    }
  }));
  app.mount(root);
  return { root, prepareForm, state: capturedState!, unmount: () => app.unmount() };
}

async function settle() {
  for (let tick = 0; tick < 12; tick += 1) await nextTick();
}

describe("合同正文编辑器", () => {
  let unmount: (() => void) | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    harness.fetch.mockResolvedValue({
      document: original, canEdit: true, recommendedTemplateKey: "material_purchase",
      formChangedSinceGenerate: false, contractStatus: "draft"
    });
    harness.generate.mockResolvedValue({ document: original, formChangedSinceGenerate: false });
    harness.save.mockResolvedValue({
      document: { ...original, revision: 3, html: "<p>保存后的条款</p>", contentSha256: "second" },
      formChangedSinceGenerate: true
    });
    harness.generatePdf.mockResolvedValue({});
    harness.pdf.mockResolvedValue({ blob: new Blob(["%PDF-"]), fileName: "材料合同.pdf" });
  });
  afterEach(() => { unmount?.(); unmount = undefined; vi.restoreAllMocks(); });

  it("在编辑器中绑定正文、格式工具和 ContinuousPdfPreview 打印预览（无裸 iframe）", () => {
    expect(editorSource).toMatch(/<EditorContent\s+class="word-paper"\s+:editor="editor"/u);
    expect(editorSource).toContain('role="toolbar"');
    expect(editorSource).toContain("<ContinuousPdfPreview");
    expect(editorSource).toContain('context-label="合同正文 PDF 打印预览"');
    expect(editorSource).toContain(':allow-download="true"');
    expect(editorSource).not.toContain("<iframe");
    // 对齐后端合同 HTML PDF 字体栈与清单/信息表等宽数字右对齐
    expect(editorSource).toContain('"Liberation Serif"');
    expect(editorSource).toContain('"Noto Serif CJK SC"');
    expect(editorSource).toContain('"LXGW WenKai"');
    expect(editorSource).toMatch(/\.word-paper :deep\(\.tiptap\)\s*\{[^}]*overflow-wrap:\s*break-word;/u);
    expect(editorSource).toContain(".word-paper :deep(.bill-table td.num-col)");
    expect(editorSource).toContain("font-variant-numeric: tabular-nums lining-nums;");
  });

  it("从已保存的关键信息首次生成，也会在重生成前确认可能覆盖的正文", async () => {
    harness.fetch.mockResolvedValue({
      document: null, canEdit: true, recommendedTemplateKey: "material_purchase",
      formChangedSinceGenerate: false, contractStatus: "draft"
    });
    const mounted = mount();
    unmount = mounted.unmount;
    await settle();
    click(mounted.root, "生成合同正文");
    await settle();
    expect(mounted.prepareForm).toHaveBeenCalledOnce();
    expect(harness.generate).toHaveBeenCalledWith("draft-1", { templateKey: "material_purchase", expectedRevision: 0 });
    click(mounted.root, "重新生成正文");
    await settle();
    expect(harness.generate).toHaveBeenCalledTimes(1);
    expect(text(mounted.root)).toContain("确认重新生成");
    harness.fetch.mockResolvedValue({ document: original, canEdit: true });
    click(mounted.root, "确认重新生成");
    await settle();
    expect(harness.generate).toHaveBeenLastCalledWith("draft-1", { templateKey: "material_purchase", expectedRevision: 2 });
  });

  it("应用格式，显示待保存状态，预览和下载使用已保存正文", async () => {
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:contract");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const mounted = mount();
    unmount = mounted.unmount;
    await settle();
    for (const label of ["撤销", "重做", "插入表格", "插入行", "删除列", "无序列表", "两端对齐"]) {
      expect(text(mounted.root)).toContain(label);
    }
    click(mounted.root, "加粗");
    await settle();
    expect(harness.action).toHaveBeenCalledWith("加粗");
    expect(text(mounted.root)).toContain("正文有未保存修改");
    click(mounted.root, "预览 PDF");
    await vi.waitFor(() => expect(harness.pdf).toHaveBeenCalled());
    await settle();
    expect(harness.save).toHaveBeenCalledWith("draft-1", { html: "<p><strong>双方确认</strong></p>", expectedRevision: 2 });
    expect(harness.save.mock.invocationCallOrder[0]).toBeLessThan(harness.pdf.mock.invocationCallOrder[0]);
    expect(harness.generatePdf).toHaveBeenCalledWith("draft-1");
    expect(harness.pdf).toHaveBeenCalledWith("draft-1", false);
    expect(text(mounted.root)).toContain("第 3 版");
    expect(find(mounted.root, (node) => node.tag === "iframe")?.props.src).toBe("blob:contract");
    expect(mounted.state.previewBlob.value).toBeInstanceOf(Blob);
    expect(createUrl).toHaveBeenCalledOnce();
    click(mounted.root, "关闭预览");
    await settle();
    expect(revokeUrl).toHaveBeenCalledWith("blob:contract");
    expect(mounted.state.previewBlob.value).toBeNull();
    click(mounted.root, "下载正文 PDF");
    await vi.waitFor(() => expect(harness.download).toHaveBeenCalled());
    await settle();
    expect(harness.save).toHaveBeenCalledOnce();
    expect(harness.pdf).toHaveBeenLastCalledWith("draft-1", true);
    expect(harness.download).toHaveBeenCalledWith(expect.any(Blob), "材料合同.pdf");
    expect(text(mounted.root)).toContain("可打印并交由乙方盖章后回传");
  });

  it("冻结时隐藏格式工具、禁止生成和保存，并允许预览", async () => {
    const mounted = mount(true);
    unmount = mounted.unmount;
    await settle();
    expect(harness.editable).toHaveBeenLastCalledWith(false, false);
    expect(text(mounted.root)).not.toContain("加粗");
    expect(find(mounted.root, (node) => node.tag === "button" && text(node).trim() === "保存正文")?.props.disabled).toBe(true);
    click(mounted.root, "预览 PDF");
    await vi.waitFor(() => expect(harness.pdf).toHaveBeenCalled());
    await settle();
    expect(harness.save).not.toHaveBeenCalled();
    expect(harness.generatePdf).not.toHaveBeenCalled();
    expect(harness.pdf).toHaveBeenCalledWith("draft-1", false);
  });

  it("提供专业分包合同模板选项并按推荐模板生成正文", async () => {
    harness.fetch.mockResolvedValue({
      document: null, canEdit: true, recommendedTemplateKey: "professional_subcontract",
      formChangedSinceGenerate: false, contractStatus: "draft"
    });
    const mounted = mount();
    unmount = mounted.unmount;
    await settle();
    expect(mounted.state.templates).toContainEqual({ value: "professional_subcontract", label: "专业分包合同" });
    click(mounted.root, "生成合同正文");
    await settle();
    expect(harness.generate).toHaveBeenCalledWith("draft-1", {
      templateKey: "professional_subcontract",
      expectedRevision: 0
    });
  });
});
