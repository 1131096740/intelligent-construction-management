import { effectScope, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS,
  useElementInViewport
} from "./useElementInViewport";

interface MockObserverRecord {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Element[];
  disconnected: boolean;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
  observe: ReturnType<typeof vi.fn<(target: Element) => void>>;
}

function createFakeElement(options: { connected?: boolean; visibleRects?: number } = {}) {
  const state = {
    connected: options.connected ?? true,
    visibleRects: options.visibleRects ?? 1
  };
  const el = {
    get isConnected() {
      return state.connected;
    },
    getClientRects: vi.fn(() =>
      Array.from({ length: state.visibleRects }, () => ({ width: 320, height: 180 }))
    )
  } as unknown as HTMLElement;
  return { el, state };
}

describe("useElementInViewport", () => {
  const observers: MockObserverRecord[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    observers.length = 0;

    class MockIntersectionObserver {
      readonly callback: IntersectionObserverCallback;
      readonly options: IntersectionObserverInit | undefined;
      readonly record: MockObserverRecord;

      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.callback = callback;
        this.options = options;
        this.record = {
          callback,
          options,
          observed: [],
          disconnected: false,
          disconnect: vi.fn(() => {
            this.record.disconnected = true;
          }),
          observe: vi.fn((target: Element) => {
            this.record.observed.push(target);
          })
        };
        observers.push(this.record);
      }

      observe(target: Element) {
        this.record.observe(target);
      }

      disconnect() {
        this.record.disconnect();
      }

      unobserve() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      root = null;
      rootMargin = "";
      thresholds = [0];
    }

    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function emitIntersection(record: MockObserverRecord, target: HTMLElement, isIntersecting: boolean) {
    record.callback(
      [{ isIntersecting, target } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver
    );
  }

  it("observes with threshold 0, debounces transitions by 80ms, and filters bounce oscillation", async () => {
    const scope = effectScope();
    const { el } = createFakeElement();
    const targetRef = ref<HTMLElement | null>(el);

    const result = scope.run(() => useElementInViewport(targetRef))!;
    await nextTick();

    expect(observers).toHaveLength(1);
    expect(observers[0]?.options).toEqual({ threshold: 0 });
    expect(observers[0]?.observed).toEqual([el]);
    expect(result.isInViewport.value).toBe(false);

    // Enter viewport -> waits debounceMs (80ms)
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS - 1);
    expect(result.isInViewport.value).toBe(false);
    vi.advanceTimersByTime(1);
    expect(result.isInViewport.value).toBe(true);

    // Rapid false -> true bounce within 80ms must not flicker to false
    emitIntersection(observers[0]!, el, false);
    vi.advanceTimersByTime(40);
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(100);
    expect(result.isInViewport.value).toBe(true);

    // Sustained leave transitions cleanly to false after debounce
    emitIntersection(observers[0]!, el, false);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(false);

    scope.stop();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it("immediately resets to false with zero delay when target disconnects, unmounts, or enabled turns false", async () => {
    const scope = effectScope();
    const { el, state } = createFakeElement();
    const targetRef = ref<HTMLElement | null>(el);
    const enabled = ref(true);

    const result = scope.run(() => useElementInViewport(targetRef, { enabled }))!;
    await nextTick();

    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(true);

    // Disabling immediately drops to false with ZERO timer wait and disconnects observer
    enabled.value = false;
    await nextTick();
    expect(result.isInViewport.value).toBe(false);
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);

    // Re-enabling observes again
    enabled.value = true;
    await nextTick();
    expect(observers).toHaveLength(2);
    emitIntersection(observers[1]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(true);

    // Target unmount (null) immediately drops to false with ZERO delay
    targetRef.value = null;
    await nextTick();
    expect(result.isInViewport.value).toBe(false);
    expect(observers[1]?.disconnect).toHaveBeenCalledTimes(1);

    // Disconnected element is never observed and immediately stays false
    state.connected = false;
    targetRef.value = el;
    await nextTick();
    expect(observers).toHaveLength(2);
    expect(result.isInViewport.value).toBe(false);

    scope.stop();
  });

  it("re-observes target on every resetKey change so browser re-emits initial intersection state on reused DOM", async () => {
    const scope = effectScope();
    const { el } = createFakeElement();
    const targetRef = ref<HTMLElement | null>(el);
    const resetKey = ref("record-A");

    const result = scope.run(() => useElementInViewport(targetRef, { resetKey }))!;
    await nextTick();

    expect(observers).toHaveLength(1);
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(true);

    // Switch record on reused DOM -> old observer disconnected, immediately reset to false, fresh observer attached
    resetKey.value = "record-B";
    await nextTick();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(observers).toHaveLength(2);
    expect(observers[1]?.observed).toEqual([el]);
    expect(result.isInViewport.value).toBe(false);

    // Late callback from disconnected old observer must be ignored
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(200);
    expect(result.isInViewport.value).toBe(false);

    // Browser re-emits initial intersection for short record B -> transitions to true cleanly
    emitIntersection(observers[1]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(true);

    scope.stop();
  });

  it("rejects hidden v-show / display:none elements where getClientRects() is empty", async () => {
    const scope = effectScope();
    const { el, state } = createFakeElement({ visibleRects: 0 });
    const targetRef = ref<HTMLElement | null>(el);

    const result = scope.run(() => useElementInViewport(targetRef))!;
    await nextTick();

    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(false);

    // Becomes visible -> now reports true
    state.visibleRects = 1;
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(true);

    // Becomes display:none during pending timer -> stays false
    state.visibleRects = 0;
    emitIntersection(observers[0]!, el, true);
    vi.advanceTimersByTime(DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);
    expect(result.isInViewport.value).toBe(false);

    scope.stop();
  });

  it("clears pending timers on scope dispose and safely returns false without IntersectionObserver (SSR)", async () => {
    const scope = effectScope();
    const { el } = createFakeElement();
    const targetRef = ref<HTMLElement | null>(el);
    const result = scope.run(() => useElementInViewport(targetRef))!;
    await nextTick();

    emitIntersection(observers[0]!, el, true);
    scope.stop();
    vi.advanceTimersByTime(200);
    expect(result.isInViewport.value).toBe(false);

    // SSR / missing IntersectionObserver
    vi.stubGlobal("IntersectionObserver", undefined);
    const ssrScope = effectScope();
    const ssrResult = ssrScope.run(() => useElementInViewport(ref<HTMLElement | null>(el)))!;
    await nextTick();
    expect(ssrResult.isInViewport.value).toBe(false);
    ssrScope.stop();
  });
});
