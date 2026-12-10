import { PrismaClient } from "@prisma/client";

/**
 * In-memory cache for the static 22-row `Position` reference catalog ONLY.
 *
 * SECURITY RED LINE:
 * - Caches ONLY the static `Position(id, key, name)` reference table.
 * - NEVER caches `User`, `UserPosition`, `ProjectMember`, or permission verdicts!
 * - Short 5-minute TTL + immediate invalidation on any `Position` write.
 * - Per-`PrismaClient` WeakMap isolation so unit-test mocks never pollute each other.
 * - On cache miss for an unknown ID/key (e.g. freshly seeded test DB), performs a
 *   controlled refresh so newly inserted positions are immediately observed.
 */

export const POSITION_CATALOG_TTL_MS = 5 * 60 * 1000;
const MAX_MISS_REFRESHED_KEYS = 256;

export interface CachedPositionRecord {
  id: string;
  key: string;
  name: string;
}

interface PositionCatalogEntry {
  all: readonly CachedPositionRecord[];
  byId: ReadonlyMap<string, CachedPositionRecord>;
  byKey: ReadonlyMap<string, CachedPositionRecord>;
  loadedAt: number;
  expiresAt: number;
  epoch: number;
  missRefreshedKeys: Set<string>;
}

interface ClientCatalogState {
  entry?: PositionCatalogEntry;
  inFlight?: Promise<PositionCatalogEntry>;
}

export type PositionReadableClient = {
  position: {
    findMany(args?: {
      where?: { id?: { in: string[] }; key?: { in: string[] } };
      select?: { id?: boolean; key?: boolean; name?: boolean };
      orderBy?: { id?: "asc" | "desc" };
    }): Promise<Array<{ id: string; key: string; name?: string }>>;
  };
};

type PositionWithFindUnique = PositionReadableClient & {
  position: PositionReadableClient["position"] & {
    findUnique?: (args: {
      where: { key: string };
      select?: { id?: boolean; key?: boolean; name?: boolean };
    }) => Promise<{ id: string; key?: string; name?: string } | null>;
  };
};

const catalogByClient = new WeakMap<object, ClientCatalogState>();
const enabledMockClients = new WeakSet<object>();
let globalCatalogEpoch = 0;

export function enablePositionCatalogCacheForClient(client: object): void {
  enabledMockClients.add(client);
}

export function isPositionCatalogCacheEnabled(client: unknown): boolean {
  if (!client || typeof client !== "object") return false;
  return client instanceof PrismaClient || enabledMockClients.has(client);
}

export function invalidatePositionCatalogCache(client?: object): void {
  if (client) {
    catalogByClient.delete(client);
    return;
  }
  globalCatalogEpoch += 1;
}

function getClientState(client: object): ClientCatalogState {
  let state = catalogByClient.get(client);
  if (!state) {
    state = {};
    catalogByClient.set(client, state);
  }
  return state;
}

async function fetchCatalogSnapshot(
  client: PositionReadableClient & object,
  forceRefresh = false,
  now = Date.now()
): Promise<PositionCatalogEntry> {
  const state = getClientState(client);
  const current = state.entry;
  if (
    !forceRefresh &&
    current &&
    current.epoch === globalCatalogEpoch &&
    current.expiresAt > now
  ) {
    return current;
  }
  if (state.inFlight) {
    return state.inFlight;
  }
  const loadEpoch = globalCatalogEpoch;
  const promise = client.position
    .findMany({
      select: { id: true, key: true, name: true },
      orderBy: { id: "asc" }
    })
    .then((rows) => {
      const normalized: CachedPositionRecord[] = rows.map((row) => ({
        id: row.id,
        key: row.key,
        name: row.name ?? row.key
      }));
      const loadedAt = Date.now();
      const entry: PositionCatalogEntry = {
        all: Object.freeze(normalized),
        byId: new Map(normalized.map((row) => [row.id, row])),
        byKey: new Map(normalized.map((row) => [row.key, row])),
        loadedAt,
        expiresAt: loadedAt + POSITION_CATALOG_TTL_MS,
        epoch: loadEpoch,
        missRefreshedKeys: new Set<string>()
      };
      if (loadEpoch === globalCatalogEpoch) {
        state.entry = entry;
      }
      return entry;
    })
    .finally(() => {
      if (state.inFlight === promise) {
        state.inFlight = undefined;
      }
    });
  state.inFlight = promise;
  return promise;
}

export async function loadAllPositionsCached(
  client: PositionReadableClient
): Promise<readonly CachedPositionRecord[]> {
  if (!isPositionCatalogCacheEnabled(client)) {
    const rows = await client.position.findMany({
      select: { id: true, key: true, name: true }
    });
    return rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name ?? row.key
    }));
  }
  const snapshot = await fetchCatalogSnapshot(client);
  return snapshot.all;
}

export async function loadPositionsByIdsCached(
  client: PositionReadableClient,
  rawIds: readonly string[],
  options?: { includeName?: boolean }
): Promise<CachedPositionRecord[]> {
  const ids = Array.from(new Set(rawIds.filter(Boolean)));
  if (!ids.length) return [];

  if (!isPositionCatalogCacheEnabled(client)) {
    const rows = await client.position.findMany({
      where: { id: { in: ids } },
      select: options?.includeName
        ? { id: true, key: true, name: true }
        : { id: true, key: true }
    });
    return rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name ?? row.key
    }));
  }

  let snapshot = await fetchCatalogSnapshot(client);
  const unrefreshedMissingIds = ids.filter(
    (id) => !snapshot.byId.has(id) && !snapshot.missRefreshedKeys.has(`id:${id}`)
  );
  if (unrefreshedMissingIds.length > 0) {
    snapshot = await fetchCatalogSnapshot(client, true);
    for (const id of unrefreshedMissingIds) {
      if (!snapshot.byId.has(id) && snapshot.missRefreshedKeys.size < MAX_MISS_REFRESHED_KEYS) {
        snapshot.missRefreshedKeys.add(`id:${id}`);
      }
    }
  }

  const matched: CachedPositionRecord[] = [];
  for (const id of ids) {
    const row = snapshot.byId.get(id);
    if (row) matched.push(row);
  }
  return matched;
}

export async function loadPositionByKeyCached(
  client: PositionReadableClient,
  key: string
): Promise<CachedPositionRecord | null> {
  if (!key) return null;
  if (!isPositionCatalogCacheEnabled(client)) {
    const withFindUnique = client as PositionWithFindUnique;
    if (typeof withFindUnique.position.findUnique === "function") {
      const row = await withFindUnique.position.findUnique({
        where: { key },
        select: { id: true, key: true, name: true }
      });
      return row ? { id: row.id, key: row.key ?? key, name: row.name ?? key } : null;
    }
    const rows = await client.position.findMany({
      where: { key: { in: [key] } },
      select: { id: true, key: true, name: true }
    });
    const row = rows.find((item) => item.key === key);
    return row ? { id: row.id, key: row.key, name: row.name ?? row.key } : null;
  }

  let snapshot = await fetchCatalogSnapshot(client);
  if (!snapshot.byKey.has(key) && !snapshot.missRefreshedKeys.has(`key:${key}`)) {
    snapshot = await fetchCatalogSnapshot(client, true);
    if (!snapshot.byKey.has(key) && snapshot.missRefreshedKeys.size < MAX_MISS_REFRESHED_KEYS) {
      snapshot.missRefreshedKeys.add(`key:${key}`);
    }
  }
  return snapshot.byKey.get(key) ?? null;
}

/**
 * Wraps write methods on a PrismaClient's `position` delegate so any mutation
 * through `PrismaService` immediately invalidates the static Position catalog cache.
 */
export function attachPositionCatalogWriteInvalidation(client: PrismaClient): void {
  const delegate = client.position as unknown as Record<string, unknown> | undefined;
  if (!delegate || typeof delegate !== "object") return;
  const writeMethods = [
    "create",
    "createMany",
    "createManyAndReturn",
    "update",
    "updateMany",
    "upsert",
    "delete",
    "deleteMany"
  ] as const;
  for (const methodName of writeMethods) {
    const original = delegate[methodName];
    if (typeof original !== "function") continue;
    delegate[methodName] = (...args: unknown[]) => {
      const result = (original as (...callArgs: unknown[]) => unknown).apply(delegate, args);
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        return (result as Promise<unknown>).finally(() => {
          invalidatePositionCatalogCache(client);
        });
      }
      invalidatePositionCatalogCache(client);
      return result;
    };
  }
}
