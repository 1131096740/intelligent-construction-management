import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadCacheFetch } from "../api/read-cache";
import {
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

  it("refreshes local subscriber with debounce and broadcasts cross-tab on API mutation", async () => {
    const localRefresh = vi.fn();
    const otherTabRefresh = vi.fn();
    const otherUserRefresh = vi.fn();

    const stopLocal = installWorkItemsSync({
      getUserId: () => "u-1",
      onRefresh: localRefresh,
      debounceMs: 150
    });
    const stopOtherTab = installWorkItemsSync({
      getUserId: () => "u-1",
      onRefresh: otherTabRefresh,
      listenLocalMutations: false,
      listenBroadcast: true,
      debounceMs: 150
    });
    const stopOtherUser = installWorkItemsSync({
      getUserId: () => "u-2",
      onRefresh: otherUserRefresh,
      listenLocalMutations: false,
      listenBroadcast: true,
      debounceMs: 150
    });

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
    expect(otherTabRefresh).toHaveBeenCalledTimes(1);
    expect(otherTabRefresh).toHaveBeenCalledWith("broadcast", "/payments/p1/approval");
    expect(otherUserRefresh).not.toHaveBeenCalled();

    // Explicit broadcast helper also reaches peer tabs on the same channel
    broadcastWorkItemsMutated("u-1", "/settlements/s1/archive");
    vi.advanceTimersByTime(150);
    expect(otherTabRefresh).toHaveBeenCalledTimes(2);
    expect(FakeBroadcastChannel.channels.get(WORK_ITEMS_SYNC_CHANNEL)?.size).toBeGreaterThan(0);

    stopLocal();
    stopOtherTab();
    stopOtherUser();
  });
});
