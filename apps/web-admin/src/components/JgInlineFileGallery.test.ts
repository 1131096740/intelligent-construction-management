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
  getPrivateFileDownloadTicketCapability: ReturnType<typeof vi.fn>;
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
        getPrivateFileDownloadTicketCapability: deps.getPrivateFileDownloadTicketCapability,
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
  const capabilityMock = vi.fn();
  const downloadMock = vi.fn();
  const openBlobInNewTab = vi.fn();
  const createUrlSpy = vi.fn();
  const revokeUrlSpy = vi.fn();
  let observedElements: TestNode[] = [];
  let observerCallback: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null = null;
  const disconnectSpy = vi.fn();
  const unobserveSpy = vi.fn();

  beforeEach(() => {
    capabilityMock.mockReset();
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
    app.component("t-popconfirm", defineComponent({ render() { return h("div", this.$slots.default?.()); } }));
    app.component("t-button", defineComponent({
      emits: ["click"],
      render() { return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.()); }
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
    app.component("t-image-viewer", defineComponent({
      props: ["visible", "index", "images"],
      render() {
        return h("div", {
          class: "t-image-viewer-stub",
          "data-visible": String(Boolean(this.visible)),
          "data-index": String(this.index ?? 0),
          "data-count": String(Array.isArray(this.images) ? this.images.length : 0)
        });
      }
    }));
  }

  it("renders 0ms local upload previews immediately without network calls and revokes ObjectURLs on removal/unmount", async () => {
    const Gallery = compileGallery({
      getPrivateFileDownloadTicketCapability: capabilityMock,
      downloadPrivateFileByTicket: downloadMock,
      openBlobInNewTab
    });
    const localPhoto = new File([new Uint8Array(64)], "现场拍照.jpg", { type: "image/jpeg" });
    const items = ref<InlineFileGalleryItem[]>([
      {
        id: "local-1",
        fileName: "现场拍照.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 64,
        localFile: localPhoto,
        uploadState: "uploading",
        uploadProgressText: "上传中…"
      }
    ]);

    const root = makeNode("root");
    const app = renderer.createApp(defineComponent({ render: () => h(Gallery, { items: items.value }) }));
    registerStubs(app);
    app.mount(root);
    await flush();

    expect(capabilityMock).not.toHaveBeenCalled();
    expect(downloadMock).not.toHaveBeenCalled();
    const img = walk(root).find((node) => node.tag === "img");
    expect(img?.props.src).toBe("blob:gallery-1-image/jpeg");

    // Clicking image opens <t-image-viewer> lightbox
    (img!.props.onClick as () => void)();
    await flush();
    const viewer = walk(root).find((node) => node.props.class === "t-image-viewer-stub");
    expect(viewer?.props["data-visible"]).toBe("true");

    // Removing item revokes its ObjectURL cleanly
    items.value = [];
    await flush();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:gallery-1-image/jpeg");

    app.unmount();
    expect(disconnectSpy).not.toHaveBeenCalled();
  });

  it("defers remote PDF/image/DOCX-PDF fetches until IntersectionObserver triggers, downloads original DOCX and other formats passwordlessly, and cleans up on unmount", async () => {
    capabilityMock.mockResolvedValue({
      availableActions: ["create_private_file_download_ticket"]
    });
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
      getPrivateFileDownloadTicketCapability: capabilityMock,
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
        id: "i-xlsx",
        fileId: "xlsx-remote",
        fileName: "工程量清单.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 18000,
        metaItems: ["上传人：合同员"]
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

    // Image, PDF, and DOCX's convertedPdfFileId loaded; XLSX NEVER calls preview!
    const previewCalls = downloadMock.mock.calls.filter((call) => call[2] === "preview-blob");
    expect(previewCalls.map((call) => call[0]).sort()).toEqual([
      "docx-converted-pdf",
      "img-remote",
      "pdf-remote"
    ]);
    for (const call of previewCalls) {
      expect(call[1]).not.toHaveProperty("confirmationPassword");
      expect(call[1]).toMatchObject({ accessMode: "preview" });
    }

    // DOCX renders inline ContinuousPdfPreview + "下载原版 Word (.docx)" downloading original fileId
    const pdfStubs = walk(root).filter((node) => node.props.class === "continuous-pdf-stub");
    expect(pdfStubs).toHaveLength(2);
    const docxBtn = walk(root).find(
      (node) => node.tag === "button" && textOf(node).includes("下载原版 Word (.docx)")
    );
    expect(docxBtn).toBeDefined();
    (docxBtn!.props.onClick as () => void)();
    await flush();
    expect(downloadMock).toHaveBeenCalledWith("docx-original", {
      downloadReason: "单据附件下载",
      accessMode: "download"
    });

    // Other format (XLSX) renders crisp card with metadata & 1-click passwordless download
    expect(textOf(root)).toContain("工程量清单.xlsx");
    expect(textOf(root)).toContain("上传人：合同员");

    app.unmount();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledTimes(3);
  });
});
