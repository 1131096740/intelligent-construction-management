import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toastInfoMock = vi.fn();

vi.mock("./feedback-toast", () => ({
  toastInfo: (...args: unknown[]) => toastInfoMock(...args)
}));

import {
  getRegisteredPasteUploaderCountForTests,
  registerPasteUploader,
  resetPasteRouterForTests
} from "./file-paste-router";

class MockElement {
  tagName: string;
  attributes = new Map<string, string>();
  classes = new Set<string>();
  children: MockElement[] = [];
  parent: MockElement | null = null;
  isContentEditable = false;
  isConnected = true;
  styleZIndex = "";
  styleDisplay = "block";
  hovered = false;

  constructor(tagName: string, attrs: Record<string, string> = {}, classes: string[] = []) {
    this.tagName = tagName.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      this.attributes.set(k, v);
    }
    for (const cls of classes) {
      this.classes.add(cls);
    }
  }

  appendChild(child: MockElement): MockElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }

  matches(selector: string): boolean {
    if (selector === ":hover") return this.hovered;
    if (selector.startsWith(".")) return this.classes.has(selector.slice(1));
    return false;
  }

  closest(selectorList: string): MockElement | null {
    const selectors = selectorList.split(",").map((part) => part.trim());
    const matchesNode = (node: MockElement): boolean =>
      selectors.some((selector) => {
        if (selector.startsWith(".") && node.classes.has(selector.slice(1))) {
          return true;
        }
        if (selector === '[contenteditable="true"]' && node.isContentEditable) {
          return true;
        }
        return (
          selector === '[data-jg-text-paste-target="true"]' &&
          node.getAttribute("data-jg-text-paste-target") === "true"
        );
      });
    if (matchesNode(this)) return this;
    let cursor: MockElement | null = this.parent;
    while (cursor) {
      if (matchesNode(cursor)) return cursor;
      cursor = cursor.parent;
    }
    return null;
  }
}

function createPasteEvent(options: {
  files?: File[];
  items?: Array<{ kind: string; file: File | null }>;
  text?: string;
  html?: string;
  target?: unknown;
}) {
  let defaultPrevented = false;
  const event = {
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault: vi.fn(() => {
      defaultPrevented = true;
    }),
    target: options.target ?? null,
    clipboardData: {
      files: options.files ?? [],
      items: (options.items ?? []).map((item) => ({
        kind: item.kind,
        getAsFile: () => item.file
      })),
      getData(type: string) {
        if (type === "text/plain") return options.text ?? "";
        if (type === "text/html") return options.html ?? "";
        return "";
      }
    }
  };
  return event;
}

describe("file-paste-router", () => {
  let listeners: Map<string, Set<(event: unknown) => void>>;
  let activeElement: MockElement | null;
  let overlays: MockElement[];

  beforeEach(() => {
    toastInfoMock.mockReset();
    listeners = new Map();
    activeElement = null;
    overlays = [];

    vi.stubGlobal("HTMLElement", MockElement);
    vi.stubGlobal("window", {
      getComputedStyle: (el: MockElement) => ({
        display: el.styleDisplay,
        visibility: "visible",
        zIndex: el.styleZIndex
      })
    });
    vi.stubGlobal("document", {
      get activeElement() {
        return activeElement;
      },
      addEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(handler);
      }),
      removeEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
        listeners.get(type)?.delete(handler);
      }),
      querySelectorAll: vi.fn(() => overlays)
    });
  });

  afterEach(() => {
    resetPasteRouterForTests();
    vi.unstubAllGlobals();
  });

  function dispatchPaste(event: ReturnType<typeof createPasteEvent>) {
    for (const handler of listeners.get("paste") ?? []) {
      handler(event);
    }
  }

  it("ignores plain text paste with no files and never prevents default", () => {
    const onFiles = vi.fn();
    const uploaderEl = new MockElement("div");
    registerPasteUploader({
      id: "single-slot",
      element: uploaderEl as unknown as HTMLElement,
      isActive: () => true,
      onFiles
    });

    const event = createPasteEvent({ text: "普通合同条款文本" });
    dispatchPaste(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("routes pasted screenshot directly to the sole active uploader and detaches listener when all unregister", () => {
    const onFiles = vi.fn();
    const uploaderEl = new MockElement("div");
    const handle = registerPasteUploader({
      id: "sole-slot",
      element: uploaderEl as unknown as HTMLElement,
      isActive: () => true,
      onFiles
    });
    expect(getRegisteredPasteUploaderCountForTests()).toBe(1);
    expect(listeners.get("paste")?.size).toBe(1);

    const screenshot = new File([new Uint8Array(16)], "截图.png", { type: "image/png" });
    const event = createPasteEvent({
      items: [{ kind: "file", file: screenshot }]
    });
    dispatchPaste(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([screenshot]);

    handle.unregister();
    expect(getRegisteredPasteUploaderCountForTests()).toBe(0);
    expect(listeners.get("paste")?.size ?? 0).toBe(0);
  });

  it("never hijacks Excel/text-with-image paste inside inputs, TipTap editors, JgBusinessGrid, or NotionBillTable", () => {
    const onFiles = vi.fn();
    const uploaderEl = new MockElement("div");
    registerPasteUploader({
      id: "form-slot",
      element: uploaderEl as unknown as HTMLElement,
      isActive: () => true,
      onFiles
    });

    const excelPng = new File([new Uint8Array(8)], "excel.png", { type: "image/png" });

    const targets = [
      new MockElement("input", { type: "text" }),
      new MockElement("textarea"),
      new MockElement("div", {}, ["tiptap"]),
      new MockElement("div", {}, ["jg-business-grid"]),
      new MockElement("div", {}, ["notion-bill-table"])
    ];

    for (const target of targets) {
      activeElement = target;
      const event = createPasteEvent({
        files: [excelPng],
        text: "A1\tB1\n100\t200",
        target
      });
      dispatchPaste(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(onFiles).not.toHaveBeenCalled();
    }

    // Pure screenshot (no text/html payload) still uploads even if cursor happens to sit in a text input
    activeElement = targets[0];
    const pureShot = createPasteEvent({
      files: [excelPng],
      target: targets[0]
    });
    dispatchPaste(pureShot);
    expect(pureShot.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([excelPng]);
  });

  it("routes multi-slot paste by focus > hover and shows guidance toast when no slot is targeted", () => {
    const onFilesA = vi.fn();
    const onFilesB = vi.fn();
    const elA = new MockElement("div");
    const elB = new MockElement("div");

    const handleA = registerPasteUploader({
      id: "slot-a",
      element: elA as unknown as HTMLElement,
      isActive: () => true,
      onFiles: onFilesA
    });
    const handleB = registerPasteUploader({
      id: "slot-b",
      element: elB as unknown as HTMLElement,
      isActive: () => true,
      onFiles: onFilesB
    });

    const file1 = new File([new Uint8Array(8)], "凭证1.png", { type: "image/png" });
    const ambiguousEvent = createPasteEvent({ files: [file1] });
    dispatchPaste(ambiguousEvent);
    expect(ambiguousEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFilesA).not.toHaveBeenCalled();
    expect(onFilesB).not.toHaveBeenCalled();
    expect(toastInfoMock).toHaveBeenCalledTimes(1);

    // Hover slot B -> routes to B
    handleB.setHovered(true);
    const hoverEvent = createPasteEvent({ files: [file1] });
    dispatchPaste(hoverEvent);
    expect(onFilesB).toHaveBeenCalledWith([file1]);
    expect(onFilesA).not.toHaveBeenCalled();

    // Focus slot A while B is hovered -> focus takes precedence over hover
    handleA.setFocused(true);
    const focusEvent = createPasteEvent({ files: [file1] });
    dispatchPaste(focusEvent);
    expect(onFilesA).toHaveBeenCalledWith([file1]);
    expect(onFilesB).toHaveBeenCalledTimes(1);
  });

  it("scopes paste strictly to the topmost visible modal overlay and never leaks to background uploaders", () => {
    const bgFiles = vi.fn();
    const modalFiles = vi.fn();
    const bgEl = new MockElement("div");
    const modalContainer = new MockElement("div", { role: "dialog", "aria-modal": "true" }, ["t-dialog__ctx"]);
    modalContainer.styleZIndex = "2500";
    const modalUploaderEl = new MockElement("div");
    modalContainer.appendChild(modalUploaderEl);

    registerPasteUploader({
      id: "bg-slot",
      element: bgEl as unknown as HTMLElement,
      isActive: () => true,
      onFiles: bgFiles
    });
    registerPasteUploader({
      id: "modal-slot",
      element: modalUploaderEl as unknown as HTMLElement,
      isActive: () => true,
      onFiles: modalFiles
    });

    overlays = [modalContainer];
    const file = new File([new Uint8Array(8)], "弹窗截图.png", { type: "image/png" });
    const event = createPasteEvent({ files: [file] });
    dispatchPaste(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(modalFiles).toHaveBeenCalledWith([file]);
    expect(bgFiles).not.toHaveBeenCalled();

    // If a higher modal opens with no uploader inside, paste must not leak to lower modals or background
    const emptyTopModal = new MockElement("div", { role: "dialog", "aria-modal": "true" });
    emptyTopModal.styleZIndex = "2560";
    overlays = [modalContainer, emptyTopModal];
    const blockedEvent = createPasteEvent({ files: [file] });
    dispatchPaste(blockedEvent);
    expect(blockedEvent.preventDefault).not.toHaveBeenCalled();
    expect(modalFiles).toHaveBeenCalledTimes(1);
    expect(bgFiles).not.toHaveBeenCalled();
  });
});
