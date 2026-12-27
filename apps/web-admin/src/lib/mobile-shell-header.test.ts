import { defineComponent, h, nextTick, ref } from "vue";
import { createRenderer } from "vue";
import { describe, expect, it, vi } from "vitest";
import {
  countDecodedRouteDepth,
  createMobileShellHeaderController,
  hasInAppRouterHistory,
  isMobileSecondarySubpageRoute,
  provideMobileShellHeader,
  resolveMobileShellBackTarget,
  useMobileShellHeader,
  type MobileShellHeaderController
} from "./mobile-shell-header";

interface StubNode {
  tag: string;
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

const makeNode = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  children: [],
  parent: null
});

const renderer = createRenderer<StubNode, StubNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.text = text;
  },
  parentNode: (node) => node.parent,
  nextSibling: () => null,
  patchProp: () => undefined
});

describe("mobile-shell-header provide/inject controller", () => {
  it("registers reactive header entries, resolves priority/back merging, and cleans up on unmount", async () => {
    let controller!: MobileShellHeaderController;
    const showPage = ref(true);
    const showDetail = ref(false);
    const pageTitle = ref("集团资金池与项目内部银行总表");
    const onBack = vi.fn();

    const PageChild = defineComponent({
      setup() {
        useMobileShellHeader(() => ({
          title: pageTitle.value,
          backTo: "/资金账户",
          backLabel: "返回资金账户",
          onBack,
          priority: 10
        }));
        return () => h("div", "page");
      }
    });

    const DetailChild = defineComponent({
      setup() {
        useMobileShellHeader(() => ({
          title: "钢材采购合同 · 5月结算",
          keepBodyTitleVisible: true,
          priority: 30
        }));
        return () => h("div", "detail");
      }
    });

    const ShellHost = defineComponent({
      setup() {
        controller = provideMobileShellHeader();
        return () =>
          h("div", [
            showPage.value ? h(PageChild) : null,
            showDetail.value ? h(DetailChild) : null
          ]);
      }
    });

    const root = makeNode("root");
    const app = renderer.createApp(ShellHost);
    app.mount(root);

    expect(controller.current.value).toMatchObject({
      title: "集团资金池与项目内部银行总表",
      backTo: "/资金账户",
      backLabel: "返回资金账户",
      hasBack: true,
      keepBodyTitleVisible: false,
      hasRegisteredHeader: true
    });
    expect(controller.current.value.onBack).toBe(onBack);

    pageTitle.value = "内部银行总表（更新）";
    await nextTick();
    expect(controller.current.value.title).toBe("内部银行总表（更新）");

    // Higher-priority detail header overrides title while preserving back metadata from page header
    showDetail.value = true;
    await nextTick();
    expect(controller.current.value).toMatchObject({
      title: "钢材采购合同 · 5月结算",
      backTo: "/资金账户",
      backLabel: "返回资金账户",
      hasBack: true,
      keepBodyTitleVisible: true
    });

    // Unmounting both children restores empty state cleanly
    showDetail.value = false;
    showPage.value = false;
    await nextTick();
    expect(controller.current.value).toEqual({
      title: "",
      backTo: null,
      backLabel: "",
      onBack: null,
      hasBack: false,
      keepBodyTitleVisible: false,
      hasRegisteredHeader: false
    });

    app.unmount();
  });

  it("is a safe no-op when useMobileShellHeader is called outside AdminLayout", () => {
    const Standalone = defineComponent({
      setup() {
        useMobileShellHeader(() => ({ title: "独立测试页", backTo: "/首页" }));
        return () => h("div", "ok");
      }
    });
    const root = makeNode("root");
    const app = renderer.createApp(Standalone);
    expect(() => app.mount(root)).not.toThrow();
    app.unmount();
  });

  it("detects secondary subpage routes by registered backTo or route depth >= 2 including read-only subpages", () => {
    expect(countDecodedRouteDepth("/首页")).toBe(1);
    expect(countDecodedRouteDepth("/资金账户/内部银行总表")).toBe(2);
    expect(countDecodedRouteDepth("/%E8%B5%84%E9%87%91%E8%B4%A6%E6%88%B7/%E5%86%85%E9%83%A8%E9%93%B6%E8%A1%8C%E6%80%BB%E8%A1%A8")).toBe(2);

    expect(isMobileSecondarySubpageRoute({ path: "/首页", params: {}, meta: {} })).toBe(false);
    expect(isMobileSecondarySubpageRoute({ path: "/审批中心", params: {}, meta: {} })).toBe(false);
    expect(isMobileSecondarySubpageRoute({ path: "/项目经营", params: {}, meta: {} })).toBe(false);
    expect(isMobileSecondarySubpageRoute({ path: "/资金账户/内部银行总表", params: {}, meta: {} })).toBe(true);
    expect(isMobileSecondarySubpageRoute({ path: "/合同工作台/已签补录", params: {}, meta: {} })).toBe(true);
    expect(
      isMobileSecondarySubpageRoute(
        { path: "/历史合同接管", params: {}, meta: {} },
        { hasBack: true, backTo: "/合同工作台" }
      )
    ).toBe(true);
    expect(
      isMobileSecondarySubpageRoute(
        { path: "/资金账户/内部银行总表", params: {}, meta: { showMobileBottomNav: true } },
        { hasBack: true, backTo: "/资金账户" }
      )
    ).toBe(false);
  });

  it("detects in-app router history and resolves fallback back target safely", () => {
    expect(hasInAppRouterHistory({ back: "/首页", position: 1 })).toBe(true);
    expect(hasInAppRouterHistory({ back: null, position: 0 })).toBe(false);
    expect(hasInAppRouterHistory(null)).toBe(false);

    expect(
      resolveMobileShellBackTarget({
        registeredBackTo: "/资金账户",
        activeNavigationPath: "/资金账户/内部银行总表",
        currentPath: "/资金账户/内部银行总表"
      })
    ).toBe("/资金账户");
    expect(
      resolveMobileShellBackTarget({
        registeredBackTo: null,
        activeNavigationPath: "/合同工作台",
        currentPath: "/合同管理/c-1"
      })
    ).toBe("/合同工作台");
    expect(
      resolveMobileShellBackTarget({
        registeredBackTo: null,
        activeNavigationPath: "/资金账户/内部银行总表",
        currentPath: "/资金账户/内部银行总表"
      })
    ).toBe("/首页");

    const ctrl = createMobileShellHeaderController();
    const id = ctrl.register({ title: "A" });
    ctrl.update(id, { title: "B" });
    expect(ctrl.current.value.title).toBe("B");
    ctrl.unregister(id);
    expect(ctrl.current.value.hasRegisteredHeader).toBe(false);
  });
});
