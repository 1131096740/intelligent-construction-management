import { SENSITIVE_ACTION_ERROR_CODES } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "./reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationFailureType } from "vue-router";
import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.types";
import { CoreFlowApiError } from "../api/core-flow-http.helpers";
import { useAuthStore } from "../auth/auth.store";
import {
  LEGACY_CONTINUOUS_MODE_PREF_KEY,
  notifyApprovalDownloadActivity,
  readContinuousApprovalSession
} from "../lib/approval-queue";
import { registerApprovalDraftHandler } from "../lib/use-unsaved-changes-guard";

const mockFetchWorkItems = vi.fn<(arg?: unknown) => Promise<WorkItemsReadModel>>();

vi.mock("../api/core-flow-read.api", () => ({
  fetchWorkItems: (arg?: unknown) => mockFetchWorkItems(arg)
}));

import {
  CONTINUOUS_APPROVAL_COUNTDOWN_MS,
  useContinuousApprovalStore
} from "./continuous-approval.store";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null
  };
}

function makeItem(overrides: Partial<WorkItemReadModel>): WorkItemReadModel {
  const id = overrides.id ?? "approval:inst-1";
  const businessId = overrides.businessId ?? id;
  return {
    id,
    type: "approval",
    businessType: "payment_request",
    businessId,
    title: "钢筋进度款付款审批",
    summary: "钢筋进度款付款审批",
    businessCode: "FK-2026-001",
    projectName: "昆明示范项目",
    amountText: "¥50,000.00",
    currentNode: "财务总监审批",
    dutyStepKey: "node:0",
    nodeIndex: 0,
    stayedText: "2 小时",
    nextAction: "审批",
    targetPath: `/付款管理/${businessId}`,
    tone: "warning",
    canHandle: true,
    ...overrides
  };
}

function workItemsResponse(pendingApproval: WorkItemReadModel[]): WorkItemsReadModel {
  return {
    generatedAt: "2026-12-25T08:00:00.000Z",
    visibleProjectCount: 1,
    queues: { pending: [], blocked: [], started: [], drafts: [] },
    approvalCenter: {
      pendingApproval,
      startedByMe: [],
      handledByMe: []
    }
  };
}

function createMockRouter() {
  return {
    push: vi.fn().mockResolvedValue(undefined),
    replace: vi.fn().mockResolvedValue(undefined)
  };
}

describe("useContinuousApprovalStore", () => {
  let local: Storage;
  let session: Storage;
  let scrollResetSpy: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    setActiveStoreRegistry(createStoreRegistry());
    local = memoryStorage();
    session = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("document", { hidden: false, querySelector: vi.fn(() => null) });
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session, scrollTo: vi.fn() });
    mockFetchWorkItems.mockReset();
    scrollResetSpy = vi.fn<() => void>();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("locks filtered order without 100-item truncation, excludes contract_layout_template, and never inserts new incoming items mid-batch", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    // 105 items + 1 excluded contract_layout_template
    const batchItems = [
      ...Array.from({ length: 105 }, (_, idx) =>
        makeItem({
          id: `approval:inst-${idx + 1}`,
          businessId: `pr-${idx + 1}`,
          title: `单据-${idx + 1}`,
          summary: `单据-${idx + 1}`,
          targetPath: `/付款管理/pr-${idx + 1}`
        })
      ),
      makeItem({
        id: "layout:tpl-1",
        businessType: "contract_layout_template",
        targetPath: "/合同模板库"
      })
    ];

    const started = await store.startBatch({
      items: batchItems,
      userId: "user-1",
      filterSummary: "当前筛选（项目：昆明示范项目）",
      router
    });

    expect(started).toBe(true);
    expect(store.totalCount).toBe(105);
    expect(store.entries.some((e) => e.businessType === "contract_layout_template")).toBe(false);
    expect(readContinuousApprovalSession("user-1")?.entries.length).toBe(105);
    expect(scrollResetSpy).toHaveBeenCalledTimes(1);

    // Complete item 1 while a brand-new item 999 arrives on the server
    const serverPending = [
      makeItem({
        id: "approval:inst-999",
        businessId: "pr-999",
        title: "中途新进紧急单",
        summary: "中途新进紧急单",
        targetPath: "/付款管理/pr-999"
      }),
      ...batchItems.slice(1, 105)
    ];
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse(serverPending));

    await store.notifyActionCompleted({ workItemId: "approval:inst-1" });
    expect(mockFetchWorkItems).toHaveBeenCalledWith({ fresh: true });
    // Mid-batch new item MUST NOT cut in line before locked item 2
    expect(store.totalCount).toBe(105);
    expect(store.countdownTarget?.id).toBe("approval:inst-2");
  });

  it("handles 2.5s countdown auto-jump, cancel (留在本页), drawer pause, hidden pause, download cancel, and screen-lock cancel", async () => {
    expect(CONTINUOUS_APPROVAL_COUNTDOWN_MS).toBe(2500);
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", title: "单据2", summary: "单据2", targetPath: "/付款管理/pr-2" }),
      makeItem({ id: "wi-3", title: "单据3", summary: "单据3", targetPath: "/付款管理/pr-3" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    router.push.mockClear();
    scrollResetSpy.mockClear();

    // 1. Normal 2.5s auto-jump
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!, items[2]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-2");

    // Advance 2499ms -> not jumped yet
    await vi.advanceTimersByTimeAsync(CONTINUOUS_APPROVAL_COUNTDOWN_MS - 1);
    expect(router.push).not.toHaveBeenCalled();

    // Advance last 1ms -> auto-jumps to wi-2 and resets scroll top
    await vi.advanceTimersByTimeAsync(1);
    expect(router.push).toHaveBeenCalledWith({
      path: "/付款管理/pr-2",
      query: { approvalQueue: "1" }
    });
    expect(store.currentId).toBe("wi-2");
    expect(store.phase).toBe("reviewing");
    expect(scrollResetSpy).toHaveBeenCalledTimes(1);

    // 2. Open drawer pauses countdown; closing does not auto-jump; download cancels countdown
    router.push.mockClear();
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[2]!]));
    await store.notifyActionCompleted({ workItemId: "wi-2" });
    expect(store.phase).toBe("countdown");

    store.openDrawer();
    expect(store.countdownPaused).toBe(true);
    expect(store.countdownPauseReason).toContain("队列清单");
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();

    // Resume then trigger document.hidden -> pauses again
    store.closeDrawer();
    store.resumeCountdown();
    expect(store.countdownPaused).toBe(false);
    store.handleVisibilityChange(true);
    expect(store.countdownPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();

    // Resume then trigger download activity -> cancels countdown and lands in viewing_completed (wi-2 is completed)
    store.resumeCountdown();
    notifyApprovalDownloadActivity();
    expect(store.phase).toBe("viewing_completed");
    expect(store.viewingEntryId).toBe("wi-2");
    expect(store.countdownTarget).toBeNull();
    expect(store.statusMessage).toContain("下载");

    // Screen lock / session expired cancels active countdown
    store.startCountdown(items[2]! as never);
    expect(store.phase).toBe("countdown");
    store.handleScreenLockOrSessionExpired();
    expect(store.phase).toBe("viewing_completed");
    expect(store.countdownTarget).toBeNull();
  });

  it("stays on current record for dual-role next step (same id dutyStepKey change OR same businessType+businessId)", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const item1 = makeItem({
      id: "approval:inst-1",
      businessType: "contract_version",
      businessId: "cv-1",
      currentNode: "合同主管审批",
      dutyStepKey: "node:1",
      nodeIndex: 1,
      targetPath: "/合同管理/c-1"
    });
    const item2 = makeItem({
      id: "approval:inst-2",
      businessType: "payment_request",
      businessId: "pr-2",
      targetPath: "/付款管理/pr-2"
    });

    await store.startBatch({ items: [item1, item2], userId: "user-1", router });
    router.push.mockClear();

    // Step 1 -> Step 2 on same workItem.id with new dutyStepKey
    mockFetchWorkItems.mockResolvedValueOnce(
      workItemsResponse([
        makeItem({
          ...item1,
          currentNode: "副总经理审批",
          dutyStepKey: "node:2",
          nodeIndex: 2
        }),
        item2
      ])
    );

    await store.notifyActionCompleted({
      businessType: "contract_version",
      businessId: "cv-1",
      workItemId: "approval:inst-1"
    });

    expect(store.phase).toBe("same_record_next");
    expect(store.sameRecordNextNodeLabel).toBe("副总经理审批");
    expect(store.statusMessage).toContain("本单下一节点仍需您继续办理（副总经理审批）");
    expect(store.currentId).toBe("approval:inst-1");
    expect(store.currentEntry?.dutyStepKey).toBe("node:2");
    expect(store.handledCount).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(router.push).not.toHaveBeenCalled();

    // Stage transition (different workItem.id, same businessType + businessId: approval -> archive)
    mockFetchWorkItems.mockResolvedValueOnce(
      workItemsResponse([
        makeItem({
          id: "archive:cv-1",
          type: "archive",
          businessType: "contract_version",
          businessId: "cv-1",
          currentNode: "归档确认",
          dutyStepKey: "archive:confirm",
          targetPath: "/合同管理/c-1"
        }),
        item2
      ])
    );

    await store.notifyActionCompleted({
      businessType: "contract_version",
      businessId: "cv-1"
    });
    expect(store.phase).toBe("same_record_next");
    expect(store.currentId).toBe("archive:cv-1");
    expect(store.sameRecordNextNodeLabel).toBe("归档确认");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("never shows green completion on network failure (P0-3) and recovers via retryVerification", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    mockFetchWorkItems.mockRejectedValueOnce(new Error("网络请求超时"));
    await store.notifyActionCompleted({ workItemId: "wi-1" });

    expect(store.phase).toBe("error");
    expect(store.errorMessage).toContain("网络请求超时");
    expect(store.handledCount).toBe(0);

    // Retry succeeds -> proceeds to 2.5s countdown
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    await store.retryVerification();
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-2");
  });

  it("prunes externally handled/withdrawn items in one pass with merged notice and jumps straight to first valid item", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" }),
      makeItem({ id: "wi-3", targetPath: "/付款管理/pr-3" }),
      makeItem({ id: "wi-4", targetPath: "/付款管理/pr-4" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    // wi-2 and wi-3 were already approved/withdrawn by others; only wi-4 remains
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[3]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });

    expect(store.autoSkippedCount).toBe(2);
    expect(store.statusMessage).toBe("已自动跳过 2 条已被他人办理或撤回的待办");
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-4");
  });

  it("handles skip-to-deferred boundaries without infinite loops and force-refreshes before reviewing deferred items", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", title: "第一单", summary: "第一单", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", title: "第二单", summary: "第二单", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    router.push.mockClear();

    // Skip wi-1 -> moves to tail with status deferred, navigates to wi-2
    const skipped1 = await store.skipCurrentToDeferred({ router });
    expect(skipped1).toBe(true);
    expect(store.currentId).toBe("wi-2");
    expect(store.deferredEntries.map((e) => e.id)).toEqual(["wi-1"]);
    expect(store.entries.at(-1)?.id).toBe("wi-1");

    // Skip last remaining item wi-2 -> enters deferred_summary (NO infinite loop!)
    router.push.mockClear();
    const skipped2 = await store.skipCurrentToDeferred({ router });
    expect(skipped2).toBe(true);
    expect(store.phase).toBe("deferred_summary");
    expect(store.deferredEntries.map((e) => e.id)).toEqual(["wi-1", "wi-2"]);
    expect(router.push).not.toHaveBeenCalled();

    // Reviewing deferred items force-refreshes ?fresh=1 and filters out wi-1 (handled by someone else)
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    const resumed = await store.startDeferredReview({ router });
    expect(resumed).toBe(true);
    expect(mockFetchWorkItems).toHaveBeenCalledWith({ fresh: true });
    expect(store.autoSkippedCount).toBe(1);
    expect(store.currentId).toBe("wi-2");
    expect(store.phase).toBe("reviewing");
    expect(router.push).toHaveBeenCalledWith({
      path: "/付款管理/pr-2",
      query: { approvalQueue: "1" }
    });
  });

  it("supports browser back to completed item without auto-jumping, and strips approvalQueue on copied links with no session", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    // Copied link into brand-new tab with empty sessionStorage -> strips approvalQueue silently
    await store.syncWithRoute({
      path: "/付款管理/pr-9",
      fullPath: "/付款管理/pr-9?tab=files&approvalQueue=1",
      query: { tab: "files", approvalQueue: "1" },
      userId: "user-1",
      router
    });
    expect(router.replace).toHaveBeenCalledWith({
      path: "/付款管理/pr-9",
      query: { tab: "files" }
    });
    expect(store.active).toBe(false);

    // Active batch: finish wi-1 -> go to wi-2 -> browser back to wi-1
    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });
    await vi.advanceTimersByTimeAsync(CONTINUOUS_APPROVAL_COUNTDOWN_MS);
    expect(store.currentId).toBe("wi-2");

    router.push.mockClear();
    await store.syncWithRoute({
      path: "/付款管理/pr-1",
      fullPath: "/付款管理/pr-1?approvalQueue=1",
      query: { approvalQueue: "1" },
      userId: "user-1",
      router
    });
    expect(store.phase).toBe("viewing_completed");
    expect(store.nextActionableIndex1Based).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("coordinates with unsaved approval drafts and only advances cursor after router.push succeeds", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    let draftDirty = true;
    const discardSpy = vi.fn(() => {
      draftDirty = false;
    });
    const unregister = registerApprovalDraftHandler({
      isDirty: () => draftDirty,
      discard: discardSpy
    });

    // User cancels leave confirmation -> stays on wi-1, cursor untouched
    const cancelSkip = await store.skipCurrentToDeferred({
      router,
      confirmLeave: async () => false
    });
    expect(cancelSkip).toBe(false);
    expect(store.currentId).toBe("wi-1");
    expect(discardSpy).not.toHaveBeenCalled();

    // User confirms, but router.push returns an aborted NavigationFailure -> cursor MUST NOT advance
    router.push.mockResolvedValueOnce({ type: NavigationFailureType.aborted });
    const abortedSkip = await store.skipCurrentToDeferred({
      router,
      confirmLeave: async () => true
    });
    expect(abortedSkip).toBe(false);
    expect(store.currentId).toBe("wi-1");
    expect(store.entries[0]?.status).toBe("pending");

    // Router succeeds -> draft discarded and cursor advances to wi-2
    draftDirty = true;
    router.push.mockResolvedValueOnce(undefined);
    const okSkip = await store.skipCurrentToDeferred({
      router,
      confirmLeave: async () => true
    });
    expect(okSkip).toBe(true);
    expect(discardSpy).toHaveBeenCalled();
    expect(store.currentId).toBe("wi-2");

    unregister();
  });

  it("handles handleActionErrorAndCheckStolen accurately (400/403/409 checks ?fresh=1, stays on real validation error, skips only when stolen)", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    // 1. 400 wrong password while wi-1 is STILL in user's fresh pending list -> stay on page & report original error
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse(items));
    const passwordErr = new CoreFlowApiError("当前密码不正确", 400, "INVALID_PASSWORD");
    const stayResult = await store.handleActionErrorAndCheckStolen(passwordErr);
    expect(stayResult.handledAsStolen).toBe(false);
    expect(stayResult.errorMessage).toContain("当前密码不正确");
    expect(store.phase).toBe("reviewing");
    expect(store.currentId).toBe("wi-1");

    // 2. 409 conflict and wi-1 is GONE from fresh pending -> auto-skip and start 2.5s countdown to wi-2
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    const conflictErr = new CoreFlowApiError("节点已被他人审批", 409, "CONFLICT");
    const stolenResult = await store.handleActionErrorAndCheckStolen(conflictErr);
    expect(stolenResult.handledAsStolen).toBe(true);
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-2");

    // 3. 500 server error -> does NOT call fetchWorkItems or skip
    mockFetchWorkItems.mockClear();
    const serverErr = new CoreFlowApiError("服务异常", 500, "INTERNAL");
    const errResult = await store.handleActionErrorAndCheckStolen(serverErr);
    expect(errResult.handledAsStolen).toBe(false);
    expect(mockFetchWorkItems).not.toHaveBeenCalled();
  });

  it("offers continueRemainingGlobalBatch after filtered batch finishes and cleans up on auth logout", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const filteredItem = makeItem({ id: "wi-a", targetPath: "/付款管理/pr-a" });
    const otherProjectItem = makeItem({
      id: "wi-b",
      title: "其他项目待办",
      summary: "其他项目待办",
      targetPath: "/付款管理/pr-b"
    });
    await store.startBatch({
      items: [filteredItem],
      userId: "user-1",
      filterSummary: "当前筛选（项目：A）",
      router
    });

    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([otherProjectItem]));
    await store.notifyActionCompleted({ workItemId: "wi-a" });

    expect(store.phase).toBe("completed");
    expect(store.remainingGlobalCount).toBe(1);

    const continued = await store.continueRemainingGlobalBatch({ router });
    expect(continued).toBe(true);
    expect(store.entries.map((e) => e.id)).toEqual(["wi-b"]);
    expect(store.filterSummary).toBe("");

    // Auth clearSession wipes Pinia store, sessionStorage, and legacy localStorage pref
    local.setItem(LEGACY_CONTINUOUS_MODE_PREF_KEY, "1");
    const auth = useAuthStore();
    auth.clearSession();
    expect(store.active).toBe(false);
    expect(store.entries).toEqual([]);
    expect(readContinuousApprovalSession("user-1")).toBeNull();
    expect(local.getItem(LEGACY_CONTINUOUS_MODE_PREF_KEY)).toBeNull();
  });

  it("P0-2: switches to existing parallel/multi-duty queue slot without duplicating entry IDs or false external skip", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const duty0 = makeItem({
      id: "company_transfer:ct-1:0",
      businessType: "company_transfer",
      businessId: "ct-1",
      actionGroup: "approval",
      nodeIndex: 0,
      dutyStepKey: "company_transfer:ct-1:0:pending_approval",
      currentNode: "财务主管审批",
      targetPath: "/公司互转台账?transferId=ct-1"
    });
    const duty1 = makeItem({
      id: "company_transfer:ct-1:1",
      businessType: "company_transfer",
      businessId: "ct-1",
      actionGroup: "approval",
      nodeIndex: 1,
      dutyStepKey: "company_transfer:ct-1:1:pending_approval",
      currentNode: "总经理审批",
      targetPath: "/公司互转台账?transferId=ct-1"
    });
    const nextOther = makeItem({
      id: "wi-other",
      businessType: "payment_request",
      businessId: "pr-other",
      actionGroup: "approval",
      targetPath: "/付款管理/pr-other"
    });

    await store.startBatch({ items: [duty0, duty1, nextOther], userId: "user-1", router });

    // Approve duty0 -> duty1 already exists in entries[1]: mark duty0 completed, move currentId to duty1, zero duplicate IDs
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([duty1, nextOther]));
    await store.notifyActionCompleted({
      workItemId: "company_transfer:ct-1:0",
      businessType: "company_transfer",
      businessId: "ct-1"
    });

    expect(store.phase).toBe("same_record_next");
    expect(store.currentId).toBe("company_transfer:ct-1:1");
    const ids = store.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(store.entries.find((entry) => entry.id === "company_transfer:ct-1:0")?.status).toBe("completed");
    expect(store.entries.find((entry) => entry.id === "company_transfer:ct-1:1")?.status).toBe("pending");

    // Approve duty1 -> transitions cleanly to wi-other with ZERO false skipped_external
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([nextOther]));
    await store.notifyActionCompleted({
      workItemId: "company_transfer:ct-1:1",
      businessType: "company_transfer",
      businessId: "ct-1"
    });

    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-other");
    expect(store.autoSkippedCount).toBe(0);
    expect(store.entries.filter((entry) => entry.status === "skipped_external")).toHaveLength(0);
  });

  it("P1-2: does not pull an out-of-batch different actionGroup item on same (businessType, businessId)", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const approvalItem = makeItem({
      id: "approval:ap-c1",
      businessType: "contract_version",
      businessId: "cv-1",
      actionGroup: "approval",
      currentNode: "合同主管审批",
      targetPath: "/合同管理/HT-001"
    });
    const nextApprovalItem = makeItem({
      id: "approval:ap-c2",
      businessType: "contract_version",
      businessId: "cv-2",
      actionGroup: "approval",
      targetPath: "/合同管理/HT-002"
    });
    const outOfFilterReviewItem = makeItem({
      id: "contract-archive:cv-1",
      businessType: "contract_version",
      businessId: "cv-1",
      actionGroup: "review",
      currentNode: "合同主管归档确认",
      targetPath: "/合同管理/HT-001"
    });

    await store.startBatch({
      items: [approvalItem, nextApprovalItem],
      userId: "user-1",
      filterSummary: "仅待审批",
      router
    });

    mockFetchWorkItems.mockResolvedValueOnce(
      workItemsResponse([outOfFilterReviewItem, nextApprovalItem])
    );
    await store.notifyActionCompleted({
      workItemId: "approval:ap-c1",
      businessType: "contract_version",
      businessId: "cv-1"
    });

    // Must advance to nextApprovalItem rather than pulling out-of-filter review item
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("approval:ap-c2");
  });

  it("drops stale async completion results after jumpToEntry, skipCurrentToDeferred, syncWithRoute switch, cancelCountdown, and exitBatch", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", title: "单据1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", title: "单据2", targetPath: "/付款管理/pr-2" }),
      makeItem({ id: "wi-3", title: "单据3", targetPath: "/付款管理/pr-3" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    // 1. Slow notifyActionCompleted on wi-1 is invalidated by jumpToEntry(wi-3)
    let resolveSlowFetch!: (val: WorkItemsReadModel) => void;
    mockFetchWorkItems.mockImplementationOnce(
      () => new Promise<WorkItemsReadModel>((resolve) => { resolveSlowFetch = resolve; })
    );
    const completionPromise = store.notifyActionCompleted({ workItemId: "wi-1" });
    expect(store.phase).toBe("checking");

    const jumped = await store.jumpToEntry("wi-3", { router });
    expect(jumped).toBe(true);
    expect(store.currentId).toBe("wi-3");
    expect(store.phase).toBe("reviewing");

    resolveSlowFetch(workItemsResponse([items[1]!, items[2]!]));
    await completionPromise;
    // Stale completion MUST NOT override wi-3 or start countdown
    expect(store.currentId).toBe("wi-3");
    expect(store.phase).toBe("reviewing");
    expect(store.countdownTarget).toBeNull();

    // 2. Slow notifyActionCompleted on wi-3 is invalidated by external syncWithRoute switch to wi-2
    mockFetchWorkItems.mockImplementationOnce(
      () => new Promise<WorkItemsReadModel>((resolve) => { resolveSlowFetch = resolve; })
    );
    const completion2 = store.notifyActionCompleted({ workItemId: "wi-3" });
    await store.syncWithRoute({
      path: "/付款管理/pr-2",
      fullPath: "/付款管理/pr-2?approvalQueue=1",
      query: { approvalQueue: "1" },
      userId: "user-1",
      router
    });
    expect(store.currentId).toBe("wi-2");
    expect(store.phase).toBe("reviewing");

    resolveSlowFetch(workItemsResponse([items[1]!]));
    await completion2;
    expect(store.currentId).toBe("wi-2");
    expect(store.phase).toBe("reviewing");
    expect(store.countdownTarget).toBeNull();

    // 3. Slow notifyActionCompleted on wi-2 is invalidated by skipCurrentToDeferred
    mockFetchWorkItems.mockImplementationOnce(
      () => new Promise<WorkItemsReadModel>((resolve) => { resolveSlowFetch = resolve; })
    );
    const completion3 = store.notifyActionCompleted({ workItemId: "wi-2" });
    // Restore phase to reviewing so skipCurrentToDeferred can run (or check canSkipCurrent during checking is false; test stolen check instead)
    resolveSlowFetch(workItemsResponse([items[0]!, items[1]!, items[2]!]));
    await completion3;

    // Reset to clean batch for skipCurrentToDeferred invalidating handleActionErrorAndCheckStolen
    await store.startBatch({ items, userId: "user-1", router });
    mockFetchWorkItems.mockImplementationOnce(
      () => new Promise<WorkItemsReadModel>((resolve) => { resolveSlowFetch = resolve; })
    );
    const stolenCheck = store.handleActionErrorAndCheckStolen(
      new CoreFlowApiError("已被审批", 409, "CONFLICT")
    );
    const skipped = await store.skipCurrentToDeferred({ router });
    expect(skipped).toBe(true);
    expect(store.currentId).toBe("wi-2");

    resolveSlowFetch(workItemsResponse([items[1]!, items[2]!]));
    const stolenRes = await stolenCheck;
    expect(stolenRes.handledAsStolen).toBe(false);
    expect(store.currentId).toBe("wi-2");
    expect(store.phase).toBe("reviewing");

    // 4. Slow handleActionErrorAndCheckStolen is invalidated by exitBatch
    mockFetchWorkItems.mockImplementationOnce(
      () => new Promise<WorkItemsReadModel>((resolve) => { resolveSlowFetch = resolve; })
    );
    const stolenCheck2 = store.handleActionErrorAndCheckStolen(
      new CoreFlowApiError("已被审批", 409, "CONFLICT")
    );
    await store.exitBatch({ router });
    expect(store.active).toBe(false);
    resolveSlowFetch(workItemsResponse([items[2]!]));
    const stolenRes2 = await stolenCheck2;
    expect(stolenRes2.handledAsStolen).toBe(false);
    expect(store.active).toBe(false);
  });

  it("guards goToCountdownTargetNow with navigating mutex and lets cancelCountdown abort an in-flight jump", async () => {
    const store = useContinuousApprovalStore();
    let resolvePush!: () => void;
    const router = {
      push: vi.fn(() => new Promise<undefined>((resolve) => { resolvePush = () => resolve(undefined); })),
      replace: vi.fn().mockResolvedValue(undefined)
    };
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    const startP = store.startBatch({ items, userId: "user-1", router });
    resolvePush();
    await startP;
    router.push.mockClear();

    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });
    expect(store.phase).toBe("countdown");

    // Double-click goToCountdownTargetNow -> only 1 router.push executes
    const p1 = store.goToCountdownTargetNow();
    const p2 = store.goToCountdownTargetNow();
    expect(router.push).toHaveBeenCalledTimes(1);
    await expect(p2).resolves.toBe(false);

    // Clicking "留在本页" (cancelCountdown) while router.push is still pending aborts post-push state transition
    // and keeps completed wi-1 in viewing_completed so the "前往下一条" CTA stays visible
    store.cancelCountdown("已留在本页");
    expect(store.phase).toBe("viewing_completed");
    expect(store.viewingEntryId).toBe("wi-1");
    expect(store.countdownTarget).toBeNull();

    resolvePush();
    await expect(p1).resolves.toBe(false);
    expect(store.currentId).toBe("wi-1");
    expect(store.phase).toBe("viewing_completed");
  });

  it("holds countdown while modal is open via acquireModalCountdownHold, short-circuits password errors without fresh fetch, and refreshes stale pause copy on closeDrawer", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", targetPath: "/付款管理/pr-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    router.push.mockClear();

    // 1. Password field error codes short-circuit immediately without calling fetchWorkItems
    for (const code of [
      SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD,
      SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_TOO_LONG,
      SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_RATE_LIMITED
    ]) {
      mockFetchWorkItems.mockClear();
      const err = new CoreFlowApiError("当前登录密码不正确", 400, code);
      const res = await store.handleActionErrorAndCheckStolen(err);
      expect(res.handledAsStolen).toBe(false);
      expect(mockFetchWorkItems).not.toHaveBeenCalled();
    }

    // 2. Modal countdown hold pauses active countdown and blocks jump until released
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });
    expect(store.phase).toBe("countdown");
    expect(store.countdownPaused).toBe(false);

    const releaseModal1 = store.acquireModalCountdownHold("正在填写自审确认密码");
    expect(store.countdownPaused).toBe(true);
    expect(store.countdownPauseReason).toBe("正在填写自审确认密码");

    // Trying to resume or jump while modal hold is active is blocked
    store.resumeCountdown();
    expect(store.countdownPaused).toBe(true);
    await expect(store.goToCountdownTargetNow()).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();

    // Nested modal hold + idempotent release
    const releaseModal2 = store.acquireModalCountdownHold("正在二次确认");
    releaseModal1();
    releaseModal1(); // Idempotent
    expect(store.countdownPauseReason).toBe("正在二次确认");
    await expect(store.goToCountdownTargetNow()).resolves.toBe(false);

    releaseModal2();
    expect(store.countdownPauseReason).not.toContain("正在二次确认");

    // Once all holds are released, goToCountdownTargetNow works cleanly
    await expect(store.goToCountdownTargetNow()).resolves.toBe(true);
    expect(store.currentId).toBe("wi-2");

    // 3. closeDrawer clears stale "已打开队列清单" pause copy without auto-jumping
    store.startCountdown(store.entries[0]!);
    store.openDrawer();
    expect(store.countdownPauseReason).toContain("已打开队列清单");
    store.closeDrawer();
    expect(store.countdownPaused).toBe(true);
    expect(store.countdownPauseReason).not.toContain("已打开队列清单");
    router.push.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("cancels countdown immediately and advances to next pending (or deferred_summary / completed) when cross-tab mutation marks countdownTarget skipped_external", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "wi-1", targetPath: "/付款管理/pr-1" }),
      makeItem({ id: "wi-2", title: "单据2", targetPath: "/付款管理/pr-2" }),
      makeItem({ id: "wi-3", title: "单据3", targetPath: "/付款管理/pr-3" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    router.push.mockClear();

    // Complete wi-1 -> starts countdown targeting wi-2
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!, items[2]!]));
    await store.notifyActionCompleted({ workItemId: "wi-1" });
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-2");

    // Halfway through countdown, another tab handles wi-2 -> cross-tab sync runs
    await vi.advanceTimersByTimeAsync(1000);
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[2]!]));
    await store.handleCrossTabWorkItemsMutated();

    expect(store.entries.find((e) => e.id === "wi-2")?.status).toBe("skipped_external");
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-3");

    // Advance past old timer -> MUST NOT jump to wi-2; jumps straight to wi-3!
    await vi.advanceTimersByTimeAsync(CONTINUOUS_APPROVAL_COUNTDOWN_MS);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({
      path: "/付款管理/pr-3",
      query: { approvalQueue: "1" }
    });
    expect(store.currentId).toBe("wi-3");

    // Scenario B: countdown targeting last pending item, while another item is deferred (still live) -> transitions to deferred_summary
    router.push.mockClear();
    const itemsB = [
      makeItem({ id: "b-1", targetPath: "/付款管理/b-1" }),
      makeItem({ id: "b-2", targetPath: "/付款管理/b-2" }),
      makeItem({ id: "b-3", targetPath: "/付款管理/b-3" })
    ];
    await store.startBatch({ items: itemsB, userId: "user-1", router });
    router.push.mockClear();
    // Defer b-1 -> now on b-2
    await store.skipCurrentToDeferred({ router });
    router.push.mockClear();
    // Complete b-2 -> countdown targeting b-3
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([itemsB[0]!, itemsB[2]!]));
    await store.notifyActionCompleted({ workItemId: "b-2" });
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("b-3");

    // Cross-tab handles b-3 while deferred b-1 is still live -> deferred_summary, no jump!
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([itemsB[0]!]));
    await store.handleCrossTabWorkItemsMutated();
    expect(store.phase).toBe("deferred_summary");
    expect(store.countdownTarget).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(router.push).not.toHaveBeenCalled();

    // Cross-tab also handles deferred b-1 -> completed!
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([]));
    await store.handleCrossTabWorkItemsMutated();
    expect(store.phase).toBe("completed");
  });

  it("guards executeCountdownJump against non-pending countdownTarget and prunes stale deferred entries in handleActionErrorAndCheckStolen", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "s-1", targetPath: "/付款管理/s-1" }),
      makeItem({ id: "s-2", targetPath: "/付款管理/s-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });
    router.push.mockClear();

    // 1) Guard executeCountdownJump: if countdownTarget status becomes skipped_external, jump refuses to navigate
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[1]!]));
    await store.notifyActionCompleted({ workItemId: "s-1" });
    expect(store.phase).toBe("countdown");
    store.entries.find((e) => e.id === "s-2")!.status = "skipped_external";
    await expect(store.goToCountdownTargetNow()).resolves.toBe(false);
    expect(router.push).not.toHaveBeenCalled();
    expect(store.phase).toBe("completed");

    // 2) handleActionErrorAndCheckStolen prunes stale deferred entries before transitioning to deferred_summary
    const items2 = [
      makeItem({ id: "d-1", targetPath: "/付款管理/d-1" }),
      makeItem({ id: "d-2", targetPath: "/付款管理/d-2" })
    ];
    await store.startBatch({ items: items2, userId: "user-1", router });
    router.push.mockClear();
    // Defer d-1 -> now reviewing d-2 (last pending)
    await store.skipCurrentToDeferred({ router });
    router.push.mockClear();
    expect(store.currentId).toBe("d-2");
    expect(store.deferredEntries.map((e) => e.id)).toEqual(["d-1"]);

    // Both d-2 and deferred d-1 were handled externally -> fresh pending is empty
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([]));
    const stolen = await store.handleActionErrorAndCheckStolen(
      new CoreFlowApiError("该单据已被他人审批", 409, "CONFLICT"),
      { workItemId: "d-2" }
    );
    expect(stolen.handledAsStolen).toBe(true);
    expect(store.entries.find((e) => e.id === "d-1")?.status).toBe("skipped_external");
    expect(store.deferredEntries).toHaveLength(0);
    // Must go directly to completed, NOT stale deferred_summary!
    expect(store.phase).toBe("completed");
    expect(store.autoSkippedCount).toBe(2);
  });

  it("prevents startDeferredReview from reviving an exited session after async navigation and converges reviewing phase on cross-tab last-item completion", async () => {
    const store = useContinuousApprovalStore();
    const router = createMockRouter();
    store.bindRouter(router, scrollResetSpy);

    const items = [
      makeItem({ id: "race-1", targetPath: "/付款管理/race-1" }),
      makeItem({ id: "race-2", targetPath: "/付款管理/race-2" })
    ];
    await store.startBatch({ items, userId: "user-1", router });

    // Defer race-1, move to race-2, complete race-2 -> deferred_summary
    await store.skipCurrentToDeferred({ router });
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[0]!]));
    await store.notifyActionCompleted({ workItemId: "race-2" });
    expect(store.phase).toBe("deferred_summary");

    // Start deferred review -> hangs on router.push; user exits batch mid-navigation
    let resolvePush!: () => void;
    let notifyPushStarted!: () => void;
    const pushStarted = new Promise<void>((resolve) => {
      notifyPushStarted = resolve;
    });
    router.push.mockImplementationOnce(() => {
      notifyPushStarted();
      return new Promise<undefined>((resolve) => {
        resolvePush = () => resolve(undefined);
      });
    });
    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([items[0]!]));
    const deferredP = store.startDeferredReview({ router });
    await pushStarted;
    await store.exitBatch({ router });
    expect(store.active).toBe(false);

    resolvePush();
    await expect(deferredP).resolves.toBe(false);
    expect(store.active).toBe(false);
    expect(store.phase).toBe("idle");
    expect(readContinuousApprovalSession("user-1")).toBeNull();

    // Cross-tab completes the last remaining item while phase === "reviewing" -> converges to completed
    const simpleRouter = createMockRouter();
    store.bindRouter(simpleRouter, scrollResetSpy);
    const soloItem = makeItem({ id: "solo-1", targetPath: "/付款管理/solo-1" });
    await store.startBatch({ items: [soloItem], userId: "user-1", router: simpleRouter });
    expect(store.phase).toBe("reviewing");

    mockFetchWorkItems.mockResolvedValueOnce(workItemsResponse([]));
    await store.handleCrossTabWorkItemsMutated();
    expect(store.phase).toBe("completed");
    expect(store.remainingActiveCount).toBe(0);
  });
});
