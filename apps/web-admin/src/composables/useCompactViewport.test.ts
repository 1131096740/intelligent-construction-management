import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetCompactViewportCacheForTests,
  useCompactContainer,
  useCompactViewport
} from "./useCompactViewport";

function createFakeMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const addEventListener = vi.fn((_type: string, cb: (event: MediaQueryListEvent) => void) => {
    listeners.add(cb);
  });
  const removeEventListener = vi.fn((_type: string, cb: (event: MediaQueryListEvent) => void) => {
    listeners.delete(cb);
  });
  const matchMedia = vi.fn((query: string) => ({
    media: query,
    get matches() {
      return matches;
    },
    addEventListener,
    removeEventListener
  }));
  const dispatch = (next: boolean) => {
    matches = next;
    for (const cb of listeners) {
      cb({ matches: next } as MediaQueryListEvent);
    }
  };
  return { matchMedia, addEventListener, removeEventListener, dispatch };
}

function createNoopRenderer() {
  return createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp() {},
    insert() {},
    remove() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null
  });
}

describe("useCompactViewport", () => {
  afterEach(() => {
    resetCompactViewportCacheForTests();
    vi.unstubAllGlobals();
  });

  it("shares one MediaQueryList listener across subscribers and cleans up on unmount", async () => {
    const fake = createFakeMatchMedia(false);
    vi.stubGlobal("window", { matchMedia: fake.matchMedia });
    const renderer = createNoopRenderer();

    let compactA!: Readonly<{ value: boolean }>;
    let compactB!: Readonly<{ value: boolean }>;
    const SubComp = defineComponent({
      setup() {
        compactB = useCompactViewport("(max-width: 720px)");
        return () => h("span");
      }
    });
    const AppComp = defineComponent({
      setup() {
        compactA = useCompactViewport(720);
        return () => h(SubComp);
      }
    });

    const app = renderer.createApp(AppComp);
    app.mount({});

    expect(fake.matchMedia).toHaveBeenCalledTimes(1);
    expect(fake.addEventListener).toHaveBeenCalledTimes(1);
    expect(compactA.value).toBe(false);
    expect(compactB.value).toBe(false);

    fake.dispatch(true);
    await nextTick();
    expect(compactA.value).toBe(true);
    expect(compactB.value).toBe(true);

    app.unmount();
    expect(fake.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it("tracks container inline size via ResizeObserver in useCompactContainer", async () => {
    const fake = createFakeMatchMedia(false);
    vi.stubGlobal("window", { matchMedia: fake.matchMedia });
    const renderer = createNoopRenderer();

    const holder: { cb: ResizeObserverCallback | null } = { cb: null };
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        holder.cb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const elRef = ref<HTMLElement | null>({
      clientWidth: 1200,
      getBoundingClientRect: () => ({ width: 1200 })
    } as unknown as HTMLElement);

    let isCompact!: Readonly<{ value: boolean }>;
    const Comp = defineComponent({
      setup() {
        isCompact = useCompactContainer(elRef, 840);
        return () => h("div");
      }
    });

    const app = renderer.createApp(Comp);
    app.mount({});
    expect(isCompact.value).toBe(false);

    holder.cb?.(
      [{ contentRect: { width: 820 } as DOMRectReadOnly } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    await nextTick();
    expect(isCompact.value).toBe(true);

    holder.cb?.(
      [{ contentRect: { width: 960 } as DOMRectReadOnly } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    await nextTick();
    expect(isCompact.value).toBe(false);

    app.unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
