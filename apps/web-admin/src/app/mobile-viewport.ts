import { MOBILE_MAX_WIDTH } from "../composables/useCompactViewport";

const KEYBOARD_HEIGHT_THRESHOLD = 120;
const NORMAL_SCALE_TOLERANCE = 0.05;
export const KEYBOARD_BLUR_GRACE_MS = 400;
export const EDITING_ELEMENT_SELECTOR =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="color"]):not([readonly]),textarea:not([readonly]),select,[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';

export interface MobileViewportLayoutInput {
  width: number;
  layoutHeight: number;
  visibleHeight: number;
  top: number;
  scale: number;
  editing: boolean;
  wasOpen: boolean;
  baselineHeight?: number;
  graceExpired?: boolean;
}

export function mobileViewportLayout(input: MobileViewportLayoutInput) {
  const layoutDelta = input.layoutHeight - input.visibleHeight;
  const baselineDelta =
    typeof input.baselineHeight === "number" && Number.isFinite(input.baselineHeight)
      ? input.baselineHeight - input.visibleHeight
      : 0;
  const hasLayoutShrink = layoutDelta > KEYBOARD_HEIGHT_THRESHOLD;
  const hasBaselineShrink = baselineDelta > KEYBOARD_HEIGHT_THRESHOLD;
  const canKeepOpen =
    input.editing || (input.wasOpen && (hasLayoutShrink || !input.graceExpired));
  return {
    height: input.visibleHeight,
    top: input.top,
    keyboardOpen:
      input.width <= MOBILE_MAX_WIDTH &&
      Math.abs(input.scale - 1) < NORMAL_SCALE_TOLERANCE &&
      (hasLayoutShrink || hasBaselineShrink) &&
      canKeepOpen
  };
}

// Keep scroll ownership in the dialog body/content. Never scroll to a focused
// field in response to a viewport scroll event (that makes iOS fight the user).
export function installMobileViewport(win: Window = window, doc: Document = document) {
  const viewport = win.visualViewport;
  const baselineByWidth = new Map<number, number>();
  let frame = 0;
  let open = false;
  let blurGraceTimer: ReturnType<typeof setTimeout> | null = null;
  let prevHeight = "";
  let prevTop = "";
  let prevKeyboard = "";

  const clearBlurGraceTimer = () => {
    if (blurGraceTimer !== null) {
      clearTimeout(blurGraceTimer);
      blurGraceTimer = null;
    }
  };

  const update = (graceExpired = false) => {
    const width = win.innerWidth;
    const layoutHeight = win.innerHeight;
    const visibleHeight = viewport?.height ?? win.innerHeight;
    const top = viewport?.offsetTop ?? 0;
    const scale = viewport?.scale ?? 1;
    const editing = Boolean(doc.activeElement?.matches(EDITING_ELEMENT_SELECTOR));
    const normalScale = Math.abs(scale - 1) < NORMAL_SCALE_TOLERANCE;
    const measuredHeight = Math.max(layoutHeight, visibleHeight);
    const layoutDelta = layoutHeight - visibleHeight;
    const hasLayoutShrink = layoutDelta > KEYBOARD_HEIGHT_THRESHOLD;

    // Bounded blur grace expiration for resizes-content (layoutDelta <= 120):
    // if focus did not move to another text control within KEYBOARD_BLUR_GRACE_MS,
    // break out of any split-screen / toolbar self-lock and recalibrate this width's baseline.
    if (graceExpired && !editing && open && !hasLayoutShrink) {
      open = false;
      if (normalScale) {
        baselineByWidth.set(width, measuredHeight);
      }
    }

    // Track unobstructed baseline height per viewport width in a Map so rotating or
    // folding/unfolding while a soft keyboard is open never overwrites a known full
    // height with the shrunk keyboard height.
    const knownBaseline = baselineByWidth.get(width);
    if (normalScale) {
      if (knownBaseline === undefined) {
        if (!editing && !open && !hasLayoutShrink) {
          baselineByWidth.set(width, measuredHeight);
        }
      } else if (measuredHeight > knownBaseline) {
        baselineByWidth.set(width, measuredHeight);
      } else if (!editing && !open && !hasLayoutShrink) {
        baselineByWidth.set(width, measuredHeight);
      }
    }

    const baselineHeight = Math.max(baselineByWidth.get(width) ?? 0, measuredHeight);

    const layout = mobileViewportLayout({
      width,
      layoutHeight,
      visibleHeight,
      top,
      scale,
      editing,
      wasOpen: open,
      baselineHeight,
      graceExpired
    });
    open = layout.keyboardOpen;

    if (open && !editing && !hasLayoutShrink) {
      if (blurGraceTimer === null) {
        blurGraceTimer = setTimeout(() => {
          blurGraceTimer = null;
          update(true);
        }, KEYBOARD_BLUR_GRACE_MS);
      }
    } else {
      clearBlurGraceTimer();
    }

    const nextHeight = `${layout.height}px`;
    const nextTop = `${layout.top}px`;
    const nextKeyboard = open ? "open" : "closed";
    if (nextHeight !== prevHeight) {
      doc.documentElement.style.setProperty("--jg-visible-height", nextHeight);
      prevHeight = nextHeight;
    }
    if (nextTop !== prevTop) {
      doc.documentElement.style.setProperty("--jg-visible-top", nextTop);
      prevTop = nextTop;
    }
    if (nextKeyboard !== prevKeyboard) {
      doc.documentElement.dataset.keyboard = nextKeyboard;
      prevKeyboard = nextKeyboard;
    }
  };
  const schedule = () => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => update(false));
  };
  win.addEventListener("resize", schedule, { passive: true });
  win.addEventListener("orientationchange", schedule, { passive: true });
  viewport?.addEventListener("resize", schedule, { passive: true });
  viewport?.addEventListener("scroll", schedule, { passive: true });
  doc.addEventListener("focusin", schedule);
  doc.addEventListener("focusout", schedule);
  update(false);
  return () => {
    win.cancelAnimationFrame(frame);
    clearBlurGraceTimer();
    win.removeEventListener("resize", schedule);
    win.removeEventListener("orientationchange", schedule);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    doc.removeEventListener("focusin", schedule);
    doc.removeEventListener("focusout", schedule);
  };
}
