/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as errorMessage from "../api/error-message";
import * as inlineGalleryHelpers from "../lib/inline-file-gallery";
import type { InlineFileGalleryItem } from "../lib/inline-file-gallery";
import * as pdfPreviewHelpers from "./files/pdf-preview-helpers";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  dataset: Record<string, string>;
}

class FakeElement {
  tag: string;
  text: string;
  props: Record<string, unknown> = {};
  children: TestNode[] = [];
  parent: TestNode | null = null;
  dataset: Record<string, string> = {};
  constructor(tag: string, text = "") {
    this.tag = tag;
    this.text = text;
  }
}

const makeNode = (tag: string, text = ""): TestNode =>
  new FakeElement(tag, text) as unknown as TestNode;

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
    if (key === "data-jg-file-id" && typeof value === "string") {
      target.dataset.jgFileId = value;
    }
  }
});

function walk(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(walk)];
}

function textOf(node: TestNode): string {
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function compileGallery(deps: {
  downloadPrivateFileByTicket: ReturnType<typeof vi.fn>;
  openBlobInNewTab: ReturnType<typeof vi.fn>;
}): Vue.Component {
  const source = readFileSync(new URL("./JgInlineFileGallery.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgInlineFileGallery.vue" });
  const script = compileScript(descriptor, { id: "jg-inline-file-gallery-test", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../api/core-flow-read.api") {
      return {
        downloadPrivateFileByTicket: deps.downloadPrivateFileByTicket
      };
    }
    if (name === "../api/error-message") return errorMessage;
    if (name === "../lib/new-tab-navigation") return { openBlobInNewTab: deps.openBlobInNewTab };
    if (name === "../lib/inline-file-gallery") return inlineGalleryHelpers;
    if (name === "./JgNavIcon.vue") {
      return {
        __esModule: true,
        default: defineComponent({ render: () => h("span", { class: "jg-nav-icon-stub" }) })
      };
    }
    if (name === "./JgTouchImageViewer.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          name: "JgTouchImageViewer",
          props: ["visible", "index", "images", "titles", "zIndex", "closeOnEscKeydown"],
          render() {
            return h("div", {
              class: "jg-touch-image-viewer-stub",
              "data-visible": String(Boolean(this.visible)),
              "data-index": String(this.index ?? 0),
              "data-count": String(Array.isArray(this.images) ? this.images.length : 0),
              "data-titles": Array.isArray(this.titles) ? this.titles.join("|") : "",
              "data-z-index": String(this.zIndex ?? "")
            });
          }
        })
      };
    }
    if (name === "./files/pdf-preview-helpers") return pdfPreviewHelpers;
    if (name === "./files/ContinuousPdfPreview.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          name: "ContinuousPdfPreview",
          props: ["url", "blob", "contextLabel", "autoExpandMaxPages"],
          render() {
            return h("div", {
              class: "continuous-pdf-stub",
              "data-url": this.url,
              "data-label": this.contextLabel
            });
          }
        })
      };
    }
    if (name === "./files/JgPdfPreviewDialog.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          name: "JgPdfPreviewDialog",
          props: ["visible", "title", "url", "blob", "loading", "error"],
          emits: ["update:visible", "close", "retry", "download"],
          render() {
            return this.visible
              ? h("div", {
                  class: "jg-pdf-preview-dialog-stub",
                  "data-title": this.title,
                  "data-url": this.url,
                  "data-loading": String(Boolean(this.loading))
                })
              : null;
          }
        })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("JgInlineFileGallery", () => {
  const downloadMock = vi.fn();
  const openBlobInNewTab = vi.fn();
  const createUrlSpy = vi.fn();
  const revokeUrlSpy = vi.fn();
  let observedElements: TestNode[] = [];
  let observerCallback: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null = null;
  const disconnectSpy = vi.fn();
  const unobserveSpy = vi.fn();

  beforeEach(() => {
    downloadMock.mockReset();
    openBlobInNewTab.mockReset();
    createUrlSpy.mockReset();
    revokeUrlSpy.mockReset();
    disconnectSpy.mockReset();
    unobserveSpy.mockReset();
    observedElements = [];
    observerCallback = null;

    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
          observerCallback = cb;
        }
        observe(el: Element) {
          observedElements.push(el as unknown as TestNode);
        }
        unobserve(el: Element) {
          unobserveSpy(el);
        }
        disconnect() {
          disconnectSpy();
        }
      }
    );

    let seq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob | MediaSource) => {
      const mime = "type" in obj && typeof obj.type === "string" && obj.type ? obj.type : "raw";
      const url = `blob:gallery-${++seq}-${mime}`;
      createUrlSpy(obj, url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revokeUrlSpy(url);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function registerStubs(app: ReturnType<typeof renderer.createApp>) {
    app.component("t-alert", defineComponent({ props: ["message"], render() { return h("div", { class: "t-alert" }, String(this.message ?? "")); } }));
    app.component("t-tag", defineComponent({ render() { return h("span", { class: "t-tag" }, this.$slots.default?.()); } }));
    app.component("t-loading", defineComponent({ props: ["text"], render() { return h("div", { class: "t-loading" }, String(this.text ?? "")); } }));
    app.component("t-popconfirm", defineComponent({
      emits: ["confirm"],
      render() {
        return h("div", { class: "t-popconfirm-stub" }, this.$slots.default?.());
      }
    }));
    app.component("t-button", defineComponent({
      props: ["disabled"],
      emits: ["click"],
      render() {
        return h("button", {
          disabled: Boolean(this.disabled),
          onClick: () => {
            if (!this.disabled) this.$emit("click");
          }
        }, this.$slots.default?.());
      }
    }));
    app.component("t-image", defineComponent({
      props: ["src", "alt"],
      emits: ["click"],
      render() {
        return h("img", {
          class: "t-image-stub",
          src: this.src,
          alt: this.alt,
          onClick: () => this.$emit("click")
        });
      }
    }));
  }

  it("renders 0ms local upload previews immediately even when canDownload is false, never creates ObjectURL for raw DOCX, and clamps lightbox on removal", async () => {
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });
    const localPhoto = new File([new Uint8Array(64)], "现场拍照.jpg", { type: "image/jpeg" });
    const localPhoto2 = new File([new Uint8Array(72)], "现场拍照2.jpg", { type: "image/jpeg" });
    const localPdf = new File([new Uint8Array(128)], "扫描合同.pdf", { type: "application/pdf" });
    const localDocx = new File([new Uint8Array(96)], "施工合同.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    const items = ref<InlineFileGalleryItem[]>([
      {
        id: "local-img",
        fileName: "现场拍照.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 64,
        localFile: localPhoto,
        uploadState: "uploading",
        uploadProgressText: "上传中…",
        canDownload: false
      },
      {
        id: "local-img-2",
        fileName: "现场拍照2.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 72,
        localFile: localPhoto2,
        uploadState: "pending",
        canDownload: false
      },
      {
        id: "local-pdf",
        fileName: "扫描合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        localFile: localPdf,
        uploadState: "pending",
        canDownload: false
      },
      {
        id: "local-docx",
        fileName: "施工合同.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 96,
        localFile: localDocx,
        uploadState: "pending",
        canDownload: false
      }
    ]);

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items: items.value }) }));
    registerStubs(app);
    app.mount(root);
    await flush();

    expect(downloadMock).not.toHaveBeenCalled();
    expect(textOf(root)).not.toContain("暂不可在线预览");
    expect(textOf(root)).toContain("上传保存后自动生成在线预览");
    const imgs = walk(root).filter((node) => node.tag === "img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.props.src).toBe("blob:gallery-1-image/jpeg");
    expect(imgs[1]?.props.src).toBe("blob:gallery-2-image/jpeg");
    const pdfStub = walk(root).find((node) => node.props.class === "continuous-pdf-stub");
    expect(pdfStub?.props["data-url"]).toBe("blob:gallery-3-application/pdf");
    // Only 3 ObjectURLs allocated (2 images + 1 PDF); raw DOCX NEVER leaks an ObjectURL!
    expect(createUrlSpy).toHaveBeenCalledTimes(3);

    // Clicking second image opens <JgTouchImageViewer> lightbox at index 1 with image titles
    (imgs[1]!.props.onClick as () => void)();
    await flush();
    const viewer = walk(root).find((node) => node.props.class === "jg-touch-image-viewer-stub");
    expect(viewer?.props["data-visible"]).toBe("true");
    expect(viewer?.props["data-index"]).toBe("1");
    expect(viewer?.props["data-titles"]).toBe("现场拍照.jpg|现场拍照2.jpg");
    expect(viewer?.props["data-z-index"]).toBe("2550");

    // Removing the second image clamps viewerIndex 1 -> 0 and revokes its URL
    items.value = items.value.filter((item) => item.id !== "local-img-2");
    await flush();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:gallery-2-image/jpeg");
    const clampedViewer = walk(root).find((node) => node.props.class === "jg-touch-image-viewer-stub");
    expect(clampedViewer?.props["data-index"]).toBe("0");

    // Removing the last image resets viewerVisible to false; re-adding image does NOT reopen lightbox
    items.value = items.value.filter((item) => item.id !== "local-img");
    await flush();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:gallery-1-image/jpeg");
    expect(walk(root).find((node) => node.props.class === "jg-touch-image-viewer-stub")).toBeUndefined();

    items.value = [
      ...items.value,
      { id: "local-img-3", fileName: "新拍.jpg", mimeType: "image/jpeg", localFile: localPhoto, canDownload: false }
    ];
    await flush();
    const reopenedViewer = walk(root).find((node) => node.props.class === "jg-touch-image-viewer-stub");
    expect(reopenedViewer?.props["data-visible"]).toBe("false");

    // Removing all remaining items revokes PDF and new image ObjectURLs cleanly
    items.value = [];
    await flush();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:gallery-3-application/pdf");
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:gallery-4-image/jpeg");

    app.unmount();
    expect(disconnectSpy).not.toHaveBeenCalled();
  });

  it("defers remote PDF/image/Word/Excel fetches until IntersectionObserver triggers, passes AbortSignal, supports collapse/expand without refetch, downloads originals passwordlessly, and cleans up on unmount", async () => {
    downloadMock.mockImplementation(async (fileId: string, body: Record<string, unknown>, delivery?: string) => {
      if (delivery === "preview-blob") {
        const mime = fileId === "img-remote" ? "image/png" : "application/pdf";
        return {
          blob: new Blob([fileId], { type: mime }),
          fileName: `${fileId}.${mime === "image/png" ? "png" : "pdf"}`,
          mimeType: mime
        };
      }
      return { fileId, body };
    });

    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const items: InlineFileGalleryItem[] = [
      { id: "i-img", fileId: "img-remote", fileName: "发票.png", mimeType: "image/png", sizeBytes: 4096 },
      { id: "i-pdf", fileId: "pdf-remote", fileName: "结算单.pdf", mimeType: "application/pdf", sizeBytes: 12000 },
      {
        id: "i-docx",
        fileId: "docx-original",
        convertedPdfFileId: "docx-converted-pdf",
        fileName: "施工合同.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 34000
      },
      {
        id: "i-doc",
        fileId: "doc-legacy",
        fileName: "历史协议.doc",
        mimeType: "application/msword",
        sizeBytes: 22000
      },
      {
        id: "i-xlsx",
        fileId: "xlsx-remote",
        fileName: "工程量清单.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 18000,
        metaItems: ["上传人：合同员"]
      },
      {
        id: "i-zip",
        fileId: "zip-remote",
        fileName: "图纸归档.zip",
        mimeType: "application/zip",
        sizeBytes: 51200
      }
    ];

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items }) }));
    registerStubs(app);
    app.mount(root);
    await flush();

    // Off-screen before IntersectionObserver intersects -> ZERO preview API calls!
    expect(downloadMock).not.toHaveBeenCalled();

    // Simulate scrolling cards into viewport
    expect(observerCallback).not.toBeNull();
    observerCallback!(
      observedElements.map((target) => ({ target: target as unknown as Element, isIntersecting: true }))
    );
    await flush();

    // Image, PDF, DOCX (prefers convertedPdfFileId), legacy DOC, and XLSX loaded; ZIP NEVER calls preview!
    const previewCalls = downloadMock.mock.calls.filter((call) => call[2] === "preview-blob");
    expect(previewCalls.map((call) => call[0]).sort()).toEqual([
      "doc-legacy",
      "docx-converted-pdf",
      "img-remote",
      "pdf-remote",
      "xlsx-remote"
    ]);
    for (const call of previewCalls) {
      expect(call[1]).not.toHaveProperty("confirmationPassword");
      expect(call[1]).toMatchObject({ accessMode: "preview" });
      expect(call[3]).toMatchObject({ signal: expect.any(AbortSignal) });
    }

    // PDF + DOCX + DOC + XLSX all auto-expand inline via ContinuousPdfPreview
    const pdfStubs = walk(root).filter((node) => node.props.class === "continuous-pdf-stub");
    expect(pdfStubs).toHaveLength(4);
    expect(textOf(root)).toContain("已转 PDF 内联阅读");

    // Accurate download labels (no hardcoded .docx for .doc or .xlsx)
    const wordBtns = walk(root).filter(
      (node) => node.tag === "button" && textOf(node).includes("下载原版 Word")
    );
    expect(wordBtns).toHaveLength(2);
    expect(textOf(root)).not.toContain("下载原版 Word (.docx)");
    expect(
      walk(root).find((node) => node.tag === "button" && textOf(node).includes("下载原版 Excel"))
    ).toBeDefined();

    // Click Word download -> downloads original fileId
    (wordBtns[0]!.props.onClick as () => void)();
    await flush();
    expect(downloadMock).toHaveBeenCalledWith("docx-original", {
      downloadReason: "单据附件下载",
      accessMode: "download"
    });

    // Per-document collapse/expand toggle hides ContinuousPdfPreview and expands without refetching
    const collapseBtns = walk(root).filter(
      (node) => node.tag === "button" && textOf(node).trim() === "收起预览"
    );
    expect(collapseBtns).toHaveLength(4);
    const previewCountBeforeToggle = downloadMock.mock.calls.filter(
      (call) => call[2] === "preview-blob"
    ).length;

    (collapseBtns[0]!.props.onClick as () => void)();
    await flush();
    expect(walk(root).filter((node) => node.props.class === "continuous-pdf-stub")).toHaveLength(3);
    const expandBtn = walk(root).find(
      (node) => node.tag === "button" && textOf(node).trim() === "展开预览"
    );
    expect(expandBtn).toBeDefined();

    (expandBtn!.props.onClick as () => void)();
    await flush();
    expect(walk(root).filter((node) => node.props.class === "continuous-pdf-stub")).toHaveLength(4);
    expect(
      downloadMock.mock.calls.filter((call) => call[2] === "preview-blob").length
    ).toBe(previewCountBeforeToggle);

    // Metadata & non-previewable ZIP card render cleanly
    expect(textOf(root)).toContain("工程量清单.xlsx");
    expect(textOf(root)).toContain("上传人：合同员");
    expect(textOf(root)).toContain("图纸归档.zip");

    app.unmount();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledTimes(5);
  });

  it("shows Office conversion loading text while an Office document preview is loading", async () => {
    let resolvePreview!: (value: { blob: Blob; fileName: string; mimeType: string }) => void;
    downloadMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        })
    );

    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            items: [
              {
                id: "xls-loading",
                fileId: "f-xls",
                fileName: "预算表.xls",
                mimeType: "application/vnd.ms-excel"
              }
            ]
          })
      })
    );
    registerStubs(app);
    app.mount(root);
    await flush();

    observerCallback!(
      observedElements.map((target) => ({ target: target as unknown as Element, isIntersecting: true }))
    );
    await flush();

    expect(textOf(root)).toContain("正在转换并加载文档预览…");
    expect(textOf(root)).toContain("在线文档预览");
    expect(textOf(root)).toContain("XLS");

    resolvePreview({
      blob: new Blob(["%PDF-1.4"], { type: "application/pdf" }),
      fileName: "预算表.pdf",
      mimeType: "application/pdf"
    });
    await flush();

    expect(textOf(root)).toContain("已转 PDF 内联阅读");
    expect(walk(root).filter((node) => node.props.class === "continuous-pdf-stub")).toHaveLength(1);
    app.unmount();
  });

  it("aborts in-flight fetches on item removal/source swap without leaking ObjectURLs and fetches convertedPdfFileId when a DOCX transitions from localFile", async () => {
    const resolvers = new Map<string, {
      resolve: (value: { blob: Blob; fileName: string; mimeType: string }) => void;
      signal: AbortSignal;
    }>();

    downloadMock.mockImplementation(
      (fileId: string, _body: Record<string, unknown>, _delivery?: string, options?: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          resolvers.set(fileId, { resolve, signal: options!.signal! });
        })
    );

    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const rawDocx = new File([new Uint8Array(64)], "合同.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    const items = ref<InlineFileGalleryItem[]>([
      { id: "swap-1", fileId: "img-v1", fileName: "票据.png", mimeType: "image/png" },
      {
        id: "docx-1",
        fileName: "合同.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        localFile: rawDocx,
        canDownload: false
      }
    ]);

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items: items.value }) }));
    registerStubs(app);
    app.mount(root);
    await flush();

    // Scroll into viewport -> img-v1 begins in-flight fetch; docx-1 has no convertedPdfFileId yet
    observerCallback!(
      observedElements.map((target) => ({ target: target as unknown as Element, isIntersecting: true }))
    );
    await flush();
    expect(resolvers.has("img-v1")).toBe(true);
    expect(createUrlSpy).toHaveBeenCalledTimes(0);

    // Swap img-v1 -> img-v2 while img-v1 is still in-flight, and attach convertedPdfFileId to docx-1!
    items.value = [
      { id: "swap-1", fileId: "img-v2", fileName: "票据-新.png", mimeType: "image/png" },
      {
        id: "docx-1",
        fileId: "docx-orig",
        convertedPdfFileId: "docx-pdf-ready",
        fileName: "合同.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        localFile: rawDocx,
        canDownload: true
      }
    ];
    await flush();
    // Newly observable docx-1 card enters viewport
    observerCallback!(
      observedElements.map((target) => ({ target: target as unknown as Element, isIntersecting: true }))
    );
    await flush();

    // img-v1's AbortSignal MUST be aborted!
    expect(resolvers.get("img-v1")!.signal.aborted).toBe(true);
    expect(resolvers.has("img-v2")).toBe(true);
    expect(resolvers.has("docx-pdf-ready")).toBe(true);

    // Late resolution of aborted img-v1 MUST NOT create or leak an ObjectURL!
    resolvers.get("img-v1")!.resolve({
      blob: new Blob(["stale"], { type: "image/png" }),
      fileName: "stale.png",
      mimeType: "image/png"
    });
    await flush();
    expect(createUrlSpy).toHaveBeenCalledTimes(0);

    // Resolve img-v2 & docx-pdf-ready cleanly
    resolvers.get("img-v2")!.resolve({
      blob: new Blob(["fresh"], { type: "image/png" }),
      fileName: "fresh.png",
      mimeType: "image/png"
    });
    resolvers.get("docx-pdf-ready")!.resolve({
      blob: new Blob(["%PDF-1.4"], { type: "application/pdf" }),
      fileName: "合同.pdf",
      mimeType: "application/pdf"
    });
    await flush();

    expect(createUrlSpy).toHaveBeenCalledTimes(2);
    const pdfStub = walk(root).find((node) => node.props.class === "continuous-pdf-stub");
    expect(pdfStub).toBeDefined();

    // Remove all items -> revokes both URLs with zero leaks
    items.value = [];
    await flush();
    expect(revokeUrlSpy).toHaveBeenCalledTimes(2);

    app.unmount();
  });

  it("caps concurrent preview fetches at 3 across sibling gallery instances via sharedInlineGalleryQueue", async () => {
    let running = 0;
    let peak = 0;
    downloadMock.mockImplementation(async (fileId: string) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 15));
      running -= 1;
      return {
        blob: new Blob([fileId], { type: "image/png" }),
        fileName: `${fileId}.png`,
        mimeType: "image/png"
      };
    });

    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h("div", [
            h(Gallery, {
              items: [
                { id: "g1-1", fileId: "f1", fileName: "1.png", mimeType: "image/png" },
                { id: "g1-2", fileId: "f2", fileName: "2.png", mimeType: "image/png" }
              ]
            }),
            h(Gallery, {
              items: [
                { id: "g2-1", fileId: "f3", fileName: "3.png", mimeType: "image/png" },
                { id: "g2-2", fileId: "f4", fileName: "4.png", mimeType: "image/png" },
                { id: "g2-3", fileId: "f5", fileName: "5.png", mimeType: "image/png" }
              ]
            })
          ])
      })
    );
    registerStubs(app);
    // Simulate environment without IntersectionObserver so all 5 cards load concurrently
    vi.stubGlobal("IntersectionObserver", undefined);
    app.mount(root);
    await vi.waitFor(() => {
      expect(createUrlSpy).toHaveBeenCalledTimes(5);
    });
    expect(downloadMock).toHaveBeenCalledTimes(5);
    expect(peak).toBeLessThanOrEqual(3);

    app.unmount();
    expect(revokeUrlSpy).toHaveBeenCalledTimes(5);
  });

  it("distinguishes 403 forbidden, 404 missing, and transient errors without offering misleading download actions", async () => {
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const makeHttpError = (message: string, status: number) =>
      Object.assign(new Error(message), { status });

    downloadMock
      .mockRejectedValueOnce(makeHttpError("当前账号暂无项目访问权限", 403))
      .mockRejectedValueOnce(makeHttpError("Not found", 404))
      .mockRejectedValueOnce(makeHttpError("网络抖动", 503));

    const items: InlineFileGalleryItem[] = [
      { id: "pdf-403", fileId: "f-403", fileName: "无权合同.pdf", mimeType: "application/pdf", canDownload: true },
      { id: "pdf-404", fileId: "f-404", fileName: "缺失合同.pdf", mimeType: "application/pdf", canDownload: true },
      { id: "pdf-503", fileId: "f-503", fileName: "临时失败合同.pdf", mimeType: "application/pdf", canDownload: true }
    ];

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items }) }));
    registerStubs(app);
    vi.stubGlobal("IntersectionObserver", undefined);
    app.mount(root);
    await vi.waitFor(() => {
      expect(walk(root).filter((node) => node.props.class === "t-alert")).toHaveLength(3);
    });
    await flush();

    const cards = walk(root).filter((node) => node.tag === "article");
    const card403 = cards.find((node) => node.props["data-jg-file-id"] === "pdf-403")!;
    const card404 = cards.find((node) => node.props["data-jg-file-id"] === "pdf-404")!;
    const card503 = cards.find((node) => node.props["data-jg-file-id"] === "pdf-503")!;

    expect(textOf(card403)).toContain("当前账号暂无权预览该文件");
    expect(textOf(card403)).not.toContain("下载原件查看");
    expect(textOf(card403)).not.toContain("重新加载预览");
    expect(walk(card403).find((node) => node.tag === "button" && textOf(node).includes("下载"))).toBeUndefined();

    expect(textOf(card404)).toContain("文件不存在或已被移除");
    expect(textOf(card404)).not.toContain("下载原件查看");
    expect(walk(card404).find((node) => node.tag === "button" && textOf(node).includes("下载"))).toBeUndefined();

    expect(textOf(card503)).toContain("重新加载预览");
    expect(textOf(card503)).toContain("下载原件查看");

    app.unmount();
  });

  it("treats capability denial message without status as 403 forbidden for images as well", async () => {
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    downloadMock.mockRejectedValueOnce(new Error("当前用户不能访问该文件"));

    const items: InlineFileGalleryItem[] = [
      { id: "img-403", fileId: "i-403", fileName: "无权凭证.png", mimeType: "image/png", canDownload: true }
    ];

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items }) }));
    registerStubs(app);
    vi.stubGlobal("IntersectionObserver", undefined);
    app.mount(root);
    await vi.waitFor(() => {
      expect(textOf(root)).toContain("当前账号暂无权预览该文件");
    });
    expect(walk(root).find((node) => node.tag === "button" && textOf(node).includes("重试"))).toBeUndefined();
    expect(walk(root).find((node) => node.tag === "button" && textOf(node).includes("下载"))).toBeUndefined();

    app.unmount();
  });

  it("hides blob new-tab image button on mobile/WeChat while keeping 大图查看 touch viewer trigger", async () => {
    vi.stubGlobal("window", { innerWidth: 390, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 MicroMessenger/8.0.47" });
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });
    const localPhoto = new File([new Uint8Array(64)], "微信拍照.jpg", { type: "image/jpeg" });
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            items: [
              { id: "wx-img", fileName: "微信拍照.jpg", mimeType: "image/jpeg", localFile: localPhoto }
            ]
          })
      })
    );
    registerStubs(app);
    app.mount(root);
    await flush();

    const buttons = walk(root)
      .filter((node) => node.tag === "button")
      .map((node) => textOf(node).trim());
    expect(buttons).toContain("大图查看");
    expect(buttons).not.toContain("新标签页查看");

    app.unmount();
  });

  it("supports confirmRemove=false (direct click remove without popconfirm), sortable move emits, and pdfPreviewMode=dialog on-demand preview", async () => {
    downloadMock.mockResolvedValue({
      blob: new Blob(["%PDF-1.4"], { type: "application/pdf" }),
      fileName: "归档合同.pdf",
      mimeType: "application/pdf"
    });
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });
    const onRemove = vi.fn();
    const onMove = vi.fn();
    const localPhoto1 = new File([new Uint8Array(32)], "照片1.jpg", { type: "image/jpeg" });
    const localPhoto2 = new File([new Uint8Array(32)], "照片2.jpg", { type: "image/jpeg" });

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            items: [
              { id: "img-1", fileName: "照片1.jpg", mimeType: "image/jpeg", localFile: localPhoto1, canRemove: true },
              { id: "img-2", fileName: "照片2.jpg", mimeType: "image/jpeg", localFile: localPhoto2, canRemove: true },
              { id: "doc-1", fileId: "f-pdf-1", fileName: "归档合同.pdf", mimeType: "application/pdf", canRemove: true }
            ],
            confirmRemove: false,
            sortable: true,
            pdfPreviewMode: "dialog",
            onRemove,
            onMove
          })
      })
    );
    registerStubs(app);
    vi.stubGlobal("IntersectionObserver", undefined);
    app.mount(root);
    await flush();

    // 1. Zero t-popconfirm when confirmRemove=false; direct click emits remove immediately
    expect(walk(root).filter((n) => n.props.class === "t-popconfirm-stub")).toHaveLength(0);
    const removeButtons = walk(root).filter((n) => n.tag === "button" && textOf(n).trim() === "移除");
    expect(removeButtons).toHaveLength(3);
    (removeButtons[0].props.onClick as () => void)();
    expect(onRemove).toHaveBeenCalledWith("img-1");

    // 2. Sortable buttons on images emit move(-1 / 1) and respect boundaries
    const moveUpBtns = walk(root).filter((n) => n.tag === "button" && textOf(n).trim() === "上移");
    const moveDownBtns = walk(root).filter((n) => n.tag === "button" && textOf(n).trim() === "下移");
    expect(moveUpBtns).toHaveLength(2);
    expect(moveUpBtns[0].props.disabled).toBe(true);
    expect(moveDownBtns[1].props.disabled).toBe(true);
    (moveUpBtns[1].props.onClick as () => void)();
    (moveDownBtns[0].props.onClick as () => void)();
    expect(onMove).toHaveBeenNthCalledWith(1, "img-2", -1);
    expect(onMove).toHaveBeenNthCalledWith(2, "img-1", 1);

    // 3. pdfPreviewMode="dialog" does not render inline ContinuousPdfPreview or auto-download remote PDF
    expect(walk(root).filter((n) => n.props.class === "continuous-pdf-stub")).toHaveLength(0);
    expect(downloadMock).not.toHaveBeenCalled();

    const previewBtn = walk(root).find((n) => n.tag === "button" && textOf(n).trim() === "在线预览")!;
    expect(previewBtn).toBeDefined();
    (previewBtn.props.onClick as () => void)();
    await flush();

    expect(downloadMock).toHaveBeenCalledTimes(1);
    const dialogStub = walk(root).find((n) => n.props.class === "jg-pdf-preview-dialog-stub");
    expect(dialogStub).toBeDefined();
    expect(dialogStub?.props["data-title"]).toBe("归档合同.pdf");

    app.unmount();
  });

  it("renders disabledReason only once in the card header without duplicating an empty doc body when canDownload is false", async () => {
    const Gallery = compileGallery({
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });

    const reason = "当前岗位无权预览或下载该合同文件";
    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Gallery, {
            items: [
              {
                id: "body-denied",
                fileName: "钢材购销合同.pdf",
                mimeType: "application/pdf",
                canDownload: false,
                disabledReason: reason
              }
            ]
          })
      })
    );
    registerStubs(app);
    vi.stubGlobal("IntersectionObserver", undefined);
    app.mount(root);
    await flush();

    const fullText = textOf(root);
    const occurrences = fullText.split(reason).length - 1;
    expect(occurrences).toBe(1);
    expect(walk(root).filter((node) => node.props.class === "jg-inline-gallery__doc-body")).toHaveLength(0);
    expect(downloadMock).not.toHaveBeenCalled();

    app.unmount();
  });
});
