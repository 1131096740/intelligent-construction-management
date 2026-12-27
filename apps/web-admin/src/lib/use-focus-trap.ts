import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  watch,
  type ComputedRef,
  type Ref
} from "vue";

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]'
].join(", ");

export interface UseFocusTrapOptions {
  active: Ref<boolean> | ComputedRef<boolean>;
  containerRef: Ref<HTMLElement | null | undefined>;
  returnFocusRef?: Ref<HTMLElement | null | undefined> | ComputedRef<HTMLElement | null | undefined>;
  initialFocus?: () => HTMLElement | null | undefined;
  onEscape?: () => void;
  closeOnEscape?: boolean;
  documentRef?: Document | null;
}

interface ActiveTrapEntry {
  id: symbol;
  getDialogCtx: () => HTMLElement | null;
}

const activeTrapStack: ActiveTrapEntry[] = [];

const FLOATING_POPUP_SELECTOR = [
  ".t-popup",
  ".t-select__dropdown",
  ".t-date-picker__panel",
  ".t-cascader__panel",
  ".t-time-picker__panel"
].join(",");

const HIGHER_OVERLAY_SELECTOR = [
  ".t-dialog__ctx",
  ".t-image-viewer",
  ".jg-touch-image-viewer",
  FLOATING_POPUP_SELECTOR
].join(",");

function resolveDialogCtx(container: HTMLElement | null | undefined): HTMLElement | null {
  if (!container || typeof container.closest !== "function") return null;
  return container.closest<HTMLElement>(".t-dialog__ctx");
}

function isManagedDialogCtx(el: HTMLElement): boolean {
  return activeTrapStack.some((entry) => entry.getDialogCtx() === el);
}

function resolveNumericZIndex(el: HTMLElement): number | null {
  const inline = el.style?.zIndex;
  if (inline) {
    const parsed = Number.parseInt(inline, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof getComputedStyle === "function") {
    try {
      const parsed = Number.parseInt(getComputedStyle(el).zIndex, 10);
      if (Number.isFinite(parsed)) return parsed;
    } catch {
      // Ignore non-DOM stubs in unit tests.
    }
  }
  return null;
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  if (el.style?.display === "none" || el.style?.visibility === "hidden") return false;
  if (typeof getComputedStyle === "function") {
    try {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
    } catch {
      // Ignore non-DOM stubs in unit tests.
    }
  }
  return true;
}

function hasVisibleFloatingPopup(
  doc: Document | null | undefined,
  container: HTMLElement | null
): boolean {
  if (!doc || typeof doc.querySelectorAll !== "function") return false;
  const popups = Array.from(doc.querySelectorAll<HTMLElement>(FLOATING_POPUP_SELECTOR));
  return popups.some(
    (popup) =>
      (!container || typeof container.contains !== "function" || !container.contains(popup)) &&
      isElementVisible(popup)
  );
}

function isHandledByHigherOverlay(
  doc: Document | null | undefined,
  container: HTMLElement | null,
  eventTarget: EventTarget | null,
  activeElement: Element | null,
  eventKey?: string
): boolean {
  if (!container) return false;
  const ownDialogCtx = resolveDialogCtx(container);
  const checkNode = (node: unknown): boolean => {
    if (!node || typeof node !== "object" || !("closest" in node)) return false;
    const el = node as HTMLElement;
    if (typeof container.contains === "function" && container.contains(el)) return false;
    const overlay = typeof el.closest === "function" ? el.closest<HTMLElement>(HIGHER_OVERLAY_SELECTOR) : null;
    if (!overlay || overlay === ownDialogCtx || !isElementVisible(overlay)) return false;
    // Managed sibling dialogs follow activeTrapStack open order rather than DOM order.
    if (isManagedDialogCtx(overlay)) return false;
    return true;
  };
  if (checkNode(eventTarget) || checkNode(activeElement)) {
    return true;
  }
  // When a body-attached TDesign popup/dropdown/datepicker is visibly open, let Escape dismiss it
  // instead of closing the outer modal underneath.
  if (eventKey === "Escape" && hasVisibleFloatingPopup(doc, container)) {
    return true;
  }
  // Check unmanaged sibling TDesign dialogs / image viewers (e.g. inner confirm dialog or viewer).
  // Managed traps are ordered strictly by activeTrapStack open order to avoid reverse-mount bugs.
  if (doc && typeof doc.querySelectorAll === "function") {
    const overlays = Array.from(
      doc.querySelectorAll<HTMLElement>(".t-dialog__ctx, .t-image-viewer, .jg-touch-image-viewer")
    );
    const ownIdx = ownDialogCtx ? overlays.indexOf(ownDialogCtx) : -1;
    const ownZ = ownDialogCtx ? resolveNumericZIndex(ownDialogCtx) : null;
    for (let i = 0; i < overlays.length; i += 1) {
      const overlay = overlays[i]!;
      if (overlay === ownDialogCtx || !isElementVisible(overlay)) continue;
      if (isManagedDialogCtx(overlay)) continue;
      const isImageViewer =
        overlay.classList?.contains("t-image-viewer") ||
        overlay.classList?.contains("jg-touch-image-viewer");
      if (isImageViewer && !ownDialogCtx) {
        return true;
      }
      const overlayZ = resolveNumericZIndex(overlay);
      if (ownZ !== null && overlayZ !== null) {
        if (overlayZ >= ownZ) return true;
        continue;
      }
      if (isImageViewer) return true;
      if (ownIdx >= 0 && i > ownIdx) return true;
    }
  }
  return false;
}

function resolveDocument(doc?: Document | null): Document | null {
  if (doc !== undefined) return doc;
  return typeof document === "undefined" ? null : document;
}

function isHiddenByStyle(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert")) {
    return true;
  }
  const win = typeof window === "undefined" ? null : window;
  if (win && typeof win.getComputedStyle === "function") {
    try {
      const style = win.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        return true;
      }
    } catch {
      // Ignore synthetic elements unsupported by getComputedStyle.
    }
  }
  return false;
}

export function isFocusableElement(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute("tabindex") === "-1") return false;
  if (isHiddenByStyle(el)) return false;
  if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
    return false;
  }
  return true;
}

export function getFocusableElements(container: HTMLElement | null | undefined): HTMLElement[] {
  if (!container || typeof container.querySelectorAll !== "function") return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isFocusableElement
  );
}

/**
 * 计算 Focus Trap 中 Tab / Shift+Tab 的下一个应聚焦元素。
 * 返回 null 表示焦点位于容器中间且应交由浏览器原生 Tab 顺序处理。
 */
function asFocusableCandidate(value: unknown): HTMLElement | null {
  if (!value || typeof value !== "object") return null;
  if (typeof HTMLElement !== "undefined") {
    return value instanceof HTMLElement ? value : null;
  }
  return typeof (value as HTMLElement).focus === "function" ? (value as HTMLElement) : null;
}

export function resolveNextTrapFocus(
  container: HTMLElement | null | undefined,
  activeElement: Element | null | undefined,
  shiftKey: boolean
): HTMLElement | null {
  if (!container) return null;
  const focusables = getFocusableElements(container);
  if (!focusables.length) {
    return container;
  }
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const current = asFocusableCandidate(activeElement);
  const currentIndex = current ? focusables.indexOf(current) : -1;

  if (currentIndex < 0 || (current && typeof container.contains === "function" && !container.contains(current))) {
    return shiftKey ? last : first;
  }
  if (shiftKey && currentIndex === 0) {
    return last;
  }
  if (!shiftKey && currentIndex === focusables.length - 1) {
    return first;
  }
  return null;
}

/**
 * 统一弹层焦点陷阱 Composable：
 * - 激活时记录触发元素，并在容器挂载后将焦点移入弹窗/浮层；
 * - Tab / Shift+Tab 在容器边界内循环，防止逃逸到背景页面；
 * - 支持栈式嵌套管理，按 Esc 仅关闭最顶层弹层并安全归还焦点。
 */
export function useFocusTrap(options: UseFocusTrapOptions) {
  const trapId = Symbol("jg-focus-trap");
  const doc = resolveDocument(options.documentRef);
  let listening = false;
  let previouslyFocused: HTMLElement | null = null;
  let pendingInitialFocus = false;

  function isTopTrap(): boolean {
    return activeTrapStack.length === 0 || activeTrapStack[activeTrapStack.length - 1]?.id === trapId;
  }

  function pushTrap() {
    const idx = activeTrapStack.findIndex((entry) => entry.id === trapId);
    if (idx >= 0) {
      activeTrapStack.splice(idx, 1);
    }
    activeTrapStack.push({
      id: trapId,
      getDialogCtx: () => resolveDialogCtx(options.containerRef.value)
    });
  }

  function popTrap() {
    const idx = activeTrapStack.findIndex((entry) => entry.id === trapId);
    if (idx >= 0) {
      activeTrapStack.splice(idx, 1);
    }
  }

  function focusInitialTarget() {
    const container = options.containerRef.value;
    if (!container) return false;
    const explicit = options.initialFocus?.();
    if (explicit && typeof explicit.focus === "function") {
      explicit.focus({ preventScroll: true });
      pendingInitialFocus = false;
      return true;
    }
    const focusables = getFocusableElements(container);
    const target = focusables[0] ?? container;
    if (typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
    pendingInitialFocus = false;
    return true;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!options.active.value || !isTopTrap()) return;
    if (event.isComposing || event.keyCode === 229) return;
    const container = options.containerRef.value ?? null;
    if (isHandledByHigherOverlay(doc, container, event.target, doc?.activeElement ?? null, event.key)) {
      return;
    }

    if (event.key === "Escape" && options.closeOnEscape !== false && options.onEscape) {
      event.preventDefault();
      event.stopPropagation();
      options.onEscape();
      return;
    }

    if (event.key === "Tab") {
      if (!container) return;
      const target = resolveNextTrapFocus(container, doc?.activeElement ?? null, event.shiftKey);
      if (target && typeof target.focus === "function") {
        event.preventDefault();
        target.focus({ preventScroll: true });
      }
    }
  }

  function restoreFocus() {
    const candidate = previouslyFocused?.isConnected
      ? previouslyFocused
      : options.returnFocusRef?.value?.isConnected
        ? options.returnFocusRef.value
        : null;
    previouslyFocused = null;
    if (candidate && typeof candidate.focus === "function") {
      void nextTick(() => {
        if (candidate.isConnected) {
          candidate.focus({ preventScroll: true });
        }
      });
    }
  }

  function activate() {
    const activeEl = asFocusableCandidate(doc?.activeElement);
    if (activeEl && !previouslyFocused) {
      previouslyFocused = activeEl;
    }
    pushTrap();
    if (doc && !listening && typeof doc.addEventListener === "function") {
      doc.addEventListener("keydown", handleKeydown, true);
      listening = true;
    }
    pendingInitialFocus = true;
    void nextTick(() => {
      if (options.active.value && pendingInitialFocus) {
        focusInitialTarget();
      }
    });
  }

  function deactivate(shouldRestoreFocus = true) {
    pendingInitialFocus = false;
    popTrap();
    if (doc && listening && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("keydown", handleKeydown, true);
      listening = false;
    }
    if (shouldRestoreFocus) {
      restoreFocus();
    } else {
      previouslyFocused = null;
    }
  }

  const stopActiveWatch = watch(
    () => options.active.value,
    (isActive, wasActive) => {
      if (isActive) {
        activate();
      } else if (wasActive) {
        deactivate(true);
      }
    },
    { immediate: true }
  );

  const stopContainerWatch = watch(
    () => options.containerRef.value,
    (container) => {
      if (options.active.value && pendingInitialFocus && container) {
        void nextTick(() => {
          if (options.active.value && pendingInitialFocus) {
            focusInitialTarget();
          }
        });
      }
    }
  );

  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      stopActiveWatch();
      stopContainerWatch();
      deactivate(false);
    });
  }

  return {
    activate,
    deactivate,
    restoreFocus,
    handleKeydown
  };
}
