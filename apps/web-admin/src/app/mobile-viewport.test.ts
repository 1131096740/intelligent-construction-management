import { describe, expect, it, vi } from "vitest";
import { installMobileViewport, mobileViewportLayout } from "./mobile-viewport";
const normal = { width: 390, layoutHeight: 844, visibleHeight: 844, top: 0, scale: 1, editing: false, wasOpen: false };
describe("mobile viewport keyboard detection", () => {
  it("keeps the visible height and offset while typing or scrolling with an open keyboard", () => {
    expect(mobileViewportLayout({ ...normal, visibleHeight: 480, top: 25, editing: true })).toEqual({ height: 480, top: 25, keyboardOpen: true });
    expect(mobileViewportLayout({ ...normal, width: 767, visibleHeight: 480, top: 25, editing: true }).keyboardOpen).toBe(true);
    expect(mobileViewportLayout({ ...normal, width: 768, visibleHeight: 480, top: 25, editing: true }).keyboardOpen).toBe(false);
    expect(mobileViewportLayout({ ...normal, visibleHeight: 480, top: 12, wasOpen: true }).keyboardOpen).toBe(true);
  });
  it("does not treat desktop resize, zoom, or browser toolbar as a keyboard", () => {
    for (const item of [
      { ...normal, visibleHeight: 760, editing: true },
      { ...normal, visibleHeight: 480, scale: 2, editing: true },
      { ...normal, width: 1366, visibleHeight: 480, editing: true },
      normal
    ]) expect(mobileViewportLayout(item).keyboardOpen).toBe(false);
    expect(mobileViewportLayout({ ...normal, wasOpen: true }).keyboardOpen).toBe(false);
  });

  it("diffs previous CSS variable values before mutating documentElement", () => {
    const setProperty = vi.fn();
    let resizeCb: (() => void) | undefined;
    const fakeWin = {
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: {
        height: 844,
        offsetTop: 0,
        scale: 1,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "resize") resizeCb = cb;
      }),
      removeEventListener: vi.fn(),
      requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }),
      cancelAnimationFrame: vi.fn()
    } as unknown as Window;
    const fakeDoc = {
      activeElement: null,
      documentElement: { style: { setProperty }, dataset: {} as DOMStringMap },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    } as unknown as Document;

    const cleanup = installMobileViewport(fakeWin, fakeDoc);
    expect(setProperty).toHaveBeenCalledTimes(2);
    // Re-trigger with identical dimensions -> zero extra DOM writes.
    resizeCb?.();
    expect(setProperty).toHaveBeenCalledTimes(2);
    // Change height -> only height property is written.
    (fakeWin.visualViewport as unknown as { height: number }).height = 500;
    resizeCb?.();
    expect(setProperty).toHaveBeenCalledTimes(3);
    expect(setProperty).toHaveBeenLastCalledWith("--jg-visible-height", "500px");
    cleanup();
  });
});
