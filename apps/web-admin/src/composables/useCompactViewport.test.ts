import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY,
  DEFAULT_COMPACT_MEDIA_QUERY,
  DESKTOP_MEDIA_QUERY,
  DRAWER_NAV_MEDIA_QUERY,
  LAPTOP_MEDIA_QUERY,
  MOBILE_MAX_WIDTH,
  MOBILE_MEDIA_QUERY,
  resetCompactViewportCacheForTests,
  TABLET_MEDIA_QUERY,
  useAutoCollapseSidebarViewport,
  useCompactContainer,
  useCompactViewport,
  useDrawerNavigationViewport,
  useMobileViewport,
  WIDESCREEN_MEDIA_QUERY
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

  it("exports official 3-tier / 4-range viewport media queries and defaults to 767px mobile", () => {
    expect(MOBILE_MAX_WIDTH).toBe(767);
    expect(MOBILE_MEDIA_QUERY).toBe("(max-width: 767px)");
    expect(DEFAULT_COMPACT_MEDIA_QUERY).toBe("(max-width: 767px)");
    expect(DRAWER_NAV_MEDIA_QUERY).toBe("(max-width: 1023px)");
    expect(TABLET_MEDIA_QUERY).toBe("(min-width: 768px) and (max-width: 1023px)");
    expect(LAPTOP_MEDIA_QUERY).toBe("(min-width: 1024px) and (max-width: 1280px)");
    expect(AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY).toBe(LAPTOP_MEDIA_QUERY);
    expect(DESKTOP_MEDIA_QUERY).toBe("(min-width: 1281px)");
    expect(WIDESCREEN_MEDIA_QUERY).toBe("(min-width: 1440px)");

    const fake = createFakeMatchMedia(true);
    vi.stubGlobal("window", { matchMedia: fake.matchMedia });
    const renderer = createNoopRenderer();
    let mobile!: Readonly<{ value: boolean }>;
    let drawer!: Readonly<{ value: boolean }>;
    let laptop!: Readonly<{ value: boolean }>;
    const AppComp = defineComponent({
      setup() {
        mobile = useMobileViewport();
        drawer = useDrawerNavigationViewport();
        laptop = useAutoCollapseSidebarViewport();
        return () => h("div");
      }
    });
    const app = renderer.createApp(AppComp);
    app.mount({});
    expect(fake.matchMedia).toHaveBeenCalledWith("(max-width: 767px)");
    expect(fake.matchMedia).toHaveBeenCalledWith("(max-width: 1023px)");
    expect(fake.matchMedia).toHaveBeenCalledWith("(min-width: 1024px) and (max-width: 1280px)");
    expect(mobile.value).toBe(true);
    expect(drawer.value).toBe(true);
    expect(laptop.value).toBe(true);
    app.unmount();
  });

  it("shares one MediaQueryList listener across subscribers and cleans up on unmount", async () => {
    const fake = createFakeMatchMedia(false);
    vi.stubGlobal("window", { matchMedia: fake.matchMedia });
    const renderer = createNoopRenderer();

    let compactA!: Readonly<{ value: boolean }>;
    let compactB!: Readonly<{ value: boolean }>;
    const SubComp = defineComponent({
      setup() {
        compactB = useCompactViewport("(max-width: 767px)");
        return () => h("span");
      }
    });
    const AppComp = defineComponent({
      setup() {
        compactA = useCompactViewport();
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
