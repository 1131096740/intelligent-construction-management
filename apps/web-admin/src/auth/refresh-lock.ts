export const AUTH_REFRESH_LOCK_NAME = "jg:auth-refresh:v1";
export const AUTH_REFRESH_LEASE_STORAGE_KEY = "jg:auth-refresh-lease:v1";

const DEFAULT_LEASE_TTL_MS = 10_000;
const DEFAULT_MAX_WAIT_MS = 3_000;
const DEFAULT_POLL_INTERVAL_MS = 25;

export interface RefreshLockManager {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface AcquireAuthRefreshLockOptions {
  lockName?: string;
  locks?: RefreshLockManager | null;
  storage?: Storage | null;
  leaseTtlMs?: number;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
}

interface RefreshLeaseRecord {
  owner: string;
  expiresAt: number;
}

const inProcessQueues = new Map<string, { promise: Promise<void> }>();
let leaseSequence = 0;

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function defaultLockManager(): RefreshLockManager | null {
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

function leaseKeyFor(lockName: string): string {
  return lockName === AUTH_REFRESH_LOCK_NAME
    ? AUTH_REFRESH_LEASE_STORAGE_KEY
    : `${AUTH_REFRESH_LEASE_STORAGE_KEY}:${encodeURIComponent(lockName)}`;
}

function readActiveLease(
  storage: Storage | null,
  key: string,
  nowMs: number
): RefreshLeaseRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RefreshLeaseRecord>;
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
  } catch {
    return null;
  }
}

function tryAcquireLease(
  storage: Storage | null,
  key: string,
  owner: string,
  ttlMs: number,
  nowMs: number
): boolean {
  if (!storage) return false;
  try {
    const active = readActiveLease(storage, key, nowMs);
    if (active && active.owner !== owner) {
      return false;
    }
    const next: RefreshLeaseRecord = { owner, expiresAt: nowMs + ttlMs };
    storage.setItem(key, JSON.stringify(next));
    const confirmed = readActiveLease(storage, key, nowMs);
    return confirmed ? confirmed.owner === owner : true;
  } catch {
    return false;
  }
}

function releaseLease(storage: Storage | null, key: string, owner: string): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<RefreshLeaseRecord>;
    if (parsed.owner === owner) {
      storage.removeItem(key);
    }
  } catch {
    // Storage cleanup is best effort; lease TTL prevents permanent starvation.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(() => resolve(), ms));
}

async function waitForExternalLease(
  storage: Storage | null,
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

function runWithFallbackMutex<T>(
  lockName: string,
  task: () => Promise<T>,
  options: Required<
    Pick<
      AcquireAuthRefreshLockOptions,
      "storage" | "leaseTtlMs" | "maxWaitMs" | "pollIntervalMs" | "now"
    >
  >
): Promise<T> {
  const key = leaseKeyFor(lockName);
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
 * Serializes token refresh across browser tabs with `navigator.locks` when available,
 * and falls back cleanly to an in-process mutex + short localStorage lease otherwise.
 */
export async function acquireAuthRefreshLock<T>(
  task: () => Promise<T>,
  options: AcquireAuthRefreshLockOptions = {}
): Promise<T> {
  const lockName = options.lockName ?? AUTH_REFRESH_LOCK_NAME;
  const locks = options.locks === undefined ? defaultLockManager() : options.locks;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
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
    leaseTtlMs,
    maxWaitMs,
    pollIntervalMs,
    now
  });
}
