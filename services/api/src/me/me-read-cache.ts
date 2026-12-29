import { PrismaClient } from "@prisma/client";

/**
 * Short-lived per-user read-only cache for `me/` work-item notices and summary endpoints.
 *
 * SECURITY RED LINE:
 * - Strictly read-only presentation cache for `/me/*` polling endpoints.
 * - NEVER used for authorization, RBAC, approvals, payments, archives, or file downloads.
 * - Strictly keyed by `(prismaClient, userId)` so different users and test fixtures never collide.
 * - Immediately invalidated on any successful non-read HTTP mutation or explicit write hook.
 */

export const ME_READ_CACHE_TTL_MS = 20_000;
const MAX_ENTRIES_PER_CLIENT = 500;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  epoch: number;
}

interface ClientMeCache {
  notices: Map<string, CacheEntry<unknown>>;
  workItems: Map<string, CacheEntry<unknown>>;
  summary: Map<string, CacheEntry<unknown>>;
  notifications: Map<string, CacheEntry<unknown>>;
}

const cacheByClient = new WeakMap<object, ClientMeCache>();
const enabledMockClients = new WeakSet<object>();
let globalInvalidationEpoch = 0;

export function getMeReadCacheEpoch(): number {
  return globalInvalidationEpoch;
}

export function enableMeReadCacheForClient(client: object): void {
  enabledMockClients.add(client);
}

export function isMeReadCacheEnabled(client: unknown): client is object {
  if (!client || typeof client !== "object") return false;
  return client instanceof PrismaClient || enabledMockClients.has(client);
}

function getClientCache(client: object): ClientMeCache {
  let entry = cacheByClient.get(client);
  if (!entry) {
    entry = {
      notices: new Map(),
      workItems: new Map(),
      summary: new Map(),
      notifications: new Map()
    };
    cacheByClient.set(client, entry);
  }
  return entry;
}

function evictOverflow(map: Map<string, CacheEntry<unknown>>, now: number): void {
  if (map.size < MAX_ENTRIES_PER_CLIENT) return;
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now || entry.epoch !== globalInvalidationEpoch) {
      map.delete(key);
    }
  }
  while (map.size >= MAX_ENTRIES_PER_CLIENT) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function getMeCachedEntry<T>(
  client: unknown,
  bucket: keyof ClientMeCache,
  userId: string,
  now = Date.now()
): T | undefined {
  if (!isMeReadCacheEnabled(client)) return undefined;
  const map = getClientCache(client)[bucket];
  const entry = map.get(userId);
  if (!entry) return undefined;
  if (entry.epoch !== globalInvalidationEpoch || entry.expiresAt <= now) {
    map.delete(userId);
    return undefined;
  }
  return entry.value as T;
}

export function setMeCachedEntry<T>(
  client: unknown,
  bucket: keyof ClientMeCache,
  userId: string,
  value: T,
  ttlMs = ME_READ_CACHE_TTL_MS,
  now = Date.now(),
  loadEpoch?: number
): void {
  if (!isMeReadCacheEnabled(client)) return;
  if (loadEpoch !== undefined && loadEpoch !== globalInvalidationEpoch) {
    return;
  }
  const map = getClientCache(client)[bucket];
  evictOverflow(map, now);
  map.set(userId, {
    value,
    expiresAt: now + ttlMs,
    epoch: loadEpoch ?? globalInvalidationEpoch
  });
}

/**
 * Invalidate cached read-only `me/` snapshots.
 * - When `client` and `userId` are provided, clears that user's entries for that client.
 * - Otherwise increments the global epoch so all cached read-only `me/` entries miss immediately.
 */
export function invalidateMeReadCache(options?: {
  client?: object;
  userId?: string;
}): void {
  if (options?.client && options.userId) {
    const entry = cacheByClient.get(options.client);
    if (!entry) return;
    entry.notices.delete(options.userId);
    entry.workItems.delete(options.userId);
    entry.summary.delete(options.userId);
    entry.notifications.delete(options.userId);
    return;
  }
  if (options?.client) {
    cacheByClient.delete(options.client);
    return;
  }
  globalInvalidationEpoch += 1;
}
