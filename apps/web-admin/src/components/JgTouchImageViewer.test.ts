/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as bodyScrollLock from "../lib/body-scroll-lock";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  clientWidth: number;
  clientHeight: number;
  offsetWidth: number;
  offsetHeight: number;
  focus: ReturnType<typeof vi.fn>;
}

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null,
  clientWidth: 390,
  clientHeight: 640,
  offsetWidth: 390,
  offsetHeight: 520,
  focus: vi.fn()
});

let activeBodyNode: TestNode = makeNode("body");

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  querySelector: (selector) => (selector === "body" ? activeBodyNode : null),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) {
      parent.children.splice(index, 0, child);
    } else {
      parent.children.push(child);
    }
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    for (const child of target.children) {
      child.parent = null;
    }
    target.children = [];
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: (target) => {
    const siblings = target.parent?.children ?? [];
    const index = siblings.indexOf(target);
    return index >= 0 ? (siblings[index + 1] ?? null) : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function walk(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(walk)];
}

function textOf(node: TestNode): string {
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function compileTouchImageViewer(): Vue.Component {
  const source = readFileSync(new URL("./JgTouchImageViewer.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgTouchImageViewer.vue" });
  const script = compileScript(descriptor, { id: "jg-touch-image-viewer-test", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../lib/body-scroll-lock") return bodyScrollLock;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function makeTouchEvent(
  type: string,
  touches: Array<{ clientX: number; clientY: number }>,
  changedTouches: Array<{ clientX: number; clientY: number }> = touches
) {
  return {
    type,
    touches,
    changedTouches,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as TouchEvent;
}

function findStage(root: TestNode): TestNode {
  const stage = walk(root).find(
    (node) => typeof node.props.class === "string" && node.props.class.includes("jg-touch-image-viewer__stage")
  );
  if (!stage) throw new Error("Stage element not found");
  return stage;
}

function findImg(root: TestNode): TestNode {
  const img = walk(root).find((node) => node.tag === "img");
  if (!img) throw new Error("Image element not found");
  return img;
}

function findButton(root: TestNode, label: string): TestNode {
  const btn = walk(root).find(
    (node) => node.tag === "t-button-stub" && textOf(node).trim() === label
  );
  if (!btn) throw new Error(`Button "${label}" not found`);
  return btn;
}

describe("JgTouchImageViewer", () => {
  let docKeydownListeners: Array<(e: KeyboardEvent) => void> = [];
  let winResizeListeners: Array<() => void> = [];
  let winOrientationListeners: Array<() => void> = [];
  let fakeBodyStyle: { overflow: string };
  let bodyNode: TestNode;

  beforeEach(() => {
    docKeydownListeners = [];
    winResizeListeners = [];
    winOrientationListeners = [];
    fakeBodyStyle = { overflow: "" };
    bodyNode = makeNode("body");
    activeBodyNode = bodyNode;
    vi.stubGlobal("window", {
      innerWidth: 390,
      innerHeight: 640,
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (type === "resize") winResizeListeners.push(fn);
        if (type === "orientationchange") winOrientationListeners.push(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        if (type === "resize") winResizeListeners = winResizeListeners.filter((item) => item !== fn);
        if (type === "orientationchange") winOrientationListeners = winOrientationListeners.filter((item) => item !== fn);
      })
    });
    vi.stubGlobal("document", {
      activeElement: null,
      body: { style: fakeBodyStyle },
      querySelector: vi.fn((selector: string) => (selector === "body" ? bodyNode : null)),
      addEventListener: vi.fn((type: string, fn: (e: KeyboardEvent) => void) => {
        if (type === "keydown") docKeydownListeners.push(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: (e: KeyboardEvent) => void) => {
        if (type === "keydown") {
          docKeydownListeners = docKeydownListeners.filter((item) => item !== fn);
        }
      })
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mountViewer(initial: {
    visible?: boolean;
    index?: number;
    images?: ReadonlyArray<string | { url: string; title?: string }>;
    titles?: ReadonlyArray<string>;
  } = {}) {
    const Viewer = compileTouchImageViewer();
    const visible = ref(initial.visible ?? true);
    const index = ref(initial.index ?? 0);
    const images = ref(
      initial.images ?? [
        "blob:photo-1",
        "blob:photo-2",
        "blob:photo-3"
      ]
    );
    const titles = ref(initial.titles ?? ["发票1.jpg", "现场照片2.jpg", "验收单3.png"]);
    const onClose = vi.fn();
    const root = makeNode("root");

    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(Viewer, {
            visible: visible.value,
            index: index.value,
            images: images.value,
            titles: titles.value,
            "onUpdate:visible": (val: boolean) => {
              visible.value = val;
            },
            "onUpdate:index": (val: number) => {
              index.value = val;
            },
            onClose
          })
      })
    );
    app.component(
      "TButton",
      defineComponent({
        props: ["disabled", "ariaLabel"],
        emits: ["click"],
        render() {
          return h(
            "t-button-stub",
            {
              disabled: this.disabled,
              "aria-label": this.ariaLabel,
              onClick: (e?: Event) => this.$emit("click", e)
            },
            this.$slots.default?.()
          );
        }
      })
    );
    app.mount(root);
    return { app, root: bodyNode, visible, index, images, titles, onClose };
  }

  it("supports two-finger pinch zoom (clamped to 1x-4x) and bounded single-finger touch pan when zoomed", async () => {
    const { app, root } = mountViewer({ index: 1 });
    await nextTick();

    expect(textOf(root)).toContain("2 / 3");
    expect(textOf(root)).toContain("现场照片2.jpg");
    expect(fakeBodyStyle.overflow).toBe("hidden");

    const stage = findStage(root);
    const onTouchStart = stage.props.onTouchstart as (e: TouchEvent) => void;
    const onTouchMove = stage.props.onTouchmove as (e: TouchEvent) => void;
    const onTouchEnd = stage.props.onTouchend as (e: TouchEvent) => void;

    // 1. Pinch out: distance 100px -> 250px => 2.5x
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }]));
    const movePinch = makeTouchEvent("touchmove", [{ clientX: 50, clientY: 200 }, { clientX: 300, clientY: 200 }]);
    onTouchMove(movePinch);
    await nextTick();
    expect(movePinch.preventDefault).toHaveBeenCalled();
    expect(textOf(root)).toContain("250%");

    // Pinch way out: clamped at 4x (400%)
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 0, clientY: 200 }, { clientX: 600, clientY: 200 }]));
    await nextTick();
    expect(textOf(root)).toContain("400%");

    // Pinch back to 2x with midpoint shifted +50px right (150 -> 200)
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 100, clientY: 200 }, { clientX: 300, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 100, clientY: 200 }]));
    await nextTick();
    expect(textOf(root)).toContain("200%");
    expect((findImg(root).props.style as { transform: string }).transform).toContain(
      "translate3d(50px, 0px, 0) scale(2)"
    );

    // 2. Single-finger pan when zoomed at 2x (starting from translateX=50, +80/+60 => 130/60; maxX=195, maxY=200)
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 150, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 230, clientY: 260 }]));
    await nextTick();
    let imgStyle = findImg(root).props.style as { transform: string };
    expect(imgStyle.transform).toContain("translate3d(130px, 60px, 0) scale(2)");

    // Panning way past edge clamps to maxX = 195, maxY = 200
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 900, clientY: 900 }]));
    await nextTick();
    imgStyle = findImg(root).props.style as { transform: string };
    expect(imgStyle.transform).toContain("translate3d(195px, 200px, 0) scale(2)");

    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 900, clientY: 900 }]));

    // Pinch below 1x clamps cleanly to 1x and resets translation to 0
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 200 }, { clientX: 300, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 180, clientY: 200 }, { clientX: 220, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], []));
    await nextTick();
    expect(textOf(root)).toContain("100%");
    imgStyle = findImg(root).props.style as { transform: string };
    expect(imgStyle.transform).toContain("translate3d(0px, 0px, 0) scale(1)");

    app.unmount();
    expect(fakeBodyStyle.overflow).toBe("");
  });

  it("supports 1x single-finger horizontal swipe (>= 56px) and respects first/last index boundaries", async () => {
    const { app, root, index } = mountViewer({ index: 0 });
    await nextTick();

    const stage = findStage(root);
    const onTouchStart = stage.props.onTouchstart as (e: TouchEvent) => void;
    const onTouchMove = stage.props.onTouchmove as (e: TouchEvent) => void;
    const onTouchEnd = stage.props.onTouchend as (e: TouchEvent) => void;

    // Short swipe (-40px < 56px) does NOT switch image
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 200, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 160, clientY: 202 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 160, clientY: 202 }]));
    await nextTick();
    expect(index.value).toBe(0);

    // Swipe right at index 0 stays clamped at 0
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 220, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 220, clientY: 200 }]));
    await nextTick();
    expect(index.value).toBe(0);

    // Swipe left (-80px >= 56px) advances to index 1
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 240, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 160, clientY: 205 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 160, clientY: 205 }]));
    await nextTick();
    expect(index.value).toBe(1);
    expect(textOf(root)).toContain("2 / 3");

    // Swipe left again -> index 2
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 240, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 150, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 150, clientY: 200 }]));
    await nextTick();
    expect(index.value).toBe(2);

    // Swipe left at last image stays at index 2
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 240, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 140, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 140, clientY: 200 }]));
    await nextTick();
    expect(index.value).toBe(2);

    // Swipe right (+70px >= 56px) returns to index 1
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 120, clientY: 200 }]));
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 190, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 190, clientY: 200 }]));
    await nextTick();
    expect(index.value).toBe(1);

    app.unmount();
  });

  it("toggles 1x <-> 2.2x on touch double-tap and desktop dblclick", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
    const { app, root } = mountViewer({ index: 0 });
    await nextTick();

    const stage = findStage(root);
    const onTouchStart = stage.props.onTouchstart as (e: TouchEvent) => void;
    const onTouchEnd = stage.props.onTouchend as (e: TouchEvent) => void;
    const onDblClick = stage.props.onDblclick as () => void;

    // First tap
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 180, clientY: 240 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 180, clientY: 240 }]));
    vi.advanceTimersByTime(150);

    // Second tap within 300ms -> 2.2x (220%)
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 184, clientY: 242 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 184, clientY: 242 }]));
    await nextTick();
    expect(textOf(root)).toContain("220%");

    // Synthetic dblclick immediately after touchend is ignored so it doesn't undo double-tap
    onDblClick();
    await nextTick();
    expect(textOf(root)).toContain("220%");

    // After 500ms, desktop dblclick toggles back to 100% and then 220%
    vi.advanceTimersByTime(500);
    onDblClick();
    await nextTick();
    expect(textOf(root)).toContain("100%");

    onDblClick();
    await nextTick();
    expect(textOf(root)).toContain("220%");

    app.unmount();
  });

  it("supports keyboard Escape / ArrowLeft / ArrowRight, wheel zoom, rotate/reset toolbar buttons, and index clamping", async () => {
    const { app, root, visible, index, onClose } = mountViewer({ index: 99 });
    await nextTick();

    // Out-of-bounds index 99 clamps to last image (3 / 3)
    expect(textOf(root)).toContain("3 / 3");
    expect(textOf(root)).toContain("验收单3.png");
    expect(docKeydownListeners).toHaveLength(1);

    const dispatchKey = (key: string) => {
      const event = {
        key,
        isComposing: false,
        keyCode: 0,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn()
      } as unknown as KeyboardEvent;
      for (const listener of [...docKeydownListeners]) listener(event);
      return event;
    };

    // ArrowRight at last index stays at 2
    dispatchKey("ArrowRight");
    await nextTick();
    expect(textOf(root)).toContain("3 / 3");

    // ArrowLeft moves from 2 -> 1 -> 0 and stops at 0
    dispatchKey("ArrowLeft");
    await nextTick();
    expect(index.value).toBe(1);
    dispatchKey("ArrowLeft");
    await nextTick();
    expect(index.value).toBe(0);
    dispatchKey("ArrowLeft");
    await nextTick();
    expect(index.value).toBe(0);

    // Wheel zoom in & toolbar buttons (放大 / 缩小 / 左旋 / 右旋 / 1:1)
    const stage = findStage(root);
    const onWheel = stage.props.onWheel as (e: WheelEvent) => void;
    onWheel({ deltaY: -100, preventDefault: vi.fn() } as unknown as WheelEvent);
    await nextTick();
    expect(textOf(root)).toContain("125%");

    (findButton(root, "放大").props.onClick as () => void)();
    await nextTick();
    expect(textOf(root)).toContain("150%");

    (findButton(root, "右旋").props.onClick as () => void)();
    await nextTick();
    expect((findImg(root).props.style as { transform: string }).transform).toContain("rotate(90deg)");

    (findButton(root, "左旋").props.onClick as () => void)();
    (findButton(root, "左旋").props.onClick as () => void)();
    await nextTick();
    expect((findImg(root).props.style as { transform: string }).transform).toContain("rotate(-90deg)");

    (findButton(root, "1:1").props.onClick as () => void)();
    await nextTick();
    expect(textOf(root)).toContain("100%");
    expect((findImg(root).props.style as { transform: string }).transform).toContain("rotate(0deg)");

    // Escape closes viewer and detaches keydown listener
    const escEvent = dispatchKey("Escape");
    await nextTick();
    expect(escEvent.preventDefault).toHaveBeenCalled();
    expect(visible.value).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(docKeydownListeners).toHaveLength(0);

    app.unmount();

    // Structural invariants: touch-action: none, safe-area insets, z-index token, zero bare <button>, rgba token fallbacks
    const source = readFileSync(new URL("./JgTouchImageViewer.vue", import.meta.url), "utf8");
    expect(source).toContain("touch-action: none;");
    expect(source).toContain("z-index: var(--jg-z-image-viewer, 2550);");
    expect(source).toContain("env(safe-area-inset-top)");
    expect(source).toContain("env(safe-area-inset-bottom)");
    expect(source).toContain('class="jg-touch-image-viewer"');
    expect(source).not.toMatch(/<button\b/i);
    expect(source).toContain("var(--jg-viewer-backdrop-bg)");
    expect(source).toContain("var(--jg-viewer-bar-bg)");
    expect(source).toContain("var(--jg-viewer-btn-bg)");
    expect(source).toContain("@touchstart.stop");
    expect(source).toContain("@touchend.stop");
    expect(source).toContain("@dblclick.stop");
  });

  it("isolates nav buttons outside stage, clears lastTapTime on nav switch, re-clamps zoomed pan on resize, and respects reference-counted body scroll lock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
    const releaseOuterLock = bodyScrollLock.acquireBodyScrollLock();

    const { app, root, index, visible } = mountViewer({ index: 0 });
    await nextTick();

    // Nav buttons are siblings outside stage so stage touch handlers never swallow nav taps
    const stage = findStage(root);
    const prevBtn = findButton(root, "上一张");
    const nextBtn = findButton(root, "下一张");
    expect(walk(stage)).not.toContain(prevBtn);
    expect(walk(stage)).not.toContain(nextBtn);

    // Tap stage once, then rapidly click Next within 300ms, then tap stage once -> MUST NOT double-tap zoom to 220%
    const onTouchStart = stage.props.onTouchstart as (e: TouchEvent) => void;
    const onTouchEnd = stage.props.onTouchend as (e: TouchEvent) => void;
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 180, clientY: 240 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 180, clientY: 240 }]));
    vi.advanceTimersByTime(100);

    (nextBtn.props.onClick as (e?: Event) => void)({ stopPropagation: vi.fn() } as unknown as Event);
    await nextTick();
    expect(index.value).toBe(1);
    expect(textOf(root)).toContain("100%");

    vi.advanceTimersByTime(100);
    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 180, clientY: 240 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 180, clientY: 240 }]));
    await nextTick();
    expect(textOf(root)).toContain("100%");

    // Zoom to 2x and pan near maxX (195), then widen stage so maxX shrinks to 50 and fire resize
    (findButton(root, "放大").props.onClick as () => void)();
    (findButton(root, "放大").props.onClick as () => void)();
    (findButton(root, "放大").props.onClick as () => void)();
    (findButton(root, "放大").props.onClick as () => void)();
    await nextTick();
    expect(textOf(root)).toContain("200%");

    onTouchStart(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 200 }]));
    const onTouchMove = stage.props.onTouchmove as (e: TouchEvent) => void;
    onTouchMove(makeTouchEvent("touchmove", [{ clientX: 400, clientY: 200 }]));
    onTouchEnd(makeTouchEvent("touchend", [], [{ clientX: 400, clientY: 200 }]));
    await nextTick();
    expect((findImg(root).props.style as { transform: string }).transform).toContain("translate3d(195px, 0px, 0)");

    stage.clientWidth = 680;
    expect(winResizeListeners).toHaveLength(1);
    expect(winOrientationListeners).toHaveLength(1);
    for (const listener of [...winResizeListeners]) listener();
    await nextTick();
    // effectiveW * 2 - stageW = 390*2 - 680 = 100 => maxX = 50
    expect((findImg(root).props.style as { transform: string }).transform).toContain("translate3d(50px, 0px, 0)");

    // Closing viewer cleans up resize listeners but keeps body locked while outer lock is active
    visible.value = false;
    await nextTick();
    expect(winResizeListeners).toHaveLength(0);
    expect(winOrientationListeners).toHaveLength(0);
    expect(fakeBodyStyle.overflow).toBe("hidden");

    // Releasing outer lock restores body overflow
    releaseOuterLock();
    expect(fakeBodyStyle.overflow).toBe("");

    app.unmount();
  });
});
