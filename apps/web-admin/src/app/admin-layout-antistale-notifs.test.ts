/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, reactive } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import * as authStoreModule from "../auth/auth.store";
import * as continuousApprovalStoreModule from "../stores/continuous-approval.store";
import * as workItemsStoreModule from "../stores/work-items.store";
import * as idleLockModule from "../lib/idle-lock";
import * as screenLockStateModule from "../lib/screen-lock-state";
import * as commandPaletteLib from "../lib/command-palette";
import * as mobileShellHeaderLib from "../lib/mobile-shell-header";
import * as routeInstanceKeyLib from "../lib/route-instance-key";
import * as feedbackToastModule from "../lib/feedback-toast";
import * as chunkReloadGuard from "./chunk-reload-guard";
import * as adminLayoutBreakpoints from "./admin-layout-breakpoints";
import * as businessNavigationLib from "./business-navigation";
import * as legacyLayoutStorage from "./legacy-layout-storage";
import * as navBadges from "./navigation-work-item-badges";
import * as screenWatermark from "./screen-watermark";
import * as workItemNotificationsLib from "./work-item-notifications";
import type {
  MyNotificationItem,
  MyNotificationsResponse,
  WorkItemReadModel,
  WorkItemsReadModel
} from "../api/core-flow-read.api";

const { useAuthStore } = authStoreModule;
const { useWorkItemsStore } = workItemsStoreModule;
const { resolveAdminWorkItemSnapshot } = workItemNotificationsLib;

function makeNotification(id: string, category: MyNotificationItem["category"] = "reminder"): MyNotificationItem {
  const labelMap: Record<MyNotificationItem["category"], string> = {
    reminder: "催办",
    returned_or_voided: "退回作废",
    overdue: "超期",
    result: "审批结果"
  };
  return {
    id,
    category,
    categoryLabel: labelMap[category],
    title: `通知 ${id}`,
    summary: `摘要 ${id}`,
    actorName: "王经理",
    eventAt: "2026-12-27T08:00:00.000Z",
    targetPath: `/付款管理/${id}`,
    actionLabel: "去查看",
    businessType: "payment",
    businessCode: id,
    projectName: "测试项目"
  };
}

function makeNotificationsResponse(items: MyNotificationItem[]): MyNotificationsResponse {
  return {
    generatedAt: "2026-12-27T08:00:00.000Z",
    counts: {
      total: items.length,
      reminder: items.filter((item) => item.category === "reminder").length,
      returned_or_voided: items.filter((item) => item.category === "returned_or_voided").length,
      overdue: items.filter((item) => item.category === "overdue").length,
      result: items.filter((item) => item.category === "result").length
    },
    items
  };
}

function makeItem(id: string): WorkItemReadModel {
  return {
    id,
    kind: "approval",
    title: `待办 ${id}`,
    businessCode: id,
    projectName: "测试项目",
    currentNode: "财务主管审批",
    targetPath: `/付款管理/${id}`,
    createdAt: "2026-12-27T08:00:00.000Z"
  } as unknown as WorkItemReadModel;
}

function makeWorkItems(options: {
  pendingIds: string[];
  total?: number;
  offset?: number;
  size?: number;
}): WorkItemsReadModel {
  const pending = options.pendingIds.map(makeItem);
  return {
    generatedAt: "2026-12-27T08:00:00.000Z",
    visibleProjectCount: 1,
    queues: { pending },
    queueMeta: { pending: { total: options.total ?? pending.length } },
    ...(options.offset !== undefined
      ? { noticePage: { offset: options.offset, size: options.size ?? 30 } }
      : {}),
    recentNotices: []
  } as unknown as WorkItemsReadModel;
}

describe("resolveAdminWorkItemSnapshot — notification bell anti-flashback", () => {
  it("keeps page 2/3 items intact when fullData exists or refreshes in background", () => {
    const fullPage1 = makeWorkItems({ pendingIds: ["p1-1", "p1-2"], total: 45 });
    const noticePage2 = makeWorkItems({ pendingIds: ["p2-1", "p2-2"], total: 45, offset: 30, size: 30 });

    // Case 1: User paged to page 2 while older fullData (page 1) is cached
    const onPage2 = resolveAdminWorkItemSnapshot({
      fullData: fullPage1,
      fullDataUpdatedAt: 1_000,
      fullDataSeq: 1,
      noticeData: noticePage2,
      noticeDataUpdatedAt: 2_000,
      noticeDataSeq: 2,
      currentNoticeOffset: 30,
      currentPageSize: 30
    });
    expect(onPage2.summarySource).toBe(noticePage2);
    expect(onPage2.pendingItems?.map((item) => item.id)).toEqual(["p2-1", "p2-2"]);
    expect(onPage2.noticePage).toEqual({ offset: 30, size: 30 });

    // Case 2: Home/ApprovalCenter or background force refresh updates fullData AFTER page 2 loaded
    const newerFull = makeWorkItems({ pendingIds: ["p1-fresh"], total: 44 });
    const afterFullRefresh = resolveAdminWorkItemSnapshot({
      fullData: newerFull,
      fullDataUpdatedAt: 3_000,
      fullDataSeq: 3,
      noticeData: noticePage2,
      noticeDataUpdatedAt: 2_000,
      noticeDataSeq: 2,
      currentNoticeOffset: 30,
      currentPageSize: 30
    });
    // Badge/total count updates from newer fullData, while bell stays on page 2!
    expect(afterFullRefresh.summarySource).toBe(newerFull);
    expect(afterFullRefresh.pendingItems?.map((item) => item.id)).toEqual(["p2-1", "p2-2"]);
    expect(afterFullRefresh.noticePage).toEqual({ offset: 30, size: 30 });
  });

  it("uses fresher 30s auto-refresh noticeData on page 1 instead of stale fullData", () => {
    const staleFull = makeWorkItems({ pendingIds: ["old-1", "old-2"], total: 2 });
    const freshNotice = makeWorkItems({ pendingIds: ["fresh-1"], total: 1, offset: 0, size: 30 });

    const resolved = resolveAdminWorkItemSnapshot({
      fullData: staleFull,
      fullDataUpdatedAt: 1_000,
      fullDataSeq: 1,
      noticeData: freshNotice,
      noticeDataUpdatedAt: 31_000,
      noticeDataSeq: 2,
      currentNoticeOffset: 0,
      currentPageSize: 30
    });

    expect(resolved.summarySource).toBe(freshNotice);
    expect(resolved.pendingItems?.map((item) => item.id)).toEqual(["fresh-1"]);
  });

  it("caps page-1 list to currentPageSize when newer fullData updates page 1", () => {
    const manyPending = Array.from({ length: 45 }, (_, idx) => `item-${idx + 1}`);
    const freshFull = makeWorkItems({ pendingIds: manyPending, total: 45 });
    const olderNotice = makeWorkItems({ pendingIds: ["old-1"], total: 1, offset: 0, size: 30 });

    const resolved = resolveAdminWorkItemSnapshot({
      fullData: freshFull,
      fullDataUpdatedAt: 5_000,
      fullDataSeq: 2,
      noticeData: olderNotice,
      noticeDataUpdatedAt: 1_000,
      noticeDataSeq: 1,
      currentNoticeOffset: 0,
      currentPageSize: 30
    });

    expect(resolved.summarySource).toBe(freshFull);
    expect(resolved.pendingItems).toHaveLength(30);
    expect(resolved.pendingItems?.[0]?.id).toBe("item-1");
    expect(resolved.pendingItems?.[29]?.id).toBe("item-30");
  });
});

type StubNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: StubNode[];
  parent: StubNode | null;
};

const createNode = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<StubNode, StubNode>({
  createElement: createNode,
  createText: (text) => createNode("text", text),
  createComment: (text) => createNode("comment", text),
  insert: (child, parent, anchor) => {
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx >= 0) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (child?.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: (node) => {
    if (!node.parent) return null;
    const idx = node.parent.children.indexOf(node);
    return idx >= 0 && idx + 1 < node.parent.children.length
      ? node.parent.children[idx + 1]
      : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function compileClientSfc(file: string, dependencies: Record<string, unknown>): Vue.Component {
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText.replace(/\bimport\.meta\b/g, "({ env: {} })");
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected component dependency: ${name}`);
  }, exports);
  return exports.default;
}

const passthrough = (tag = "div") =>
  defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, attrs, slots.default?.());
    }
  });

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("AdminLayout routeViewKey remount isolation & notification pagination integration", () => {
  const cleanup: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T08:00:00.000Z"));
    setActiveStoreRegistry(createStoreRegistry());

    const storageMap = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return storageMap.size;
      },
      getItem: (key) => (storageMap.has(key) ? (storageMap.get(key) as string) : null),
      setItem: (key, value) => {
        storageMap.set(key, value);
      },
      removeItem: (key) => {
        storageMap.delete(key);
      },
      clear: () => storageMap.clear(),
      key: (index) => Array.from(storageMap.keys())[index] ?? null
    };
    const fakeWindow = {
      localStorage: storage,
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => undefined,
      location: { reload: vi.fn() }
    };
    const fakeDoc = {
      visibilityState: "visible",
      hidden: false,
      title: "测试",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", fakeDoc);
  });

  afterEach(() => {
    while (cleanup.length) {
      cleanup.pop()?.();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("remounts <router-view> across :id switches without remounting on list query changes, keeps sidebar badges on work-items, and drives header bell from /me/notifications with read tracking", async () => {
    const reactiveRoute = reactive({
      path: "/合同工作台",
      fullPath: "/合同工作台",
      params: {} as Record<string, string>,
      query: {} as Record<string, string>,
      hash: "",
      meta: { title: "合同工作台" }
    });

    const fetchWorkItemsSpy = vi.fn(async () => ({
      ...makeWorkItems({ pendingIds: ["full-1", "full-2"], total: 2 }),
      navBadgeCounts: { "/首页": 1, "/审批中心": 1 }
    }));

    const initialNotice = makeNotification("rem-1", "reminder");
    const fetchMyNotificationsSpy = vi.fn(async () =>
      makeNotificationsResponse([initialNotice])
    );

    let latestNoticesProps: {
      items: MyNotificationItem[];
      seenIds: ReadonlySet<string>;
      onOpen: () => void;
      onMarkRead: (id: string) => void;
      onMarkAllRead: () => void;
    } | null = null;

    let latestNavCounts: Record<string, number> = {};

    let routerViewMountCount = 0;
    const RouterViewStub = defineComponent({
      setup() {
        routerViewMountCount += 1;
        return () => h("router-view-stub");
      }
    });

    const BusinessNavigationStub = defineComponent({
      props: {
        counts: { type: Object, default: () => ({}) }
      },
      setup(props) {
        return () => {
          latestNavCounts = props.counts as Record<string, number>;
          return h("nav-stub");
        };
      }
    });

    const WorkItemNotificationsStub = defineComponent({
      props: {
        items: { type: Array, default: () => [] },
        seenIds: { type: Object, default: () => new Set() },
        loading: { type: Boolean, default: false }
      },
      emits: ["open", "mark-read", "mark-all-read", "navigate"],
      setup(props, { emit }) {
        return () => {
          latestNoticesProps = {
            items: props.items as MyNotificationItem[],
            seenIds: props.seenIds as ReadonlySet<string>,
            onOpen: () => emit("open"),
            onMarkRead: (id: string) => emit("mark-read", id),
            onMarkAllRead: () => emit("mark-all-read")
          };
          return h("work-notices-stub");
        };
      }
    });

    const AdminLayout = compileClientSfc("./AdminLayout.vue", {
      "tdesign-vue-next": {},
      "./work-item-sync": {
        installWorkItemsSync: () => () => undefined,
        broadcastWorkItemsMutated: () => undefined
      },
      "../lib/feedback-toast": feedbackToastModule,
      "vue-router": {
        useRoute: () => reactiveRoute,
        useRouter: () => ({ replace: vi.fn(), push: vi.fn() })
      },
      "../api/core-flow-read.api": {
        fetchWorkItems: fetchWorkItemsSpy,
        fetchMyNotifications: fetchMyNotificationsSpy
      },
      "../auth/auth.store": authStoreModule,
      "../stores/continuous-approval.store": continuousApprovalStoreModule,
      "../stores/work-items.store": workItemsStoreModule,
      "./chunk-reload-guard": chunkReloadGuard,
      "../components/BusinessNavigation.vue": { default: BusinessNavigationStub },
      "../components/JgBrandMark.vue": { default: passthrough("brand-stub") },
      "../components/JgGlobalContinuousApprovalBar.vue": { default: passthrough("continuous-bar-stub") },
      "../components/JgCommandPalette.vue": { default: passthrough("command-palette-stub") },
      "../components/JgIdleLockDialog.vue": { default: passthrough("idle-lock-stub") },
      "../components/JgNavIcon.vue": { default: passthrough("icon-stub") },
      "../components/MobileQuickActionSheet.vue": {
        default: passthrough("quick-action-sheet-stub"),
        resolveMobileQuickActions: () => []
      },
      "../components/SiteFilingFooter.vue": { default: passthrough("footer-stub") },
      "../integrations/jxc-sso": { canOpenJxcSystem: () => false, openJxcSystem: vi.fn() },
      "../lib/idle-lock": idleLockModule,
      "../lib/screen-lock-state": screenLockStateModule,
      "../lib/command-palette": commandPaletteLib,
      "../lib/mobile-shell-header": mobileShellHeaderLib,
      "../lib/route-instance-key": routeInstanceKeyLib,
      "../pages/settings/approval-flow-readonly.config": {
        roleLabels: { finance_director: "财务主管" }
      },
      "../routes/route-records": {
        adminNavigationGroups: [{ label: "工作台", items: [{ path: "/首页", label: "首页" }] }],
        resolveRolePersona: () => "finance",
        visibleAdminNavigationGroups: () => [
          { key: "home", label: "工作台", items: [{ path: "/首页", label: "首页" }] }
        ]
      },
      "./business-navigation": businessNavigationLib,
      "./admin-layout-breakpoints": adminLayoutBreakpoints,
      "./legacy-layout-storage": legacyLayoutStorage,
      "./navigation-work-item-badges": navBadges,
      "./screen-watermark": screenWatermark,
      "./WorkItemNotifications.vue": { default: WorkItemNotificationsStub },
      "./work-item-notifications": workItemNotificationsLib
    });

    const auth = useAuthStore();
    auth.user = {
      id: "user-1",
      name: "张主管",
      phone: "13800138000",
      mustChangePassword: false,
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    };
    auth.accessToken = "token-1";

    const root = createNode("root");
    const app = renderer.createApp(AdminLayout);
    for (const [name, tag] of [
      ["TLayout", "layout"],
      ["TAside", "aside"],
      ["THeader", "header"],
      ["TContent", "main"],
      ["TDrawer", "drawer"],
      ["TButton", "button"],
      ["TDropdown", "dropdown"],
      ["TBadge", "badge"],
      ["TCard", "card"],
      ["TAlert", "alert"],
      ["TTag", "tag"],
      ["TWatermark", "watermark"]
    ]) {
      app.component(name, passthrough(tag));
    }
    app.component("RouterView", RouterViewStub);
    app.mount(root);
    cleanup.push(() => app.unmount());
    await flushMicrotasks();

    // 1) Route instance isolation verification
    expect(routerViewMountCount).toBe(1);

    // Changing only query (?q=, ?peek=) on list page MUST NOT remount
    reactiveRoute.query = { q: "钢材", peek: "c-1" };
    reactiveRoute.fullPath = "/合同工作台?q=钢材&peek=c-1";
    await flushMicrotasks();
    expect(routerViewMountCount).toBe(1);

    // Navigating to create -> edit -> another :id MUST remount cleanly each time
    reactiveRoute.path = "/借款总台账/对外出借/新建";
    reactiveRoute.fullPath = "/借款总台账/对外出借/新建";
    reactiveRoute.params = {};
    await flushMicrotasks();
    expect(routerViewMountCount).toBe(2);

    reactiveRoute.path = "/借款总台账/对外出借/ol-1/修改";
    reactiveRoute.fullPath = "/借款总台账/对外出借/ol-1/修改";
    reactiveRoute.params = { id: "ol-1" };
    await flushMicrotasks();
    expect(routerViewMountCount).toBe(3);

    reactiveRoute.path = "/借款总台账/对外出借/ol-2/修改";
    reactiveRoute.fullPath = "/借款总台账/对外出借/ol-2/修改";
    reactiveRoute.params = { id: "ol-2" };
    await flushMicrotasks();
    expect(routerViewMountCount).toBe(4);

    // 2) Sidebar badges remain backed by /me/work-items (mutually exclusive home & approval counts)
    expect(latestNavCounts).toEqual({ "/首页": 1, "/审批中心": 1 });

    // 3) Notification bell is backed by /me/notifications with per-user read tracking
    expect(latestNoticesProps).not.toBeNull();
    expect(latestNoticesProps!.items.map((item) => item.id)).toEqual(["rem-1"]);
    expect(latestNoticesProps!.seenIds.has("rem-1")).toBe(false);

    // Clicking bell triggers fresh=true refresh
    const secondNotice = makeNotification("res-2", "result");
    fetchMyNotificationsSpy.mockResolvedValueOnce(
      makeNotificationsResponse([initialNotice, secondNotice])
    );
    latestNoticesProps!.onOpen();
    await flushMicrotasks();
    expect(fetchMyNotificationsSpy).toHaveBeenLastCalledWith({ fresh: true });
    expect(latestNoticesProps!.items.map((item) => item.id)).toEqual(["rem-1", "res-2"]);

    // Clicking one notification marks only that item read
    latestNoticesProps!.onMarkRead("rem-1");
    await flushMicrotasks();
    expect(latestNoticesProps!.seenIds.has("rem-1")).toBe(true);
    expect(latestNoticesProps!.seenIds.has("res-2")).toBe(false);

    // Mark-all-read marks all current notifications read and persists in localStorage
    latestNoticesProps!.onMarkAllRead();
    await flushMicrotasks();
    expect(latestNoticesProps!.seenIds.has("rem-1")).toBe(true);
    expect(latestNoticesProps!.seenIds.has("res-2")).toBe(true);

    // 30s auto-refresh picks up a newly arrived notification while keeping old ones read
    const thirdNotice = makeNotification("ovd-3", "overdue");
    fetchMyNotificationsSpy.mockResolvedValueOnce(
      makeNotificationsResponse([initialNotice, secondNotice, thirdNotice])
    );
    vi.advanceTimersByTime(30_000);
    await flushMicrotasks();
    expect(latestNoticesProps!.items.map((item) => item.id)).toEqual(["rem-1", "res-2", "ovd-3"]);
    expect(latestNoticesProps!.seenIds.has("ovd-3")).toBe(false);

    // WorkItems store fullData updates sidebar badges without touching bell items
    const workItemsStore = useWorkItemsStore();
    fetchWorkItemsSpy.mockResolvedValueOnce({
      ...makeWorkItems({ pendingIds: ["full-new-1"], total: 1 }),
      navBadgeCounts: { "/首页": 0, "/审批中心": 1 }
    });
    vi.advanceTimersByTime(1_000);
    await workItemsStore.load("user-1", fetchWorkItemsSpy, { force: true });
    await flushMicrotasks();
    expect(latestNavCounts).toEqual({ "/首页": 0, "/审批中心": 1 });
    expect(latestNoticesProps!.items.map((item) => item.id)).toEqual(["rem-1", "res-2", "ovd-3"]);

    // 4) Cross-tab localStorage storage event immediately syncs seenNotificationIds
    const addListenerMock = window.addEventListener as unknown as ReturnType<typeof vi.fn>;
    const removeListenerMock = window.removeEventListener as unknown as ReturnType<typeof vi.fn>;
    const storageEntry = addListenerMock.mock.calls.find((call) => call[0] === "storage");
    expect(storageEntry).toBeDefined();
    const storageHandler = storageEntry![1] as (event: Partial<StorageEvent>) => void;

    // Another tab marks all current notifications read in localStorage
    const userSeenKey = workItemNotificationsLib.myNotificationsSeenStorageKey("user-1");
    window.localStorage.setItem(userSeenKey, JSON.stringify(["rem-1", "res-2", "ovd-3"]));

    // Storage event for a different user's key must be ignored
    storageHandler({
      key: workItemNotificationsLib.myNotificationsSeenStorageKey("user-2"),
      storageArea: window.localStorage
    });
    await flushMicrotasks();
    expect(latestNoticesProps!.seenIds.has("ovd-3")).toBe(false);

    // Storage event for the current user's key immediately syncs seenIds in this tab
    storageHandler({
      key: userSeenKey,
      storageArea: window.localStorage
    });
    await flushMicrotasks();
    expect(latestNoticesProps!.seenIds.has("ovd-3")).toBe(true);

    // Unmount removes the exact storage listener
    app.unmount();
    expect(removeListenerMock).toHaveBeenCalledWith("storage", storageHandler);
  });
});
