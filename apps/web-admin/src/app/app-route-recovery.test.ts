import { createRenderer, h, nextTick, ref, ssrContextKey } from "vue";
import { readFileSync } from "node:fs";
import { createStoreRegistry } from "../stores/reactive-store";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vitest";
import App from "./App.vue";

interface StubNode {
  children: StubNode[];
  parent: StubNode | null;
}

function createNoopRenderer() {
  const detach = (node: StubNode) => {
    if (!node.parent) return;
    const index = node.parent.children.indexOf(node);
    if (index >= 0) node.parent.children.splice(index, 1);
    node.parent = null;
  };
  return createRenderer<StubNode, StubNode>({
    patchProp() {},
    insert(child, parent) {
      detach(child);
      child.parent = parent;
      parent.children.push(child);
    },
    remove: detach,
    createElement: () => ({ children: [], parent: null }),
    createText: () => ({ children: [], parent: null }),
    createComment: () => ({ children: [], parent: null }),
    setText() {},
    setElementText() {},
    parentNode: (node) => node.parent,
    nextSibling: (node) => {
      if (!node.parent) return null;
      const idx = node.parent.children.indexOf(node);
      return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
    }
  });
}

describe("App.vue route load recovery", () => {
  it("sets a visible recovery message when chunk loading fails without auto-reload and clears it on next successful navigation", async () => {
    const { createApp } = createNoopRenderer();
    const storeRegistry = createStoreRegistry();
    const chunkFailure = new TypeError(
      "Failed to fetch dynamically imported module: /assets/OwnerContractPanel-DxvzhTXR.js"
    );
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/首页",
          component: { render: () => h("div", "工作台首页") }
        },
        {
          path: "/合同工作台/已签补录",
          component: () => Promise.reject(chunkFailure)
        }
      ]
    });

    const appRef = ref<{ routeLoadError: string | null } | null>(null);
    const root: StubNode = { children: [], parent: null };
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const app = createApp({ render: () => h(App, { ref: appRef }) });
      app.provide(ssrContextKey, { modules: new Set() });
      app.use(storeRegistry);
      app.use(router);
      app.mount(root);

      expect(appRef.value?.routeLoadError).toBeNull();

      await expect(router.push("/合同工作台/已签补录?type=owner")).rejects.toThrow();
      await nextTick();

      expect(appRef.value?.routeLoadError).toContain("页面资源加载失败");
      expect(appRef.value?.routeLoadError).toContain("强制刷新");

      await router.push("/首页");
      await nextTick();

      expect(appRef.value?.routeLoadError).toBeNull();
      app.unmount();
    } finally {
      consoleErrorSpy.mockRestore();
      consoleWarnSpy.mockRestore();
    }
  });

  it("renders a TDesign recovery card with reload and home actions in template", () => {
    const source = readFileSync(new URL("./App.vue", import.meta.url), "utf8");
    expect(source).toContain('v-if="routeLoadError"');
    expect(source).toContain('role="alert"');
    expect(source).toContain("页面暂时无法打开");
    expect(source).toContain("重新加载页面");
    expect(source).toContain("返回首页");
    expect(source).toContain("app-route-progress");
    expect(source).toContain("prefers-reduced-motion: reduce");
  });

  it("shows top route progress bar only after 150ms delay and finishes cleanly without flashing on fast navigations", async () => {
    vi.useFakeTimers();
    const { createApp } = createNoopRenderer();
    const storeRegistry = createStoreRegistry();
    let resolveSlowComponent!: (component: { render: () => ReturnType<typeof h> }) => void;
    const slowComponentPromise = new Promise<{ render: () => ReturnType<typeof h> }>((resolve) => {
      resolveSlowComponent = resolve;
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/首页", component: { render: () => h("div", "首页") } },
        { path: "/快速页", component: { render: () => h("div", "快速页") } },
        {
          path: "/慢加载页",
          component: () => slowComponentPromise
        }
      ]
    });

    const appRef = ref<{ routeProgressPhase: string } | null>(null);
    const root: StubNode = { children: [], parent: null };
    try {
      const app = createApp({ render: () => h(App, { ref: appRef }) });
      app.provide(ssrContextKey, { modules: new Set() });
      app.use(storeRegistry);
      app.use(router);
      app.mount(root);

      // Fast navigation (<150ms) never becomes active
      await router.push("/首页");
      await router.push("/快速页");
      expect(appRef.value?.routeProgressPhase).toBe("idle");

      // Slow navigation (>150ms) becomes active after 150ms, then finishes cleanly
      const slowNav = router.push("/慢加载页");
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
      }
      expect(appRef.value?.routeProgressPhase).toBe("pending");
      vi.advanceTimersByTime(149);
      expect(appRef.value?.routeProgressPhase).toBe("pending");
      vi.advanceTimersByTime(1);
      expect(appRef.value?.routeProgressPhase).toBe("active");

      resolveSlowComponent({ render: () => h("div", "慢加载页") });
      await slowNav;
      expect(appRef.value?.routeProgressPhase).toBe("finishing");
      vi.advanceTimersByTime(240);
      expect(appRef.value?.routeProgressPhase).toBe("idle");

      app.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
