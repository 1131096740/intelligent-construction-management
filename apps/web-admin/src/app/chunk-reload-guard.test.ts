import { describe, expect, it, vi } from "vitest";
import {
  attemptStaleChunkReload,
  CHUNK_RELOAD_GUARD_KEY,
  installVitePreloadErrorHandler,
  isStaleChunkError
} from "./chunk-reload-guard";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null
  };
}

describe("chunk-reload-guard", () => {
  it("recognizes Vite and browser stale dynamic-import chunk errors", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: /assets/Foo-123.js"))).toBe(true);
    expect(isStaleChunkError(new Error("Importing a module script failed."))).toBe(true);
    expect(isStaleChunkError(new Error("Unable to preload CSS for /assets/Bar.css"))).toBe(true);
    expect(isStaleChunkError({ name: "ChunkLoadError", message: "Loading chunk 12 failed" })).toBe(true);
    expect(isStaleChunkError(new Error("Ordinary runtime error"))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
  });

  it("reloads once per stale chunk error and blocks reload loops inside the cooldown window", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let now = 1_000;
    const location = {
      href: "https://jgzg.site/合同工作台",
      pathname: "/合同工作台",
      search: "",
      hash: "",
      reload
    };

    expect(attemptStaleChunkReload({ storage, location, now: () => now })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(CHUNK_RELOAD_GUARD_KEY)).toContain("/合同工作台");

    // Second error within cooldown window must NOT trigger another reload.
    now += 5_000;
    expect(attemptStaleChunkReload({ storage, location, now: () => now })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires, a future deploy may reload once again.
    now += 35_000;
    expect(attemptStaleChunkReload({ storage, location, now: () => now })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("handles vite:preloadError by preventing default only when a single-shot reload fires", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const listeners = new Map<string, (event: Event) => void>();
    const fakeWindow = {
      sessionStorage: storage,
      location: { href: "https://jgzg.site/首页", pathname: "/首页", search: "", hash: "", reload },
      addEventListener: vi.fn((type: string, cb: (event: Event) => void) => listeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => listeners.delete(type))
    } as unknown as Window;

    const cleanup = installVitePreloadErrorHandler(fakeWindow);
    const handler = listeners.get("vite:preloadError");
    expect(handler).toBeDefined();

    const firstPrevent = vi.fn();
    handler!({ preventDefault: firstPrevent } as unknown as Event);
    expect(firstPrevent).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);

    const secondPrevent = vi.fn();
    handler!({ preventDefault: secondPrevent } as unknown as Event);
    expect(secondPrevent).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);

    cleanup();
    expect(fakeWindow.removeEventListener).toHaveBeenCalledWith("vite:preloadError", handler);
  });

  it("blocks encoded-vs-decoded Chinese path ping-pong between vite:preloadError and router/layout error handlers", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let now = 10_000;
    const encodedLocation = {
      href: "https://jgzg.site/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0/%E5%B7%B2%E7%AD%BE%E8%A1%A5%E5%BD%95?type=owner",
      pathname: "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0/%E5%B7%B2%E7%AD%BE%E8%A1%A5%E5%BD%95",
      search: "?type=owner",
      hash: "",
      reload
    };

    // First failure via vite:preloadError (uses percent-encoded window.location)
    expect(attemptStaleChunkReload({ storage, location: encodedLocation, now: () => now })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Subsequent failures alternating between decoded Vue Router fullPath and encoded window.location
    for (let i = 0; i < 10; i += 1) {
      now += 60;
      const targetKey =
        i % 2 === 0
          ? "/合同工作台/已签补录?type=owner"
          : undefined;
      expect(
        attemptStaleChunkReload({
          storage,
          location: encodedLocation,
          targetKey,
          now: () => now
        })
      ).toBe(false);
    }
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("respects an existing legacy percent-encoded guard record when checked with a decoded route fullPath", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    storage.setItem(
      CHUNK_RELOAD_GUARD_KEY,
      JSON.stringify({
        at: 10_000,
        target: "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0?view=formal_ledger"
      })
    );

    expect(
      attemptStaleChunkReload({
        storage,
        location: {
          href: "https://jgzg.site/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0?view=formal_ledger",
          pathname: "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0",
          search: "?view=formal_ledger",
          hash: "",
          reload
        },
        targetKey: "/合同工作台?view=formal_ledger",
        now: () => 10_500
      })
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("enforces a global circuit breaker even when targetKey changes across redirects or query sync", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let now = 10_000;
    const location = {
      href: "https://jgzg.site/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0",
      pathname: "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0",
      search: "",
      hash: "",
      reload
    };

    // Reload #1 on /合同工作台
    expect(attemptStaleChunkReload({ storage, location, targetKey: "/合同工作台", now: () => now })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // 200ms later, query sync adds ?view=formal_ledger — global minimum gap must still block reload.
    now += 200;
    expect(
      attemptStaleChunkReload({
        storage,
        location,
        targetKey: "/合同工作台?view=formal_ledger",
        now: () => now
      })
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // 10s later on a different route, Reload #2 is allowed.
    now += 10_000;
    expect(
      attemptStaleChunkReload({
        storage,
        location,
        targetKey: "/项目经营?projectId=p1",
        now: () => now
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);

    // 10s later on a third route (still within 60s rolling window), global cap blocks Reload #3.
    now += 10_000;
    expect(
      attemptStaleChunkReload({
        storage,
        location,
        targetKey: "/综合采购申请/abc",
        now: () => now
      })
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(2);

    // After the 60s rolling window expires, a future deploy may reload again.
    now += 61_000;
    expect(
      attemptStaleChunkReload({
        storage,
        location,
        targetKey: "/综合采购申请/abc",
        now: () => now
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("does not reload on vite:preloadError when payload is a non-chunk runtime error", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const listeners = new Map<string, (event: Event) => void>();
    const fakeWindow = {
      sessionStorage: storage,
      location: {
        href: "https://jgzg.site/%E9%A6%96%E9%A1%B5",
        pathname: "/%E9%A6%96%E9%A1%B5",
        search: "",
        hash: "",
        reload
      },
      addEventListener: vi.fn((type: string, cb: (event: Event) => void) => listeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => listeners.delete(type))
    } as unknown as Window;

    const cleanup = installVitePreloadErrorHandler(fakeWindow);
    const handler = listeners.get("vite:preloadError")!;

    const runtimePrevent = vi.fn();
    handler({
      payload: new ReferenceError("Cannot access 'x' before initialization"),
      preventDefault: runtimePrevent
    } as unknown as Event);
    expect(runtimePrevent).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    const cssPrevent = vi.fn();
    handler({
      payload: new Error("Unable to preload CSS for /assets/JgFullscreenActionPage-Bu3uno7k.css"),
      preventDefault: cssPrevent
    } as unknown as Event);
    expect(cssPrevent).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
