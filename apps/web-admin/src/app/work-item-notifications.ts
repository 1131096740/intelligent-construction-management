import type {
  MyNotificationCategory,
  MyNotificationItem
} from "../api/core-flow-read.types";

export type MyNotificationFilterKey = "all" | MyNotificationCategory;

export const MAX_SEEN_NOTIFICATION_IDS = 500;

export function myNotificationsSeenStorageKey(userId: string): string {
  return `jg:my-notifications-seen:${userId}`;
}

function normalizeSeenIdList(ids: Iterable<string>): string[] {
  const deduped: string[] = [];
  const visited = new Set<string>();
  const raw = Array.from(ids);
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const id = raw[index]?.trim();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    deduped.push(id);
    if (deduped.length >= MAX_SEEN_NOTIFICATION_IDS) break;
  }
  deduped.reverse();
  return deduped;
}

export function readSeenNotificationIds(
  storage: Pick<Storage, "getItem"> | null,
  userId: string
): Set<string> {
  if (!userId.trim()) return new Set();
  try {
    const saved: unknown = JSON.parse(
      storage?.getItem(myNotificationsSeenStorageKey(userId)) ?? "[]"
    );
    if (!Array.isArray(saved)) return new Set();
    const valid = saved.filter((entry): entry is string => typeof entry === "string");
    return new Set(normalizeSeenIdList(valid));
  } catch {
    return new Set();
  }
}

export function persistSeenNotificationIds(
  storage: Pick<Storage, "setItem"> | null,
  userId: string,
  seenIds: Iterable<string>
): string[] {
  const normalized = normalizeSeenIdList(seenIds);
  if (!userId.trim()) return normalized;
  try {
    storage?.setItem(
      myNotificationsSeenStorageKey(userId),
      JSON.stringify(normalized)
    );
  } catch {
    // Keep the in-memory seen set if localStorage is unavailable or full.
  }
  return normalized;
}

export function markNotificationRead(
  storage: Pick<Storage, "setItem"> | null,
  userId: string,
  seenIds: ReadonlySet<string>,
  notificationId: string
): Set<string> {
  const trimmed = notificationId.trim();
  if (!trimmed) return new Set(seenIds);
  const next = new Set(seenIds);
  next.delete(trimmed);
  next.add(trimmed);
  return new Set(persistSeenNotificationIds(storage, userId, next));
}

export function markAllNotificationsRead(
  storage: Pick<Storage, "setItem"> | null,
  userId: string,
  seenIds: ReadonlySet<string>,
  items: ReadonlyArray<Pick<MyNotificationItem, "id">>
): Set<string> {
  if (!items.length) return new Set(seenIds);
  const next = new Set(seenIds);
  for (const item of items) {
    const trimmed = item.id?.trim();
    if (!trimmed) continue;
    next.delete(trimmed);
    next.add(trimmed);
  }
  return new Set(persistSeenNotificationIds(storage, userId, next));
}

export function countUnreadNotifications(
  items: ReadonlyArray<Pick<MyNotificationItem, "id">>,
  seenIds: ReadonlySet<string>
): number {
  let unread = 0;
  for (const item of items) {
    if (item.id && !seenIds.has(item.id)) {
      unread += 1;
    }
  }
  return unread;
}

export function countUnreadNotificationsByCategory(
  items: ReadonlyArray<Pick<MyNotificationItem, "id" | "category">>,
  seenIds: ReadonlySet<string>
): Record<MyNotificationFilterKey, number> {
  const counts: Record<MyNotificationFilterKey, number> = {
    all: 0,
    reminder: 0,
    returned_or_voided: 0,
    overdue: 0,
    result: 0
  };
  for (const item of items) {
    if (!item.id || seenIds.has(item.id)) continue;
    counts.all += 1;
    counts[item.category] += 1;
  }
  return counts;
}

export function countNotificationsByCategory(
  items: ReadonlyArray<Pick<MyNotificationItem, "category">>
): Record<MyNotificationFilterKey, number> {
  const counts: Record<MyNotificationFilterKey, number> = {
    all: items.length,
    reminder: 0,
    returned_or_voided: 0,
    overdue: 0,
    result: 0
  };
  for (const item of items) {
    counts[item.category] += 1;
  }
  return counts;
}

export function filterNotificationsByCategory<
  T extends Pick<MyNotificationItem, "category">
>(items: readonly T[], filter: MyNotificationFilterKey): T[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.category === filter);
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
 * shell badge snapshots (`x-work-item-notices`), keeping navigation badge
 * counts anchored to the freshest server snapshot.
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
