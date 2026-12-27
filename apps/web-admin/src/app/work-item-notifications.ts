interface WorkItemNotice {
  id: string;
  currentNode: string;
  reminderId?: string;
}

const MAX_SEEN_NOTICES = 300;

export function collectWorkItemNotices<T extends WorkItemNotice>(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  userId: string,
  seen: Set<string>,
  pending: T[]
): T[] {
  if (!pending.length) return [];
  const key = `jg:work-item-notices:${userId}`;
  try {
    const saved: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    if (Array.isArray(saved)) {
      for (const item of saved.slice(-MAX_SEEN_NOTICES)) {
        if (typeof item === "string") seen.add(item);
      }
    }
  } catch { /* An unavailable store still permits page-session deduplication. */ }
  const newNotices = pending.filter(item => {
    const base = JSON.stringify([item.id, item.currentNode]);
    const notice = item.reminderId ? JSON.stringify([item.id, item.currentNode, item.reminderId]) : base;
    const isNew = !seen.has(notice);
    seen.add(base);
    seen.add(notice);
    return isNew;
  });
  if (newNotices.length) {
    try { storage?.setItem(key, JSON.stringify([...seen].slice(-MAX_SEEN_NOTICES))); }
    catch { /* Keep the in-memory set if storage is unavailable. */ }
  }
  return newNotices;
}

export interface WorkItemNoticeIndex {
  version: string;
  keys: string[];
}

const indexStorageKey = (userId: string) => `jg:work-item-notice-index:${userId}`;
const validVersion = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const validNoticeKey = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}(?:[0-9a-f]{64})?$/u.test(value);

export function readWorkItemNoticeIndex(storage: Pick<Storage, "getItem"> | null, userId: string): WorkItemNoticeIndex | null {
  try {
    const saved = JSON.parse(storage?.getItem(indexStorageKey(userId)) ?? "null") as WorkItemNoticeIndex | null;
    return saved && validVersion(saved.version) && Array.isArray(saved.keys) && saved.keys.every(validNoticeKey) ? saved : null;
  } catch { return null; }
}

export function persistWorkItemNoticeIndex(storage: Pick<Storage, "setItem"> | null, userId: string, index: WorkItemNoticeIndex) {
  try { storage?.setItem(indexStorageKey(userId), JSON.stringify(index)); }
  catch { /* The current page still retains its exact index. */ }
}

export function addedWorkItemNoticeKeys(previous: WorkItemNoticeIndex, next: WorkItemNoticeIndex) {
  const existing = new Map(previous.keys.map(key => [key.slice(0, 64), key]));
  return next.keys.filter(key => {
    const prior = existing.get(key.slice(0, 64));
    return prior === undefined || (key.length > 64 && prior !== key);
  });
}

export interface WorkItemsSyncLike<TItem = unknown> {
  queues: {
    pending: TItem[];
  };
  queueMeta?: {
    pending?: {
      total?: number;
    };
  };
  noticePage?: {
    offset: number;
    size: number;
  };
}

export interface AdminWorkItemSnapshotInput<TWorkItems extends WorkItemsSyncLike> {
  fullData: TWorkItems | null;
  fullDataUpdatedAt: number;
  fullDataSeq: number;
  noticeData: TWorkItems | null;
  noticeDataUpdatedAt: number;
  noticeDataSeq: number;
  currentNoticeOffset: number;
  currentPageSize: number;
}

export interface AdminWorkItemSnapshotResolution<
  TWorkItems extends WorkItemsSyncLike<TItem>,
  TItem = TWorkItems["queues"]["pending"][number]
> {
  /** Freshest source for navigation badge counts and total pending count. */
  summarySource: TWorkItems | null;
  /**
   * Pending items for the notification bell's active page.
   * `undefined` means keep the currently rendered bell page untouched (for
   * example when `fullData` refreshes while the user is viewing page 2/3).
   */
  pendingItems: TItem[] | undefined;
  /** Updated page descriptor when matching notice page data is available. */
  noticePage: { offset: number; size: number } | undefined;
}

function pickFresherWorkItemsSource<TWorkItems extends WorkItemsSyncLike>(
  input: AdminWorkItemSnapshotInput<TWorkItems>
): { kind: "full" | "notice"; data: TWorkItems } | null {
  const {
    fullData,
    fullDataUpdatedAt,
    fullDataSeq,
    noticeData,
    noticeDataUpdatedAt,
    noticeDataSeq,
    currentNoticeOffset
  } = input;

  if (!fullData && !noticeData) return null;
  if (fullData && !noticeData) return { kind: "full", data: fullData };
  if (!fullData && noticeData) return { kind: "notice", data: noticeData };

  if (noticeDataUpdatedAt !== fullDataUpdatedAt) {
    return noticeDataUpdatedAt > fullDataUpdatedAt
      ? { kind: "notice", data: noticeData! }
      : { kind: "full", data: fullData! };
  }
  if (noticeDataSeq !== fullDataSeq) {
    return noticeDataSeq > fullDataSeq
      ? { kind: "notice", data: noticeData! }
      : { kind: "full", data: fullData! };
  }
  return currentNoticeOffset > 0
    ? { kind: "notice", data: noticeData! }
    : { kind: "full", data: fullData! };
}

/**
 * Separates full-list refreshes (`HomePage` / `ApprovalCenterPage`) from
 * paginated notification-bell snapshots (`x-work-item-notices`), preventing
 * stale or page-1 `fullData` from pulling page 2/3 of the bell back to page 1
 * or overriding fresher 30-second auto-refresh snapshots.
 */
export function resolveAdminWorkItemSnapshot<
  TWorkItems extends WorkItemsSyncLike<TItem>,
  TItem = TWorkItems["queues"]["pending"][number]
>(
  input: AdminWorkItemSnapshotInput<TWorkItems>
): AdminWorkItemSnapshotResolution<TWorkItems, TItem> {
  const fresher = pickFresherWorkItemsSource(input);
  if (!fresher) {
    return { summarySource: null, pendingItems: undefined, noticePage: undefined };
  }

  const pageSize = Math.max(1, input.currentPageSize || 30);
  const noticeOffset = input.noticeData?.noticePage?.offset ?? 0;
  const noticeMatchesCurrentPage =
    Boolean(input.noticeData) && noticeOffset === input.currentNoticeOffset;

  if (input.currentNoticeOffset > 0) {
    if (noticeMatchesCurrentPage && input.noticeData) {
      return {
        summarySource: fresher.data,
        pendingItems: input.noticeData.queues.pending,
        noticePage: input.noticeData.noticePage
      };
    }
    return {
      summarySource: fresher.data,
      pendingItems: undefined,
      noticePage: undefined
    };
  }

  if (fresher.kind === "notice" && noticeMatchesCurrentPage && input.noticeData) {
    return {
      summarySource: fresher.data,
      pendingItems: input.noticeData.queues.pending,
      noticePage: input.noticeData.noticePage
    };
  }

  if (fresher.kind === "full" && input.fullData) {
    return {
      summarySource: fresher.data,
      pendingItems: input.fullData.queues.pending.slice(0, pageSize),
      noticePage: undefined
    };
  }

  if (noticeMatchesCurrentPage && input.noticeData) {
    return {
      summarySource: fresher.data,
      pendingItems: input.noticeData.queues.pending,
      noticePage: input.noticeData.noticePage
    };
  }

  return {
    summarySource: fresher.data,
    pendingItems: undefined,
    noticePage: undefined
  };
}
