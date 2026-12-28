import { MOBILE_MAX_WIDTH } from "../composables/useCompactViewport";

const KEYBOARD_HEIGHT_THRESHOLD = 120;
const NORMAL_SCALE_TOLERANCE = 0.05;
const EDITING_ELEMENT_SELECTOR =
  'input,textarea,select,[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';

export interface MobileViewportLayoutInput {
  width: number;
  layoutHeight: number;
  visibleHeight: number;
  top: number;
  scale: number;
  editing: boolean;
  wasOpen: boolean;
  baselineHeight?: number;
}

export function mobileViewportLayout(input: MobileViewportLayoutInput) {
  const layoutDelta = input.layoutHeight - input.visibleHeight;
  const baselineDelta =
    typeof input.baselineHeight === "number" && Number.isFinite(input.baselineHeight)
      ? input.baselineHeight - input.visibleHeight
      : 0;
  return {
    height: input.visibleHeight,
    top: input.top,
    keyboardOpen:
      input.width <= MOBILE_MAX_WIDTH &&
      Math.abs(input.scale - 1) < NORMAL_SCALE_TOLERANCE &&
      (layoutDelta > KEYBOARD_HEIGHT_THRESHOLD || baselineDelta > KEYBOARD_HEIGHT_THRESHOLD) &&
      (input.editing || input.wasOpen)
  };
}

// Keep scroll ownership in the dialog body/content. Never scroll to a focused
// field in response to a viewport scroll event (that makes iOS fight the user).
export function installMobileViewport(win: Window = window, doc: Document = document) {
  const viewport = win.visualViewport;
  let frame = 0;
  let open = false;
  let baselineWidth = 0;
  let baselineHeight = 0;
  let prevHeight = "";
  let prevTop = "";
  let prevKeyboard = "";
  const update = () => {
    const width = win.innerWidth;
    const layoutHeight = win.innerHeight;
    const visibleHeight = viewport?.height ?? win.innerHeight;
    const top = viewport?.offsetTop ?? 0;
    const scale = viewport?.scale ?? 1;
    const editing = Boolean(doc.activeElement?.matches(EDITING_ELEMENT_SELECTOR));
    const normalScale = Math.abs(scale - 1) < NORMAL_SCALE_TOLERANCE;
    const measuredHeight = Math.max(layoutHeight, visibleHeight);

    // Track unobstructed baseline height per viewport width/orientation so
    // Android WebView / WeChat XWEB (resizes-content, where innerHeight and
    // visualViewport.height shrink together) still detects soft keyboards.
    if (baselineWidth !== width) {
      baselineWidth = width;
      baselineHeight = measuredHeight;
    } else if (normalScale && (measuredHeight > baselineHeight || (!editing && !open))) {
      baselineHeight = measuredHeight;
    }

    const layout = mobileViewportLayout({
      width,
      layoutHeight,
      visibleHeight,
      top,
      scale,
      editing,
      wasOpen: open,
      baselineHeight
    });
    open = layout.keyboardOpen;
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
    frame = win.requestAnimationFrame(update);
  };
  win.addEventListener("resize", schedule, { passive: true });
  win.addEventListener("orientationchange", schedule, { passive: true });
  viewport?.addEventListener("resize", schedule, { passive: true });
  viewport?.addEventListener("scroll", schedule, { passive: true });
  doc.addEventListener("focusin", schedule);
  doc.addEventListener("focusout", schedule);
  update();
  return () => {
    win.cancelAnimationFrame(frame);
    win.removeEventListener("resize", schedule);
    win.removeEventListener("orientationchange", schedule);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    doc.removeEventListener("focusin", schedule);
    doc.removeEventListener("focusout", schedule);
  };
}
