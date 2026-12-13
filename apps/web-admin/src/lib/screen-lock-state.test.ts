import { describe, expect, it, vi } from "vitest";
import {
  broadcastScreenLockMessage,
  clearScreenLockState,
  installScreenLockSync,
  isScreenLockedForUser,
  readScreenLockState,
  SCREEN_LOCK_CHANNEL_NAME,
  SCREEN_LOCK_STORAGE_KEY,
  writeScreenLockState
} from "./screen-lock-state";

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

function createChannelBus() {
  const channels = new Set<{ listeners: Set<(e: MessageEvent<unknown>) => void>; closed: boolean }>();
  const factory = (name: string) => {
    expect(name).toBe(SCREEN_LOCK_CHANNEL_NAME);
    const instance = { listeners: new Set<(e: MessageEvent<unknown>) => void>(), closed: false };
    channels.add(instance);
    return {
      addEventListener: (_type: string, cb: (e: MessageEvent<unknown>) => void) => {
        instance.listeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (e: MessageEvent<unknown>) => void) => {
        instance.listeners.delete(cb);
      },
      postMessage: (data: unknown) => {
        for (const target of channels) {
          if (target === instance || target.closed) continue;
          for (const cb of target.listeners) {
            cb({ data } as MessageEvent<unknown>);
          }
        }
      },
      close: () => {
        instance.closed = true;
        channels.delete(instance);
      }
    } as unknown as BroadcastChannel;
  };
  return { factory, channels };
}

describe("screen-lock-state", () => {
  it("persists lock state bound strictly to userId and ignores mismatched users", () => {
    const storage = memoryStorage();
    const written = writeScreenLockState(
      { userId: "user-1", reason: "manual", lockedAt: 12345 },
      storage
    );

    expect(written).toEqual({
      version: 1,
      locked: true,
      userId: "user-1",
      reason: "manual",
      lockedAt: 12345
    });
    expect(isScreenLockedForUser("user-1", storage)).toBe(true);
    expect(readScreenLockState("user-1", storage)?.reason).toBe("manual");

    // Different user must never inherit user-1's lock state or clear it unintentionally.
    expect(isScreenLockedForUser("user-2", storage)).toBe(false);
    expect(readScreenLockState("user-2", storage)).toBeNull();
    clearScreenLockState("user-2", storage);
    expect(isScreenLockedForUser("user-1", storage)).toBe(true);

    // Matching user clears cleanly.
    clearScreenLockState("user-1", storage);
    expect(isScreenLockedForUser("user-1", storage)).toBe(false);
  });

  it("synchronizes lock, unlock, and activity across tabs via storage events and BroadcastChannel", () => {
    const bus = createChannelBus();
    const storageListeners = new Set<(event: StorageEvent) => void>();
    const fakeWindow = {
      addEventListener: (_type: string, cb: (event: StorageEvent) => void) => storageListeners.add(cb),
      removeEventListener: (_type: string, cb: (event: StorageEvent) => void) => storageListeners.delete(cb)
    } as unknown as Window;

    const onLock = vi.fn();
    const onUnlock = vi.fn();
    const onActivity = vi.fn();
    const currentUserId = "user-1";

    const dispose = installScreenLockSync({
      getUserId: () => currentUserId,
      onLock,
      onUnlock,
      onActivity,
      win: fakeWindow,
      createChannel: bus.factory
    });

    // 1. BroadcastChannel lock for matching user triggers onLock; other user is ignored.
    broadcastScreenLockMessage(
      { type: "lock", userId: "user-2", reason: "idle", lockedAt: 100 },
      bus.factory
    );
    expect(onLock).not.toHaveBeenCalled();

    broadcastScreenLockMessage(
      { type: "lock", userId: "user-1", reason: "idle", lockedAt: 200 },
      bus.factory
    );
    expect(onLock).toHaveBeenCalledWith({ reason: "idle", lockedAt: 200 });

    // 2. BroadcastChannel activity & unlock syncs.
    broadcastScreenLockMessage({ type: "activity", userId: "user-1", at: 300 }, bus.factory);
    expect(onActivity).toHaveBeenCalledWith(300);

    broadcastScreenLockMessage({ type: "unlock", userId: "user-1" }, bus.factory);
    expect(onUnlock).toHaveBeenCalledTimes(1);

    // 3. Window storage event lock & unlock syncs for matching user only.
    const emitStorage = (payload: Partial<StorageEvent>) => {
      for (const listener of storageListeners) {
        listener(payload as StorageEvent);
      }
    };
    emitStorage({
      key: SCREEN_LOCK_STORAGE_KEY,
      newValue: JSON.stringify({
        version: 1,
        locked: true,
        userId: "user-2",
        reason: "manual",
        lockedAt: 400
      })
    });
    expect(onLock).toHaveBeenCalledTimes(1);

    const user1Payload = JSON.stringify({
      version: 1,
      locked: true,
      userId: "user-1",
      reason: "manual",
      lockedAt: 500
    });
    emitStorage({ key: SCREEN_LOCK_STORAGE_KEY, newValue: user1Payload });
    expect(onLock).toHaveBeenLastCalledWith({ reason: "manual", lockedAt: 500 });

    emitStorage({
      key: SCREEN_LOCK_STORAGE_KEY,
      oldValue: user1Payload,
      newValue: null
    });
    expect(onUnlock).toHaveBeenCalledTimes(2);

    dispose();
    expect(storageListeners.size).toBe(0);
    expect(bus.channels.size).toBe(0);
  });
});
