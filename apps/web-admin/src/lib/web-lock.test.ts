import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireCrossTabLock,
  DEFAULT_CROSS_TAB_LOCK_LEASE_PREFIX,
  type CrossTabLockManager
} from "./web-lock";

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
    manager: { request: requestSpy as CrossTabLockManager["request"] },
    requestSpy
  };
}

describe("acquireCrossTabLock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses navigator.locks when available and serializes concurrent tasks per lock name", async () => {
    const { manager, requestSpy } = createSerialLockManager();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = acquireCrossTabLock(
      "jg:test:web-lock:serial",
      async () => {
        order.push("start-1");
        await firstGate;
        order.push("end-1");
        return "a";
      },
      { locks: manager, storage: memoryStorage() }
    );
    const p2 = acquireCrossTabLock(
      "jg:test:web-lock:serial",
      async () => {
        order.push("start-2");
        order.push("end-2");
        return "b";
      },
      { locks: manager, storage: memoryStorage() }
    );

    await Promise.resolve();
    expect(order).toEqual(["start-1"]);
    releaseFirst();

    await expect(Promise.all([p1, p2])).resolves.toEqual(["a", "b"]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(requestSpy).toHaveBeenCalledWith("jg:test:web-lock:serial", expect.any(Function));
  });

  it("falls back to in-process FIFO mutex + localStorage TTL lease when Web Locks are absent", async () => {
    const storage = memoryStorage();
    const lockName = "jg:test:fallback:form";
    const expectedLeaseKey = `${DEFAULT_CROSS_TAB_LOCK_LEASE_PREFIX}${encodeURIComponent(lockName)}`;
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = acquireCrossTabLock(
      lockName,
      async () => {
        order.push("start-1");
        expect(storage.getItem(expectedLeaseKey)).toContain('"owner"');
        await firstGate;
        order.push("end-1");
        return 1;
      },
      { locks: null, storage }
    );
    const p2 = acquireCrossTabLock(
      lockName,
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
    expect(storage.getItem(expectedLeaseKey)).toBeNull();
  });

  it("waits for an external tab lease until released or expired, then releases its own lease", async () => {
    const storage = memoryStorage();
    const leaseStorageKey = "jg:custom-lease:key";
    let clock = 10_000;
    storage.setItem(
      leaseStorageKey,
      JSON.stringify({ owner: "external-tab", expiresAt: clock + 50 })
    );

    const events: string[] = [];
    const pending = acquireCrossTabLock(
      "jg:test:external",
      async () => {
        events.push("entered");
        return "acquired";
      },
      {
        locks: null,
        storage,
        leaseStorageKey,
        now: () => clock,
        pollIntervalMs: 5,
        maxWaitMs: 500
      }
    );

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(events).toEqual([]);

    // Advance past external lease TTL
    clock += 60;
    await expect(pending).resolves.toBe("acquired");
    expect(events).toEqual(["entered"]);
    expect(storage.getItem(leaseStorageKey)).toBeNull();
  });

  it("degrades to fallback when navigator.locks throws before entering task, without swallowing task errors", async () => {
    const storage = memoryStorage();
    const restrictedLocks: CrossTabLockManager = {
      request: vi.fn(async () => {
        throw new DOMException("Web Locks unavailable", "SecurityError");
      }) as CrossTabLockManager["request"]
    };

    await expect(
      acquireCrossTabLock("jg:test:restricted", async () => "ok", {
        locks: restrictedLocks,
        storage
      })
    ).resolves.toBe("ok");

    const passingLocks: CrossTabLockManager = {
      request: vi.fn(async (_name, cb) => cb()) as CrossTabLockManager["request"]
    };
    await expect(
      acquireCrossTabLock(
        "jg:test:task-error",
        async () => {
          throw new Error("boom");
        },
        { locks: passingLocks, storage }
      )
    ).rejects.toThrow("boom");
  });

  it("continues safely when storage throws during fallback locking", async () => {
    const deniedStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      }
    };

    await expect(
      acquireCrossTabLock("jg:test:denied-storage", async () => "ran", {
        locks: null,
        storage: deniedStorage
      })
    ).resolves.toBe("ran");
  });
});
