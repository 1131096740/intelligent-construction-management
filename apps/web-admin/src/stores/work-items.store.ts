import { defineReactiveStore } from "./reactive-store";
import type { FetchWorkItemsOptions, WorkItemsReadModel } from "../api/core-flow-read.api";
import { onApiMutation, onApiReadCacheClear } from "../api/read-cache";

const DEFAULT_WORK_ITEMS_TTL_MS = 15_000;

let globalMutationVersion = 0;
onApiMutation(() => {
  globalMutationVersion += 1;
});
onApiReadCacheClear(() => {
  globalMutationVersion += 1;
});

interface CachedWorkItemsEntry {
  data: WorkItemsReadModel;
  fetchedAt: number;
  seq: number;
  version: number;
}

let storeWriteSeq = 0;

interface InFlightWorkItemsEntry {
  promise: Promise<WorkItemsReadModel>;
  version: number;
}

interface WorkItemsBucket {
  userId: string;
  localVersion: number;
  entries: Map<string, CachedWorkItemsEntry>;
  inFlight: Map<string, InFlightWorkItemsEntry>;
  latestRequestSeqByKey: Map<string, number>;
  appliedRequestSeqByKey: Map<string, number>;
}

const bucketsByStore = new WeakMap<object, WorkItemsBucket>();

function getBucket(store: object, userId: string): WorkItemsBucket {
  const existing = bucketsByStore.get(store);
  if (existing && existing.userId === userId) {
    return existing;
  }
  const fresh: WorkItemsBucket = {
    userId,
    localVersion: 0,
    entries: new Map(),
    inFlight: new Map(),
    latestRequestSeqByKey: new Map(),
    appliedRequestSeqByKey: new Map()
  };
  bucketsByStore.set(store, fresh);
  return fresh;
}

function combinedVersion(bucket: WorkItemsBucket): number {
  return globalMutationVersion + bucket.localVersion;
}

export const useWorkItemsStore = defineReactiveStore("work-items", {
  state: () => ({
    fullData: null as WorkItemsReadModel | null,
    fullDataUpdatedAt: 0,
    fullDataSeq: 0,
    noticeData: null as WorkItemsReadModel | null,
    noticeDataUpdatedAt: 0,
    noticeDataSeq: 0,
    ownerUserId: "" as string
  }),
  actions: {
    invalidate() {
      const bucket = bucketsByStore.get(this);
      if (bucket) {
        bucket.localVersion += 1;
        bucket.entries.clear();
        bucket.inFlight.clear();
      }
    },
    reset() {
      this.invalidate();
      this.fullData = null;
      this.fullDataUpdatedAt = 0;
      this.fullDataSeq = 0;
      this.noticeData = null;
      this.noticeDataUpdatedAt = 0;
      this.noticeDataSeq = 0;
      this.ownerUserId = "";
    },
    async load(
      userId: string,
      loader: (arg?: number | FetchWorkItemsOptions) => Promise<WorkItemsReadModel>,
      options: {
        noticeOffset?: number;
        force?: boolean;
        fresh?: boolean;
        ttlMs?: number;
        now?: () => number;
      } = {}
    ): Promise<WorkItemsReadModel> {
      if (this.ownerUserId !== userId) {
        this.fullData = null;
        this.fullDataUpdatedAt = 0;
        this.fullDataSeq = 0;
        this.noticeData = null;
        this.noticeDataUpdatedAt = 0;
        this.noticeDataSeq = 0;
        this.ownerUserId = userId;
      }

      const key = options.noticeOffset === undefined ? "full" : `notice:${options.noticeOffset}`;
      const bucket = getBucket(this, userId);
      const now = options.now ?? Date.now;
      const ttlMs = options.ttlMs ?? DEFAULT_WORK_ITEMS_TTL_MS;
      const versionAtStart = combinedVersion(bucket);
      const shouldBypassCache = Boolean(options.force || options.fresh);

      if (!shouldBypassCache) {
        const cached = bucket.entries.get(key);
        if (cached && cached.version === versionAtStart && now() - cached.fetchedAt < ttlMs) {
          if (options.noticeOffset === undefined) {
            this.fullData = cached.data;
            this.fullDataUpdatedAt = cached.fetchedAt;
            this.fullDataSeq = cached.seq;
          } else {
            this.noticeData = cached.data;
            this.noticeDataUpdatedAt = cached.fetchedAt;
            this.noticeDataSeq = cached.seq;
          }
          return cached.data;
        }
        const inFlight = bucket.inFlight.get(key);
        if (inFlight && inFlight.version === versionAtStart) {
          return inFlight.promise;
        }
      }

      const requestSeq = (bucket.latestRequestSeqByKey.get(key) ?? 0) + 1;
      bucket.latestRequestSeqByKey.set(key, requestSeq);

      const loaderArg: number | FetchWorkItemsOptions | undefined = shouldBypassCache
        ? {
            fresh: true,
            ...(options.noticeOffset === undefined ? {} : { noticeOffset: options.noticeOffset })
          }
        : options.noticeOffset;

      const promise = loader(loaderArg)
        .then((result) => {
          const appliedSeq = bucket.appliedRequestSeqByKey.get(key) ?? 0;
          if (
            bucketsByStore.get(this) === bucket &&
            this.ownerUserId === userId &&
            combinedVersion(bucket) === versionAtStart &&
            requestSeq >= appliedSeq
          ) {
            bucket.appliedRequestSeqByKey.set(key, requestSeq);
            const fetchedAt = now();
            const seq = ++storeWriteSeq;
            bucket.entries.set(key, { data: result, fetchedAt, seq, version: versionAtStart });
            if (options.noticeOffset === undefined) {
              this.fullData = result;
              this.fullDataUpdatedAt = fetchedAt;
              this.fullDataSeq = seq;
            } else {
              this.noticeData = result;
              this.noticeDataUpdatedAt = fetchedAt;
              this.noticeDataSeq = seq;
            }
          }
          return result;
        })
        .finally(() => {
          if (bucket.inFlight.get(key)?.promise === promise) {
            bucket.inFlight.delete(key);
          }
        });

      bucket.inFlight.set(key, { promise, version: versionAtStart });
      return promise;
    }
  }
});
