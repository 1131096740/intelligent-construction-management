import type { RouteLocationRaw } from "vue-router";
import type { WorkItemReadModel } from "../api/core-flow-read.types";

export const APPROVAL_QUEUE_QUERY_KEY = "approvalQueue";
const CONTINUOUS_MODE_PREF_KEY = "jg_continuous_approval_enabled";
const CONTINUOUS_QUEUE_SNAPSHOT_KEY = "jg_continuous_approval_queue_v1";

export interface ApprovalQueueEntry {
  id: string;
  title: string;
  targetPath: string;
  amountText?: string;
}

interface StoredApprovalQueuePayload {
  userId: string;
  entries: ApprovalQueueEntry[];
}

export function isContinuousApprovalQuery(query: Record<string, unknown> | undefined): boolean {
  if (!query) return false;
  const raw = query[APPROVAL_QUEUE_QUERY_KEY];
  return raw === "1" || raw === "true";
}

export function readContinuousApprovalPreference(): boolean {
  try {
    return window.localStorage.getItem(CONTINUOUS_MODE_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveContinuousApprovalPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(CONTINUOUS_MODE_PREF_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage quota/privacy failures
  }
}

export function clearApprovalQueueEntries(): void {
  try {
    window.sessionStorage.removeItem(CONTINUOUS_QUEUE_SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

export function saveApprovalQueueEntries(
  entries: readonly ApprovalQueueEntry[],
  userId?: string | null
): void {
  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) {
    clearApprovalQueueEntries();
    return;
  }
  try {
    const payload: StoredApprovalQueuePayload = {
      userId: normalizedUserId,
      entries: entries.slice(0, 100)
    };
    window.sessionStorage.setItem(CONTINUOUS_QUEUE_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function readApprovalQueueEntries(userId?: string | null): ApprovalQueueEntry[] {
  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) return [];
  try {
    const raw = window.sessionStorage.getItem(CONTINUOUS_QUEUE_SNAPSHOT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredApprovalQueuePayload>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      parsed.userId !== normalizedUserId ||
      !Array.isArray(parsed.entries)
    ) {
      return [];
    }
    return parsed.entries.filter(
      (item): item is ApprovalQueueEntry =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.targetPath === "string"
    );
  } catch {
    return [];
  }
}

export function normalizeQueuePath(path: string): string {
  const [pathname] = path.split("?");
  try {
    return decodeURIComponent(pathname || path).replace(/\/+$/u, "") || "/";
  } catch {
    return (pathname || path).replace(/\/+$/u, "") || "/";
  }
}

export function appendApprovalQueueQuery(targetPath: string): RouteLocationRaw {
  const [pathname, search] = targetPath.split("?");
  const params = new URLSearchParams(search ?? "");
  params.set(APPROVAL_QUEUE_QUERY_KEY, "1");
  const query: Record<string, string> = {};
  params.forEach((value, key) => {
    query[key] = value;
  });
  return { path: pathname || targetPath, query };
}

/**
 * Resolves live actionable pending approval entries from fresh server work-items,
 * excluding the current record path so stale or unauthorized items are never offered.
 */
export function resolveLiveNextApprovalQueue(
  pendingItems: readonly WorkItemReadModel[],
  currentRoutePath: string,
  userId?: string | null
): {
  remainingCount: number;
  nextItem: ApprovalQueueEntry | null;
  queue: ApprovalQueueEntry[];
} {
  const currentNorm = normalizeQueuePath(currentRoutePath);
  const liveActionable: ApprovalQueueEntry[] = pendingItems
    .filter((item) => item.canHandle && Boolean(item.targetPath))
    .map((item) => ({
      id: item.id,
      title: item.title,
      targetPath: item.targetPath,
      amountText: item.amountText
    }));

  const remaining = liveActionable.filter(
    (entry) => normalizeQueuePath(entry.targetPath) !== currentNorm
  );
  if (userId && userId.trim()) {
    saveApprovalQueueEntries(remaining, userId);
  } else {
    clearApprovalQueueEntries();
  }

  return {
    remainingCount: remaining.length,
    nextItem: remaining[0] ?? null,
    queue: remaining
  };
}
