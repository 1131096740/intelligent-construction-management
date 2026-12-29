import { toastInfo } from "./feedback-toast";

export interface PasteUploaderRegistration {
  id: string;
  element: HTMLElement | null | (() => HTMLElement | null);
  isActive: () => boolean;
  onFiles: (files: File[]) => void;
  onAmbiguousPaste?: () => void;
}

export interface PasteUploaderHandle {
  setHovered: (hovered: boolean) => void;
  setFocused: (focused: boolean) => void;
  unregister: () => void;
}

interface InternalEntry {
  id: string;
  registration: PasteUploaderRegistration;
  hovered: boolean;
  focused: boolean;
  lastHoveredAt: number;
  lastFocusedAt: number;
}

const entries = new Map<string, InternalEntry>();
let listenerAttached = false;
let interactionSeq = 0;

function resolveElement(entry: InternalEntry): HTMLElement | null {
  const target = entry.registration.element;
  if (typeof target === "function") {
    return target();
  }
  return target ?? null;
}

function isElementVisible(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (typeof el.isConnected === "boolean" && !el.isConnected) return false;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

function parseZIndex(el: HTMLElement): number {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return 0;
  }
  const raw = window.getComputedStyle(el).zIndex;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function findTopmostVisibleOverlay(): HTMLElement | null {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return null;
  }
  const selector =
    '.t-dialog__ctx:not(.t-dialog__ctx--hide), .t-drawer--open, [role="dialog"][aria-modal="true"]';
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(isElementVisible);
  if (nodes.length === 0) return null;

  // Deduplicate nested dialog inside .t-dialog__ctx by preferring the outer container
  // unless an inner modal dialog carries a strictly higher z-index.
  let best = nodes[0];
  let bestZ = parseZIndex(best);
  for (let i = 1; i < nodes.length; i += 1) {
    const candidate = nodes[i];
    const z = parseZIndex(candidate);
    if (z > bestZ) {
      best = candidate;
      bestZ = z;
    } else if (z === bestZ && !best.contains(candidate)) {
      best = candidate;
      bestZ = z;
    }
  }
  return best;
}

function isNodeInsideElement(container: HTMLElement | null, node: Node | null): boolean {
  if (!container || !node) return false;
  if (container === node) return true;
  if (typeof container.contains === "function") {
    return container.contains(node);
  }
  return false;
}

function isEditableOrTableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = (target.getAttribute("type") || "text").toLowerCase();
    return type !== "button" && type !== "checkbox" && type !== "radio" && type !== "file" && type !== "submit";
  }
  if (target.isContentEditable) return true;
  if (typeof target.closest === "function") {
    const editableAncestor = target.closest(
      '[contenteditable="true"], .tiptap, .ProseMirror, .jg-business-grid, .notion-bill-table, [data-jg-text-paste-target="true"]'
    );
    if (editableAncestor) return true;
  }
  return false;
}

function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (file) files.push(file);
    }
  }
  if (files.length === 0 && clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (item && item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

function hasNonEmptyTextPayload(clipboardData: DataTransfer | null | undefined): boolean {
  if (!clipboardData || typeof clipboardData.getData !== "function") return false;
  const plain = clipboardData.getData("text/plain");
  if (typeof plain === "string" && plain.trim().length > 0) return true;
  const html = clipboardData.getData("text/html");
  if (typeof html === "string" && html.trim().length > 0) return true;
  return false;
}

function isEntryFocused(entry: InternalEntry): boolean {
  if (entry.focused) return true;
  const el = resolveElement(entry);
  if (!el || typeof document === "undefined") return false;
  return isNodeInsideElement(el, document.activeElement);
}

function isEntryHovered(entry: InternalEntry): boolean {
  if (entry.hovered) return true;
  const el = resolveElement(entry);
  if (!el || typeof el.matches !== "function") return false;
  try {
    return el.matches(":hover");
  } catch {
    return false;
  }
}

function handleDocumentPaste(event: ClipboardEvent): void {
  if (event.defaultPrevented || entries.size === 0) return;

  const files = extractClipboardFiles(event.clipboardData);
  if (files.length === 0) {
    return;
  }

  const activeEntries = Array.from(entries.values()).filter((entry) => {
    try {
      return entry.registration.isActive();
    } catch {
      return false;
    }
  });
  if (activeEntries.length === 0) return;

  const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  const eventTarget = (event.target as HTMLElement | null) ?? activeEl;
  const targetInsideAnyUploader = activeEntries.some((entry) => {
    const el = resolveElement(entry);
    return isNodeInsideElement(el, eventTarget) || isNodeInsideElement(el, activeEl);
  });

  // Never hijack text/spreadsheet/rich-text paste when the user is pasting inside
  // an input/textarea/editor/table and the clipboard also carries text/html (e.g. Excel cells).
  if (
    !targetInsideAnyUploader &&
    (isEditableOrTableTarget(eventTarget) || isEditableOrTableTarget(activeEl)) &&
    hasNonEmptyTextPayload(event.clipboardData)
  ) {
    return;
  }

  const topmostOverlay = findTopmostVisibleOverlay();
  let candidates = activeEntries;
  if (topmostOverlay) {
    candidates = activeEntries.filter((entry) =>
      isNodeInsideElement(topmostOverlay, resolveElement(entry))
    );
    if (candidates.length === 0) {
      return;
    }
  }

  let chosen: InternalEntry | null = null;
  if (candidates.length === 1) {
    chosen = candidates[0];
  } else {
    const focused = candidates
      .filter(isEntryFocused)
      .sort((a, b) => b.lastFocusedAt - a.lastFocusedAt);
    if (focused.length > 0) {
      chosen = focused[0];
    } else {
      const hovered = candidates
        .filter(isEntryHovered)
        .sort((a, b) => b.lastHoveredAt - a.lastHoveredAt);
      if (hovered.length > 0) {
        chosen = hovered[0];
      }
    }
  }

  if (!chosen) {
    event.preventDefault();
    const customNotifier = candidates.find((entry) => entry.registration.onAmbiguousPaste)?.registration.onAmbiguousPaste;
    if (customNotifier) {
      customNotifier();
    } else {
      toastInfo("页面有多个上传区，请先点击或将鼠标移至目标上传区后再粘贴文件");
    }
    return;
  }

  event.preventDefault();
  chosen.registration.onFiles(files);
}

function attachGlobalListener(): void {
  if (listenerAttached || typeof document === "undefined" || typeof document.addEventListener !== "function") {
    return;
  }
  document.addEventListener("paste", handleDocumentPaste);
  listenerAttached = true;
}

function detachGlobalListener(): void {
  if (!listenerAttached || typeof document === "undefined" || typeof document.removeEventListener !== "function") {
    return;
  }
  document.removeEventListener("paste", handleDocumentPaste);
  listenerAttached = false;
}

export function registerPasteUploader(registration: PasteUploaderRegistration): PasteUploaderHandle {
  const entry: InternalEntry = {
    id: registration.id,
    registration,
    hovered: false,
    focused: false,
    lastHoveredAt: 0,
    lastFocusedAt: 0
  };
  entries.set(registration.id, entry);
  attachGlobalListener();

  return {
    setHovered(hovered: boolean) {
      entry.hovered = hovered;
      if (hovered) {
        entry.lastHoveredAt = ++interactionSeq;
      }
    },
    setFocused(focused: boolean) {
      entry.focused = focused;
      if (focused) {
        entry.lastFocusedAt = ++interactionSeq;
      }
    },
    unregister() {
      entries.delete(registration.id);
      if (entries.size === 0) {
        detachGlobalListener();
      }
    }
  };
}

export function getRegisteredPasteUploaderCountForTests(): number {
  return entries.size;
}

export function resetPasteRouterForTests(): void {
  entries.clear();
  interactionSeq = 0;
  detachGlobalListener();
}
