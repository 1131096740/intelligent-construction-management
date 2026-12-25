import { readFileSync } from "node:fs";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, reactive, ref, ssrContextKey } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.types";
import { useAuthStore } from "../auth/auth.store";
import {
  appendApprovalQueueQuery,
  clearApprovalQueueEntries,
  isContinuousApprovalQuery,
  readApprovalQueueEntries,
  resolveLiveNextApprovalQueue,
  saveApprovalQueueEntries
} from "../lib/approval-queue";

const mockRoute = reactive<{
  path: string;
  fullPath: string;
  query: Record<string, string>;
}>({
  path: "/payments/pr-1",
  fullPath: "/payments/pr-1?approvalQueue=1",
  query: { approvalQueue: "1" }
});
const mockPush = vi.fn();
const mockFetchWorkItems = vi.fn<() => Promise<WorkItemsReadModel>>();

vi.mock("vue-router", () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: mockPush })
}));

vi.mock("../api/core-flow-read.api", () => ({
  fetchWorkItems: () => mockFetchWorkItems()
}));

import JgContinuousApprovalBar from "./JgContinuousApprovalBar.vue";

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

function makeWorkItem(overrides: Partial<WorkItemReadModel>): WorkItemReadModel {
  return {
    id: "wi-1",
    businessType: "payment_request",
    businessId: "pr-1",
    title: "钢筋进度款付款审批",
    businessCode: "FK-2026-001",
    projectName: "昆明示范项目",
    applicantName: "经办人",
    amountText: "¥50,000.00",
    businessStatus: "approval_pending",
    currentNode: "董事长/总经理审批",
    overdue: false,
    canHandle: true,
    targetPath: "/payments/pr-1",
    ...overrides
  } as WorkItemReadModel;
}

interface TextCaptureNode {
  tag?: string;
  text?: string;
  children: TextCaptureNode[];
}

function createNoopRenderer() {
  return createRenderer<TextCaptureNode, TextCaptureNode>({
    createElement: (tag) => ({ tag, children: [] }),
    createText: (text) => ({ text, children: [] }),
    createComment: () => ({ children: [] }),
    setText: (node, text) => {
      node.text = text;
    },
    setElementText: (el, text) => {
      el.children = [{ text, children: [] }];
    },
    insert: (child, parent, anchor) => {
      const idx = anchor ? parent.children.indexOf(anchor) : -1;
      if (idx >= 0) parent.children.splice(idx, 0, child);
      else parent.children.push(child);
    },
    remove: (child) => {
      // noop for test tree
      child.children = [];
      child.text = "";
    },
    parentNode: () => null,
    nextSibling: () => null,
    patchProp: () => undefined
  });
}

function collectText(node: TextCaptureNode): string {
  return `${node.text ?? ""}${node.children.map(collectText).join("")}`;
}

describe("continuous approval queue helpers & JgContinuousApprovalBar", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const local = memoryStorage();
    const session = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
    mockRoute.path = "/payments/pr-1";
    mockRoute.fullPath = "/payments/pr-1?approvalQueue=1";
    mockRoute.query = { approvalQueue: "1" };
    mockPush.mockReset();
    mockFetchWorkItems.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects approvalQueue query parameter and appends it cleanly to target paths", () => {
    expect(isContinuousApprovalQuery({ approvalQueue: "1" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "true" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "0" })).toBe(false);
    expect(isContinuousApprovalQuery({})).toBe(false);

    expect(appendApprovalQueueQuery("/payments/pr-2?tab=process")).toEqual({
      path: "/payments/pr-2",
      query: { tab: "process", approvalQueue: "1" }
    });
  });

  it("filters out current item and non-actionable items from live server queue", () => {
    const items = [
      makeWorkItem({ id: "wi-current", targetPath: "/payments/pr-1", canHandle: true }),
      makeWorkItem({ id: "wi-readonly", targetPath: "/payments/pr-ro", canHandle: false }),
      makeWorkItem({ id: "wi-next", title: "混凝土结算付款", targetPath: "/payments/pr-2", canHandle: true }),
      makeWorkItem({ id: "wi-third", title: "差旅费报销", targetPath: "/费用与报销工作台/bx-3", canHandle: true })
    ];

    const resolved = resolveLiveNextApprovalQueue(items, "/payments/pr-1", "user-a");
    expect(resolved.remainingCount).toBe(2);
    expect(resolved.nextItem?.id).toBe("wi-next");
    expect(resolved.nextItem?.targetPath).toBe("/payments/pr-2");
    expect(resolved.queue.map((q) => q.id)).toEqual(["wi-next", "wi-third"]);
  });

  it("returns remainingCount 0 and null nextItem when queue is exhausted", () => {
    const items = [
      makeWorkItem({ id: "wi-current", targetPath: "/payments/pr-1", canHandle: true })
    ];
    const resolved = resolveLiveNextApprovalQueue(items, "/payments/pr-1", "user-a");
    expect(resolved.remainingCount).toBe(0);
    expect(resolved.nextItem).toBeNull();
  });

  it("scopes sessionStorage queue entries by userId and clears them on logout/clearSession/account switch", () => {
    const entries = [
      { id: "wi-a1", title: "董事长审批单A", targetPath: "/payments/pr-a1" }
    ];
    saveApprovalQueueEntries(entries, "user-a");

    expect(readApprovalQueueEntries("user-a")).toEqual(entries);
    // Different user or anonymous session must NEVER read user-a's queued items
    expect(readApprovalQueueEntries("user-b")).toEqual([]);
    expect(readApprovalQueueEntries("")).toEqual([]);
    expect(readApprovalQueueEntries(null)).toEqual([]);

    // clearSession() wipes the queue cleanly
    const auth = useAuthStore();
    auth.user = {
      id: "user-a",
      name: "张董事长",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    };
    auth.accessToken = "tok-a";
    auth.refreshToken = "ref-a";
    auth.clearSession();
    expect(readApprovalQueueEntries("user-a")).toEqual([]);

    // Cross-tab account switch clears previous user's queue
    saveApprovalQueueEntries(entries, "user-a");
    auth.user = {
      id: "user-a",
      name: "张董事长",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    };
    auth.syncFromStorageEvent(
      JSON.stringify({
        accessToken: "tok-b",
        refreshToken: "ref-b",
        user: {
          id: "user-b",
          name: "李财务",
          phone: "13800000002",
          mustChangePassword: false,
          roleKeys: ["finance_director"],
          globalRoleKeys: ["finance_director"]
        }
      })
    );
    expect(readApprovalQueueEntries("user-a")).toEqual([]);
    expect(readApprovalQueueEntries("user-b")).toEqual([]);

    clearApprovalQueueEntries();
  });

  it("ignores stale in-flight fetchWorkItems responses after rapid route navigation", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const auth = useAuthStore();
    auth.user = {
      id: "user-a",
      name: "张董事长",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    };

    let resolveDeferred!: (value: WorkItemsReadModel) => void;
    mockFetchWorkItems.mockImplementation(
      () =>
        new Promise<WorkItemsReadModel>((resolve) => {
          resolveDeferred = resolve;
        })
    );

    const signal = ref(0);
    const barRef = ref<{
      completionReady: boolean;
      remainingCount: number;
      nextItem: { id: string; title: string } | null;
      cachedQueue: Array<{ id: string }>;
      loadingNext: boolean;
    } | null>(null);
    const Host = defineComponent({
      setup() {
        return () => h(JgContinuousApprovalBar, { ref: barRef, completedSignal: signal.value });
      }
    });

    const renderer = createNoopRenderer();
    const app = renderer.createApp(Host);
    app.use(pinia);
    app.provide(ssrContextKey, { modules: new Set<string>() });
    app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component(
      "TAlert",
      defineComponent({
        props: { title: { type: String, default: "" }, message: { type: String, default: "" } },
        setup(props, { slots }) {
          return () => h("div", [props.title, props.message, slots.operation?.()]);
        }
      })
    );
    const root: TextCaptureNode = { tag: "root", children: [] };
    app.mount(root);

    // Start async refresh on pr-1
    signal.value = 1;
    await nextTick();
    expect(mockFetchWorkItems).toHaveBeenCalledTimes(1);
    expect(barRef.value?.loadingNext).toBe(true);

    // User rapidly navigates to pr-2 BEFORE fetchWorkItems resolves
    mockRoute.path = "/payments/pr-2";
    mockRoute.fullPath = "/payments/pr-2?approvalQueue=1";
    await nextTick();
    expect(barRef.value?.loadingNext).toBe(false);

    // Now the stale pr-1 response resolves — MUST NOT flip completionReady on pr-2!
    resolveDeferred({
      approvalCenter: {
        pendingApproval: [
          makeWorkItem({ id: "wi-stale", title: "过期单据", targetPath: "/payments/pr-3", canHandle: true })
        ],
        startedByMe: []
      }
    } as unknown as WorkItemsReadModel);
    await Promise.resolve();
    await Promise.resolve();
    await nextTick();

    expect(barRef.value?.completionReady).toBe(false);
    expect(barRef.value?.nextItem).toBeNull();
    expect(readApprovalQueueEntries("user-a")).toEqual([]);
    const renderedText = collectText(root);
    expect(renderedText).not.toContain("审批已提交");
    expect(renderedText).not.toContain("过期单据");

    // Switching user clears queue state immediately
    saveApprovalQueueEntries([{ id: "wi-a", title: "单据A", targetPath: "/payments/pr-a" }], "user-a");
    auth.user = {
      id: "user-b",
      name: "李财务",
      phone: "13800000002",
      mustChangePassword: false,
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    };
    await nextTick();
    expect(readApprovalQueueEntries("user-a")).toEqual([]);
    expect(barRef.value?.cachedQueue).toEqual([]);
    app.unmount();
  });

  it("shows explicit loadError with retry instead of false completion when fetchWorkItems fails", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const auth = useAuthStore();
    auth.user = {
      id: "user-a",
      name: "张董事长",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    };

    mockFetchWorkItems.mockRejectedValueOnce(new Error("网络异常"));

    const signal = ref(0);
    const barRef = ref<{
      completionReady: boolean;
      loadError: boolean;
      remainingCount: number;
      nextItem: { id: string; title: string } | null;
      loadingNext: boolean;
      refreshNextPendingItem: () => Promise<void>;
    } | null>(null);
    const clickedButtons: Array<{ label: string; click: () => void }> = [];

    const Host = defineComponent({
      setup() {
        return () => h(JgContinuousApprovalBar, { ref: barRef, completedSignal: signal.value });
      }
    });

    const renderer = createNoopRenderer();
    const app = renderer.createApp(Host);
    app.use(pinia);
    app.provide(ssrContextKey, { modules: new Set<string>() });
    app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component(
      "TButton",
      defineComponent({
        emits: ["click"],
        setup(_, { slots, emit }) {
          return () => {
            const vnodes = slots.default?.() ?? [];
            const label = vnodes
              .map((v) => (typeof v.children === "string" ? v.children.trim() : ""))
              .join("");
            if (label) {
              clickedButtons.push({ label, click: () => emit("click") });
            }
            return h("span", vnodes);
          };
        }
      })
    );
    app.component(
      "TAlert",
      defineComponent({
        props: { title: { type: String, default: "" }, message: { type: String, default: "" } },
        setup(props, { slots }) {
          return () => h("div", [props.title, props.message, slots.operation?.()]);
        }
      })
    );
    const root: TextCaptureNode = { tag: "root", children: [] };
    app.mount(root);

    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
        await nextTick();
      }
    };

    signal.value = 1;
    await flushMicrotasks();

    expect(barRef.value?.loadError).toBe(true);
    expect(barRef.value?.completionReady).toBe(false);
    expect(barRef.value?.nextItem).toBeNull();

    // Template renders failure prompt with retry action instead of false completion
    const barSource = readFileSync(new URL("./JgContinuousApprovalBar.vue", import.meta.url), "utf8");
    expect(barSource).toContain('v-if="loadError"');
    expect(barSource).toContain("审批已提交，但待办队列刷新失败，请点击重试或返回审批中心查看");
    expect(barSource).toContain('@click="refreshNextPendingItem"');
    expect(barSource).toContain('v-else-if="completionReady && remainingCount === 0"');

    // Retry succeeds and transitions cleanly into next pending item state
    mockFetchWorkItems.mockResolvedValueOnce({
      approvalCenter: {
        pendingApproval: [
          makeWorkItem({ id: "wi-2", title: "混凝土结算付款", targetPath: "/payments/pr-2", canHandle: true })
        ],
        startedByMe: []
      }
    } as unknown as WorkItemsReadModel);

    await barRef.value!.refreshNextPendingItem();
    await flushMicrotasks();

    expect(barRef.value?.loadError).toBe(false);
    expect(barRef.value?.completionReady).toBe(true);
    expect(barRef.value?.remainingCount).toBe(1);
    expect(barRef.value?.nextItem?.id).toBe("wi-2");
    expect(barRef.value?.nextItem?.title).toBe("混凝土结算付款");
    app.unmount();
  });

  it("enforces mobile 44px tap targets and clears ExpenseClaimDetailPage review leave guard in continuous queue mode", () => {
    const barSource = readFileSync(new URL("./JgContinuousApprovalBar.vue", import.meta.url), "utf8");
    const centerSource = readFileSync(
      new URL("../pages/approval-center/ApprovalCenterPage.vue", import.meta.url),
      "utf8"
    );
    const expenseDetailSource = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimDetailPage.vue", import.meta.url),
      "utf8"
    );

    expect(barSource).toContain("min-height: 44px");
    expect(centerSource).toContain(".continuous-approval-controls :deep(.t-button)");
    expect(centerSource).toContain("min-height: 44px");

    // Review leave-guard must be cleared even when staying in continuous queue mode
    const reviewAnchor = expenseDetailSource.indexOf("const inContinuousQueue = isContinuousApprovalQuery");
    expect(reviewAnchor).toBeGreaterThan(-1);
    const reviewSlice = expenseDetailSource.slice(reviewAnchor, reviewAnchor + 450);
    expect(reviewSlice).toContain('if (props.actionPage === "review")');
    expect(reviewSlice).toContain("bypassActionLeaveGuard = true;");
    expect(reviewSlice).toContain('initialActionDigest = "";');
  });
});
