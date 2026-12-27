const activeBodyLocks = new Set<symbol>();
const activeContentLocks = new Set<symbol>();

let initialBodyOverflow = "";
let lockedContentEl: HTMLElement | null = null;
let initialContentOverflow = "";

export interface BodyScrollLockOptions {
  /** Also lock `.content` scroll container overflow (used by full-screen action pages). */
  lockContent?: boolean;
}

/**
 * Reference-counted body scroll lock shared across overlapping overlays
 * (e.g. JgFullscreenActionPage + JgTouchImageViewer).
 *
 * Returns an idempotent release function. Calling release more than once is a no-op;
 * the original `document.body.style.overflow` is restored only when the final lock releases.
 */
export function acquireBodyScrollLock(options: BodyScrollLockOptions = {}): () => void {
  if (typeof document === "undefined" || !document.body?.style) {
    return () => undefined;
  }

  const token = Symbol("jg-body-scroll-lock");
  if (activeBodyLocks.size === 0) {
    initialBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  activeBodyLocks.add(token);

  let acquiredContentLock = false;
  if (options.lockContent) {
    if (activeContentLocks.size === 0 && typeof document.querySelector === "function") {
      const contentEl = document.querySelector<HTMLElement>(".content");
      if (contentEl?.style) {
        lockedContentEl = contentEl;
        initialContentOverflow = contentEl.style.overflow;
        contentEl.style.overflow = "hidden";
      }
    }
    if (lockedContentEl) {
      activeContentLocks.add(token);
      acquiredContentLock = true;
    }
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;

    if (activeBodyLocks.delete(token) && activeBodyLocks.size === 0) {
      if (typeof document !== "undefined" && document.body?.style) {
        document.body.style.overflow = initialBodyOverflow;
      }
      initialBodyOverflow = "";
    }

    if (acquiredContentLock && activeContentLocks.delete(token) && activeContentLocks.size === 0) {
      if (lockedContentEl?.style) {
        lockedContentEl.style.overflow = initialContentOverflow;
      }
      lockedContentEl = null;
      initialContentOverflow = "";
    }
  };
}

export function getBodyScrollLockCount(): number {
  return activeBodyLocks.size;
}
