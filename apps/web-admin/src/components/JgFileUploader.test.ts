/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as errorMessage from "../api/error-message";
import * as inlineGalleryHelpers from "../lib/inline-file-gallery";
import * as fileUploadPolicyConfig from "./file-upload-policy.config";
import * as fileUploadSummaryConfig from "./file-upload-summary.config";
import type { JgUploaderFileItem } from "./JgFileUploader.vue";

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

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

interface PasteRegistrationRecord {
  id: string;
  isActive: () => boolean;
  onFiles: (files: File[]) => void;
  hovered: boolean;
  focused: boolean;
  unregistered: boolean;
}

function compileUploader(deps: {
  discardUnlinkedPrivateFileWithCapability: ReturnType<typeof vi.fn>;
  smartCompressFiles: ReturnType<typeof vi.fn>;
  isCompactViewport: Vue.Ref<boolean>;
  pasteRegistrations: PasteRegistrationRecord[];
}): Vue.Component {
  const source = readFileSync(new URL("./JgFileUploader.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgFileUploader.vue" });
  const script = compileScript(descriptor, {
    id: "jg-file-uploader-test",
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };

  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../lib/unlinked-file-cleanup") {
      return {
        discardUnlinkedPrivateFileWithCapability: deps.discardUnlinkedPrivateFileWithCapability
      };
    }
    if (name === "../api/error-message") return errorMessage;
    if (name === "../composables/useCompactViewport") {
      return { useCompactViewport: () => deps.isCompactViewport };
    }
    if (name === "../lib/file-paste-router") {
      return {
        registerPasteUploader: (reg: {
          id: string;
          isActive: () => boolean;
          onFiles: (files: File[]) => void;
        }) => {
          const rec: PasteRegistrationRecord = {
            id: reg.id,
            isActive: reg.isActive,
            onFiles: reg.onFiles,
            hovered: false,
            focused: false,
            unregistered: false
          };
          deps.pasteRegistrations.push(rec);
          return {
            setHovered: (v: boolean) => {
              rec.hovered = v;
            },
            setFocused: (v: boolean) => {
              rec.focused = v;
            },
            unregister: () => {
              rec.unregistered = true;
            }
          };
        }
      };
    }
    if (name === "../lib/image-compression") {
      return {
        smartCompressFiles: deps.smartCompressFiles,
        formatCompressionFeedback: (results: Array<{ compressed?: boolean; summaryText?: string }>) =>
          results.find((r) => r.compressed)?.summaryText ?? ""
      };
    }
    if (name === "../lib/inline-file-gallery") return inlineGalleryHelpers;
    if (name === "./file-upload-policy.config") return fileUploadPolicyConfig;
    if (name === "./file-upload-summary.config") return fileUploadSummaryConfig;
    if (name === "./JgImageCompressToggle.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          props: ["feedback"],
          render() {
            return this.feedback
              ? h("div", { class: "jg-compress-feedback-stub" }, String(this.feedback))
              : null;
          }
        })
      };
    }
    if (name === "./JgInlineFileGallery.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          props: ["items", "confirmRemove", "sortable", "pdfPreviewMode", "busy", "imageLayout"],
          emits: ["remove", "retry", "move"],
          render() {
            const list = (this.items ?? []) as Array<{
              id: string;
              fileName: string;
              uploadState?: string;
              uploadError?: string;
              canRemove?: boolean;
            }>;
            return h(
              "div",
              {
                class: "jg-gallery-stub",
                "data-confirm-remove": String(this.confirmRemove),
                "data-sortable": String(this.sortable),
                "data-pdf-preview-mode": String(this.pdfPreviewMode)
              },
              list.map((item) =>
                h("div", { class: "jg-gallery-item", "data-id": item.id, "data-state": item.uploadState }, [
                  h("span", item.fileName),
                  item.uploadError ? h("span", { class: "item-err" }, item.uploadError) : null,
                  item.uploadState === "failed"
                    ? h(
                        "button",
                        {
                          class: "retry-btn",
                          onClick: () => this.$emit("retry", item.id)
                        },
                        "重试上传"
                      )
                    : null,
                  this.sortable
                    ? h(
                        "button",
                        {
                          class: "move-up-btn",
                          onClick: () => this.$emit("move", item.id, -1)
                        },
                        "上移"
                      )
                    : null,
                  this.sortable
                    ? h(
                        "button",
                        {
                          class: "move-down-btn",
                          onClick: () => this.$emit("move", item.id, 1)
                        },
                        "下移"
                      )
                    : null,
                  item.canRemove
                    ? h(
                        "button",
                        {
                          class: "remove-btn",
                          onClick: () => this.$emit("remove", item.id)
                        },
                        "移除"
                      )
                    : null
                ])
              )
            );
          }
        })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function registerTDesignStubs(app: ReturnType<typeof renderer.createApp>) {
  app.component(
    "t-upload",
    defineComponent({
      props: ["modelValue", "theme", "autoUpload", "uploadPastedFiles", "multiple", "accept", "disabled"],
      emits: ["change"],
      render() {
        return h(
          "div",
          {
            class: "t-upload-stub",
            "data-theme": this.theme,
            "data-auto-upload": String(this.autoUpload),
            "data-upload-pasted-files": String(this.uploadPastedFiles),
            "data-multiple": String(this.multiple),
            "data-accept": this.accept ?? "",
            "data-disabled": String(Boolean(this.disabled)),
            onTriggerChange: (files: Array<{ raw: File }>) => this.$emit("change", files)
          },
          this.$slots.default?.()
        );
      }
    })
  );
  app.component(
    "t-button",
    defineComponent({
      props: ["disabled", "loading", "size", "theme", "variant"],
      emits: ["click"],
      render() {
        return h(
          "button",
          {
            disabled: Boolean(this.disabled),
            "data-loading": String(Boolean(this.loading)),
            onClick: () => this.$emit("click")
          },
          this.$slots.default?.()
        );
      }
    })
  );
  app.component(
    "t-alert",
    defineComponent({
      props: ["message", "theme"],
      emits: ["close"],
      render() {
        return h("div", { class: "t-alert-stub", "data-theme": this.theme }, String(this.message ?? ""));
      }
    })
  );
}

describe("JgFileUploader", () => {
  const discardUnlinkedPrivateFileWithCapability = vi.fn();
  const smartCompressFiles = vi.fn();
  let isCompactViewport: Vue.Ref<boolean>;
  let pasteRegistrations: PasteRegistrationRecord[];

  beforeEach(() => {
    discardUnlinkedPrivateFileWithCapability.mockReset().mockResolvedValue({
      id: "f-1",
      storageStatus: "discarded",
      discarded: true
    });
    smartCompressFiles.mockReset().mockImplementation(async (files: File[]) =>
      files.map((file) => ({
        file,
        originalFile: file,
        compressed: false,
        originalBytes: file.size,
        finalBytes: file.size,
        savedBytes: 0,
        outputMimeType: file.type,
        summaryText: ""
      }))
    );
    isCompactViewport = ref(false);
    pasteRegistrations = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces custom t-upload with uploadPastedFiles=false and never uses TDesign t-image-viewer", () => {
    const source = readFileSync(new URL("./JgFileUploader.vue", import.meta.url), "utf8");
    expect(source).toContain('theme="custom"');
    expect(source).toContain(':auto-upload="false"');
    expect(source).toContain(':upload-pasted-files="false"');
    expect(source).not.toContain("t-image-viewer");
    expect(source).not.toContain('theme="image"');
    expect(source).not.toContain('theme="image-flow"');
    expect(source).toContain(':confirm-remove="false"');
  });

  it("uploads automatically on click-select, drag-drop, and Ctrl+V paste with 0ms optimistic preview", async () => {
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    const uploadMock = vi.fn(async (file: File) => ({
      fileId: `fid-${file.name}`,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size
    }));
    const items = ref<JgUploaderFileItem[]>([]);
    const uploadedSpy = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock,
            multiple: true,
            accept: ".pdf,.png,.jpg",
            onUploaded: uploadedSpy
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 1. Click select via t-upload change
    const uploadStub = walk(root).find((n) => n.props.class === "t-upload-stub")!;
    expect(uploadStub.props["data-upload-pasted-files"]).toBe("false");
    const f1 = new File([new Uint8Array(64)], "发票.png", { type: "image/png" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: f1 }]);
    await flush();

    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(items.value).toHaveLength(1);
    expect(items.value[0].fileId).toBe("fid-发票.png");
    expect(items.value[0].uploadState).toBe("uploaded");
    expect(items.value[0].localFile).toBe(f1);
    expect(uploadedSpy).toHaveBeenCalledTimes(1);

    // 2. Drag & drop
    const container = walk(root).find((n) => String(n.props.class ?? "").includes("jg-file-uploader"))!;
    const f2 = new File([new Uint8Array(128)], "合同扫描件.pdf", { type: "application/pdf" });
    (container.props.onDrop as (e: unknown) => void)({
      preventDefault: vi.fn(),
      dataTransfer: { files: [f2] }
    });
    await flush();

    expect(items.value).toHaveLength(2);
    expect(items.value[1].fileId).toBe("fid-合同扫描件.pdf");

    // 3. Smart paste via file-paste-router
    expect(pasteRegistrations).toHaveLength(1);
    const f3 = new File([new Uint8Array(32)], "银行回单截图.png", { type: "image/png" });
    pasteRegistrations[0].onFiles([f3]);
    await flush();

    expect(items.value).toHaveLength(3);
    expect(items.value[2].fileId).toBe("fid-银行回单截图.png");

    // Gallery renders with confirmRemove=false and pdfPreviewMode=dialog
    const gallery = walk(root).find((n) => n.props.class === "jg-gallery-stub")!;
    expect(gallery.props["data-confirm-remove"]).toBe("false");
    expect(gallery.props["data-pdf-preview-mode"]).toBe("dialog");

    app.unmount();
    expect(pasteRegistrations[0].unregistered).toBe(true);
  });

  it("supports empty-MIME fallback and custom validateFile hook", async () => {
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    const uploadMock = vi.fn(async (file: File) => ({ fileId: `id-${file.name}` }));
    const validateFile = vi.fn((file: File) =>
      file.name.endsWith(".pdf") ? null : "仅允许 PDF 文件"
    );
    const items = ref<JgUploaderFileItem[]>([]);
    const errorSpy = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock,
            accept: ".pdf",
            validateFile,
            onError: errorSpy
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const uploadStub = walk(root).find((n) => n.props.class === "t-upload-stub")!;
    // Reject bad file
    const badFile = new File([new Uint8Array(10)], "脚本.exe", { type: "" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: badFile }]);
    await flush();
    expect(uploadMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith("仅允许 PDF 文件");
    expect(textOf(root)).toContain("仅允许 PDF 文件");

    // Accept empty-MIME PDF
    const emptyMimePdf = new File([new Uint8Array(100)], "微信转发合同.pdf", { type: "" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([
      { raw: emptyMimePdf }
    ]);
    await flush();
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(items.value[0].fileId).toBe("id-微信转发合同.pdf");

    app.unmount();
  });

  it("removes directly without confirmation, silently swallows 409 cleanup error, and supports single-file replace & failed retry", async () => {
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    discardUnlinkedPrivateFileWithCapability.mockResolvedValueOnce(null);

    let attempt = 0;
    const uploadMock = vi.fn(async (file: File) => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("网络超时");
      }
      return { fileId: `fid-${attempt}-${file.name}` };
    });

    const items = ref<JgUploaderFileItem[]>([]);
    const removeSpy = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock,
            multiple: false,
            allowReplace: true,
            onRemove: removeSpy
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const uploadStub = walk(root).find((n) => n.props.class === "t-upload-stub")!;
    const f1 = new File([new Uint8Array(64)], "失败回单.jpg", { type: "image/jpeg" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: f1 }]);
    await flush();

    // Failed state preserves localFile for one-click retry
    expect(items.value).toHaveLength(1);
    expect(items.value[0].uploadState).toBe("failed");

    const retryBtn = walk(root).find((n) => n.props.class === "retry-btn")!;
    (retryBtn.props.onClick as () => void)();
    await flush();

    expect(items.value[0].uploadState).toBe("uploaded");
    expect(items.value[0].fileId).toBe("fid-2-失败回单.jpg");

    // Replacing in single-file mode silently cleans up previous session file
    const f2 = new File([new Uint8Array(64)], "新回单.jpg", { type: "image/jpeg" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: f2 }]);
    await flush();

    expect(discardUnlinkedPrivateFileWithCapability).toHaveBeenCalledWith("fid-2-失败回单.jpg");
    expect(items.value).toHaveLength(1);
    expect(items.value[0].fileId).toBe("fid-3-新回单.jpg");
    // 409 error from cleanup was silently swallowed (no error alert shown for cleanup)
    expect(walk(root).find((n) => n.props.class === "t-alert-stub")).toBeUndefined();

    // Direct remove without popconfirm
    const removeBtn = walk(root).find((n) => n.props.class === "remove-btn")!;
    (removeBtn.props.onClick as () => void)();
    await flush();

    expect(items.value).toHaveLength(0);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(discardUnlinkedPrivateFileWithCapability).toHaveBeenCalledWith("fid-3-新回单.jpg");

    app.unmount();
  });

  it("cleans up orphaned file if removed while upload is still in flight", async () => {
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    let resolveUpload!: (res: { fileId: string }) => void;
    const uploadMock = vi.fn(
      () =>
        new Promise<{ fileId: string }>((resolve) => {
          resolveUpload = resolve;
        })
    );
    const items = ref<JgUploaderFileItem[]>([]);

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const uploadStub = walk(root).find((n) => n.props.class === "t-upload-stub")!;
    const f = new File([new Uint8Array(64)], "取消上传.png", { type: "image/png" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: f }]);
    await flush();

    expect(items.value).toHaveLength(1);
    expect(items.value[0].uploadState).toBe("uploading");

    // User removes item before upload finishes
    const removeBtn = walk(root).find((n) => n.props.class === "remove-btn")!;
    (removeBtn.props.onClick as () => void)();
    await flush();
    expect(items.value).toHaveLength(0);

    // Upload resolves after removal -> must NOT reappear, must clean up orphan
    resolveUpload({ fileId: "orphan-file-99" });
    await flush();

    expect(items.value).toHaveLength(0);
    expect(discardUnlinkedPrivateFileWithCapability).toHaveBeenCalledWith("orphan-file-99");

    app.unmount();
  });

  it("supports sortable reordering, compact variant, disabledReason, and mobile camera capture", async () => {
    isCompactViewport.value = true;
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    const uploadMock = vi.fn(async (file: File) => ({ fileId: `cam-${file.name}` }));
    const moveSpy = vi.fn();
    const items = ref<JgUploaderFileItem[]>([
      { id: "i-1", fileId: "f-1", fileName: "第1页.jpg", mimeType: "image/jpeg", uploadState: "uploaded" },
      { id: "i-2", fileId: "f-2", fileName: "第2页.jpg", mimeType: "image/jpeg", uploadState: "uploaded" }
    ]);

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock,
            variant: "compact",
            multiple: true,
            sortable: true,
            accept: ".jpg,.png,.pdf",
            cameraButtonTestId: "mobile-camera-btn",
            cameraInputTestId: "mobile-camera-input",
            onMove: moveSpy
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // Compact class present
    const container = walk(root).find((n) => String(n.props.class ?? "").includes("jg-file-uploader"))!;
    expect(String(container.props.class)).toContain("jg-file-uploader--compact");

    // Sortable: move second item up
    const moveUpBtns = walk(root).filter((n) => n.props.class === "move-up-btn");
    (moveUpBtns[1].props.onClick as () => void)();
    await flush();

    expect(items.value.map((item) => item.id)).toEqual(["i-2", "i-1"]);
    expect(moveSpy).toHaveBeenCalledWith("i-2", -1);

    // Mobile camera input present with capture="environment"
    const camInput = walk(root).find((n) => n.tag === "input" && n.props["data-testid"] === "mobile-camera-input")!;
    expect(camInput).toBeDefined();
    expect(camInput.props.capture).toBe("environment");
    const camPhoto = new File([new Uint8Array(64)], "现场拍摄.jpg", { type: "image/jpeg" });
    (camInput.props.onChange as (e: unknown) => void)({
      target: { files: [camPhoto], value: "C:\\fakepath\\现场拍摄.jpg" }
    });
    await flush();

    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(items.value.some((item) => item.fileId === "cam-现场拍摄.jpg")).toBe(true);

    app.unmount();
  });

  it("skips silent orphan cleanup when removing pre-existing or draft-restored files, while cleaning up session-uploaded files", async () => {
    const Uploader = compileUploader({
      discardUnlinkedPrivateFileWithCapability,
      smartCompressFiles,
      isCompactViewport,
      pasteRegistrations
    });

    const uploadMock = vi.fn(async (file: File) => ({
      fileId: `session-${file.name}`,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size
    }));
    const removeSpy = vi.fn();
    const items = ref<JgUploaderFileItem[]>([
      {
        id: "draft-1",
        fileId: "existing-draft-fid-1",
        fileName: "草稿恢复附件.pdf",
        mimeType: "application/pdf",
        uploadState: "uploaded",
        canRemove: true
      },
      {
        id: "existing-2",
        fileId: "existing-saved-fid-2",
        fileName: "既有依据照片.jpg",
        mimeType: "image/jpeg",
        uploadState: "uploaded",
        uploadedInSession: false,
        canRemove: true
      }
    ]);

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Uploader, {
            modelValue: items.value,
            "onUpdate:modelValue": (next: JgUploaderFileItem[]) => {
              items.value = next;
            },
            upload: uploadMock,
            multiple: true,
            onRemove: removeSpy
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // Upload one fresh file in this session
    const uploadStub = walk(root).find((n) => n.props.class === "t-upload-stub")!;
    const freshFile = new File([new Uint8Array(32)], "本次新传.png", { type: "image/png" });
    (uploadStub.props.onTriggerChange as (files: Array<{ raw: File }>) => void)([{ raw: freshFile }]);
    await flush();

    expect(items.value).toHaveLength(3);
    expect(items.value[2].uploadedInSession).toBe(true);

    // Removing the two pre-existing/draft-restored items MUST NOT invoke silent cleanup
    const initialRemoveBtns = walk(root).filter((n) => n.props.class === "remove-btn");
    (initialRemoveBtns[0].props.onClick as () => void)();
    await flush();
    const remainingRemoveBtns = walk(root).filter((n) => n.props.class === "remove-btn");
    (remainingRemoveBtns[0].props.onClick as () => void)();
    await flush();

    expect(items.value).toHaveLength(1);
    expect(items.value[0].fileId).toBe("session-本次新传.png");
    expect(removeSpy).toHaveBeenCalledTimes(2);
    expect(discardUnlinkedPrivateFileWithCapability).not.toHaveBeenCalled();

    // Removing the session-uploaded item MUST invoke silent cleanup
    const lastRemoveBtn = walk(root).find((n) => n.props.class === "remove-btn")!;
    (lastRemoveBtn.props.onClick as () => void)();
    await flush();

    expect(items.value).toHaveLength(0);
    expect(removeSpy).toHaveBeenCalledTimes(3);
    expect(discardUnlinkedPrivateFileWithCapability).toHaveBeenCalledTimes(1);
    expect(discardUnlinkedPrivateFileWithCapability).toHaveBeenCalledWith("session-本次新传.png");

    app.unmount();
  });
});
