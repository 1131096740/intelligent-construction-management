import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { createRenderer, createSSRApp, defineComponent, h, nextTick, reactive, ref, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import { routeLocationKey } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.types";
import { useAuthStore } from "../auth/auth.store";
import {
  LEGACY_CONTINUOUS_MODE_PREF_KEY,
  appendApprovalQueueQuery,
  clearApprovalQueueEntries,
  isContinuousApprovalQuery,
  isEligibleForContinuousApproval,
  normalizeQueuePath,
  readApprovalQueueEntries,
  resolveLiveNextApprovalQueue,
  saveApprovalQueueEntries
} from "../lib/approval-queue";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";

const mockRoute = reactive<{
  path: string;
  fullPath: string;
  query: Record<string, string>;
  hash: string;
}>({
  path: "/payments/pr-1",
  fullPath: "/payments/pr-1?approvalQueue=1",
  query: { approvalQueue: "1" },
  hash: ""
});
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockFetchWorkItems = vi.fn<() => Promise<WorkItemsReadModel>>();

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => mockRoute,
    useRouter: () => ({ push: mockPush, replace: mockReplace })
  };
});

vi.mock("../api/core-flow-read.api", () => ({
  fetchWorkItems: (...args: unknown[]) => mockFetchWorkItems(...(args as []))
}));

import JgContinuousApprovalBar from "./JgContinuousApprovalBar.vue";
import JgGlobalContinuousApprovalBar from "./JgGlobalContinuousApprovalBar.vue";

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
  const id = overrides.id ?? "wi-1";
  const businessId = overrides.businessId ?? id;
  return {
    id,
    businessType: "payment_request",
    businessId,
    title: "钢筋进度款付款审批",
    businessCode: "FK-2026-001",
    projectName: "昆明示范项目",
    applicantName: "经办人",
    amountText: "¥50,000.00",
    businessStatus: "approval_pending",
    currentNode: "董事长/总经理审批",
    overdue: false,
    canHandle: true,
    targetPath: `/payments/${businessId}`,
    ...overrides
  } as WorkItemReadModel;
}

interface TextCaptureNode {
  tag?: string;
  text?: string;
  props?: Record<string, unknown>;
  children: TextCaptureNode[];
}

function createNoopRenderer() {
  return createRenderer<TextCaptureNode, TextCaptureNode>({
    createElement: (tag) => ({ tag, props: {}, children: [] }),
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
      child.children = [];
      child.text = "";
    },
    parentNode: () => null,
    nextSibling: () => null,
    patchProp: (el, key, _prev, next) => {
      el.props = el.props ?? {};
      el.props[key] = next;
    }
  });
}

function collectText(node: TextCaptureNode): string {
  return `${node.text ?? ""}${node.children.map(collectText).join("")}`;
}

describe("continuous approval queue helpers, bridge & JgGlobalContinuousApprovalBar", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    const local = memoryStorage();
    const session = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session, scrollTo: vi.fn() });
    mockRoute.path = "/payments/pr-1";
    mockRoute.fullPath = "/payments/pr-1?approvalQueue=1";
    mockRoute.query = { approvalQueue: "1" };
    mockRoute.hash = "";
    mockPush.mockReset().mockResolvedValue(undefined);
    mockReplace.mockReset().mockResolvedValue(undefined);
    mockFetchWorkItems.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves business query, %2F encoding, and #hash cleanly while excluding contract_layout_template", () => {
    expect(isContinuousApprovalQuery({ approvalQueue: "1" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "true" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "0" })).toBe(false);
    expect(isContinuousApprovalQuery({})).toBe(false);

    // Preserves business query and #hash safely
    expect(appendApprovalQueueQuery("/payments/pr-2?tab=process#summary")).toEqual({
      path: "/payments/pr-2",
      query: { tab: "process", approvalQueue: "1" },
      hash: "#summary"
    });

    // Preserves %2F segment encoding and sorts query keys while stripping only approvalQueue
    expect(normalizeQueuePath("/%E8%B4%B9%E7%94%A8%E4%B8%8E%E6%8A%A5%E9%94%80/loan%2F1?b=2&approvalQueue=1&a=1")).toBe(
      "/费用与报销/loan%2F1?a=1&b=2"
    );
    expect(normalizeQueuePath("/历史合同接管?takeoverId=tk-1")).not.toBe(
      normalizeQueuePath("/历史合同接管?takeoverId=tk-2")
    );

    // Excludes contract_layout_template from continuous approval queue
    expect(
      isEligibleForContinuousApproval(
        makeWorkItem({ businessType: "contract_layout_template", targetPath: "/合同模板库/版式/tpl-1/维护" })
      )
    ).toBe(false);
    expect(
      isEligibleForContinuousApproval(
        makeWorkItem({ businessType: "payment_request", targetPath: "/payments/pr-1" })
      )
    ).toBe(true);
  });

  it("keeps distinct query-keyed items and filters out non-actionable or excluded items", () => {
    const items = [
      makeWorkItem({ id: "wi-current", targetPath: "/历史合同接管?takeoverId=tk-1", canHandle: true }),
      makeWorkItem({ id: "wi-same-path-other-query", title: "第二条接管", targetPath: "/历史合同接管?takeoverId=tk-2", canHandle: true }),
      makeWorkItem({ id: "wi-readonly", targetPath: "/payments/pr-ro", canHandle: false }),
      makeWorkItem({ id: "wi-layout", businessType: "contract_layout_template", targetPath: "/合同模板库/版式/1/维护", canHandle: true })
    ];

    const resolved = resolveLiveNextApprovalQueue(items, "/历史合同接管?takeoverId=tk-1&approvalQueue=1", "user-a");
    expect(resolved.remainingCount).toBe(1);
    expect(resolved.nextItem?.id).toBe("wi-same-path-other-query");
  });

  it("scopes queue entries by userId and clears both sessionStorage and legacy localStorage pref on logout/switch", () => {
    const entries = [
      { id: "wi-a1", title: "董事长审批单A", targetPath: "/payments/pr-a1" }
    ];
    localStorage.setItem(LEGACY_CONTINUOUS_MODE_PREF_KEY, "1");
    saveApprovalQueueEntries(entries, "user-a");

    expect(readApprovalQueueEntries("user-a")).toEqual([
      { ...entries[0], canonicalPath: "/payments/pr-a1" }
    ]);
    expect(readApprovalQueueEntries("user-b")).toEqual([]);
    expect(readApprovalQueueEntries("")).toEqual([]);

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
    expect(localStorage.getItem(LEGACY_CONTINUOUS_MODE_PREF_KEY)).toBeNull();

    clearApprovalQueueEntries();
  });

  it("bridges legacy <JgContinuousApprovalBar :completed-signal> to global store without rendering duplicate UI", async () => {
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const auth = useAuthStore();
    auth.user = {
      id: "user-a",
      name: "张董事长",
      phone: "13800000001",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    };
    const store = useContinuousApprovalStore();
    await store.startBatch({
      items: [
        makeWorkItem({ id: "wi-1", targetPath: "/payments/pr-1" }),
        makeWorkItem({ id: "wi-2", title: "混凝土结算款", targetPath: "/payments/pr-2" })
      ],
      userId: "user-a",
      router: { push: mockPush, replace: mockReplace }
    });

    mockFetchWorkItems.mockResolvedValueOnce({
      approvalCenter: {
        pendingApproval: [
          makeWorkItem({ id: "wi-2", title: "混凝土结算款", targetPath: "/payments/pr-2" })
        ],
        startedByMe: []
      }
    } as unknown as WorkItemsReadModel);

    const signal = ref(0);
    const Host = defineComponent({
      setup() {
        return () => h(JgContinuousApprovalBar, { completedSignal: signal.value });
      }
    });

    const renderer = createNoopRenderer();
    const app = renderer.createApp(Host);
    app.use(registry);
    app.provide(routeLocationKey, mockRoute as never);
    app.provide(ssrContextKey, { modules: new Set<string>() });
    const root: TextCaptureNode = { tag: "root", children: [] };
    app.mount(root);

    // Bridge component renders zero duplicate UI text
    expect(collectText(root)).toBe("");

    signal.value = 1;
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    expect(mockFetchWorkItems).toHaveBeenCalledTimes(1);
    expect(store.phase).toBe("countdown");
    expect(store.countdownTarget?.id).toBe("wi-2");
    store.resetSession({ clearStorage: true });
    app.unmount();
  });

  it("renders minimal 3-block JgGlobalContinuousApprovalBar and error/retry state without fake green completion", async () => {
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const store = useContinuousApprovalStore();
    await store.startBatch({
      items: [
        makeWorkItem({ id: "wi-1", title: "单据1", targetPath: "/payments/pr-1" }),
        makeWorkItem({ id: "wi-2", title: "单据2", targetPath: "/payments/pr-2" })
      ],
      userId: "user-a",
      filterSummary: "当前筛选（项目：昆明示范项目）",
      router: { push: mockPush, replace: mockReplace }
    });

    const renderBar = async () => {
      const app = createSSRApp(JgGlobalContinuousApprovalBar);
      app.use(registry);
      app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
      app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
      return renderToString(app);
    };

    const initialText = await renderBar();
    expect(initialText).toContain("已处理 0 / 共 2");
    expect(initialText).toContain("跳过暂缓");
    expect(initialText).toContain("退出连审");

    // Simulate network failure during verification -> MUST show error & retry, never green completion
    store.phase = "error";
    store.errorMessage = "网络连接失败，请稍后重试";
    const errorText = await renderBar();
    expect(errorText).toContain("网络连接失败，请稍后重试");
    expect(errorText).toContain("重试核对");
    expect(errorText).not.toContain("全部处理完毕");

    // Simulate viewing completed item after browser back
    store.entries[0]!.status = "completed";
    store.phase = "viewing_completed";
    store.viewingEntryId = "wi-1";
    expect(await renderBar()).toContain("当前查看：已处理 · 可前往第 2 条");

    // Simulate 2.5s countdown prompt (both top bar and mobile bottom toast)
    store.phase = "countdown";
    store.countdownPaused = false;
    store.countdownTarget = store.entries[1]!;
    const countdownText = await renderBar();
    expect(countdownText).toContain("2.5 秒后自动前往下一条：单据2");
    expect(countdownText).toContain('data-testid="continuous-bar-mobile-countdown-toast"');
    expect(countdownText).toContain("立即下一条");
    expect(countdownText).toContain("留在本页");

    // Verify mobile toast uses sticky-bar z-index token (below watermark) and fixed bottom layout only on <=767px
    const barSource = readFileSync(
      new URL("./JgGlobalContinuousApprovalBar.vue", import.meta.url),
      "utf8"
    );
    expect(barSource).toContain("z-index: var(--jg-z-sticky-bar);");
    expect(barSource).toContain("position: fixed;");

    // Simulate batch completed summary card (已处理 X 单 + 暂缓 Y 单 + 返回审批中心)
    store.entries[0]!.status = "completed";
    store.entries[1]!.status = "deferred";
    store.phase = "completed";
    store.remainingGlobalCount = 0;
    const completedText = await renderBar();
    expect(completedText).toContain("本轮连审小结");
    expect(completedText).toContain("已处理 1 单");
    expect(completedText).toContain("暂缓 1 单");
    expect(completedText).toContain("返回审批中心");
    expect(completedText).not.toContain('data-testid="continuous-bar-mobile-countdown-toast"');

    store.resetSession({ clearStorage: true });
  });

  it("enforces mobile 44px tap targets in ApprovalCenterPage and clears ExpenseClaimDetailPage review leave guard", () => {
    const centerSource = readFileSync(
      new URL("../pages/approval-center/ApprovalCenterPage.vue", import.meta.url),
      "utf8"
    );
    const expenseDetailSource = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimDetailPage.vue", import.meta.url),
      "utf8"
    );

    expect(centerSource).toContain(".continuous-approval-controls :deep(.t-button)");
    expect(centerSource).toContain("min-height: 44px");

    const reviewAnchor = expenseDetailSource.indexOf("const inContinuousQueue = isContinuousApprovalQuery");
    expect(reviewAnchor).toBeGreaterThan(-1);
    const reviewSlice = expenseDetailSource.slice(reviewAnchor, reviewAnchor + 450);
    expect(reviewSlice).toContain('if (props.actionPage === "review")');
    expect(reviewSlice).toContain("bypassActionLeaveGuard = true;");
    expect(reviewSlice).toContain('initialActionDigest = "";');
  });

  it("renders structured 5-element active context (project, parties, summary, amount, currentNode) in JgGlobalContinuousApprovalBar and AdminLayout continuous drawer", async () => {
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const store = useContinuousApprovalStore();
    await store.startBatch({
      items: [
        makeWorkItem({
          id: "wi-5e-1",
          title: "材料采购付款审批",
          summary: "3#楼钢筋批次进度款",
          projectName: "贵阳示范项目",
          payerName: "贵州建工总公司",
          payeeName: "贵钢供应链有限公司",
          businessCode: "FK-20261221-009",
          amountText: "¥86,400.00",
          currentNode: "财务主管审批",
          targetPath: "/payments/pr-5e-1"
        })
      ],
      userId: "user-a",
      router: { push: mockPush, replace: mockReplace }
    });

    const app = createSSRApp(JgGlobalContinuousApprovalBar);
    app.use(registry);
    app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));

    const html = await renderToString(app);
    expect(html).toContain('data-testid="continuous-bar-active-context"');
    expect(html).toContain("贵阳示范项目");
    expect(html).toContain("贵州建工总公司");
    expect(html).toContain("贵钢供应链有限公司");
    expect(html).toContain("3#楼钢筋批次进度款");
    expect(html).toContain("86,400");
    expect(html).toContain("财务主管审批");

    const layoutSource = readFileSync(new URL("../app/AdminLayout.vue", import.meta.url), "utf8");
    expect(layoutSource).toContain("entry.projectName");
    expect(layoutSource).toContain("[entry.payerName, entry.payeeName]");
    expect(layoutSource).toContain(
      ".admin-shell--mobile-focus-subpage .content :deep(.jg-responsive-detail:not(:has(.jg-mobile-sticky-bar)))"
    );
    expect(layoutSource).toContain("padding-bottom: max(var(--jg-space-xl), env(safe-area-inset-bottom));");

    store.resetSession({ clearStorage: true });
  });

  it("uses business-type-aware party labels, adds jg-no-print, and dynamically syncs --jg-layout-continuous-bar-offset via ResizeObserver", async () => {
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const store = useContinuousApprovalStore();
    await store.startBatch({
      items: [
        makeWorkItem({
          id: "wi-contract-bar-1",
          businessType: "contract",
          title: "主体钢结构采购合同",
          projectName: "贵阳示范项目",
          payerName: "贵州建工总公司",
          payeeName: "宏达钢构有限公司",
          businessCode: "HT-20261221-002",
          amountText: "¥320,000.00",
          currentNode: "董事长/总经理审批",
          targetPath: "/合同管理/c-bar-1"
        })
      ],
      userId: "user-a",
      router: { push: mockPush, replace: mockReplace }
    });

    const app = createSSRApp(JgGlobalContinuousApprovalBar);
    app.use(registry);
    app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));

    const html = await renderToString(app);
    expect(html).toContain("jg-global-continuous-bar jg-no-print");
    expect(html).toContain("甲方");
    expect(html).toContain("乙方");

    const barSource = readFileSync(
      new URL("./JgGlobalContinuousApprovalBar.vue", import.meta.url),
      "utf8"
    );
    expect(barSource).toContain("resolveApprovalPartyLabels");
    expect(barSource).toContain("ResizeObserver");
    expect(barSource).toContain('"--jg-layout-continuous-bar-offset"');
    expect(barSource).toContain("onBeforeUnmount");

    store.resetSession({ clearStorage: true });
  });
});
