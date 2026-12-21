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
  tag: string | null;
  promise: Promise<Response>;
}

interface SessionBucket {
  entries: Map<string, CacheEntry>;
  inFlight: Map<string, InFlightEntry>;
}

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const mutationListeners = new Set<(pathname: string) => void>();
const clearListeners = new Set<() => void>();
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

export function onApiReadCacheClear(listener: () => void): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

export function clearAllApiReadCaches(): void {
  globalVersion += 1;
  for (const bucket of globalBuckets) {
    bucket.entries.clear();
    bucket.inFlight.clear();
  }
  for (const listener of clearListeners) {
    try {
      listener();
    } catch {
      // Keep cache clear isolated from subscriber errors.
    }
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

const NON_DEDUPLICATED_GET_PATH_PATTERN =
  /(?:\/export(?:\.xlsx)?|\/ledger-export|\/download|\/excel-template|\/pdf|\/preview|\/stream|\/file)(?:$|\?)/i;

const FUND_ACCOUNTS_INVALIDATING_PREFIXES = [
  "/fund-accounts",
  "/fund-account",
  "/public-cash-handovers",
  "/company-transfers",
  "/other-project-payments",
  "/project-fund-plans",
  "/fund-executions",
  "/fund-movements",
  "/funds-workbench",
  "/payments",
  "/payment-",
  "/expense-claims",
  "/settlements",
  "/contracts",
  "/contract-",
  "/spot-procurements",
  "/spot-procurement-payments",
  "/general-procurements",
  "/clearing",
  "/loan",
  "/outbound-loan",
  "/bank-fee",
  "/company-pool-receipt",
  "/non-operating-income",
  "/offline-paid-backfill",
  "/principal-repayment-backfill",
  "/project-cash-return",
  "/temporary-contract-advance",
  "/operating-takeover",
  "/financial-correction",
  "/corrections",
  "/project-fund-dispute",
  "/necessary-expense-reserve",
  "/owner-",
  "/upward-remittance",
  "/upward-receipt-matches",
  "/approval-instances",
  "/approvals",
  "/projects",
  "/company-entities"
] as const;

const CONTRACT_LEDGER_INVALIDATING_PREFIXES = [
  "/contracts",
  "/contract-",
  "/settlements",
  "/payments",
  "/payment-",
  "/clearing",
  "/operating-takeover",
  "/financial-correction",
  "/corrections",
  "/temporary-contract-advance",
  "/owner-",
  "/upward-remittance",
  "/upward-receipt-matches",
  "/upward-contract-amount-revisions",
  "/other-project-payments",
  "/approval-instances",
  "/approvals",
  "/projects",
  "/business-parties",
  "/company-entities"
] as const;

function matchesAnyPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname.startsWith(prefix));
}

function canDeduplicateInFlightGet(path: string, init: ApiFetchInit): boolean {
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET") return false;
  if (init.retryUnauthorized === false) return false;
  if (init.cache === "no-store" || init.cache === "reload") return false;
  if (init.signal || init.responseIsCurrent) return false;
  const pathname = path.split("?", 1)[0];
  if (NON_DEDUPLICATED_GET_PATH_PATTERN.test(pathname)) return false;
  return true;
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
  if (pathname === "/fund-accounts/tab-badges") {
    return { ttlMs: 5_000, tag: "fund-accounts" };
  }
  if (
    /^\/fund-accounts\/[^/]+$/.test(pathname) &&
    pathname !== "/fund-accounts/principal-returns" &&
    pathname !== "/fund-accounts/tab-badges"
  ) {
    return { ttlMs: 1_500, tag: "fund-accounts" };
  }
  if (pathname === "/contract-relationship-ledger") {
    return { ttlMs: 15_000, tag: "contract-relationship-ledger" };
  }
  if (
    /^\/business-entry-definitions\/[^/]+$/.test(pathname) &&
    !query.includes("createTarget=")
  ) {
    return { ttlMs: 120_000, tag: "business-entry-definitions" };
  }
  return null;
}

function invalidationTagsForMutation(pathname: string): string[] {
  const tags = new Set<string>();
  if (matchesAnyPrefix(pathname, FUND_ACCOUNTS_INVALIDATING_PREFIXES)) {
    tags.add("fund-accounts");
  }
  if (matchesAnyPrefix(pathname, CONTRACT_LEDGER_INVALIDATING_PREFIXES)) {
    tags.add("contract-relationship-ledger");
  }
  if (
    pathname.startsWith("/projects") ||
    pathname.startsWith("/operating-takeover") ||
    pathname.startsWith("/organization") ||
    pathname.startsWith("/approval-delegations") ||
    pathname.startsWith("/personnel")
  ) {
    tags.add("projects");
  }
  if (pathname.startsWith("/company-entities")) {
    tags.add("company-entities");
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
        // Evict untagged in-flight GETs so post-mutation reads never join a pre-mutation request.
        for (const [key, inflight] of bucket.inFlight) {
          if (inflight.tag === null) bucket.inFlight.delete(key);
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
    if (!policy) {
      if (!canDeduplicateInFlightGet(path, init)) {
        return fetchApi(path, init);
      }
      const key = cacheKeyFor(path, init);
      const existing = bucket.inFlight.get(key);
      if (existing) {
        const sharedResponse = await existing.promise;
        return canCloneResponse(sharedResponse) ? sharedResponse.clone() : sharedResponse;
      }
      const request = fetchApi(path, init).finally(() => {
        if (bucket.inFlight.get(key)?.promise === request) {
          bucket.inFlight.delete(key);
        }
      });
      bucket.inFlight.set(key, { tag: null, promise: request });
      const result = await request;
      return canCloneResponse(result) ? result.clone() : result;
    }
    if (init.signal || init.responseIsCurrent) {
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
