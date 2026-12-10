import type { ApiFetchInit } from "./http";

export type ApiFetchFn = (path: string, init?: ApiFetchInit) => Promise<Response>;

interface ReadCachePolicy {
  ttlMs: number;
  tag: string;
}

interface CacheEntry {
  expiresAt: number;
  tag: string;
  response: Response;
}

interface InFlightEntry {
  tag: string;
  promise: Promise<Response>;
}

interface SessionBucket {
  entries: Map<string, CacheEntry>;
  inFlight: Map<string, InFlightEntry>;
}

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const mutationListeners = new Set<(pathname: string) => void>();
const globalBuckets = new Set<SessionBucket>();
const tagVersions = new Map<string, number>();
let globalVersion = 0;

function currentTagVersion(tag: string): number {
  return globalVersion + (tagVersions.get(tag) ?? 0);
}

function bumpTagVersion(tag: string): void {
  tagVersions.set(tag, (tagVersions.get(tag) ?? 0) + 1);
}

export function onApiMutation(listener: (pathname: string) => void): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export function clearAllApiReadCaches(): void {
  globalVersion += 1;
  for (const bucket of globalBuckets) {
    bucket.entries.clear();
    bucket.inFlight.clear();
  }
}

export function invalidateApiReadCache(prefixOrTag?: string): void {
  if (!prefixOrTag) {
    clearAllApiReadCaches();
    return;
  }
  bumpTagVersion(prefixOrTag);
  for (const bucket of globalBuckets) {
    for (const [key, entry] of bucket.entries) {
      if (entry.tag === prefixOrTag || key.startsWith(prefixOrTag)) {
        bucket.entries.delete(key);
      }
    }
    for (const [key, inflight] of bucket.inFlight) {
      if (inflight.tag === prefixOrTag || key.startsWith(prefixOrTag)) {
        bucket.inFlight.delete(key);
      }
    }
  }
}

export function resolveReadCachePolicy(path: string, init: ApiFetchInit): ReadCachePolicy | null {
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET") return null;
  if (init.retryUnauthorized === false) return null;
  if (init.cache === "no-store" || init.cache === "reload") return null;

  const [pathname, query = ""] = path.split("?", 2);
  if (pathname === "/projects") {
    return { ttlMs: 60_000, tag: "projects" };
  }
  if (pathname === "/company-entities") {
    return { ttlMs: 120_000, tag: "company-entities" };
  }
  if (pathname === "/fund-accounts") {
    return { ttlMs: 30_000, tag: "fund-accounts" };
  }
  if (
    pathname.startsWith("/fund-accounts/") &&
    !pathname.includes("/registrations/") &&
    !pathname.includes("/ledger") &&
    !pathname.includes("/review")
  ) {
    return { ttlMs: 1_500, tag: "fund-accounts" };
  }
  if (pathname === "/contract-relationship-ledger") {
    return { ttlMs: 15_000, tag: "contract-relationship-ledger" };
  }
  if (
    pathname.startsWith("/business-entry-definitions/") &&
    !query.includes("createTarget=")
  ) {
    return { ttlMs: 120_000, tag: "business-entry-definitions" };
  }
  return null;
}

function invalidationTagsForMutation(pathname: string): string[] {
  const tags = new Set<string>(["contract-relationship-ledger"]);
  if (pathname.startsWith("/projects")) {
    tags.add("projects");
    tags.add("fund-accounts");
  }
  if (pathname.startsWith("/company-entities")) {
    tags.add("company-entities");
    tags.add("fund-accounts");
  }
  if (
    pathname.startsWith("/fund-accounts") ||
    pathname.startsWith("/fund-movements") ||
    pathname.startsWith("/fund-executions") ||
    pathname.startsWith("/payments") ||
    pathname.startsWith("/expense-claims") ||
    pathname.startsWith("/spot-procurements") ||
    pathname.startsWith("/company-transfers") ||
    pathname.startsWith("/offline-paid-backfills") ||
    pathname.startsWith("/clearing") ||
    pathname.startsWith("/operating-takeover")
  ) {
    tags.add("fund-accounts");
  }
  if (pathname.startsWith("/business-entry-definitions")) {
    tags.add("business-entry-definitions");
  }
  return [...tags];
}

function canCloneResponse(response: Response): boolean {
  return Boolean(response && typeof response.clone === "function");
}

function cacheKeyFor(path: string, init: ApiFetchInit): string {
  if (!init.headers) return path;
  const headers = new Headers(init.headers);
  const relevant: string[] = [];
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower !== "authorization") {
      relevant.push(`${lower}=${value}`);
    }
  });
  if (!relevant.length) return path;
  relevant.sort();
  return `${path}::${relevant.join("&")}`;
}

export function createReadCacheFetch(
  fetchApi: ApiFetchFn,
  getSessionKey: () => string,
  options: { now?: () => number; getTransportIdentity?: () => unknown } = {}
): ApiFetchFn {
  const now = options.now ?? Date.now;
  const getTransportIdentity =
    options.getTransportIdentity ?? (() => (typeof globalThis.fetch === "function" ? globalThis.fetch : null));

  let activeSessionKey = "";
  let activeTransport: unknown = null;
  const bucket: SessionBucket = {
    entries: new Map(),
    inFlight: new Map()
  };
  globalBuckets.add(bucket);

  const ensureBucketCurrent = () => {
    const nextSession = getSessionKey();
    const nextTransport = getTransportIdentity();
    if (nextSession !== activeSessionKey || nextTransport !== activeTransport) {
      bucket.entries.clear();
      bucket.inFlight.clear();
      activeSessionKey = nextSession;
      activeTransport = nextTransport;
    }
  };

  return async function cachedApiFetch(path: string, init: ApiFetchInit = {}): Promise<Response> {
    ensureBucketCurrent();

    const method = (init.method ?? "GET").toUpperCase();
    const pathname = path.split("?", 1)[0];

    if (MUTATION_METHODS.has(method)) {
      const response = await fetchApi(path, init);
      if (response.ok) {
        const tags = invalidationTagsForMutation(pathname);
        for (const tag of tags) {
          bumpTagVersion(tag);
          for (const [key, entry] of bucket.entries) {
            if (entry.tag === tag) bucket.entries.delete(key);
          }
          for (const [key, inflight] of bucket.inFlight) {
            if (inflight.tag === tag) bucket.inFlight.delete(key);
          }
        }
        for (const listener of mutationListeners) {
          try {
            listener(pathname);
          } catch {
            // Keep mutation completion isolated from cache listeners.
          }
        }
      }
      return response;
    }

    const policy = resolveReadCachePolicy(path, init);
    if (!policy || init.signal) {
      return fetchApi(path, init);
    }

    const key = cacheKeyFor(path, init);
    const cached = bucket.entries.get(key);
    if (cached && cached.expiresAt > now() && canCloneResponse(cached.response)) {
      return cached.response.clone();
    }
    if (cached && cached.expiresAt <= now()) {
      bucket.entries.delete(key);
    }

    const existing = bucket.inFlight.get(key);
    if (existing) {
      const sharedResponse = await existing.promise;
      return canCloneResponse(sharedResponse) ? sharedResponse.clone() : sharedResponse;
    }

    const sessionAtStart = activeSessionKey;
    const transportAtStart = activeTransport;
    const versionAtStart = currentTagVersion(policy.tag);
    const request = fetchApi(path, init).then((response) => {
      if (
        response.ok &&
        canCloneResponse(response) &&
        activeSessionKey === sessionAtStart &&
        activeTransport === transportAtStart &&
        currentTagVersion(policy.tag) === versionAtStart
      ) {
        bucket.entries.set(key, {
          expiresAt: now() + policy.ttlMs,
          tag: policy.tag,
          response: response.clone()
        });
      }
      return response;
    }).finally(() => {
      if (bucket.inFlight.get(key)?.promise === request) {
        bucket.inFlight.delete(key);
      }
    });

    bucket.inFlight.set(key, { tag: policy.tag, promise: request });
    const result = await request;
    return canCloneResponse(result) ? result.clone() : result;
  };
}
