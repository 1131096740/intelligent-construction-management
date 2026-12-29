/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as authStoreModule from "../auth/auth.store";
import * as errorMessageModule from "../api/error-message";
import * as continuousApprovalStoreModule from "../stores/continuous-approval.store";
import * as workItemsStoreModule from "../stores/work-items.store";
import * as idleLockModule from "../lib/idle-lock";
import * as imeModule from "../lib/ime";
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

const { useAuthStore } = authStoreModule;
const { SCREEN_LOCK_STORAGE_KEY, readScreenLockState, writeScreenLockState } = screenLockStateModule;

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

class FakeBroadcastChannel {
  static channels = new Set<FakeBroadcastChannel>();
  private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();
  closed = false;

  constructor(readonly name: string) {
    FakeBroadcastChannel.channels.add(this);
  }

  addEventListener(_type: string, cb: (event: MessageEvent<unknown>) => void) {
    this.listeners.add(cb);
  }

  removeEventListener(_type: string, cb: (event: MessageEvent<unknown>) => void) {
    this.listeners.delete(cb);
  }

  postMessage(data: unknown) {
    for (const target of FakeBroadcastChannel.channels) {
      if (target === this || target.closed || target.name !== this.name) continue;
      for (const listener of target.listeners) {
        listener({ data } as MessageEvent<unknown>);
      }
    }
  }

  close() {
    this.closed = true;
    FakeBroadcastChannel.channels.delete(this);
  }
}

const passthrough = (tag = "div") =>
  defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, attrs, slots.default?.());
    }
  });

const JgIdleLockDialog = compileClientSfc("../components/JgIdleLockDialog.vue", {
  "../auth/auth.store": authStoreModule,
  "../api/error-message": errorMessageModule,
  "../lib/ime": imeModule
});

const fetchWorkItemsSpy = vi.fn(async () => ({
  queues: { pending: [] },
  noticePage: { offset: 0, size: 30 },
  recentNotices: []
}));

const routerReplaceSpy = vi.fn(async () => undefined);
const routerPushSpy = vi.fn(async () => undefined);

const AdminLayout = compileClientSfc("./AdminLayout.vue", {
  "tdesign-vue-next": {},
  "./work-item-sync": {
    installWorkItemsSync: () => () => undefined,
    broadcastWorkItemsMutated: () => undefined
  },
  "../lib/feedback-toast": feedbackToastModule,
  "vue-router": {
    useRoute: () => ({ path: "/首页", fullPath: "/首页", query: {}, hash: "", meta: { title: "首页" } }),
    useRouter: () => ({ replace: routerReplaceSpy, push: routerPushSpy })
  },
  "../api/core-flow-read.api": {
    fetchWorkItems: fetchWorkItemsSpy,
    fetchMyNotifications: vi.fn(async () => ({
      generatedAt: "",
      counts: { total: 0, reminder: 0, returned_or_voided: 0, overdue: 0, result: 0 },
      items: []
    }))
  },
  "../auth/auth.store": authStoreModule,
  "../stores/continuous-approval.store": continuousApprovalStoreModule,
  "../stores/work-items.store": workItemsStoreModule,
  "./chunk-reload-guard": chunkReloadGuard,
  "../components/BusinessNavigation.vue": { default: passthrough("nav-stub") },
  "../components/JgBrandMark.vue": { default: passthrough("brand-stub") },
  "../components/JgGlobalContinuousApprovalBar.vue": { default: passthrough("continuous-bar-stub") },
  "../components/JgCommandPalette.vue": {
    default: defineComponent({
      props: { visible: Boolean, disabled: Boolean },
      setup(props) {
        return () => h("command-palette-stub", { visible: props.visible, disabled: props.disabled });
      }
    })
  },
  "../components/JgIdleLockDialog.vue": { default: JgIdleLockDialog },
  "../components/JgNavIcon.vue": { default: passthrough("icon-stub") },
  "../components/MobileQuickActionSheet.vue": {
    default: defineComponent({
      props: { visible: Boolean },
      setup(props) {
        return () => h("quick-action-sheet-stub", { visible: props.visible });
      }
    }),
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
    roleLabels: { finance_director: "财务总监", employee: "员工" }
  },
  "../routes/route-records": {
    adminNavigationGroups: [
      { label: "工作台", items: [{ path: "/首页", label: "首页" }] }
    ],
    resolveRolePersona: () => "employee",
    visibleAdminNavigationGroups: () => [
      { key: "home", label: "工作台", items: [{ path: "/首页", label: "首页" }] }
    ]
  },
  "./business-navigation": businessNavigationLib,
  "./admin-layout-breakpoints": adminLayoutBreakpoints,
  "./legacy-layout-storage": legacyLayoutStorage,
  "./navigation-work-item-badges": navBadges,
  "./screen-watermark": screenWatermark,
  "./WorkItemNotifications.vue": { default: passthrough("work-notices-stub") },
  "./work-item-notifications": workItemNotificationsLib
});

const cleanup: Array<() => void> = [];
let windowListeners = new Map<string, Set<(event: unknown) => void>>();

function installFakeWindow(storage: Storage) {
  windowListeners = new Map();
  const fakeWindow = {
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }),
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      const set = windowListeners.get(type) ?? new Set();
      set.add(cb);
      windowListeners.set(type, set);
    },
    removeEventListener: (type: string, cb: (event: unknown) => void) => {
      windowListeners.get(type)?.delete(cb);
    },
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
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };

  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  return {
    emitStorage(event: Partial<StorageEvent>) {
      for (const cb of windowListeners.get("storage") ?? []) {
        cb(event as StorageEvent);
      }
    }
  };
}

function mountLayout() {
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
    ["TWatermark", "watermark"],
    ["TInput", "input"],
    ["TTag", "tag"]
  ]) {
    app.component(name, passthrough(tag));
  }
  app.component(
    "TDialog",
    defineComponent({
      inheritAttrs: false,
      props: { visible: Boolean, header: String },
      setup(props, { slots }) {
        return () => (props.visible ? h("dialog", { header: props.header }, slots.default?.()) : null);
      }
    })
  );
  app.component("RouterView", defineComponent({
    setup() {
      return () => h("router-view-stub", "机密财务视图内容");
    }
  }));
  app.mount(root);
  cleanup.push(() => app.unmount());
  return root;
}

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function allText(node: StubNode): string {
  return walk(node)
    .map((item) => `${item.text}${String(item.props.header ?? "")}${String(item.props.message ?? "")}`)
    .join(" ");
}

function hasRouterView(root: StubNode): boolean {
  return walk(root).some((item) => item.tag === "router-view-stub");
}

function findInput(root: StubNode, placeholder: string): StubNode {
  const node = walk(root).find((item) => item.tag === "input" && item.props.placeholder === placeholder);
  if (!node) throw new Error(`Input "${placeholder}" not found`);
  return node;
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

function seedAuthenticatedUser(id = "user-1") {
  const auth = useAuthStore();
  auth.$patch({
    accessToken: "access-token-1",
    refreshToken: "refresh-token-1",
    cookieMode: false,
    sessionExpired: false,
    user: {
      id,
      name: "张财务",
      phone: "13800138000",
      mustChangePassword: false,
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    }
  });
  return auth;
}

describe("AdminLayout real screen lock & cross-tab enforcement", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    FakeBroadcastChannel.channels.clear();
    fetchWorkItemsSpy.mockClear();
    routerReplaceSpy.mockClear();
  });

  afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    FakeBroadcastChannel.channels.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("unmounts router-view on manual lock, persists lock bound to userId, and stays locked across F5 remount until backend password verifies", async () => {
    const storage = memoryStorage();
    installFakeWindow(storage);
    seedAuthenticatedUser("user-1");

    const root = mountLayout();
    await flush();
    expect(hasRouterView(root)).toBe(true);
    expect(fetchWorkItemsSpy).toHaveBeenCalledTimes(1);

    // Click manual lock in header dropdown
    const dropdown = walk(root).find((node) => node.tag === "dropdown")!;
    (dropdown.props.onClick as (opt: { value: string }) => void)({ value: "lock" });
    await flush();

    expect(hasRouterView(root)).toBe(false);
    expect(allText(root)).not.toContain("机密财务视图内容");
    expect(allText(root)).toContain("屏幕已手动锁定");
    expect(readScreenLockState("user-1", storage)?.reason).toBe("manual");
    expect(readScreenLockState("user-2", storage)).toBeNull();

    // Simulate F5 reload: reset Pinia store, restore auth from persisted storage, and mount a brand new AdminLayout
    cleanup.splice(0).forEach((fn) => fn());
    setActiveStoreRegistry(createStoreRegistry());
    const remountedAuth = seedAuthenticatedUser("user-1");
    const remountedVerifySpy = vi
      .spyOn(remountedAuth, "verifyUnlockPassword")
      .mockRejectedValueOnce(new Error("当前密码不正确"))
      .mockResolvedValueOnce({ ok: true });
    fetchWorkItemsSpy.mockClear();
    const remountedRoot = mountLayout();
    await flush();

    // Must immediately mount in locked state with ZERO router-view and ZERO background polling
    expect(hasRouterView(remountedRoot)).toBe(false);
    expect(allText(remountedRoot)).toContain("屏幕已手动锁定");
    expect(fetchWorkItemsSpy).not.toHaveBeenCalled();

    // Wrong password cannot unlock
    const pwdInput = findInput(remountedRoot, "请输入当前账号密码");
    (pwdInput.props["onUpdate:modelValue"] as (val: string) => void)("WrongPass");
    const form = walk(remountedRoot).find((node) => node.tag === "form")!;
    (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(remountedVerifySpy).toHaveBeenCalledWith("WrongPass");
    expect(hasRouterView(remountedRoot)).toBe(false);
    expect(allText(remountedRoot)).toContain("当前密码不正确");
    expect(readScreenLockState("user-1", storage)?.reason).toBe("manual");

    // Correct password unlocks, clears persistence, and mounts router-view
    (findInput(remountedRoot, "请输入当前账号密码").props["onUpdate:modelValue"] as (val: string) => void)("CorrectPass");
    (walk(remountedRoot).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(remountedVerifySpy).toHaveBeenCalledWith("CorrectPass");
    expect(hasRouterView(remountedRoot)).toBe(true);
    expect(storage.getItem(SCREEN_LOCK_STORAGE_KEY)).toBeNull();

    // Minimal frosted-glass tokens & content surface contract
    const tokensCss = readFileSync(new URL("./design-tokens.css", import.meta.url), "utf8");
    expect(tokensCss).toContain("--jg-lock-veil-blur: 10px");
    expect(tokensCss).toContain("--jg-lock-veil-bg: rgba(15, 23, 42, 0.22)");
    expect(tokensCss).toContain("--jg-lock-transition-duration: 400ms");
    expect(tokensCss).toContain(".jg-idle-lock-dialog .t-dialog__mask");
    expect(tokensCss).toContain("prefers-reduced-motion: reduce");
    const surfaceNode = walk(remountedRoot).find(
      (node) => typeof node.props.class === "string" && node.props.class.includes("jg-lock-content-surface")
    );
    expect(surfaceNode).toBeDefined();
    expect(fetchWorkItemsSpy).toHaveBeenCalledTimes(1);
  });

  it("synchronizes lock and unlock across open tabs for the same userId while isolating other accounts", async () => {
    const storage = memoryStorage();
    const { emitStorage } = installFakeWindow(storage);
    seedAuthenticatedUser("user-1");

    const root = mountLayout();
    await flush();
    expect(hasRouterView(root)).toBe(true);

    // BroadcastChannel lock from another user is ignored
    screenLockStateModule.broadcastScreenLockMessage({
      type: "lock",
      userId: "user-2",
      reason: "idle",
      lockedAt: Date.now()
    });
    await flush();
    expect(hasRouterView(root)).toBe(true);

    // BroadcastChannel lock for user-1 locks immediately and unmounts router-view
    screenLockStateModule.broadcastScreenLockMessage({
      type: "lock",
      userId: "user-1",
      reason: "idle",
      lockedAt: Date.now()
    });
    await flush();
    expect(hasRouterView(root)).toBe(false);
    expect(allText(root)).toContain("屏幕已自动锁定");

    // BroadcastChannel unlock from another tab unlocks immediately
    screenLockStateModule.broadcastScreenLockMessage({
      type: "unlock",
      userId: "user-1"
    });
    await flush();
    expect(hasRouterView(root)).toBe(true);

    // Storage event lock & unlock also sync properly
    const lockedPayload = JSON.stringify({
      version: 1,
      locked: true,
      userId: "user-1",
      reason: "manual",
      lockedAt: Date.now()
    });
    emitStorage({ key: SCREEN_LOCK_STORAGE_KEY, newValue: lockedPayload });
    await flush();
    expect(hasRouterView(root)).toBe(false);

    emitStorage({
      key: SCREEN_LOCK_STORAGE_KEY,
      oldValue: lockedPayload,
      newValue: null
    });
    await flush();
    expect(hasRouterView(root)).toBe(true);

    // Persisted lock for user-1 must NOT lock user-2 on mount
    cleanup.splice(0).forEach((fn) => fn());
    writeScreenLockState({ userId: "user-1", reason: "manual" }, storage);
    seedAuthenticatedUser("user-2");
    const user2Root = mountLayout();
    await flush();
    expect(hasRouterView(user2Root)).toBe(true);
  });

  it("enforces real screen lock on session_expired (unmounts router-view) and preserves active 2FA flow across mode updates", async () => {
    const storage = memoryStorage();
    installFakeWindow(storage);
    const auth = seedAuthenticatedUser("user-1");

    const root = mountLayout();
    await flush();
    expect(hasRouterView(root)).toBe(true);

    // 401 session expiry triggers real screen lock: business DOM must unmount (security #759)
    auth.markSessionExpired();
    await flush();

    expect(hasRouterView(root)).toBe(false);
    expect(allText(root)).not.toContain("机密财务视图内容");
    expect(allText(root)).toContain("登录状态已过期，请验证密码继续");
    expect(allText(root)).toContain("当前页面业务视图已隐藏");

    // Trigger 2FA challenge during session_expired recovery
    vi.spyOn(auth, "login").mockRejectedValueOnce(
      new authStoreModule.TwoFactorChallengeError("challenge-layout-2fa", "138****8000", 60)
    );
    const verify2faSpy = vi.spyOn(auth, "verifyTwoFactorLogin").mockImplementation(async () => {
      auth.accessToken = "recovered-token-2fa";
      auth.sessionExpired = false;
      return auth.user!;
    });

    (findInput(root, "请输入当前账号密码").props["onUpdate:modelValue"] as (val: string) => void)("ValidPass@123");
    (walk(root).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(allText(root)).toContain("138****8000");
    (findInput(root, "请输入 6 位数字验证码").props["onUpdate:modelValue"] as (val: string) => void)("123456");
    await nextTick();

    // Cross-tab lock message arriving during 2FA must not wipe the active 2FA challenge
    screenLockStateModule.broadcastScreenLockMessage({
      type: "lock",
      userId: "user-1",
      reason: "manual",
      lockedAt: Date.now()
    });
    await flush();

    expect(hasRouterView(root)).toBe(false);
    expect(findInput(root, "请输入 6 位数字验证码").props.modelValue).toBe("123456");

    // Completing 2FA unlocks and remounts router-view
    (walk(root).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(verify2faSpy).toHaveBeenCalledWith("challenge-layout-2fa", "123456");
    expect(hasRouterView(root)).toBe(true);
    expect(allText(root)).toContain("机密财务视图内容");
  });
});
