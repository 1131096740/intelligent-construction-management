import { acquireCrossTabLock, type CrossTabLockManager } from "../lib/web-lock";

export const AUTH_REFRESH_LOCK_NAME = "jg:auth-refresh:v1";
export const AUTH_REFRESH_LEASE_STORAGE_KEY = "jg:auth-refresh-lease:v1";

export type RefreshLockManager = CrossTabLockManager;

export interface AcquireAuthRefreshLockOptions {
  lockName?: string;
  locks?: RefreshLockManager | null;
  storage?: Storage | null;
  leaseTtlMs?: number;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
}

function leaseKeyFor(lockName: string): string {
  return lockName === AUTH_REFRESH_LOCK_NAME
    ? AUTH_REFRESH_LEASE_STORAGE_KEY
    : `${AUTH_REFRESH_LEASE_STORAGE_KEY}:${encodeURIComponent(lockName)}`;
}

/**
 * Serializes token refresh across browser tabs with `navigator.locks` when available,
 * and falls back cleanly to an in-process mutex + short localStorage lease otherwise.
 */
export function acquireAuthRefreshLock<T>(
  task: () => Promise<T>,
  options: AcquireAuthRefreshLockOptions = {}
): Promise<T> {
  const lockName = options.lockName ?? AUTH_REFRESH_LOCK_NAME;
  return acquireCrossTabLock(lockName, task, {
    locks: options.locks,
    storage: options.storage,
    leaseStorageKey: leaseKeyFor(lockName),
    leaseTtlMs: options.leaseTtlMs,
    maxWaitMs: options.maxWaitMs,
    pollIntervalMs: options.pollIntervalMs,
    now: options.now
  });
}
