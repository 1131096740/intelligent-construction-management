import {
  resolveBrowserStorage,
  safeJsonParse,
  safeStorageRead,
  safeStorageRemove,
  safeStorageSet,
  type StorageLike
} from "./local-recovery-storage";

export const DEFAULT_CROSS_TAB_LOCK_LEASE_PREFIX = "jg:cross-tab-lock-lease:v1:";

const DEFAULT_LEASE_TTL_MS = 10_000;
const DEFAULT_MAX_WAIT_MS = 3_000;
const DEFAULT_POLL_INTERVAL_MS = 25;

export interface CrossTabLockManager {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface AcquireCrossTabLockOptions {
  locks?: CrossTabLockManager | null;
  storage?: StorageLike | null;
  /** Exact storage key for fallback lease coordination; overrides `leaseKeyPrefix`. */
  leaseStorageKey?: string;
  /** Prefix used to derive fallback lease storage keys when `leaseStorageKey` is omitted. */
  leaseKeyPrefix?: string;
  leaseTtlMs?: number;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
}

interface CrossTabLeaseRecord {
  owner: string;
  expiresAt: number;
}

const inProcessQueues = new Map<string, { promise: Promise<void> }>();
let leaseSequence = 0;

function defaultLockManager(): CrossTabLockManager | null {
  try {
    if (typeof navigator === "undefined") return null;
    const candidate = navigator.locks;
    return candidate && typeof candidate.request === "function" ? candidate : null;
  } catch {
    return null;
  }
}

function createLeaseOwnerId(): string {
  leaseSequence += 1;
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall back to monotonic counter + random suffix.
  }
  return `lock-${Date.now()}-${leaseSequence}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveLeaseStorageKey(lockName: string, options: AcquireCrossTabLockOptions): string {
  if (options.leaseStorageKey) {
    return options.leaseStorageKey;
  }
  const prefix = options.leaseKeyPrefix ?? DEFAULT_CROSS_TAB_LOCK_LEASE_PREFIX;
  return `${prefix}${encodeURIComponent(lockName)}`;
}

function readActiveLease(
  storage: StorageLike | null,
  key: string,
  nowMs: number
): CrossTabLeaseRecord | null {
  const read = safeStorageRead(storage, key);
  if (!read.ok || !read.value) return null;
  const parsedResult = safeJsonParse<Partial<CrossTabLeaseRecord>>(read.value);
  if (!parsedResult.ok || !parsedResult.value || typeof parsedResult.value !== "object") {
    return null;
  }
  const parsed = parsedResult.value;
  if (
    typeof parsed.owner === "string" &&
    parsed.owner.length > 0 &&
    typeof parsed.expiresAt === "number" &&
    Number.isFinite(parsed.expiresAt) &&
    parsed.expiresAt > nowMs
  ) {
    return { owner: parsed.owner, expiresAt: parsed.expiresAt };
  }
  return null;
}

function tryAcquireLease(
  storage: StorageLike | null,
  key: string,
  owner: string,
  ttlMs: number,
  nowMs: number
): boolean {
  if (!storage) return false;
  const active = readActiveLease(storage, key, nowMs);
  if (active && active.owner !== owner) {
    return false;
  }
  const next: CrossTabLeaseRecord = { owner, expiresAt: nowMs + ttlMs };
  if (!safeStorageSet(storage, key, JSON.stringify(next))) {
    return false;
  }
  const confirmed = readActiveLease(storage, key, nowMs);
  return confirmed ? confirmed.owner === owner : true;
}

function releaseLease(storage: StorageLike | null, key: string, owner: string): void {
  const read = safeStorageRead(storage, key);
  if (!read.ok || !read.value) return;
  const parsedResult = safeJsonParse<Partial<CrossTabLeaseRecord>>(read.value);
  if (parsedResult.ok && parsedResult.value?.owner === owner) {
    safeStorageRemove(storage, key);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(() => resolve(), ms));
}

async function waitForExternalLease(
  storage: StorageLike | null,
  key: string,
  owner: string,
  ttlMs: number,
  maxWaitMs: number,
  pollIntervalMs: number,
  now: () => number
): Promise<boolean> {
  const deadline = now() + Math.max(0, maxWaitMs);
  while (!tryAcquireLease(storage, key, owner, ttlMs, now())) {
    if (!storage || now() >= deadline) {
      return false;
    }
    await sleep(pollIntervalMs);
  }
  return true;
}

interface FallbackMutexOptions {
  storage: StorageLike | null;
  leaseStorageKey: string;
  leaseTtlMs: number;
  maxWaitMs: number;
  pollIntervalMs: number;
  now: () => number;
}

function runWithFallbackMutex<T>(
  lockName: string,
  task: () => Promise<T>,
  options: FallbackMutexOptions
): Promise<T> {
  const key = options.leaseStorageKey;
  const owner = createLeaseOwnerId();
  const previous = inProcessQueues.get(lockName);

  const entry = { promise: Promise.resolve() };

  // Fast path: when there is no in-process contention and no external tab lease,
  // start `task()` synchronously so callers and unit tests keep single-tick dispatch.
  const canStartSynchronously =
    !previous && !readActiveLease(options.storage, key, options.now());

  let resultPromise: Promise<T>;

  if (canStartSynchronously) {
    const acquiredLease = tryAcquireLease(
      options.storage,
      key,
      owner,
      options.leaseTtlMs,
      options.now()
    );
    const execute = async (): Promise<T> => {
      try {
        return await task();
      } finally {
        if (acquiredLease) {
          releaseLease(options.storage, key, owner);
        }
        if (inProcessQueues.get(lockName) === entry) {
          inProcessQueues.delete(lockName);
        }
      }
    };
    resultPromise = execute();
  } else {
    const executeQueued = async (): Promise<T> => {
      if (previous) {
        await previous.promise.catch(() => undefined);
      }
      const acquiredLease = options.storage
        ? await waitForExternalLease(
            options.storage,
            key,
            owner,
            options.leaseTtlMs,
            options.maxWaitMs,
            options.pollIntervalMs,
            options.now
          )
        : false;
      try {
        return await task();
      } finally {
        if (acquiredLease) {
          releaseLease(options.storage, key, owner);
        }
        if (inProcessQueues.get(lockName) === entry) {
          inProcessQueues.delete(lockName);
        }
      }
    };
    resultPromise = executeQueued();
  }

  entry.promise = resultPromise.then(
    () => undefined,
    () => undefined
  );
  inProcessQueues.set(lockName, entry);
  return resultPromise;
}

/**
 * Serializes an async critical section across browser tabs with `navigator.locks` when available,
 * and falls back cleanly to an in-process FIFO mutex + short localStorage TTL lease otherwise.
 */
export async function acquireCrossTabLock<T>(
  lockName: string,
  task: () => Promise<T>,
  options: AcquireCrossTabLockOptions = {}
): Promise<T> {
  const locks = options.locks === undefined ? defaultLockManager() : options.locks;
  const storage = options.storage === undefined ? resolveBrowserStorage("local") : options.storage;
  const leaseStorageKey = resolveLeaseStorageKey(lockName, options);
  const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());

  if (locks && typeof locks.request === "function") {
    let taskEntered = false;
    try {
      return await locks.request(lockName, async () => {
        taskEntered = true;
        return await task();
      });
    } catch (error) {
      if (taskEntered) {
        throw error;
      }
      // Restricted WebViews or non-secure contexts may throw before invoking the callback;
      // degrade cleanly to in-process serialization + localStorage lease.
    }
  }

  return runWithFallbackMutex(lockName, task, {
    storage,
    leaseStorageKey,
    leaseTtlMs,
    maxWaitMs,
    pollIntervalMs,
    now
  });
}
