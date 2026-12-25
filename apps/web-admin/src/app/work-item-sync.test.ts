import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadCacheFetch } from "../api/read-cache";
import {
  TAB_SYNC_SENDER_ID,
  WORK_ITEMS_SYNC_CHANNEL,
  broadcastWorkItemsMutated,
  installWorkItemsSync,
  shouldTriggerWorkItemsSync
} from "./work-item-sync";

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;

  constructor(readonly name: string) {
    const set = FakeBroadcastChannel.channels.get(name) ?? new Set();
    set.add(this);
    FakeBroadcastChannel.channels.set(name, set);
  }

  postMessage(data: unknown) {
    const peers = FakeBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer !== this && !peer.closed) {
        peer.onmessage?.({ data } as MessageEvent);
      }
    }
  }

  close() {
    this.closed = true;
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }

  static reset() {
    FakeBroadcastChannel.channels.clear();
  }
}

describe("work-item-sync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeBroadcastChannel.reset();
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeBroadcastChannel.reset();
  });

  it("filters out auth and download/preview mutations while allowing business mutations", () => {
    expect(shouldTriggerWorkItemsSync("/approvals/a1/approve")).toBe(true);
    expect(shouldTriggerWorkItemsSync("/contract-takeovers/simple/t1/cashier-submit")).toBe(true);
    expect(shouldTriggerWorkItemsSync("/payments/p1/approval")).toBe(true);
    expect(shouldTriggerWorkItemsSync("/auth/refresh")).toBe(false);
    expect(shouldTriggerWorkItemsSync("/private-files/f1/download-ticket")).toBe(false);
    expect(shouldTriggerWorkItemsSync("/contracts/c1/export.xlsx")).toBe(false);
  });

  it("prevents same-tab BroadcastChannel self-loop while still broadcasting cross-tab on API mutation", async () => {
    const localRefresh = vi.fn();
    const sameTabPeerRefresh = vi.fn();
    const otherTabRefresh = vi.fn();
    const otherUserRefresh = vi.fn();

    const stopLocal = installWorkItemsSync({
      getUserId: () => "u-1",
      onRefresh: localRefresh,
      debounceMs: 150
    });
    // Another listener in the SAME tab (e.g. ApprovalCenterPage alongside AdminLayout)
    const stopSameTabPeer = installWorkItemsSync({
      getUserId: () => "u-1",
      onRefresh: sameTabPeerRefresh,
      listenLocalMutations: false,
      listenBroadcast: true,
      debounceMs: 150
    });
    // A listener in ANOTHER browser tab (different senderId)
    const stopOtherTab = installWorkItemsSync({
      getUserId: () => "u-1",
      onRefresh: otherTabRefresh,
      listenLocalMutations: false,
      listenBroadcast: true,
      senderId: "other-tab-sender",
      debounceMs: 150
    });
    const stopOtherUser = installWorkItemsSync({
      getUserId: () => "u-2",
      onRefresh: otherUserRefresh,
      listenLocalMutations: false,
      listenBroadcast: true,
      senderId: "other-user-tab-sender",
      debounceMs: 150
    });

    expect(TAB_SYNC_SENDER_ID).toBeTruthy();

    const cachedFetch = createReadCacheFetch(
      vi.fn().mockResolvedValue(new Response("{}", { status: 200 })),
      () => "u-1",
      { getTransportIdentity: () => "sync-test" }
    );
    await cachedFetch("/payments/p1/approval", { method: "POST" });

    expect(localRefresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);

    expect(localRefresh).toHaveBeenCalledTimes(1);
    expect(localRefresh).toHaveBeenCalledWith("local", "/payments/p1/approval");
    // Same-tab BroadcastChannel listener MUST NOT self-loop on TAB_SYNC_SENDER_ID
    expect(sameTabPeerRefresh).not.toHaveBeenCalled();
    expect(otherTabRefresh).toHaveBeenCalledTimes(1);
    expect(otherTabRefresh).toHaveBeenCalledWith("broadcast", "/payments/p1/approval");
    expect(otherUserRefresh).not.toHaveBeenCalled();

    // Direct broadcast helper in same tab also does NOT loop back into same-tab listeners,
    // while still reaching other browser tabs.
    broadcastWorkItemsMutated("u-1", "/settlements/s1/archive");
    vi.advanceTimersByTime(150);
    expect(localRefresh).toHaveBeenCalledTimes(1);
    expect(sameTabPeerRefresh).not.toHaveBeenCalled();
    expect(otherTabRefresh).toHaveBeenCalledTimes(2);
    expect(FakeBroadcastChannel.channels.get(WORK_ITEMS_SYNC_CHANNEL)?.size).toBeGreaterThan(0);

    stopLocal();
    stopSameTabPeer();
    stopOtherTab();
    stopOtherUser();
  });
});
