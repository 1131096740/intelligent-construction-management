import { describe, expect, it, vi } from "vitest";
import {
  clearAllApiReadCaches,
  createReadCacheFetch,
  invalidateApiReadCache,
  onApiMutation,
  onApiReadCacheClear,
  resolveReadCachePolicy
} from "./read-cache";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("read-cache", () => {
  it("matches SWR policies for core metadata GET routes and skips non-cacheable calls", () => {
    expect(resolveReadCachePolicy("/projects", {})).toEqual({ ttlMs: 60_000, tag: "projects" });
    expect(resolveReadCachePolicy("/company-entities?active=true", {})).toEqual({
      ttlMs: 120_000,
      tag: "company-entities"
    });
    expect(resolveReadCachePolicy("/fund-accounts", {})).toEqual({
      ttlMs: 30_000,
      tag: "fund-accounts"
    });
    expect(resolveReadCachePolicy("/fund-accounts/tab-badges", {})).toEqual({
      ttlMs: 5_000,
      tag: "fund-accounts"
    });
    expect(resolveReadCachePolicy("/fund-accounts/scope-company-1", {})).toEqual({
      ttlMs: 1_500,
      tag: "fund-accounts"
    });
    expect(resolveReadCachePolicy("/fund-accounts/principal-returns", {})).toBeNull();
    expect(resolveReadCachePolicy("/fund-accounts/principal-returns/results/idem-1", {})).toBeNull();
    expect(
      resolveReadCachePolicy("/fund-accounts/principal-returns/applications/a1/duty-sms/k1", {})
    ).toBeNull();
    expect(resolveReadCachePolicy("/fund-accounts/scope-1/ledger", {})).toBeNull();
    expect(resolveReadCachePolicy("/contract-relationship-ledger?projectId=p1", {})).toEqual({
      ttlMs: 15_000,
      tag: "contract-relationship-ledger"
    });
    expect(resolveReadCachePolicy("/business-entry-definitions/expense_claim", {})).toEqual({
      ttlMs: 120_000,
      tag: "business-entry-definitions"
    });
    expect(
      resolveReadCachePolicy("/business-entry-definitions/expense_claim/excel-template", {})
    ).toBeNull();
    expect(
      resolveReadCachePolicy("/business-entry-definitions/contract?createTarget=main_contract", {})
    ).toBeNull();
    expect(resolveReadCachePolicy("/projects", { retryUnauthorized: false })).toBeNull();
    expect(resolveReadCachePolicy("/projects", { cache: "no-store" })).toBeNull();
    expect(resolveReadCachePolicy("/projects", { method: "POST" })).toBeNull();
    expect(resolveReadCachePolicy("/me/work-items", {})).toBeNull();
  });

  it("deduplicates concurrent in-flight GET calls and serves cloned cached responses until TTL expires", async () => {
    let clock = 1_000;
    let resolveFetch!: (res: Response) => void;
    const rawFetch = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      now: () => clock,
      getTransportIdentity: () => "t1"
    });

    const p1 = cachedFetch("/projects");
    const p2 = cachedFetch("/projects");
    expect(rawFetch).toHaveBeenCalledTimes(1);

    resolveFetch(jsonResponse([{ id: "p-1" }]));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(await r1.json()).toEqual([{ id: "p-1" }]);
    expect(await r2.json()).toEqual([{ id: "p-1" }]);

    // Within 60s TTL -> serves cached response without hitting rawFetch
    clock += 30_000;
    const r3 = await cachedFetch("/projects");
    expect(rawFetch).toHaveBeenCalledTimes(1);
    expect(await r3.json()).toEqual([{ id: "p-1" }]);

    // After TTL expires -> re-fetches
    clock += 31_000;
    rawFetch.mockResolvedValueOnce(jsonResponse([{ id: "p-2" }]));
    const r4 = await cachedFetch("/projects");
    expect(rawFetch).toHaveBeenCalledTimes(2);
    expect(await r4.json()).toEqual([{ id: "p-2" }]);
  });

  it("invalidates affected tags on mutations, notifies listeners, and blocks stale in-flight cache writes", async () => {
    let resolveSlowRead!: (res: Response) => void;
    const rawFetch = vi.fn((path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }, 201));
      }
      if (path === "/fund-accounts") {
        return new Promise<Response>((resolve) => {
          resolveSlowRead = resolve;
        });
      }
      return Promise.resolve(jsonResponse([{ id: "fresh" }]));
    });

    const seenMutations: string[] = [];
    const unsubscribe = onApiMutation((pathname) => seenMutations.push(pathname));

    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      getTransportIdentity: () => "t1"
    });

    // Start slow GET /fund-accounts
    const slowReadPromise = cachedFetch("/fund-accounts");
    expect(rawFetch).toHaveBeenCalledTimes(1);

    // Concurrent POST /payments completes before slow GET resolves
    await cachedFetch("/payments/pay-1/execute", { method: "POST" });
    expect(seenMutations).toContain("/payments/pay-1/execute");

    // Resolve slow pre-mutation read -> must NOT populate cache with stale data
    resolveSlowRead(jsonResponse([{ id: "stale" }]));
    const slowRes = await slowReadPromise;
    expect(await slowRes.json()).toEqual([{ id: "stale" }]);

    // Subsequent GET /fund-accounts must fetch fresh data
    rawFetch.mockResolvedValueOnce(jsonResponse([{ id: "after-payment" }]));
    const freshRes = await cachedFetch("/fund-accounts");
    expect(rawFetch).toHaveBeenCalledTimes(3);
    expect(await freshRes.json()).toEqual([{ id: "after-payment" }]);

    unsubscribe();
  });

  it("isolates cache per session key and supports explicit invalidation", async () => {
    let session = "user-a";
    const rawFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([{ id: "a" }]))
      .mockResolvedValueOnce(jsonResponse([{ id: "b" }]))
      .mockResolvedValueOnce(jsonResponse([{ id: "b2" }]));

    const cachedFetch = createReadCacheFetch(rawFetch, () => session, {
      getTransportIdentity: () => "t1"
    });

    const r1 = await cachedFetch("/company-entities");
    expect(await r1.json()).toEqual([{ id: "a" }]);

    // Switching user clears bucket immediately
    session = "user-b";
    const r2 = await cachedFetch("/company-entities");
    expect(await r2.json()).toEqual([{ id: "b" }]);
    expect(rawFetch).toHaveBeenCalledTimes(2);

    // Explicit tag invalidation forces next call to re-fetch
    invalidateApiReadCache("company-entities");
    const r3 = await cachedFetch("/company-entities");
    expect(await r3.json()).toEqual([{ id: "b2" }]);
    expect(rawFetch).toHaveBeenCalledTimes(3);

    const onClear = vi.fn();
    const unsubClear = onApiReadCacheClear(onClear);
    clearAllApiReadCaches();
    expect(onClear).toHaveBeenCalledTimes(1);
    unsubClear();
  });

  it("invalidates fund-accounts on every successful financial write and projects on org/delegation writes", async () => {
    let calls = 0;
    const rawFetch = vi.fn((path: string, init?: RequestInit) => {
      calls += 1;
      if (init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }, 201));
      }
      return Promise.resolve(jsonResponse({ path, n: calls }));
    });
    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      getTransportIdentity: () => "t1"
    });

    await cachedFetch("/fund-accounts");
    await cachedFetch("/projects");
    expect(rawFetch).toHaveBeenCalledTimes(2);

    // Unlisted financial route (e.g. /payment-executions/:id/registrations) must still invalidate fund-accounts
    await cachedFetch("/payment-executions/ex-1/registrations", { method: "POST" });
    await cachedFetch("/fund-accounts");
    expect(rawFetch).toHaveBeenCalledTimes(4);

    // Delegation / org write invalidates projects
    await cachedFetch("/approval-delegations", { method: "POST" });
    await cachedFetch("/projects");
    expect(rawFetch).toHaveBeenCalledTimes(6);
  });

  it("deduplicates concurrent in-flight non-cached GET calls (work-items / operating-projections) and skips exports", async () => {
    const resolvers = new Map<string, (res: Response) => void>();
    const rawFetch = vi.fn((path: string) => {
      if (path.includes("/export")) {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      return new Promise<Response>((resolve) => {
        resolvers.set(path, resolve);
      });
    });
    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      getTransportIdentity: () => "t1"
    });

    const w1 = cachedFetch("/me/work-items");
    const w2 = cachedFetch("/me/work-items");
    const projPath = "/operating-projections/project/p-1?numericProtocolVersion=2";
    const o1 = cachedFetch(projPath);
    const o2 = cachedFetch(projPath);
    expect(rawFetch).toHaveBeenCalledTimes(2);

    resolvers.get("/me/work-items")?.(jsonResponse({ items: [{ id: "w-1" }] }));
    resolvers.get(projPath)?.(jsonResponse({ projectId: "p-1" }));
    const [rw1, rw2, ro1, ro2] = await Promise.all([w1, w2, o1, o2]);
    expect(await rw1.json()).toEqual({ items: [{ id: "w-1" }] });
    expect(await rw2.json()).toEqual({ items: [{ id: "w-1" }] });
    expect(await ro1.json()).toEqual({ projectId: "p-1" });
    expect(await ro2.json()).toEqual({ projectId: "p-1" });

    // Once resolved, non-cached GET is NOT served from cache on a later call
    const w3 = cachedFetch("/me/work-items");
    expect(rawFetch).toHaveBeenCalledTimes(3);
    resolvers.get("/me/work-items")?.(jsonResponse({ items: [{ id: "w-2" }] }));
    expect(await (await w3).json()).toEqual({ items: [{ id: "w-2" }] });

    // Export / download / responseIsCurrent bypass deduplication
    await Promise.all([
      cachedFetch("/fund-account-ledger/export.xlsx"),
      cachedFetch("/fund-account-ledger/export.xlsx")
    ]);
    expect(rawFetch).toHaveBeenCalledTimes(5);
  });

  it("evicts untagged in-flight GETs on mutation and keeps unrelated caches intact", async () => {
    let resolveBefore!: (res: Response) => void;
    const rawFetch = vi.fn((path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }, 201));
      }
      if (path === "/me/work-items" && !resolveBefore) {
        return new Promise<Response>((resolve) => {
          resolveBefore = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ path, fresh: true }));
    });
    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      getTransportIdentity: () => "t1"
    });

    await cachedFetch("/fund-accounts");
    await cachedFetch("/contract-relationship-ledger");
    expect(rawFetch).toHaveBeenCalledTimes(2);

    // Unrelated user preference / draft / settings writes MUST NOT wipe financial caches
    await cachedFetch("/user-form-drafts", { method: "POST" });
    await cachedFetch("/me/table-preferences", { method: "POST" });
    await cachedFetch("/settings/profile", { method: "POST" });
    await cachedFetch("/fund-accounts");
    await cachedFetch("/contract-relationship-ledger");
    expect(rawFetch).toHaveBeenCalledTimes(5);

    // In-flight untagged GET is evicted on successful write so a subsequent read starts fresh
    const preWrite = cachedFetch("/me/work-items");
    await cachedFetch("/user-form-drafts", { method: "POST" });
    const postWrite = cachedFetch("/me/work-items");
    expect(rawFetch).toHaveBeenCalledTimes(8);
    resolveBefore!(jsonResponse({ stale: true }));
    expect(await (await preWrite).json()).toEqual({ stale: true });
    expect(await (await postWrite).json()).toEqual({ path: "/me/work-items", fresh: true });
  });

  it("invalidates fund-accounts and contract-relationship-ledger for all listed financial/contract prefixes", async () => {
    let calls = 0;
    const rawFetch = vi.fn((path: string, init?: RequestInit) => {
      calls += 1;
      if (init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }, 201));
      }
      return Promise.resolve(jsonResponse({ path, calls }));
    });
    const cachedFetch = createReadCacheFetch(rawFetch, () => "user-1", {
      getTransportIdentity: () => "t1"
    });

    for (const writePath of [
      "/public-cash-handovers",
      "/company-transfers",
      "/other-project-payments",
      "/spot-procurement-payments",
      "/upward-receipt-matches",
      "/project-fund-plans"
    ]) {
      await cachedFetch("/fund-accounts");
      const before = rawFetch.mock.calls.length;
      await cachedFetch(writePath, { method: "POST" });
      await cachedFetch("/fund-accounts");
      expect(rawFetch.mock.calls.length - before, writePath).toBe(2);
    }

    for (const writePath of [
      "/other-project-payments",
      "/upward-receipt-matches",
      "/upward-contract-amount-revisions"
    ]) {
      await cachedFetch("/contract-relationship-ledger");
      const before = rawFetch.mock.calls.length;
      await cachedFetch(writePath, { method: "POST" });
      await cachedFetch("/contract-relationship-ledger");
      expect(rawFetch.mock.calls.length - before).toBe(2);
    }
  });
});
