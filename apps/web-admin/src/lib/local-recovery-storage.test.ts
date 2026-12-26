import { describe, expect, it, vi } from "vitest";
import {
  createDebouncedRecoverySaver,
  readVersionedStorageEnvelope,
  safeJsonParse,
  safeStorageGet,
  safeStorageRead,
  safeStorageRemove,
  safeStorageSet,
  writeVersionedStorageEnvelope
} from "./local-recovery-storage";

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

describe("local-recovery-storage", () => {
  it("handles safe storage get/set/remove without throwing on restricted storage", () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      }
    };

    expect(safeStorageRead(throwingStorage, "k")).toEqual({ ok: false, value: null });
    expect(safeStorageGet(throwingStorage, "k")).toBeNull();
    expect(safeStorageSet(throwingStorage, "k", "v")).toBe(false);
    expect(safeStorageRemove(throwingStorage, "k")).toBe(false);
    expect(safeJsonParse("{bad")).toEqual({ ok: false });
    expect(safeJsonParse<{ a: number }>('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
  });

  it("writes and reads versioned envelopes with scope, TTL, maxBytes, and corrupt handling", () => {
    const storage = memoryStorage();
    const key = "jg:test-envelope:v2";
    const envelope = {
      schemaVersion: 2,
      userId: "u1",
      paymentId: "p1",
      expiresAt: 5_000,
      payload: { note: "保留内容" }
    };

    expect(writeVersionedStorageEnvelope(storage, key, envelope, { verifyReadback: true })).toBe(true);
    expect(
      readVersionedStorageEnvelope(storage, key, {
        schemaVersion: 2,
        expectedScope: { userId: "u1", paymentId: "p1" },
        expiresAtField: "expiresAt",
        now: 4_999
      })
    ).toMatchObject({ status: "ok", value: envelope });

    // Scope mismatch (fail-closed by default: retains stored entry)
    expect(
      readVersionedStorageEnvelope(storage, key, {
        schemaVersion: 2,
        expectedScope: { userId: "u2", paymentId: "p1" },
        expiresAtField: "expiresAt",
        now: 4_999
      }).status
    ).toBe("invalid");
    expect(storage.getItem(key)).not.toBeNull();

    // Expired with removeOnInvalid: true cleans up storage
    expect(
      readVersionedStorageEnvelope(storage, key, {
        schemaVersion: 2,
        expectedScope: { userId: "u1", paymentId: "p1" },
        expiresAtField: "expiresAt",
        now: 5_000,
        removeOnInvalid: true
      }).status
    ).toBe("expired");
    expect(storage.getItem(key)).toBeNull();

    // Corrupt JSON
    storage.setItem(key, "not-json");
    expect(
      readVersionedStorageEnvelope(storage, key, {
        schemaVersion: 2,
        removeOnInvalid: true
      }).status
    ).toBe("corrupt");
    expect(storage.getItem(key)).toBeNull();

    // Oversized payload rejected before JSON.parse
    storage.setItem(key, JSON.stringify({ schemaVersion: 2, big: "x".repeat(200) }));
    expect(
      readVersionedStorageEnvelope(storage, key, {
        schemaVersion: 2,
        maxBytes: 64
      }).status
    ).toBe("invalid");
  });

  it("verifies readback failure when storage drops writes silently", () => {
    const blackhole = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined
    };
    expect(
      writeVersionedStorageEnvelope(blackhole, "k", { schemaVersion: 1 }, { verifyReadback: true })
    ).toBe(false);
  });

  it("debounces, flushes, and cancels recovery saves cleanly", () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn(() => true);
      const saver = createDebouncedRecoverySaver(save, 200);

      saver.schedule();
      vi.advanceTimersByTime(100);
      saver.schedule();
      expect(saver.hasPending()).toBe(true);
      expect(save).not.toHaveBeenCalled();

      vi.advanceTimersByTime(200);
      expect(save).toHaveBeenCalledTimes(1);
      expect(saver.hasPending()).toBe(false);

      saver.schedule();
      expect(saver.flush()).toBe(true);
      expect(save).toHaveBeenCalledTimes(2);

      saver.schedule();
      saver.cancel();
      vi.advanceTimersByTime(500);
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
