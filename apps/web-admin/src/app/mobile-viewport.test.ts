import { describe, expect, it, vi } from "vitest";
import { installMobileViewport, mobileViewportLayout } from "./mobile-viewport";

const normal = { width: 390, layoutHeight: 844, visibleHeight: 844, top: 0, scale: 1, editing: false, wasOpen: false };

function createMockViewportEnv(options: {
  width: number;
  layoutHeight: number;
  visibleHeight?: number;
  offsetTop?: number;
  scale?: number;
  withVisualViewport?: boolean;
}) {
  const winListeners = new Map<string, Set<() => void>>();
  const viewportListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<() => void>>();
  const setProperty = vi.fn();

  const add = (map: Map<string, Set<() => void>>, type: string, cb: () => void) => {
    const set = map.get(type) ?? new Set<() => void>();
    set.add(cb);
    map.set(type, set);
  };
  const remove = (map: Map<string, Set<() => void>>, type: string, cb: () => void) => {
    map.get(type)?.delete(cb);
  };
  const emit = (map: Map<string, Set<() => void>>, type: string) => {
    for (const cb of map.get(type) ?? []) {
      cb();
    }
  };

  const visualViewport =
    options.withVisualViewport === false
      ? undefined
      : {
          height: options.visibleHeight ?? options.layoutHeight,
          offsetTop: options.offsetTop ?? 0,
          scale: options.scale ?? 1,
          addEventListener: vi.fn((type: string, cb: () => void) => add(viewportListeners, type, cb)),
          removeEventListener: vi.fn((type: string, cb: () => void) => remove(viewportListeners, type, cb))
        };

  const winState = {
    innerWidth: options.width,
    innerHeight: options.layoutHeight,
    visualViewport,
    addEventListener: vi.fn((type: string, cb: () => void) => add(winListeners, type, cb)),
    removeEventListener: vi.fn((type: string, cb: () => void) => remove(winListeners, type, cb)),
    requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }),
    cancelAnimationFrame: vi.fn()
  };

  const docState = {
    activeElement: null as { matches: (selector: string) => boolean } | null,
    documentElement: { style: { setProperty }, dataset: {} as DOMStringMap },
    addEventListener: vi.fn((type: string, cb: () => void) => add(docListeners, type, cb)),
    removeEventListener: vi.fn((type: string, cb: () => void) => remove(docListeners, type, cb))
  };

  const focusTag = (tag: "input" | "textarea" | "select" | "contenteditable") => {
    docState.activeElement = {
      matches: (selector: string) =>
        tag === "contenteditable"
          ? selector.includes("[contenteditable")
          : selector.split(",").some((part) => part.trim() === tag)
    };
    emit(docListeners, "focusin");
  };

  const blur = () => {
    docState.activeElement = null;
    emit(docListeners, "focusout");
  };

  return {
    win: winState as unknown as Window,
    doc: docState as unknown as Document,
    winState,
    docState,
    visualViewport,
    setProperty,
    focusTag,
    blur,
    emitWin: (type: "resize" | "orientationchange") => emit(winListeners, type),
    emitViewport: (type: "resize" | "scroll") => emit(viewportListeners, type)
  };
}

describe("mobile viewport keyboard detection", () => {
  it("keeps the visible height and offset while typing or scrolling with an open keyboard", () => {
    expect(mobileViewportLayout({ ...normal, visibleHeight: 480, top: 25, editing: true })).toEqual({ height: 480, top: 25, keyboardOpen: true });
    expect(mobileViewportLayout({ ...normal, width: 767, visibleHeight: 480, top: 25, editing: true }).keyboardOpen).toBe(true);
    expect(mobileViewportLayout({ ...normal, width: 768, visibleHeight: 480, top: 25, editing: true }).keyboardOpen).toBe(false);
    expect(mobileViewportLayout({ ...normal, visibleHeight: 480, top: 12, wasOpen: true }).keyboardOpen).toBe(true);
  });

  it("detects Android resizes-content keyboard via baselineHeight even when layoutHeight equals visibleHeight", () => {
    expect(
      mobileViewportLayout({
        ...normal,
        width: 360,
        layoutHeight: 420,
        visibleHeight: 420,
        baselineHeight: 780,
        editing: true
      })
    ).toEqual({ height: 420, top: 0, keyboardOpen: true });

    expect(
      mobileViewportLayout({
        ...normal,
        width: 360,
        layoutHeight: 420,
        visibleHeight: 420,
        baselineHeight: 780,
        editing: false,
        wasOpen: true
      }).keyboardOpen
    ).toBe(true);

    // Recovers cleanly when visibleHeight returns within 120px of baselineHeight.
    expect(
      mobileViewportLayout({
        ...normal,
        width: 360,
        layoutHeight: 780,
        visibleHeight: 780,
        baselineHeight: 780,
        editing: true,
        wasOpen: true
      }).keyboardOpen
    ).toBe(false);
    expect(
      mobileViewportLayout({
        ...normal,
        width: 360,
        layoutHeight: 660,
        visibleHeight: 660,
        baselineHeight: 780,
        editing: true,
        wasOpen: true
      }).keyboardOpen
    ).toBe(false);
  });

  it("does not treat desktop resize, zoom, or browser toolbar as a keyboard", () => {
    for (const item of [
      { ...normal, visibleHeight: 760, editing: true },
      { ...normal, visibleHeight: 480, scale: 2, editing: true },
      { ...normal, width: 1366, visibleHeight: 480, editing: true },
      { ...normal, width: 360, layoutHeight: 420, visibleHeight: 420, baselineHeight: 780, editing: false, wasOpen: false },
      { ...normal, width: 360, layoutHeight: 680, visibleHeight: 680, baselineHeight: 780, editing: true, wasOpen: false },
      { ...normal, width: 768, layoutHeight: 420, visibleHeight: 420, baselineHeight: 780, editing: true, wasOpen: false },
      { ...normal, width: 360, layoutHeight: 420, visibleHeight: 420, baselineHeight: 780, scale: 1.5, editing: true, wasOpen: false },
      normal
    ]) expect(mobileViewportLayout(item).keyboardOpen).toBe(false);
    expect(mobileViewportLayout({ ...normal, wasOpen: true }).keyboardOpen).toBe(false);
  });

  it("diffs previous CSS variable values before mutating documentElement", () => {
    const env = createMockViewportEnv({ width: 390, layoutHeight: 844, visibleHeight: 844 });
    const cleanup = installMobileViewport(env.win, env.doc);
    expect(env.setProperty).toHaveBeenCalledTimes(2);
    // Re-trigger with identical dimensions -> zero extra DOM writes.
    env.emitWin("resize");
    expect(env.setProperty).toHaveBeenCalledTimes(2);
    // Change height -> only height property is written.
    env.visualViewport!.height = 500;
    env.emitWin("resize");
    expect(env.setProperty).toHaveBeenCalledTimes(3);
    expect(env.setProperty).toHaveBeenLastCalledWith("--jg-visible-height", "500px");
    cleanup();
  });

  it("sets data-keyboard=open on Android WeChat resizes-content when innerHeight and visualViewport shrink together and closes on recovery", () => {
    const env = createMockViewportEnv({ width: 360, layoutHeight: 780, visibleHeight: 780 });
    const cleanup = installMobileViewport(env.win, env.doc);
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    // User focuses textarea and Android WeChat shrinks both layoutHeight and visualViewport.height synchronously.
    env.focusTag("textarea");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.winState.innerHeight = 420;
    env.visualViewport!.height = 420;
    env.emitWin("resize");
    env.emitViewport("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");
    expect(env.setProperty).toHaveBeenLastCalledWith("--jg-visible-height", "420px");

    // Transient focusout while keyboard is still open (e.g. switching inputs or waiting for close animation)
    // must keep baseline intact and not prematurely drop data-keyboard.
    env.blur();
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");

    env.focusTag("input");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");

    // Keyboard closes while input remains focused (e.g. Android back/hide key) -> returns to closed.
    env.winState.innerHeight = 780;
    env.visualViewport!.height = 780;
    env.emitWin("resize");
    env.emitViewport("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");
    expect(env.setProperty).toHaveBeenLastCalledWith("--jg-visible-height", "780px");

    // Re-opening after close continues to work reliably.
    env.winState.innerHeight = 420;
    env.visualViewport!.height = 420;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");

    // Blurring and restoring height returns to closed.
    env.blur();
    env.winState.innerHeight = 780;
    env.visualViewport!.height = 780;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    cleanup();
  });

  it("handles Android WebView resizes-content even when visualViewport is unavailable", () => {
    const env = createMockViewportEnv({ width: 360, layoutHeight: 780, withVisualViewport: false });
    const cleanup = installMobileViewport(env.win, env.doc);
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.focusTag("textarea");
    env.winState.innerHeight = 420;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");

    env.winState.innerHeight = 780;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    cleanup();
  });

  it("remains fully compatible with iOS Safari where layoutHeight stays constant while visualViewport shrinks", () => {
    const env = createMockViewportEnv({ width: 390, layoutHeight: 844, visibleHeight: 844 });
    const cleanup = installMobileViewport(env.win, env.doc);
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.focusTag("textarea");
    env.visualViewport!.height = 480;
    env.visualViewport!.offsetTop = 24;
    env.emitViewport("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");
    expect(env.setProperty).toHaveBeenCalledWith("--jg-visible-height", "480px");
    expect(env.setProperty).toHaveBeenCalledWith("--jg-visible-top", "24px");

    env.blur();
    env.visualViewport!.height = 844;
    env.visualViewport!.offsetTop = 0;
    env.emitViewport("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    cleanup();
  });

  it("resets baselineHeight on orientation/width change and ignores non-editing address bar resizing", () => {
    const env = createMockViewportEnv({ width: 375, layoutHeight: 667, visibleHeight: 667 });
    const cleanup = installMobileViewport(env.win, env.doc);
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    // Non-editing browser address bar appears (-70px) and hides (+110px) -> never opens keyboard.
    env.winState.innerHeight = 597;
    env.visualViewport!.height = 597;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.winState.innerHeight = 707;
    env.visualViewport!.height = 707;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    // Even when editing, a small address bar shrink (<= 120px) does not trigger keyboardOpen.
    env.focusTag("input");
    env.winState.innerHeight = 610;
    env.visualViewport!.height = 610;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");
    env.blur();

    // Rotate portrait (375x667) -> landscape (667x375, still <= 767px mobile breakpoint).
    // Baseline must reset to 375 so focusing an input in landscape does not false-trigger against portrait 707.
    env.winState.innerWidth = 667;
    env.winState.innerHeight = 375;
    env.visualViewport!.height = 375;
    env.emitWin("orientationchange");
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.focusTag("textarea");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    // Opening soft keyboard in landscape shrinks height below the new 375 baseline.
    env.winState.innerHeight = 180;
    env.visualViewport!.height = 180;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("open");

    // Closing keyboard in landscape restores closed state.
    env.winState.innerHeight = 375;
    env.visualViewport!.height = 375;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    // Non-editing split-screen height shrink updates baseline safely so later focus does not false-trigger.
    env.blur();
    env.winState.innerWidth = 375;
    env.winState.innerHeight = 667;
    env.visualViewport!.height = 667;
    env.emitWin("resize");
    env.winState.innerHeight = 460;
    env.visualViewport!.height = 460;
    env.emitWin("resize");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    env.focusTag("input");
    expect(env.docState.documentElement.dataset.keyboard).toBe("closed");

    cleanup();
    expect(env.winState.removeEventListener).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(env.winState.removeEventListener).toHaveBeenCalledWith("orientationchange", expect.any(Function));
    expect(env.visualViewport!.removeEventListener).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(env.visualViewport!.removeEventListener).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(env.docState.removeEventListener).toHaveBeenCalledWith("focusin", expect.any(Function));
    expect(env.docState.removeEventListener).toHaveBeenCalledWith("focusout", expect.any(Function));
  });
});
