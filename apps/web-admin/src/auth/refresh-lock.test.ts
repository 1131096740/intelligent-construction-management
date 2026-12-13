import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireAuthRefreshLock,
  AUTH_REFRESH_LEASE_STORAGE_KEY,
  AUTH_REFRESH_LOCK_NAME,
  type RefreshLockManager
} from "./refresh-lock";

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

function createSerialLockManager() {
  let queue = Promise.resolve();
  const requestSpy = vi.fn(
    async <T>(_name: string, callback: () => Promise<T>): Promise<T> => {
      const next = queue.then(callback, callback);
      queue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    }
  );
  return {
    manager: { request: requestSpy as RefreshLockManager["request"] },
    requestSpy
  };
}

describe("acquireAuthRefreshLock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses navigator.locks.request when available and serializes concurrent tasks", async () => {
    const { manager, requestSpy } = createSerialLockManager();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = acquireAuthRefreshLock(
      async () => {
        order.push("start-1");
        await firstGate;
        order.push("end-1");
        return "r1";
      },
      { locks: manager, storage: memoryStorage() }
    );
    const p2 = acquireAuthRefreshLock(
      async () => {
        order.push("start-2");
        order.push("end-2");
        return "r2";
      },
      { locks: manager, storage: memoryStorage() }
    );

    await Promise.resolve();
    expect(order).toEqual(["start-1"]);
    releaseFirst();

    await expect(Promise.all([p1, p2])).resolves.toEqual(["r1", "r2"]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(requestSpy).toHaveBeenCalledWith(AUTH_REFRESH_LOCK_NAME, expect.any(Function));
  });

  it("falls back to in-process mutex and localStorage lease when navigator.locks is unavailable", async () => {
    const storage = memoryStorage();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = acquireAuthRefreshLock(
      async () => {
        order.push("start-1");
        expect(storage.getItem(AUTH_REFRESH_LEASE_STORAGE_KEY)).toContain('"owner"');
        await firstGate;
        order.push("end-1");
        return 1;
      },
      { locks: null, storage }
    );
    const p2 = acquireAuthRefreshLock(
      async () => {
        order.push("start-2");
        order.push("end-2");
        return 2;
      },
      { locks: null, storage }
    );

    expect(order).toEqual(["start-1"]);
    releaseFirst();

    await expect(Promise.all([p1, p2])).resolves.toEqual([1, 2]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
    expect(storage.getItem(AUTH_REFRESH_LEASE_STORAGE_KEY)).toBeNull();
  });

  it("waits for an active external tab lease in localStorage when navigator.locks is missing", async () => {
    const storage = memoryStorage();
    const clock = 10_000;
    storage.setItem(
      AUTH_REFRESH_LEASE_STORAGE_KEY,
      JSON.stringify({ owner: "other-tab", expiresAt: clock + 5_000 })
    );

    const events: string[] = [];
    const pending = acquireAuthRefreshLock(
      async () => {
        events.push("entered");
        return "ok";
      },
      {
        locks: null,
        storage,
        now: () => clock,
        pollIntervalMs: 5,
        maxWaitMs: 500
      }
    );

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(events).toEqual([]);

    // Other tab finishes and removes its lease.
    storage.removeItem(AUTH_REFRESH_LEASE_STORAGE_KEY);
    await expect(pending).resolves.toBe("ok");
    expect(events).toEqual(["entered"]);
    expect(storage.getItem(AUTH_REFRESH_LEASE_STORAGE_KEY)).toBeNull();
  });

  it("degrades cleanly when navigator.locks throws before entering task, without swallowing task errors", async () => {
    const storage = memoryStorage();
    const throwingLocks: RefreshLockManager = {
      request: vi.fn(async () => {
        throw new DOMException("Locks disabled in restricted WebView", "SecurityError");
      }) as RefreshLockManager["request"]
    };

    const result = await acquireAuthRefreshLock(async () => "degraded-ok", {
      locks: throwingLocks,
      storage
    });
    expect(result).toBe("degraded-ok");

    const passingLocks: RefreshLockManager = {
      request: vi.fn(async (_name, cb) => cb()) as RefreshLockManager["request"]
    };
    await expect(
      acquireAuthRefreshLock(
        async () => {
          throw new Error("task failure");
        },
        { locks: passingLocks, storage }
      )
    ).rejects.toThrow("task failure");
  });

  it("never throws when localStorage is blocked during fallback locking", async () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      }
    } as unknown as Storage;

    await expect(
      acquireAuthRefreshLock(async () => "still-runs", {
        locks: null,
        storage: brokenStorage
      })
    ).resolves.toBe("still-runs");
  });
});
