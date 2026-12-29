import fs from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as errorMessage from "../../../api/error-message";
import * as dateDisplay from "../../../lib/date-display";
import * as inlineGalleryHelpers from "../../../lib/inline-file-gallery";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
}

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
      if (idx >= 0) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (child?.parent) {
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
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    const siblings = target?.parent?.children;
    if (!siblings) return null;
    const idx = siblings.indexOf(target);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function compileGallery(api: {
  getPrivateFileDownloadTicketCapability: (...args: unknown[]) => Promise<unknown>;
  downloadPrivateFileByTicket: (...args: unknown[]) => Promise<unknown>;
}): Vue.Component {
  const source = fs.readFileSync(new URL("./ExpenseClaimAttachmentGallery.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "ExpenseClaimAttachmentGallery.vue" });
  const script = compileScript(descriptor, { id: "ExpenseClaimAttachmentGallery.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../../../api/core-flow-read.api") return api;
    if (name === "../../../api/error-message") return errorMessage;
    if (name === "../../../lib/date-display") return dateDisplay;
    if (name === "../../../lib/new-tab-navigation") return { openBlobInNewTab: vi.fn(), openUrlInNewTab: vi.fn() };
    if (name === "../../../lib/inline-file-gallery") {
      return {
        ...inlineGalleryHelpers,
        createBoundedConcurrencyQueue: () => ({
          run: <T>(task: () => Promise<T>) => task(),
          clearPending: vi.fn(),
          activeCount: 0,
          pendingCount: 0
        })
      };
    }
    if (
      name === "../../../components/files/LayoutPdfPreview.vue" ||
      name === "../../../components/files/ContinuousPdfPreview.vue"
    ) {
      return {
        __esModule: true,
        default: defineComponent({
          name: name.includes("Continuous") ? "ContinuousPdfPreview" : "LayoutPdfPreview",
          props: {
            url: String,
            blob: Object,
            contextLabel: String,
            allowZoom: Boolean,
            fullHeight: Boolean
          },
          render() {
            return h("div", {
              class: "expense-gallery__pdf-preview-stub",
              "data-pdf-url": this.url,
              "data-full-height": String(Boolean(this.fullHeight))
            });
          }
        })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function walkNodes(root: TestNode): TestNode[] {
  const result: TestNode[] = [root];
  for (const child of root.children) {
    result.push(...walkNodes(child));
  }
  return result;
}

function textOf(node: TestNode): string {
  if (node.tag === "text") return node.text;
  return `${node.text}${node.children.map(textOf).join("")}`;
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimAttachmentGallery", () => {
  const capabilityMock = vi.fn();
  const downloadMock = vi.fn();
  const createObjectUrlSpy = vi.fn();
  const revokeSpy = vi.fn();

  beforeEach(() => {
    capabilityMock.mockReset();
    downloadMock.mockReset();
    createObjectUrlSpy.mockReset();
    revokeSpy.mockReset();
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectUrlSpy);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeSpy);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("auto-loads and renders uploaded images and PDFs directly inline without clicking preview, supports fullscreen zoom/rotate, and revokes blob URLs on unmount", async () => {
    capabilityMock.mockResolvedValue({
      availableActions: ["create_private_file_download_ticket"]
    });
    const blobs = new Map<Blob, string>();
    downloadMock.mockImplementation(async (fileId: string) => {
      const blob = new Blob([fileId], {
        type: fileId === "f-img" ? "image/png" : "application/pdf"
      });
      blobs.set(blob, `blob:preview-${fileId}`);
      return {
        blob,
        fileName: fileId === "f-img" ? "发票照片.png" : "数电发票.pdf",
        mimeType: fileId === "f-img" ? "image/png" : "application/pdf"
      };
    });
    createObjectUrlSpy.mockImplementation((blob: Blob) => blobs.get(blob) ?? "blob:unknown");

    const Gallery = compileGallery({
      getPrivateFileDownloadTicketCapability: (...args) => capabilityMock(...args),
      downloadPrivateFileByTicket: (...args) => downloadMock(...args)
    });

    const root = makeNode("root");
    const app = testRenderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            attachments: [
              {
                id: "att-1",
                fileId: "f-img",
                fileName: "发票照片.png",
                mimeType: "image/png",
                sizeBytes: 20480,
                fileStatus: "active",
                category: "invoice",
                expenseCategory: "办公用品",
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:50:00.000Z"
              },
              {
                id: "att-2",
                fileId: "f-pdf",
                fileName: "数电发票.pdf",
                mimeType: "application/pdf",
                sizeBytes: 40960,
                fileStatus: "active",
                category: "receipt_or_other",
                expenseCategory: null,
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:51:00.000Z"
              }
            ]
          })
      })
    );

    app.component("t-alert", defineComponent({
      props: ["message", "theme"],
      render() { return h("div", { class: "t-alert", "data-theme": this.theme }, String(this.message ?? "")); }
    }));
    app.component("t-tag", defineComponent({
      render() { return h("span", { class: "t-tag" }, this.$slots.default?.()); }
    }));
    app.component("t-button", defineComponent({
      props: ["disabled", "loading"],
      emits: ["click"],
      render() {
        return h("button", {
          disabled: Boolean(this.disabled || this.loading),
          onClick: (event: unknown) => this.$emit("click", event)
        }, this.$slots.default?.());
      }
    }));
    app.component("t-popconfirm", defineComponent({
      render() { return h("div", this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({
      props: ["text"],
      render() { return h("div", { class: "t-loading" }, String(this.text ?? "")); }
    }));
    app.component("t-dialog", defineComponent({
      props: ["visible", "header", "mode"],
      render() {
        return this.visible
          ? h("div", { class: "t-dialog-stub", "data-mode": this.mode }, [h("h3", String(this.header ?? "")), this.$slots.default?.()])
          : null;
      }
    }));

    app.mount(root);
    await flushMicrotasks();

    const nodes = walkNodes(root);
    const inlineImg = nodes.find((node) => node.tag === "img" && String(node.props.class ?? "").includes("expense-gallery__image"));
    expect(inlineImg?.props.src).toBe("blob:preview-f-img");

    const inlinePdf = nodes.find(
      (node) => String(node.props.class ?? "").includes("expense-gallery__pdf-preview-stub")
    );
    expect(inlinePdf?.props["data-pdf-url"]).toBe("blob:preview-f-pdf");
    expect(textOf(root)).toContain("提交时已存档（不可改）");
    expect(textOf(root)).not.toContain("审批稿已冻结");

    const clickButton = async (label: string) => {
      const btn = walkNodes(root).find((node) => node.tag === "button" && textOf(node).trim() === label);
      expect(btn, `Expected button "${label}" to exist`).toBeDefined();
      (btn!.props.onClick as (() => void))();
      await flushMicrotasks();
    };

    await clickButton("全屏查看");
    const dialog = walkNodes(root).find((node) => String(node.props.class ?? "").includes("t-dialog-stub"));
    expect(dialog?.props["data-mode"]).toBe("full-screen");
    expect(textOf(dialog!)).toContain("第 1 / 2 份");

    await clickButton("放大");
    await clickButton("旋转 90°");
    const fullscreenImg = walkNodes(root).find((node) => node.tag === "img" && String(node.props.class ?? "").includes("expense-gallery__fullscreen-image"));
    expect((fullscreenImg?.props.style as { transform?: string })?.transform).toBe("scale(1.25) rotate(90deg)");

    await clickButton("下一份");
    const fullscreenPdf = walkNodes(root).find(
      (node) =>
        String(node.props.class ?? "").includes("expense-gallery__pdf-preview-stub") &&
        node.props["data-full-height"] === "true"
    );
    expect(fullscreenPdf?.props["data-pdf-url"]).toBe("blob:preview-f-pdf");

    app.unmount();
    expect(revokeSpy).toHaveBeenCalledWith("blob:preview-f-img");
    expect(revokeSpy).toHaveBeenCalledWith("blob:preview-f-pdf");
  });

  it("auto-previews Word and Excel attachments inline via ContinuousPdfPreview, supports collapse/expand without refetch, and keeps download fallback for unsupported formats", async () => {
    capabilityMock.mockResolvedValue({
      availableActions: ["create_private_file_download_ticket"]
    });
    const blobs = new Map<Blob, string>();
    downloadMock.mockImplementation(async (fileId: string) => {
      const blob = new Blob([fileId], { type: "application/pdf" });
      blobs.set(blob, `blob:preview-${fileId}`);
      return {
        blob,
        fileName: `${fileId}.pdf`,
        mimeType: "application/pdf"
      };
    });
    createObjectUrlSpy.mockImplementation((blob: Blob) => blobs.get(blob) ?? "blob:unknown");

    const Gallery = compileGallery({
      getPrivateFileDownloadTicketCapability: (...args) => capabilityMock(...args),
      downloadPrivateFileByTicket: (...args) => downloadMock(...args)
    });

    const root = makeNode("root");
    const app = testRenderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            attachments: [
              {
                id: "att-docx",
                fileId: "f-docx",
                fileName: "费用说明.docx",
                mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                sizeBytes: 24576,
                fileStatus: "active",
                category: "other",
                expenseCategory: null,
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:50:00.000Z"
              },
              {
                id: "att-xlsx",
                fileId: "f-xlsx",
                fileName: "报销明细表.xlsx",
                mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                sizeBytes: 30720,
                fileStatus: "active",
                category: "receipt_or_other",
                expenseCategory: "差旅费",
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:51:00.000Z"
              },
              {
                id: "att-zip",
                fileId: "f-zip",
                fileName: "原始凭证包.zip",
                mimeType: "application/zip",
                sizeBytes: 81920,
                fileStatus: "active",
                category: "other",
                expenseCategory: null,
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:52:00.000Z"
              }
            ]
          })
      })
    );

    app.component("t-alert", defineComponent({
      props: ["message", "theme"],
      render() { return h("div", { class: "t-alert", "data-theme": this.theme }, String(this.message ?? "")); }
    }));
    app.component("t-tag", defineComponent({
      render() { return h("span", { class: "t-tag" }, this.$slots.default?.()); }
    }));
    app.component("t-button", defineComponent({
      props: ["disabled", "loading"],
      emits: ["click"],
      render() {
        return h("button", {
          disabled: Boolean(this.disabled || this.loading),
          onClick: (event: unknown) => this.$emit("click", event)
        }, this.$slots.default?.());
      }
    }));
    app.component("t-popconfirm", defineComponent({
      render() { return h("div", this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({
      props: ["text"],
      render() { return h("div", { class: "t-loading" }, String(this.text ?? "")); }
    }));
    app.component("t-dialog", defineComponent({
      props: ["visible", "header", "mode"],
      render() {
        return this.visible
          ? h("div", { class: "t-dialog-stub", "data-mode": this.mode }, [h("h3", String(this.header ?? "")), this.$slots.default?.()])
          : null;
      }
    }));

    app.mount(root);
    await flushMicrotasks();

    // Word and Excel previewed via accessMode: "preview", ZIP NOT previewed
    expect(downloadMock).toHaveBeenCalledTimes(2);
    expect(downloadMock).toHaveBeenCalledWith(
      "f-docx",
      { downloadReason: "费用附件查看", accessMode: "preview" },
      "preview-blob"
    );
    expect(downloadMock).toHaveBeenCalledWith(
      "f-xlsx",
      { downloadReason: "费用附件查看", accessMode: "preview" },
      "preview-blob"
    );

    const pdfStubs = walkNodes(root).filter((node) =>
      String(node.props.class ?? "").includes("expense-gallery__pdf-preview-stub")
    );
    expect(pdfStubs).toHaveLength(2);
    expect(pdfStubs.map((node) => node.props["data-pdf-url"])).toEqual([
      "blob:preview-f-docx",
      "blob:preview-f-xlsx"
    ]);
    expect(textOf(root)).toContain("已转 PDF 内联阅读");
    expect(textOf(root)).not.toContain("该文件格式（如 Word / Excel）不支持页面内直接展开图像");
    expect(textOf(root)).toContain("当前文件格式不支持页面内直接预览，请点击下方按钮下载原件查看。");

    // Collapse first document -> hides viewport without refetch; expand restores immediately
    const collapseBtn = walkNodes(root).find(
      (node) => node.tag === "button" && textOf(node).trim() === "收起预览"
    );
    expect(collapseBtn).toBeDefined();
    (collapseBtn!.props.onClick as () => void)();
    await flushMicrotasks();

    expect(
      walkNodes(root).filter((node) =>
        String(node.props.class ?? "").includes("expense-gallery__pdf-preview-stub")
      )
    ).toHaveLength(1);

    const expandBtn = walkNodes(root).find(
      (node) => node.tag === "button" && textOf(node).trim() === "展开预览"
    );
    expect(expandBtn).toBeDefined();
    (expandBtn!.props.onClick as () => void)();
    await flushMicrotasks();

    expect(
      walkNodes(root).filter((node) =>
        String(node.props.class ?? "").includes("expense-gallery__pdf-preview-stub")
      )
    ).toHaveLength(2);
    expect(downloadMock).toHaveBeenCalledTimes(2);

    app.unmount();
    expect(revokeSpy).toHaveBeenCalledWith("blob:preview-f-docx");
    expect(revokeSpy).toHaveBeenCalledWith("blob:preview-f-xlsx");
  });

  it("removes draft and removableAttachmentIds directly without popconfirm and keeps fullscreen dialog z-index below watermark (2550 < 2600)", async () => {
    const capabilityMock = vi.fn(async () => ({
      availableActions: ["create_private_file_download_ticket"]
    }));
    const downloadMock = vi.fn(async (fileId: unknown) => ({
      blob: new Blob(["img"], { type: "image/png" }),
      fileName: `${String(fileId)}.png`,
      mimeType: "image/png"
    }));
    const Gallery = compileGallery({
      getPrivateFileDownloadTicketCapability: () => capabilityMock(),
      downloadPrivateFileByTicket: (fileId) => downloadMock(fileId)
    });
    const onRemove = vi.fn();

    const root = makeNode("root");
    const app = testRenderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            canRemoveDraft: false,
            removableAttachmentIds: ["att-appended"],
            onRemove,
            attachments: [
              {
                id: "att-frozen",
                fileId: "f-frozen",
                fileName: "审批固化发票.png",
                mimeType: "image/png",
                sizeBytes: 1024,
                fileStatus: "active",
                category: "invoice",
                expenseCategory: "差旅费",
                stage: "approval_frozen",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: "2026-12-08T03:00:00.000Z",
                removedAt: null,
                createdAt: "2026-12-08T02:50:00.000Z"
              },
              {
                id: "att-appended",
                fileId: "f-appended",
                fileName: "补充凭证.png",
                mimeType: "image/png",
                sizeBytes: 2048,
                fileStatus: "active",
                category: "receipt_or_other",
                expenseCategory: "差旅费",
                stage: "post_submit_append",
                attachedByUserId: "u-1",
                attachedByName: "王经办",
                frozenAt: null,
                removedAt: null,
                createdAt: "2026-12-08T04:00:00.000Z"
              }
            ]
          })
      })
    );

    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", { class: "t-alert" }, String(this.message ?? "")); } }));
    app.component("t-tag", defineComponent({ render() { return h("span", { class: "t-tag" }, this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      props: ["disabled", "loading"],
      emits: ["click"],
      render() {
        return h("button", {
          disabled: Boolean(this.disabled || this.loading),
          onClick: () => this.$emit("click")
        }, this.$slots.default?.());
      }
    }));
    app.component("t-popconfirm", defineComponent({
      render() { return h("div", { class: "t-popconfirm-stub" }, this.$slots.default?.()); }
    }));
    app.component("t-loading", defineComponent({ render() { return h("div", { class: "t-loading" }); } }));
    app.component("t-dialog", defineComponent({
      props: ["visible", "header", "mode", "zIndex"],
      render() {
        return h("div", {
          class: "t-dialog-stub",
          "data-visible": String(Boolean(this.visible)),
          "data-z-index": String(this.zIndex ?? "")
        }, this.$slots.default?.());
      }
    }));

    app.mount(root);
    await flushMicrotasks();

    // Zero popconfirm wrappers
    expect(walkNodes(root).filter((n) => n.props.class === "t-popconfirm-stub")).toHaveLength(0);

    // Only att-appended has a direct remove button; att-frozen does not
    const removeButtons = walkNodes(root).filter(
      (node) => node.tag === "button" && textOf(node).trim() === "移除"
    );
    expect(removeButtons).toHaveLength(1);
    (removeButtons[0].props.onClick as () => void)();
    expect(onRemove).toHaveBeenCalledWith("att-appended");

    // Fullscreen dialog z-index is 2550 (below screen watermark 2600)
    const dialogStub = walkNodes(root).find((n) => String(n.props.class ?? "").includes("t-dialog-stub"))!;
    expect(dialogStub.props["data-z-index"]).toBe("2550");

    app.unmount();
  });
});
