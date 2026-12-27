import { nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import {
  getFocusableElements,
  resolveNextTrapFocus,
  useFocusTrap
} from "./use-focus-trap";

function makeFakeElement(overrides: {
  disabled?: boolean;
  hidden?: boolean;
  tabindex?: string | null;
  ariaHidden?: string | null;
  inert?: boolean;
  rects?: number;
  connected?: boolean;
} = {}) {
  const focus = vi.fn();
  return {
    disabled: overrides.disabled ?? false,
    hidden: overrides.hidden ?? false,
    isConnected: overrides.connected ?? true,
    focus,
    getAttribute: (name: string) => {
      if (name === "tabindex") return overrides.tabindex ?? null;
      if (name === "aria-hidden") return overrides.ariaHidden ?? null;
      return null;
    },
    hasAttribute: (name: string) => name === "inert" && Boolean(overrides.inert),
    getClientRects: () => new Array(overrides.rects ?? 1).fill({})
  } as unknown as HTMLElement;
}

describe("useFocusTrap", () => {
  it("filters out disabled, hidden, aria-hidden, inert, and tabindex=-1 elements", () => {
    const first = makeFakeElement();
    const disabled = makeFakeElement({ disabled: true });
    const hidden = makeFakeElement({ hidden: true });
    const ariaHidden = makeFakeElement({ ariaHidden: "true" });
    const inert = makeFakeElement({ inert: true });
    const negTab = makeFakeElement({ tabindex: "-1" });
    const zeroRect = makeFakeElement({ rects: 0 });
    const last = makeFakeElement();

    const container = {
      querySelectorAll: () => [first, disabled, hidden, ariaHidden, inert, negTab, zeroRect, last]
    } as unknown as HTMLElement;

    expect(getFocusableElements(container)).toEqual([first, last]);
  });

  it("cycles Tab and Shift+Tab within container boundaries and rescues escaped focus", () => {
    const first = makeFakeElement();
    const middle = makeFakeElement();
    const last = makeFakeElement();
    const outside = makeFakeElement();
    const elements = [first, middle, last];
    const container = {
      querySelectorAll: () => elements,
      contains: (node: unknown) => elements.includes(node as HTMLElement)
    } as unknown as HTMLElement;

    // Boundary wrap works in both directions
    expect(resolveNextTrapFocus(container, last, false)).toBe(first);
    expect(resolveNextTrapFocus(container, first, true)).toBe(last);
    // Middle element defers to native browser tab ordering
    expect(resolveNextTrapFocus(container, middle, false)).toBeNull();
    expect(resolveNextTrapFocus(container, middle, true)).toBeNull();
    // Focus escaped outside container returns to first (Tab) or last (Shift+Tab)
    expect(resolveNextTrapFocus(container, outside, false)).toBe(first);
    expect(resolveNextTrapFocus(container, outside, true)).toBe(last);
    // Empty container focuses the container itself
    const emptyContainer = { querySelectorAll: () => [] } as unknown as HTMLElement;
    expect(resolveNextTrapFocus(emptyContainer, outside, false)).toBe(emptyContainer);
  });

  it("activates capture listener, handles Escape on topmost trap only, and restores focus on close", async () => {
    const listeners = new Map<string, { fn: EventListener; capture: boolean }>();
    const triggerBtn = makeFakeElement();
    const fakeDoc = {
      activeElement: triggerBtn,
      addEventListener: vi.fn((type: string, fn: EventListener, capture = false) => {
        listeners.set(type, { fn, capture });
      }),
      removeEventListener: vi.fn((type: string) => {
        listeners.delete(type);
      })
    } as unknown as Document;

    const first = makeFakeElement();
    const last = makeFakeElement();
    const container = {
      focus: vi.fn(),
      querySelectorAll: () => [first, last],
      contains: (node: unknown) => node === first || node === last
    } as unknown as HTMLElement;

    const active = ref(false);
    const containerRef = ref<HTMLElement | null>(null);
    const onEscape = vi.fn(() => {
      active.value = false;
    });

    const trap = useFocusTrap({
      active,
      containerRef,
      onEscape,
      documentRef: fakeDoc
    });

    active.value = true;
    await nextTick();
    expect(listeners.get("keydown")?.capture).toBe(true);

    // Late-mounted popup content receives initial focus when containerRef populates
    containerRef.value = container;
    await nextTick();
    await nextTick();
    expect(first.focus).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledWith({ preventScroll: true });

    // Escape closes top trap and restores focus to trigger element
    const escPrevent = vi.fn();
    const escStop = vi.fn();
    trap.handleKeydown({
      key: "Escape",
      isComposing: false,
      keyCode: 27,
      preventDefault: escPrevent,
      stopPropagation: escStop
    } as unknown as KeyboardEvent);

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(escPrevent).toHaveBeenCalledTimes(1);
    expect(escStop).toHaveBeenCalledTimes(1);

    await nextTick();
    await nextTick();
    expect(triggerBtn.focus).toHaveBeenCalledTimes(1);
    expect(triggerBtn.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(listeners.size).toBe(0);
  });

  it("defers Escape to visible body-attached TDesign popups/dropdowns and respects open-order stack for reverse-mounted dialogs", async () => {
    const popupEl = {
      isConnected: true,
      hidden: false,
      style: { display: "block", visibility: "visible" },
      getAttribute: () => null,
      classList: { contains: () => false }
    } as unknown as HTMLElement;
    let visiblePopups: HTMLElement[] = [popupEl];

    const dialogCtxB = {
      isConnected: true,
      hidden: false,
      style: { display: "block", visibility: "visible", zIndex: "2500" },
      getAttribute: () => null,
      classList: { contains: (cls: string) => cls === "t-dialog__ctx" }
    } as unknown as HTMLElement;
    const dialogCtxA = {
      isConnected: true,
      hidden: false,
      style: { display: "block", visibility: "visible", zIndex: "2500" },
      getAttribute: () => null,
      classList: { contains: (cls: string) => cls === "t-dialog__ctx" }
    } as unknown as HTMLElement;
    const unmanagedConfirmCtx = {
      isConnected: true,
      hidden: false,
      style: { display: "block", visibility: "visible", zIndex: "2800" },
      getAttribute: () => null,
      classList: { contains: (cls: string) => cls === "t-dialog__ctx" }
    } as unknown as HTMLElement;
    let siblingDialogs: HTMLElement[] = [];

    const fakeDoc = {
      activeElement: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      querySelectorAll: (selector: string) => {
        if (selector.includes(".t-select__dropdown") || selector.includes(".t-popup")) {
          return visiblePopups;
        }
        return siblingDialogs;
      }
    } as unknown as Document;

    const makeDialogContainer = (ctx: HTMLElement) => ({
      focus: vi.fn(),
      querySelectorAll: () => [],
      contains: () => false,
      closest: (sel: string) => (sel === ".t-dialog__ctx" ? ctx : null)
    }) as unknown as HTMLElement;

    const activeB = ref(false);
    const activeA = ref(false);
    const refB = ref<HTMLElement | null>(makeDialogContainer(dialogCtxB));
    const refA = ref<HTMLElement | null>(makeDialogContainer(dialogCtxA));
    const onEscapeB = vi.fn();
    const onEscapeA = vi.fn();

    const trapB = useFocusTrap({ active: activeB, containerRef: refB, onEscape: onEscapeB, documentRef: fakeDoc });
    const trapA = useFocusTrap({ active: activeA, containerRef: refA, onEscape: onEscapeA, documentRef: fakeDoc });

    // Reverse DOM order: dialogCtxA appears BEFORE dialogCtxB in DOM, yet B opens first and A opens second.
    siblingDialogs = [dialogCtxA, dialogCtxB];
    activeB.value = true;
    await nextTick();
    activeA.value = true;
    await nextTick();

    const escEvent = () => ({
      key: "Escape",
      target: null,
      isComposing: false,
      keyCode: 27,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn()
    }) as unknown as KeyboardEvent;

    // 1. Visible body-attached popup open -> Escape is deferred (neither dialog closes)
    trapA.handleKeydown(escEvent());
    trapB.handleKeydown(escEvent());
    expect(onEscapeA).not.toHaveBeenCalled();
    expect(onEscapeB).not.toHaveBeenCalled();

    // 2. Popup closed -> top-of-stack dialog A closes even though dialogCtxB is later in DOM
    visiblePopups = [];
    trapB.handleKeydown(escEvent());
    expect(onEscapeB).not.toHaveBeenCalled();
    trapA.handleKeydown(escEvent());
    expect(onEscapeA).toHaveBeenCalledTimes(1);

    // 3. Unmanaged higher confirm dialog (z-index 2800) visible -> Escape is deferred to confirm dialog
    siblingDialogs = [dialogCtxA, dialogCtxB, unmanagedConfirmCtx];
    trapA.handleKeydown(escEvent());
    expect(onEscapeA).toHaveBeenCalledTimes(1);

    // 4. Visible .jg-touch-image-viewer overlay defers Escape so closing viewer never closes dialog underneath
    const touchViewerEl = {
      isConnected: true,
      hidden: false,
      style: { display: "grid", visibility: "visible", zIndex: "2550" },
      getAttribute: () => null,
      classList: { contains: (cls: string) => cls === "jg-touch-image-viewer" }
    } as unknown as HTMLElement;
    siblingDialogs = [dialogCtxA, dialogCtxB, touchViewerEl];
    trapA.handleKeydown(escEvent());
    expect(onEscapeA).toHaveBeenCalledTimes(1);

    // Cleanup global stack
    trapA.deactivate(false);
    trapB.deactivate(false);
  });
});
