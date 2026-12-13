export const SCREEN_LOCK_STORAGE_KEY = "jg:screen-lock:v1";
export const SCREEN_LOCK_CHANNEL_NAME = "jg:screen-lock:sync:v1";

export type ScreenLockReason = "idle" | "manual" | "session_expired";

export interface PersistedScreenLockState {
  version: 1;
  locked: true;
  userId: string;
  reason: ScreenLockReason;
  lockedAt: number;
}

export type ScreenLockSyncMessage =
  | { type: "lock"; userId: string; reason: ScreenLockReason; lockedAt: number }
  | { type: "unlock"; userId: string }
  | { type: "activity"; userId: string; at: number };

type ChannelFactory = (name: string) => BroadcastChannel | null;

function resolveLocalStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function defaultChannelFactory(name: string): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel === "undefined") {
      return null;
    }
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function isScreenLockReason(value: unknown): value is ScreenLockReason {
  return value === "idle" || value === "manual" || value === "session_expired";
}

export function parseScreenLockState(
  raw: string | null | undefined
): PersistedScreenLockState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedScreenLockState>;
    if (
      parsed.version === 1 &&
      parsed.locked === true &&
      typeof parsed.userId === "string" &&
      parsed.userId.trim().length > 0 &&
      isScreenLockReason(parsed.reason) &&
      typeof parsed.lockedAt === "number" &&
      Number.isFinite(parsed.lockedAt)
    ) {
      return {
        version: 1,
        locked: true,
        userId: parsed.userId,
        reason: parsed.reason,
        lockedAt: parsed.lockedAt
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function readScreenLockState(
  userId: string | null | undefined,
  storage?: Storage | null
): PersistedScreenLockState | null {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId) return null;
  const target = resolveLocalStorage(storage);
  if (!target) return null;
  try {
    const state = parseScreenLockState(target.getItem(SCREEN_LOCK_STORAGE_KEY));
    if (!state || state.userId !== normalizedUserId) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

export function isScreenLockedForUser(
  userId: string | null | undefined,
  storage?: Storage | null
): boolean {
  return readScreenLockState(userId, storage) !== null;
}

export function writeScreenLockState(
  input: { userId: string; reason: ScreenLockReason; lockedAt?: number },
  storage?: Storage | null
): PersistedScreenLockState | null {
  const normalizedUserId = input.userId.trim();
  if (!normalizedUserId) return null;
  const next: PersistedScreenLockState = {
    version: 1,
    locked: true,
    userId: normalizedUserId,
    reason: input.reason,
    lockedAt: input.lockedAt ?? Date.now()
  };
  const target = resolveLocalStorage(storage);
  if (!target) return next;
  try {
    target.setItem(SCREEN_LOCK_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage write may fail in restricted contexts; in-memory lock still engages.
  }
  return next;
}

export function clearScreenLockState(
  userId?: string | null,
  storage?: Storage | null
): void {
  const target = resolveLocalStorage(storage);
  if (!target) return;
  try {
    const normalizedUserId = userId?.trim();
    if (normalizedUserId) {
      const existing = parseScreenLockState(target.getItem(SCREEN_LOCK_STORAGE_KEY));
      if (existing && existing.userId !== normalizedUserId) {
        return;
      }
    }
    target.removeItem(SCREEN_LOCK_STORAGE_KEY);
  } catch {
    // Best-effort cleanup.
  }
}

export function broadcastScreenLockMessage(
  message: ScreenLockSyncMessage,
  createChannel: ChannelFactory = defaultChannelFactory
): void {
  let channel: BroadcastChannel | null = null;
  try {
    channel = createChannel(SCREEN_LOCK_CHANNEL_NAME);
    channel?.postMessage(message);
  } catch {
    // BroadcastChannel may be unsupported or closed.
  } finally {
    try {
      channel?.close();
    } catch {
      // Ignore close error.
    }
  }
}

function isSyncMessage(value: unknown): value is ScreenLockSyncMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.userId !== "string" || !candidate.userId.trim()) {
    return false;
  }
  if (candidate.type === "unlock") {
    return true;
  }
  if (candidate.type === "lock") {
    return (
      isScreenLockReason(candidate.reason) &&
      typeof candidate.lockedAt === "number" &&
      Number.isFinite(candidate.lockedAt)
    );
  }
  if (candidate.type === "activity") {
    return typeof candidate.at === "number" && Number.isFinite(candidate.at);
  }
  return false;
}

export interface ScreenLockSyncOptions {
  getUserId: () => string | null | undefined;
  onLock: (payload: { reason: ScreenLockReason; lockedAt: number }) => void;
  onUnlock: () => void;
  onActivity?: (at: number) => void;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
  createChannel?: ChannelFactory;
}

export function installScreenLockSync(options: ScreenLockSyncOptions): () => void {
  const win =
    options.win ?? (typeof window === "undefined" ? undefined : window);
  const createChannel = options.createChannel ?? defaultChannelFactory;

  const onStorage = (event: StorageEvent) => {
    if (event.key !== SCREEN_LOCK_STORAGE_KEY) return;
    const currentUserId = options.getUserId()?.trim();
    if (!currentUserId) return;

    if (event.newValue) {
      const next = parseScreenLockState(event.newValue);
      if (next && next.userId === currentUserId) {
        options.onLock({ reason: next.reason, lockedAt: next.lockedAt });
      }
      return;
    }

    const previous = parseScreenLockState(event.oldValue);
    if (!previous || previous.userId === currentUserId) {
      options.onUnlock();
    }
  };

  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("storage", onStorage);
  }

  let channel: BroadcastChannel | null = null;
  const onChannelMessage = (event: MessageEvent<unknown>) => {
    if (!isSyncMessage(event.data)) return;
    const currentUserId = options.getUserId()?.trim();
    if (!currentUserId || event.data.userId !== currentUserId) return;

    if (event.data.type === "lock") {
      options.onLock({
        reason: event.data.reason,
        lockedAt: event.data.lockedAt
      });
    } else if (event.data.type === "unlock") {
      options.onUnlock();
    } else if (event.data.type === "activity") {
      options.onActivity?.(event.data.at);
    }
  };

  try {
    channel = createChannel(SCREEN_LOCK_CHANNEL_NAME);
    if (channel) {
      channel.addEventListener("message", onChannelMessage);
    }
  } catch {
    channel = null;
  }

  return () => {
    if (win && typeof win.removeEventListener === "function") {
      win.removeEventListener("storage", onStorage);
    }
    if (channel) {
      try {
        channel.removeEventListener("message", onChannelMessage);
        channel.close();
      } catch {
        // Ignore cleanup errors.
      }
    }
  };
}
