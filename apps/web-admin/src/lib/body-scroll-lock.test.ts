import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireBodyScrollLock, getBodyScrollLockCount } from "./body-scroll-lock";

describe("body-scroll-lock reference counting", () => {
  let bodyStyle: { overflow: string };
  let contentStyle: { overflow: string };
  const pendingReleases: Array<() => void> = [];

  function track(release: () => void) {
    pendingReleases.push(release);
    return release;
  }

  beforeEach(() => {
    bodyStyle = { overflow: "auto" };
    contentStyle = { overflow: "scroll" };
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        body: { style: bodyStyle },
        querySelector: (selector: string) =>
          selector === ".content" ? { style: contentStyle } : null
      }
    });
  });

  afterEach(() => {
    while (pendingReleases.length) {
      pendingReleases.pop()?.();
    }
    Reflect.deleteProperty(globalThis, "document");
  });

  it("keeps body locked across overlapping overlays and restores original overflow only on final release", () => {
    expect(getBodyScrollLockCount()).toBe(0);

    const releaseFullscreen = track(acquireBodyScrollLock({ lockContent: true }));
    expect(bodyStyle.overflow).toBe("hidden");
    expect(contentStyle.overflow).toBe("hidden");
    expect(getBodyScrollLockCount()).toBe(1);

    const releaseViewer = track(acquireBodyScrollLock());
    expect(bodyStyle.overflow).toBe("hidden");
    expect(getBodyScrollLockCount()).toBe(2);

    // Out-of-order release: fullscreen page unmounts while viewer is still open
    releaseFullscreen();
    expect(contentStyle.overflow).toBe("scroll");
    expect(bodyStyle.overflow).toBe("hidden");
    expect(getBodyScrollLockCount()).toBe(1);

    // Duplicate release of the same lock is an idempotent no-op
    releaseFullscreen();
    expect(bodyStyle.overflow).toBe("hidden");
    expect(getBodyScrollLockCount()).toBe(1);

    // Final release restores the original body overflow cleanly
    releaseViewer();
    expect(bodyStyle.overflow).toBe("auto");
    expect(getBodyScrollLockCount()).toBe(0);
  });

  it("handles closing inner viewer before outer fullscreen page without breaking scroll lock", () => {
    const releaseFullscreen = track(acquireBodyScrollLock({ lockContent: true }));
    const releaseViewer = track(acquireBodyScrollLock());

    releaseViewer();
    expect(bodyStyle.overflow).toBe("hidden");
    expect(contentStyle.overflow).toBe("hidden");
    expect(getBodyScrollLockCount()).toBe(1);

    releaseFullscreen();
    expect(bodyStyle.overflow).toBe("auto");
    expect(contentStyle.overflow).toBe("scroll");
    expect(getBodyScrollLockCount()).toBe(0);
  });
});
