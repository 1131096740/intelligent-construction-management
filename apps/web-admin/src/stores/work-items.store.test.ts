import { createStoreRegistry, setActiveStoreRegistry } from "./reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkItemsReadModel } from "../api/core-flow-read.api";
import { clearAllApiReadCaches, createReadCacheFetch } from "../api/read-cache";
import { useWorkItemsStore } from "./work-items.store";

function sampleWorkItems(visibleProjectCount: number): WorkItemsReadModel {
  return {
    generatedAt: "2026-12-10T00:00:00.000Z",
    visibleProjectCount,
    queues: {
      pendingApprovals: [],
      pendingArchiveConfirmations: [],
      pendingCashierPayments: [],
      pendingTakeoverActions: [],
      mySubmissions: [],
      returnedDrafts: []
    },
    approvalCenter: {
      pending: [],
      initiated: [],
      processed: [],
      returned: []
    }
  } as unknown as WorkItemsReadModel;
}

describe("useWorkItemsStore", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("deduplicates concurrent loads and serves SWR cache within TTL across callers", async () => {
    let clock = 5_000;
    let resolveLoader!: (value: WorkItemsReadModel) => void;
    const loader = vi.fn().mockImplementation(
      () =>
        new Promise<WorkItemsReadModel>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const store = useWorkItemsStore();
    const p1 = store.load("u1", loader, { now: () => clock });
    const p2 = store.load("u1", loader, { now: () => clock });
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader(sampleWorkItems(3));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.visibleProjectCount).toBe(3);
    expect(r2.visibleProjectCount).toBe(3);

    // Within 15s TTL -> cache hit
    clock += 10_000;
    const r3 = await store.load("u1", loader, { now: () => clock });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(r3.visibleProjectCount).toBe(3);

    // Explicit force bypasses TTL and passes { fresh: true } to loader
    loader.mockResolvedValueOnce(sampleWorkItems(5));
    const r4 = await store.load("u1", loader, { force: true, now: () => clock });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenLastCalledWith({ fresh: true });
    expect(r4.visibleProjectCount).toBe(5);

    // Explicit fresh with noticeOffset passes { fresh: true, noticeOffset } and bypasses in-flight & TTL
    loader.mockResolvedValueOnce(sampleWorkItems(6));
    const r5 = await store.load("u1", loader, { fresh: true, noticeOffset: 30, now: () => clock });
    expect(loader).toHaveBeenCalledTimes(3);
    expect(loader).toHaveBeenLastCalledWith({ fresh: true, noticeOffset: 30 });
    expect(r5.visibleProjectCount).toBe(6);
  });

  it("invalidates automatically when an API mutation completes or when user changes", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(sampleWorkItems(2))
      .mockResolvedValueOnce(sampleWorkItems(1))
      .mockResolvedValueOnce(sampleWorkItems(7));

    const store = useWorkItemsStore();
    const r1 = await store.load("u1", loader);
    expect(r1.visibleProjectCount).toBe(2);

    // Trigger an API mutation via read-cache wrapper
    const api = createReadCacheFetch(
      vi.fn().mockResolvedValue(new Response("{}", { status: 200 })),
      () => "u1",
      { getTransportIdentity: () => "t1" }
    );
    await api("/approvals/a1/approve", { method: "POST" });

    // Must refetch after mutation
    const r2 = await store.load("u1", loader);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(r2.visibleProjectCount).toBe(1);

    // Switching user resets and refetches
    const r3 = await store.load("u2", loader);
    expect(loader).toHaveBeenCalledTimes(3);
    expect(r3.visibleProjectCount).toBe(7);

    // Same-user logout/re-login clears read caches and forces fresh work-items fetch within 15s TTL
    loader.mockResolvedValueOnce(sampleWorkItems(9));
    clearAllApiReadCaches();
    const r4 = await store.load("u2", loader);
    expect(loader).toHaveBeenCalledTimes(4);
    expect(r4.visibleProjectCount).toBe(9);
  });

  it("tracks separate updatedAt/seq metadata for fullData vs noticeData and preserves cached age on cache hit", async () => {
    let clock = 10_000;
    const store = useWorkItemsStore();
    const loader = vi
      .fn()
      .mockResolvedValueOnce(sampleWorkItems(1))
      .mockResolvedValueOnce(sampleWorkItems(2))
      .mockResolvedValueOnce(sampleWorkItems(3));

    await store.load("u1", loader, { now: () => clock });
    const fullAt1 = store.fullDataUpdatedAt;
    const fullSeq1 = store.fullDataSeq;
    expect(fullAt1).toBe(10_000);
    expect(fullSeq1).toBeGreaterThan(0);

    clock = 15_000;
    await store.load("u1", loader, { noticeOffset: 30, now: () => clock });
    expect(store.noticeDataUpdatedAt).toBe(15_000);
    expect(store.noticeDataSeq).toBeGreaterThan(fullSeq1);

    clock = 45_000;
    await store.load("u1", loader, { noticeOffset: 30, now: () => clock });
    expect(store.noticeDataUpdatedAt).toBe(45_000);
    expect(store.fullDataUpdatedAt).toBe(10_000);

    // Cache hit within TTL updates active noticeData without inflating fetchedAt
    clock = 50_000;
    await store.load("u1", loader, { noticeOffset: 30, now: () => clock });
    expect(store.noticeDataUpdatedAt).toBe(45_000);

    store.reset();
    expect(store.fullDataUpdatedAt).toBe(0);
    expect(store.fullDataSeq).toBe(0);
    expect(store.noticeDataUpdatedAt).toBe(0);
    expect(store.noticeDataSeq).toBe(0);
  });

  it("prevents an older slow concurrent force:true refresh from overwriting a newer snapshot", async () => {
    let resolveFirst!: (value: WorkItemsReadModel) => void;
    let resolveSecond!: (value: WorkItemsReadModel) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<WorkItemsReadModel>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<WorkItemsReadModel>((resolve) => {
            resolveSecond = resolve;
          })
      );

    const store = useWorkItemsStore();
    const firstPromise = store.load("u1", loader, { force: true });
    const secondPromise = store.load("u1", loader, { force: true });
    expect(loader).toHaveBeenCalledTimes(2);

    // Newer request finishes first
    resolveSecond(sampleWorkItems(99));
    await secondPromise;
    expect(store.fullData?.visibleProjectCount).toBe(99);
    const newerSeq = store.fullDataSeq;

    // Older slow request finishes later -> MUST NOT overwrite newer snapshot or cache
    resolveFirst(sampleWorkItems(1));
    await firstPromise;
    expect(store.fullData?.visibleProjectCount).toBe(99);
    expect(store.fullDataSeq).toBe(newerSeq);

    // Subsequent cache hit must still serve the newer snapshot (99)
    const cached = await store.load("u1", loader);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cached.visibleProjectCount).toBe(99);
  });
});
