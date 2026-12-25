import { onApiMutation } from "../api/read-cache";

export const WORK_ITEMS_SYNC_CHANNEL = "jg-work-items-sync";

export interface WorkItemsSyncMessage {
  type: "mutated";
  userId: string;
  senderId: string;
  pathname: string;
  at: number;
}

const IGNORED_MUTATION_PATH_PATTERNS: readonly RegExp[] = [
  /^\/auth\//i,
  /\/download(?:-ticket)?(?:$|\?)/i,
  /\/preview(?:$|\?)/i,
  /\/voucher-ticket(?:$|\?)/i,
  /\/export(?:\.xlsx)?(?:$|\?)/i,
  /\/excel-template(?:$|\?)/i,
  /\/bill\/export-xlsx(?:$|\?)/i
];

export function shouldTriggerWorkItemsSync(pathname: string): boolean {
  const clean = pathname.split("?", 1)[0]?.trim() ?? "";
  if (!clean) return false;
  return !IGNORED_MUTATION_PATH_PATTERNS.some((pattern) => pattern.test(clean));
}

function createSyncSenderId(): string {
  return `wi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Shared sender identity for the current browser tab so multiple listeners
 * (e.g. AdminLayout + ApprovalCenterPage + direct broadcastWorkItemsMutated)
 * never self-loop over BroadcastChannel within the same tab.
 */
export const TAB_SYNC_SENDER_ID = createSyncSenderId();

function openSyncChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  try {
    return new BroadcastChannel(WORK_ITEMS_SYNC_CHANNEL);
  } catch {
    return null;
  }
}

export function broadcastWorkItemsMutated(
  userId: string | null | undefined,
  pathname = "",
  senderId = TAB_SYNC_SENDER_ID
): void {
  if (!userId) return;
  const channel = openSyncChannel();
  if (!channel) return;
  try {
    const payload: WorkItemsSyncMessage = {
      type: "mutated",
      userId,
      senderId,
      pathname,
      at: Date.now()
    };
    channel.postMessage(payload);
  } catch {
    // Degrade silently when BroadcastChannel cannot post.
  } finally {
    try {
      channel.close();
    } catch {
      // Ignore close failure.
    }
  }
}

export interface InstallWorkItemsSyncOptions {
  getUserId: () => string | null | undefined;
  onRefresh: (source: "local" | "broadcast", pathname: string) => void;
  debounceMs?: number;
  listenLocalMutations?: boolean;
  listenBroadcast?: boolean;
  broadcastOnLocalMutation?: boolean;
  /** Optional override for multi-tab testing; defaults to the shared tab constant. */
  senderId?: string;
}

export function installWorkItemsSync(options: InstallWorkItemsSyncOptions): () => void {
  const {
    getUserId,
    onRefresh,
    debounceMs = 150,
    listenLocalMutations = true,
    listenBroadcast = true,
    broadcastOnLocalMutation = true,
    senderId = TAB_SYNC_SENDER_ID
  } = options;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingSource: "local" | "broadcast" = "local";
  let pendingPathname = "";
  let disposed = false;

  const scheduleRefresh = (source: "local" | "broadcast", pathname: string) => {
    if (disposed) return;
    pendingSource = source;
    pendingPathname = pathname;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      onRefresh(pendingSource, pendingPathname);
    }, debounceMs);
  };

  let stopMutationListener: (() => void) | null = null;
  if (listenLocalMutations) {
    stopMutationListener = onApiMutation((pathname) => {
      if (!shouldTriggerWorkItemsSync(pathname)) return;
      const userId = getUserId();
      if (!userId) return;
      if (broadcastOnLocalMutation) {
        broadcastWorkItemsMutated(userId, pathname, senderId);
      }
      scheduleRefresh("local", pathname);
    });
  }

  let channel: BroadcastChannel | null = null;
  if (listenBroadcast) {
    channel = openSyncChannel();
    if (channel) {
      channel.onmessage = (event: MessageEvent) => {
        const message = event.data as Partial<WorkItemsSyncMessage> | null;
        if (!message || typeof message !== "object" || message.type !== "mutated") return;
        if (message.senderId === senderId) return;
        const currentUserId = getUserId();
        if (!currentUserId || message.userId !== currentUserId) return;
        scheduleRefresh("broadcast", typeof message.pathname === "string" ? message.pathname : "");
      };
    }
  }

  return () => {
    disposed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    stopMutationListener?.();
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore close failure.
      }
      channel = null;
    }
  };
}
