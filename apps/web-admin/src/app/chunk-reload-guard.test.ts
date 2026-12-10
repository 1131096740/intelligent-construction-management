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
});
