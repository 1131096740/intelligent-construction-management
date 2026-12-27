import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, START_LOCATION } from "vue-router";
import { ARCHIVE_READ_ROLE_KEYS, navigationEntryRoleKeys } from "@jiangkong/shared-domain";
import {
  BrowserHistoryScrollPositionRegistry,
  ROUTE_FORBIDDEN_WARNING_MESSAGE,
  ROUTE_NOT_FOUND_WARNING_MESSAGE,
  buildEncodedRouteRedirect,
  buildRouteDocumentTitle,
  createBrowserHistoryScrollPositionRegistryInstaller,
  createDecodedPathHistory,
  createRouteForbiddenNotifier,
  createRouteNotFoundNotifier,
  decodeRoutePathOnly,
  focusMainContent,
  isRouteRoleForbidden,
  resetViewportScrollTop,
  resolveRouteAccess,
  resolveRouteNavigation,
  resolveScreenLockNavigation,
  resolveServerRouteAccess,
  resolveRouteScrollPosition,
  shouldFocusMainContentAfterNavigation
} from "./index";
import {
  adminNavigationItems,
  adminNavigationGroups,
  contractMaintenanceRoleKeys,
  contractScenarioAdminRoleKeys,
  contractScenarioReadRoleKeys,
  projectOperationsRoleKeys,
  ownerSettlementPaymentsRoleKeys,
  historicalTakeoverRoleKeys,
  organizationAdminRoleKeys,
  companyEntityReaderRoleKeys,
  settlementTemplateAdminRoleKeys,
  settlementTemplateReadRoleKeys,
  settlementMaintenanceRoleKeys,
  visibleAdminNavigationGroups,
  visibleAdminNavigationItems,
  webAdminRoutes
} from "./route-records";

describe("web admin routes", () => {
  it("旧结算新建路由转到结算工作台并保留带坐标的历史链接", async () => {
    const legacy = childRoute("结算工作台/新建");
    const component = { render: () => null };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/结算工作台/新建", component, beforeEnter: legacy?.beforeEnter },
        { path: "/结算工作台", component },
        { path: "/", component }
      ]
    });

    await router.push("/结算工作台/新建");
    expect(router.currentRoute.value.path).toBe("/结算工作台");
    await router.push({ path: "/结算工作台/新建", query: { project: "project-1" } });
    expect(router.currentRoute.value.path).toBe("/结算工作台");
    expect(router.currentRoute.value.query).toEqual({ project: "project-1" });
    await router.push({ path: "/结算工作台/新建", query: { project: "project-1", draftId: "draft-1" } });
    expect(router.currentRoute.value.path).toBe("/结算工作台/新建");
    expect(router.currentRoute.value.query).toEqual({ project: "project-1", draftId: "draft-1" });
  });

  function browserWindowStub(position: number) {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    return {
      windowRef: {
        addEventListener,
        removeEventListener,
        history: { state: { position } },
        location: {
          pathname: "/首页",
          search: "",
          hash: ""
        },
        scrollX: 0,
        scrollY: 0
      } as unknown as Window,
      addEventListener,
      removeEventListener
    };
  }

  function childRoute(path: string) {
    return webAdminRoutes.find((route) => route.path === "/")?.children?.find((route) => route.path === path);
  }

  function redirectOf(path: string, params: Record<string, string> = {}, query: Record<string, string> = {}) {
    const redirect = childRoute(path)?.redirect;
    return typeof redirect === "function" ? redirect({ params, query } as never, {} as never) : redirect;
  }

  it("allows the business-party create route only when its server action is present and falls back to /首页", async () => {
    const route = {
      fullPath: "/合作单位档案/新建",
      meta: { requiredServerAction: "business_party.create" as const }
    };

    await expect(resolveServerRouteAccess(route, async () => true)).resolves.toBe(true);
    await expect(resolveServerRouteAccess(route, async () => false)).resolves.toEqual({
      path: "/首页"
    });
  });

  it("fails the business-party create route closed to /首页 when capability verification errors", async () => {
    await expect(
      resolveServerRouteAccess(
        {
          fullPath: "/合作单位档案/新建",
          meta: { requiredServerAction: "business_party.create" }
        },
        async () => {
          throw new Error("capability unavailable");
        }
      )
    ).resolves.toEqual({
      path: "/首页"
    });
  });

  it("tightens the 6 high-frequency business routes to role_scoped and blocks super_admin and employee direct visits", () => {
    const guardedRoutes = [
      ["合同工作台", "contract_workbench"],
      ["结算工作台", "settlement_workbench"],
      ["付款工作台", "payment_workbench"],
      ["付款管理", "ledger_payment"],
      ["合作单位档案", "business_parties"],
      ["合同模板库/:templateId", "contract_template_library"]
    ] as const;

    for (const [routePath, entryKey] of guardedRoutes) {
      const record = childRoute(routePath);
      const expectedRoles = navigationEntryRoleKeys(entryKey);
      expect(record?.meta?.accessMode, `${routePath} 应为 role_scoped`).toBe("role_scoped");
      expect(record?.meta?.requiredRoleKeys, `${routePath} 岗位集合应与导航入口 ${entryKey} 一致`).toEqual(
        expectedRoles
      );
      for (const deniedRole of ["super_admin", "employee"] as const) {
        expect(
          resolveRouteAccess(
            { meta: record?.meta ?? {}, fullPath: `/${routePath}` },
            { isAuthenticated: true, roleKeys: [deniedRole], globalRoleKeys: [deniedRole] }
          ),
          `${deniedRole} 直访 /${routePath} 应重定向回 /首页`
        ).toEqual({ path: "/首页" });
      }
      expect(
        resolveRouteAccess(
          { meta: record?.meta ?? {}, fullPath: `/${routePath}` },
          { isAuthenticated: true, roleKeys: [expectedRoles![0]!], globalRoleKeys: [expectedRoles![0]!] }
        ),
        `获权岗位 ${expectedRoles![0]} 应可访问 /${routePath}`
      ).toBe(true);
    }
  });

  it("defines a public login route", () => {
    const loginRoute = webAdminRoutes.find((route) => route.path === "/login");

    expect(loginRoute?.component).toBeDefined();
    expect(loginRoute?.meta?.public).toBe(true);
  });

  it("defines a forced password change route", () => {
    const changePasswordRoute = webAdminRoutes.find((route) => route.path === "/change-password");

    expect(changePasswordRoute?.component).toBeDefined();
    expect(changePasswordRoute?.meta?.passwordChange).toBe(true);
  });

  it("redirects legacy receipt and spot payment workbench routes into the merged spot procurement workbench while preserving query", () => {
    expect(redirectOf("零星采购收货/:procurementId")).toBe("/零星采购工作台");
    expect(redirectOf("收货确认工作台")).toBe("/零星采购工作台");
    expect(redirectOf("零星材料付款工作台")).toEqual({
      path: "/零星采购工作台",
      query: { tab: "payments" }
    });
    expect(redirectOf("零星材料付款工作台", {}, { project: "proj-1" })).toEqual({
      path: "/零星采购工作台",
      query: { project: "proj-1", tab: "payments" }
    });
  });

  it("derives document titles from route metadata or the Chinese path", () => {
    expect(buildRouteDocumentTitle({ path: "/项目经营", meta: { title: "项目经营" } })).toBe("项目经营 - 建工智管");
    expect(buildRouteDocumentTitle({ path: "/付款管理/FK-2026-012", meta: {} })).toBe("FK-2026-012 - 建工智管");
  });

  it("normalizes an encoded Chinese route before access checks", () => {
    expect(
      buildEncodedRouteRedirect({
        path: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90",
        query: { tab: "roles" },
        hash: "#members"
      })
    ).toEqual({
      path: "/组织权限",
      query: { tab: "roles" },
      hash: "#members",
      replace: true
    });
  });

  it("leaves canonical and malformed route paths unchanged", () => {
    expect(buildEncodedRouteRedirect({ path: "/组织权限", query: {}, hash: "" })).toBeNull();
    expect(buildEncodedRouteRedirect({ path: "/组织权限%ZZ", query: {}, hash: "" })).toBeNull();
  });

  it("decodes percent-encoded Chinese paths at the history layer without emitting Vue Router No match found warnings", async () => {
    expect(decodeRoutePathOnly("/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0?tab=list#top")).toBe(
      "/合同工作台?tab=list#top"
    );
    expect(decodeRoutePathOnly("/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0")).toBe("/合同工作台");
    expect(decodeRoutePathOnly("/合同工作台?q=%E4%B8%AD%E6%96%87")).toBe("/合同工作台?q=%E4%B8%AD%E6%96%87");
    expect(decodeRoutePathOnly("/组织权限%ZZ")).toBe("/组织权限%ZZ");

    const rawHistory = createMemoryHistory();
    rawHistory.replace("/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0?tab=list#top");
    const decodedHistory = createDecodedPathHistory(rawHistory);
    expect(decodedHistory.location).toBe("/合同工作台?tab=list#top");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const testRouter = createRouter({
        history: decodedHistory,
        routes: [{ path: "/合同工作台", component: { render: () => null } }]
      });
      await testRouter.push(decodedHistory.location);
      expect(testRouter.currentRoute.value.path).toBe("/合同工作台");
      expect(testRouter.currentRoute.value.query).toEqual({ tab: "list" });
      expect(testRouter.currentRoute.value.hash).toBe("#top");
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("throttles friendly 404 toast notifications when unknown paths fall back to /首页", () => {
    let currentTime = 5_000;
    const notify = vi.fn();
    const notifier = createRouteNotFoundNotifier({
      notify,
      cooldownMs: 2000,
      now: () => currentTime
    });

    expect(notifier.notifyNotFound()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith(ROUTE_NOT_FOUND_WARNING_MESSAGE);

    currentTime += 500;
    expect(notifier.notifyNotFound()).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);

    currentTime += 1500;
    expect(notifier.notifyNotFound()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("aligns meta.title with sidebar labels for unified naming routes", () => {
    expect(childRoute("更正中心")?.meta?.title).toBe("统一财务更正");
    expect(childRoute("资金移动工作台")?.meta?.title).toBe("历史资金移动（只读）");
  });

  it("normalizes an encoded Chinese route during initial navigation", () => {
    expect(
      resolveRouteNavigation(
        {
          path: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90",
          fullPath: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90?tab=roles#members",
          query: { tab: "roles" },
          hash: "#members",
          meta: {},
          matched: []
        },
        START_LOCATION,
        { isAuthenticated: false, roleKeys: [] }
      )
    ).toEqual({
      path: "/组织权限",
      query: { tab: "roles" },
      hash: "#members",
      replace: true
    });
  });

  it("normalizes an encoded unmatched target during in-app history navigation", () => {
    expect(
      resolveRouteNavigation(
        {
          path: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90",
          fullPath: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90?tab=roles#members",
          query: { tab: "roles" },
          hash: "#members",
          meta: {},
          matched: []
        },
        { matched: [{}] },
        { isAuthenticated: false, roleKeys: [] }
      )
    ).toEqual({
      path: "/组织权限",
      query: { tab: "roles" },
      hash: "#members",
      replace: true
    });
  });

  it("keeps an already matched target and still applies access checks", () => {
    expect(
      resolveRouteNavigation(
        {
          path: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90",
          fullPath: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90?tab=roles#members",
          query: { tab: "roles" },
          hash: "#members",
          meta: {},
          matched: [{}]
        },
        { matched: [{}] },
        { isAuthenticated: false, roleKeys: [] }
      )
    ).toEqual({
      path: "/login",
      query: {
        redirect: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90?tab=roles#members"
      }
    });
  });

  it("redirects canonical and malformed unmatched targets to /首页 for authenticated users and /login for guests (no blank screen)", () => {
    const auth = {
      isAuthenticated: true,
      roleKeys: [] as const
    };

    expect(
      resolveRouteNavigation(
        {
          path: "/不存在的旧页面",
          fullPath: "/不存在的旧页面",
          query: {},
          hash: "",
          meta: {},
          matched: []
        },
        { matched: [{}] },
        auth
      )
    ).toEqual({ path: "/首页", replace: true });
    expect(
      resolveRouteNavigation(
        {
          path: "/组织权限%ZZ",
          fullPath: "/组织权限%ZZ",
          query: {},
          hash: "",
          meta: {},
          matched: []
        },
        { matched: [{}] },
        auth
      )
    ).toEqual({ path: "/首页", replace: true });
    expect(
      resolveRouteNavigation(
        {
          path: "/不存在的旧页面",
          fullPath: "/不存在的旧页面",
          query: {},
          hash: "",
          meta: {},
          matched: []
        },
        { matched: [{}] },
        { isAuthenticated: false, roleKeys: [] }
      )
    ).toEqual({ path: "/login", query: { redirect: "/不存在的旧页面" } });
  });

  it("restores browser history position before considering hash", () => {
    expect(
      resolveRouteScrollPosition(
        { hash: "#files%20archive" },
        { left: 0, top: 640 },
        { left: 0, top: 350 }
      )
    ).toEqual({ left: 0, top: 640 });
  });

  it("installs one scroll registry per window and removes listeners before reinstall", () => {
    const installer =
      createBrowserHistoryScrollPositionRegistryInstaller();
    const firstWindow = browserWindowStub(1);
    const secondWindow = browserWindowStub(2);

    const firstRegistry = installer.install(firstWindow.windowRef);
    expect(installer.install(firstWindow.windowRef)).toBe(firstRegistry);
    expect(firstWindow.addEventListener).toHaveBeenCalledTimes(1);

    const secondRegistry = installer.install(secondWindow.windowRef);
    expect(secondRegistry).not.toBe(firstRegistry);
    expect(secondWindow.addEventListener).toHaveBeenCalledTimes(1);

    const firstHandler = firstWindow.addEventListener.mock.calls[0]?.[1];
    const secondHandler = secondWindow.addEventListener.mock.calls[0]?.[1];
    installer.dispose();
    expect(firstWindow.removeEventListener).toHaveBeenCalledWith(
      "popstate",
      firstHandler
    );
    expect(secondWindow.removeEventListener).toHaveBeenCalledWith(
      "popstate",
      secondHandler
    );

    const reinstalled = installer.install(firstWindow.windowRef);
    expect(reinstalled).not.toBe(firstRegistry);
    expect(firstWindow.addEventListener).toHaveBeenCalledTimes(2);
  });

  it("restores a back target from its frozen history scroll when the map has no target", () => {
    const registry = new BrowserHistoryScrollPositionRegistry({ position: 2 });

    registry.capturePopState(
      {
        position: 1,
        scroll: { left: 0, top: 700 }
      },
      { left: 0, top: 350 },
      "/%E9%A6%96%E9%A1%B5"
    );

    expect(
      registry.consumePendingScrollPosition(
        { position: 1, scroll: false },
        "/首页"
      )
    ).toEqual({ left: 0, top: 700 });
  });

  it("restores a pending forward target by browser history position", () => {
    const registry = new BrowserHistoryScrollPositionRegistry({ position: 1 });

    registry.capturePopState(
      { position: 0 },
      { left: 0, top: 350 },
      "/合同工作台/合同-A"
    );
    expect(
      registry.consumePendingScrollPosition(
        { position: 0 },
        "/合同工作台/合同-A"
      )
    ).toBeNull();
    registry.syncCurrentPosition({ position: 0 });

    registry.capturePopState(
      { position: 1, scroll: false },
      { left: 0, top: 700 },
      "/合同工作台/合同-B"
    );

    expect(
      resolveRouteScrollPosition(
        { hash: "" },
        null,
        registry.consumePendingScrollPosition(
          { position: 1 },
          "/合同工作台/合同-B"
        )
      )
    ).toEqual({ left: 0, top: 350 });
  });

  it("clears rollback pop state before the next ordinary push", () => {
    const registry = new BrowserHistoryScrollPositionRegistry({ position: 1 });

    registry.capturePopState(
      { position: 0 },
      { left: 0, top: 350 },
      "/合同工作台/合同-A"
    );
    registry.capturePopState(
      { position: 1 },
      { left: 0, top: 350 },
      "/合同工作台/合同-B"
    );

    expect(
      resolveRouteScrollPosition(
        { hash: "" },
        null,
        registry.consumePendingScrollPosition(
          { position: 2 },
          "/合同工作台/合同-C"
        )
      )
    ).toEqual({ left: 0, top: 0 });
  });

  it("does not restore a pop target after an access redirect reuses its position", () => {
    const registry = new BrowserHistoryScrollPositionRegistry({ position: 0 });

    registry.capturePopState(
      { position: 1 },
      { left: 0, top: 700 },
      "/合同工作台/合同-B"
    );
    expect(
      registry.consumePendingScrollPosition(
        { position: 1 },
        "/合同工作台/合同-B"
      )
    ).toBeNull();
    registry.syncCurrentPosition({ position: 1 });
    registry.capturePopState(
      { position: 0 },
      { left: 0, top: 350 },
      "/合同工作台/合同-A"
    );

    expect(
      resolveRouteScrollPosition(
        { hash: "" },
        null,
        registry.consumePendingScrollPosition(
          { position: 0 },
          "/login?redirect=/合同工作台/合同-A"
        )
      )
    ).toEqual({ left: 0, top: 0 });
  });

  it("matches encoded and decoded forms of the same pop target", () => {
    const registry = new BrowserHistoryScrollPositionRegistry({ position: 0 });

    registry.capturePopState(
      { position: 1 },
      { left: 0, top: 700 },
      "/合同工作台/合同-B"
    );
    expect(
      registry.consumePendingScrollPosition(
        { position: 1 },
        "/合同工作台/合同-B"
      )
    ).toBeNull();
    registry.syncCurrentPosition({ position: 1 });
    registry.capturePopState(
      {
        position: 0,
        scroll: { left: 0, top: 999 }
      },
      { left: 0, top: 350 },
      "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0/%E5%90%88%E5%90%8C-A?tab=bill#rows"
    );

    expect(
      registry.consumePendingScrollPosition(
        { position: 0 },
        "/合同工作台/合同-A?tab=bill#rows"
      )
    ).toEqual({ left: 0, top: 700 });
  });

  it("ignores malformed target history scroll values", () => {
    const malformedScrollValues = [
      null,
      false,
      { left: 0 },
      { top: 700 },
      { left: 0, top: Number.POSITIVE_INFINITY },
      { left: "0", top: 700 }
    ];

    for (const scroll of malformedScrollValues) {
      const registry = new BrowserHistoryScrollPositionRegistry({
        position: 2
      });
      registry.capturePopState(
        { position: 1, scroll },
        { left: 0, top: 350 },
        "/首页"
      );

      expect(
        registry.consumePendingScrollPosition(
          { position: 1, scroll: false },
          "/首页"
        )
      ).toBeNull();
    }
  });

  it("uses the route hash unchanged when no saved position exists", () => {
    expect(
      resolveRouteScrollPosition(
        { hash: "#files%20archive" },
        null
      )
    ).toEqual({ el: "#files%20archive" });
  });

  it("returns to the top for a route without a hash", () => {
    expect(resolveRouteScrollPosition({ hash: "" }, null)).toEqual({ left: 0, top: 0 });
    expect(resolveRouteScrollPosition({ hash: "#" }, null)).toEqual({ left: 0, top: 0 });
    expect(resolveRouteScrollPosition({}, null)).toEqual({ left: 0, top: 0 });
  });

  it("focuses the main content landmark after route changes", () => {
    const focus = vi.fn();
    const documentRef = {
      querySelector: vi.fn(() => ({ focus }))
    };

    focusMainContent(documentRef as never);

    expect(documentRef.querySelector).toHaveBeenCalledWith("#main-content");
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("resets both window and mobile #main-content scroll container to top", () => {
    const windowScrollTo = vi.fn();
    const mainScrollTo = vi.fn();
    resetViewportScrollTop(
      { scrollTo: windowScrollTo },
      { querySelector: vi.fn(() => ({ scrollTo: mainScrollTo }) as unknown as HTMLElement) }
    );
    expect(windowScrollTo).toHaveBeenCalledWith(0, 0);
    expect(mainScrollTo).toHaveBeenCalledWith({ top: 0, left: 0 });

    // Falls back to scrollTop/scrollLeft assignment when Element.scrollTo is absent
    const fallbackEl = { scrollTop: 320, scrollLeft: 18 };
    resetViewportScrollTop(
      { scrollTo: windowScrollTo },
      { querySelector: vi.fn(() => fallbackEl as unknown as HTMLElement) }
    );
    expect(fallbackEl.scrollTop).toBe(0);
    expect(fallbackEl.scrollLeft).toBe(0);
  });

  it("does not throw when the main content landmark is missing", () => {
    const documentRef = {
      querySelector: vi.fn(() => null)
    };

    expect(() => focusMainContent(documentRef as never)).not.toThrow();
    expect(documentRef.querySelector).toHaveBeenCalledWith("#main-content");
  });

  it("focuses main content only on successful path changes and skips same-path query sync", () => {
    expect(
      shouldFocusMainContentAfterNavigation({ path: "/结算工作台" }, { path: "/首页" })
    ).toBe(true);
    expect(
      shouldFocusMainContentAfterNavigation({ path: "/结算工作台" }, { path: "/结算工作台" })
    ).toBe(false);
    expect(
      shouldFocusMainContentAfterNavigation(
        { path: "/结算工作台" },
        { path: "/首页" },
        new Error("navigation aborted")
      )
    ).toBe(false);
  });

  it("detects role-forbidden routes and throttles warning toasts without spamming", () => {
    const projectRoute = {
      meta: childRoute("项目经营")?.meta ?? {},
      fullPath: "/项目经营"
    };
    const orgRoute = {
      meta: childRoute("组织权限")?.meta ?? {},
      fullPath: "/组织权限"
    };

    expect(
      isRouteRoleForbidden(projectRoute, { isAuthenticated: true, roleKeys: ["contract_staff"] })
    ).toBe(true);
    expect(
      isRouteRoleForbidden(orgRoute, {
        isAuthenticated: true,
        roleKeys: ["super_admin"],
        globalRoleKeys: []
      })
    ).toBe(true);
    expect(
      isRouteRoleForbidden(projectRoute, { isAuthenticated: false, roleKeys: [] })
    ).toBe(false);
    expect(
      isRouteRoleForbidden(projectRoute, { isAuthenticated: true, roleKeys: ["finance_director"] })
    ).toBe(false);
    expect(
      isRouteRoleForbidden(projectRoute, {
        isAuthenticated: true,
        mustChangePassword: true,
        roleKeys: ["contract_staff"]
      })
    ).toBe(false);

    let currentTime = 10_000;
    const notify = vi.fn();
    const notifier = createRouteForbiddenNotifier({
      notify,
      cooldownMs: 2000,
      now: () => currentTime
    });

    expect(notifier.notifyForbidden()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith(ROUTE_FORBIDDEN_WARNING_MESSAGE);

    currentTime += 500;
    expect(notifier.notifyForbidden()).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);

    currentTime += 1500;
    expect(notifier.notifyForbidden()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("redirects the root path to the contract ledger", () => {
    const rootRoute = webAdminRoutes.find((route) => route.path === "/");

    expect(rootRoute).toBeDefined();
    expect(rootRoute?.redirect).toBe("/首页");
    expect(rootRoute?.meta?.requiresAuth).toBe(true);
  });

  it("renders Chinese primary business modules under the admin layout", () => {
    const shellRoute = webAdminRoutes.find((route) => route.path === "/");
    const childPaths = shellRoute?.children?.map((route) => route.path);

    expect(shellRoute?.component).toBeDefined();
    expect(childPaths).toEqual(expect.arrayContaining([
      "首页",
      "全局搜索",
      "合同管理",
      "历史合同接管",
      "合同工作台",
      "合同工作台/新建",
      "合同工作台/:contractId",
      "合同管理/:contractId",
      "结算工作台",
      "结算管理",
      "统一资金办理工作台",
      "付款工作台",
      "付款管理",
      "零星采购工作台",
      "零星采购/:procurementId",
      "零星材料付款工作台",
      "零星材料付款/:paymentId",
      "收货确认工作台",
      "费用与报销工作台",
      "费用与报销工作台/新建",
      "费用与报销/:claimId",
      "费用与报销/:claimId/修改草稿",
      "费用与报销/:claimId/办理审批",
      "费用与报销/:claimId/调整付款主体",
      "费用与报销/:claimId/登记付款",
      "其他项目付款",
      "资料库",
      "审批中心",
      "审计日志",
      "我方公司主体",
      "合同模板库",
      "结算模板库",
      "合作单位档案",
      "委托台账",
      "组织权限",
      "系统配置",
      "项目经营",
      "业主结算与收款",
      "历史经营接管",
      "项目花名册"
    ]));
  });

  it("renders the real home workbench instead of the placeholder page", () => {
    expect(String(childRoute("首页")?.component)).toContain("HomePage.vue");
    expect(String(childRoute("首页")?.component)).not.toContain("RoutePlaceholderPage.vue");
  });

  it("keeps legacy English routes as redirects to Chinese routes", () => {
    expect(redirectOf("contracts")).toBe("/合同工作台");
    expect(redirectOf("contracts/new")).toBe("/合同工作台/新建");
    expect(redirectOf("contract-takeovers")).toBe("/历史合同接管");
    expect(redirectOf("contracts/:contractId/workbench", { contractId: "HT-1" })).toBe("/合同工作台/HT-1");
    expect(redirectOf("settlements")).toBe("/结算工作台");
    expect(redirectOf("settlements/new")).toBe("/结算工作台");
    expect(redirectOf("settlements/new", {}, { project: "proj-1" })).toEqual({
      path: "/结算工作台",
      query: { project: "proj-1" }
    });
    expect(redirectOf("settlements/new", {}, { draftId: "draft-1" })).toEqual({
      path: "/结算工作台/新建",
      query: { draftId: "draft-1" }
    });
    expect(redirectOf("settlement-templates")).toBe("/结算模板库");
    expect(redirectOf("settlement-templates/:templateId", { templateId: "TPL-1" })).toBe("/结算模板库/TPL-1");
    expect(redirectOf("payments")).toBe("/付款管理");
    expect(redirectOf("payments/new")).toBe("/付款工作台");
    expect(redirectOf("spot-procurements")).toBe("/零星采购工作台");
    expect(
      redirectOf("spot-procurements/:procurementId", {
        procurementId: "LXCG-1"
      })
    ).toBe("/零星采购/LXCG-1");
    expect(redirectOf("spot-procurement-payments")).toEqual({
      path: "/零星采购工作台",
      query: { tab: "payments" }
    });
    expect(redirectOf("spot-procurement-payments", {}, { project: "proj-1" })).toEqual({
      path: "/零星采购工作台",
      query: { project: "proj-1", tab: "payments" }
    });
    expect(
      redirectOf("spot-procurement-payments/:paymentId", {
        paymentId: "LXFK-1"
      })
    ).toBe("/零星材料付款/LXFK-1");
    expect(redirectOf("spot-procurement-receipts")).toBe(
      "/零星采购工作台"
    );
    expect(redirectOf("archives")).toBe("/资料库");
    expect(redirectOf("project-roster")).toBe("/项目花名册");
    expect(redirectOf("search")).toBe("/全局搜索");
    expect(redirectOf("approval-center")).toBe("/审批中心");
    expect(redirectOf("audit")).toBe("/审计日志");
    expect(redirectOf("contract-templates")).toBe("/合同模板库");
    expect(redirectOf("business-parties")).toBe("/合作单位档案");
    expect(redirectOf("business-parties/new")).toBe("/合作单位档案/新建");
    expect(redirectOf("business-parties/:partyId", { partyId: "BP-1" })).toBe("/合作单位档案/BP-1");
    expect(childRoute("合作单位档案")?.component).toBeDefined();
    expect(childRoute("合作单位档案")?.meta?.requiredGlobalRoleKeys).toBeUndefined();
    expect(redirectOf("结算模板库/新建")).toBe("/结算模板工作台/新建");
    expect(redirectOf("settlement-templates/new")).toBe("/结算模板工作台/新建");
    expect(redirectOf("delegations")).toBe("/委托台账");
    expect(redirectOf("审批委托")).toBe("/委托台账");
    expect(redirectOf("项目历史经营接管")).toBe("/历史经营接管");
    expect(redirectOf("settings")).toBe("/系统配置");
    expect(redirectOf("organization")).toBe("/组织权限");
  });

  it("supports encoded Chinese URL aliases for /审批委托 and /项目历史经营接管", async () => {
    const encodedDelegation = buildEncodedRouteRedirect({
      path: encodeURI("/审批委托"),
      query: { tab: "mine" },
      hash: ""
    });
    expect(encodedDelegation).toEqual({
      path: "/审批委托",
      query: { tab: "mine" },
      hash: "",
      replace: true
    });

    const encodedTakeover = buildEncodedRouteRedirect({
      path: encodeURI("/项目历史经营接管"),
      query: { projectId: "p-1" },
      hash: ""
    });
    expect(encodedTakeover).toEqual({
      path: "/项目历史经营接管",
      query: { projectId: "p-1" },
      hash: "",
      replace: true
    });

    const testRouter = createRouter({
      history: createMemoryHistory(),
      routes: webAdminRoutes
    });
    await testRouter.push("/审批委托");
    expect(testRouter.currentRoute.value.path).toBe("/委托台账");
    await testRouter.push("/项目历史经营接管");
    expect(testRouter.currentRoute.value.path).toBe("/历史经营接管");
  }, 15_000);

  it("guards project operations as a business module shell", () => {
    expect(childRoute("项目经营")?.meta).toMatchObject({
      requiredRoleKeys: projectOperationsRoleKeys
    });
    expect(String(childRoute("项目经营")?.component)).toContain("ProjectOperatingOverviewPage.vue");
  });

  it("surfaces 历史经营接管, 结算模板工作台, and 组织权限 into formal role-scoped sidebar navigation", () => {
    const ownerLedgerRoute = childRoute("业主结算与收款");
    const takeoverRoute = childRoute("历史经营接管");
    const settlementTemplateRoute = childRoute("结算模板工作台");
    const orgRoute = childRoute("组织权限");

    expect(String(ownerLedgerRoute?.component)).toContain("OwnerSettlementPaymentPage.vue");
    expect(ownerLedgerRoute?.meta).toMatchObject({
      requiredRoleKeys: ownerSettlementPaymentsRoleKeys,
      title: "业主结算与收款"
    });
    expect(String(takeoverRoute?.component)).toContain("ProjectOperatingTakeoverPage.vue");
    expect(String(settlementTemplateRoute?.component)).toContain("SettlementTemplateListPage.vue");
    expect(String(orgRoute?.component)).toContain("OrganizationManagementPage.vue");
    expect(adminNavigationItems.some((item) => item.path === "/业主结算与收款")).toBe(true);
    expect(adminNavigationItems.some((item) => item.path === "/历史经营接管")).toBe(true);
    expect(adminNavigationItems.some((item) => item.path === "/结算模板工作台")).toBe(true);
    expect(adminNavigationItems.some((item) => item.path === "/组织权限")).toBe(true);

    const allowedRoles = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "project_manager",
      "contract_director",
      "contract_staff",
      "budget_director",
      "budget_staff",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_accountant",
      "finance_staff"
    ] as const;
    for (const role of allowedRoles) {
      expect(
        visibleAdminNavigationItems([role], [role]).map((item) => item.path),
        `${role} 应能看到业主结算与收款导航`
      ).toContain("/业主结算与收款");
    }
    for (const role of ["super_admin", "employee"] as const) {
      expect(
        visibleAdminNavigationItems([role], [role]).map((item) => item.path),
        `${role} 不应看到业主结算与收款导航`
      ).not.toContain("/业主结算与收款");
    }
    for (const role of ["contract_staff", "contract_director", "finance_accountant", "finance_director", "chairman"] as const) {
      expect(visibleAdminNavigationItems([role], [role]).map((item) => item.path)).toContain("/历史经营接管");
    }
    for (const denied of ["employee", "super_admin"] as const) {
      expect(visibleAdminNavigationItems([denied], [denied]).map((item) => item.path)).not.toContain("/历史经营接管");
    }
  });

  it("exposes project expense approval detail without the funds overview role allowlist", () => {
    const route = childRoute("项目支出/:projectId/:expenseRequestId");

    expect(String(route?.component)).toContain("ProjectExpenseApprovalDetailPage.vue");
    expect(route?.meta?.requiredRoleKeys).toBeUndefined();
  });

  it("guards historical contract takeover as a contract department module", () => {
    expect(childRoute("历史合同接管")?.meta).toMatchObject({
      requiredRoleKeys: historicalTakeoverRoleKeys
    });
    expect(String(childRoute("历史合同接管")?.component)).toContain("ContractTakeoverPage.vue");
  });

  it("uses Chinese top-level navigation labels and paths across 6 consolidated groups", () => {
    expect(adminNavigationItems.map((item) => ({ label: item.label, path: item.path }))).toEqual([
      { label: "首页", path: "/首页" },
      { label: "审批中心", path: "/审批中心" },
      { label: "全局搜索", path: "/全局搜索" },
      { label: "审批单留存", path: "/审批单留存" },
      { label: "审批委托", path: "/委托台账" },
      { label: "合同工作台", path: "/合同工作台" },
      { label: "结算工作台", path: "/结算工作台" },
      { label: "已签合同补录", path: "/合同工作台/已签补录" },
      { label: "历史合同接管", path: "/历史合同接管" },
      { label: "合同台账", path: "/合同台账" },
      { label: "结算台账", path: "/结算台账" },
      { label: "财务报表中心", path: "/财务报表中心" },
      { label: "内部银行总表", path: "/资金账户/内部银行总表" },
      { label: "资金办理工作台", path: "/统一资金办理工作台" },
      { label: "项目资金计划", path: "/项目资金计划" },
      { label: "资金账户", path: "/资金账户" },
      { label: "合同付款台账", path: "/付款管理" },
      { label: "付款工作台", path: "/付款工作台" },
      { label: "统一借款总台账", path: "/借款总台账" },
      { label: "资金流水明细账", path: "/资金流水" },
      { label: "公司互转台账", path: "/公司互转台账" },
      { label: "待补合同暂付款", path: "/待补合同暂付款" },
      { label: "银行流水认领", path: "/资金执行案件" },
      { label: "施工企业扣款对账", path: "/清分工作台" },
      { label: "收尾与质保预留金", path: "/必要费用准备" },
      { label: "争议冻结资金", path: "/一般争议资金" },
      { label: "统一财务更正", path: "/更正中心" },
      { label: "老项目旧欠抵扣台账", path: "/合同管理/老项目旧欠抵扣" },
      { label: "历史费用核实入账", path: "/历史费用核实入账" },
      { label: "历史全局发票记录", path: "/全局发票与清分分配" },
      { label: "历史资金移动（只读）", path: "/资金移动工作台" },
      { label: "项目经营", path: "/项目经营" },
      { label: "业主结算与收款", path: "/业主结算与收款" },
      { label: "费用与报销工作台", path: "/费用与报销工作台" },
      { label: "综合采购申请", path: "/综合采购申请" },
      { label: "零星材料采购", path: "/零星采购工作台" },
      { label: "建材进销存", path: "#external/jxc-sso" },
      { label: "历史经营接管", path: "/历史经营接管" },
      { label: "合同模板库", path: "/合同模板库" },
      { label: "结算模板工作台", path: "/结算模板工作台" },
      { label: "资料库", path: "/资料库" },
      { label: "员工管理", path: "/员工管理" },
      { label: "组织权限", path: "/组织权限" },
      { label: "审计日志", path: "/审计日志" },
      { label: "我方公司主体", path: "/我方公司主体" },
      { label: "合作单位档案", path: "/合作单位档案" },
      { label: "系统配置", path: "/系统配置" }
    ]);
    const uniquePaths = new Set(adminNavigationItems.map((item) => item.path));
    expect(uniquePaths.size).toBe(adminNavigationItems.length);
  });

  it("folds designated low-frequency entries and unifies the 5 plain-Chinese route titles", () => {
    const groupByLabel = (label: string) =>
      adminNavigationGroups.find((group) => group.label === label)!;

    expect(
      groupByLabel("合同与结算").items.filter((item) => !item.lowFrequency).map((item) => item.label)
    ).toEqual(["合同工作台", "结算工作台", "合同台账", "结算台账"]);
    expect(
      groupByLabel("合同与结算").items.filter((item) => item.lowFrequency).map((item) => item.label)
    ).toEqual(["已签合同补录", "历史合同接管"]);

    expect(
      groupByLabel("资金与财务").items.filter((item) => !item.lowFrequency).map((item) => item.label)
    ).toEqual([
      "财务报表中心",
      "内部银行总表",
      "资金办理工作台",
      "项目资金计划",
      "资金账户",
      "合同付款台账",
      "付款工作台",
      "统一借款总台账",
      "资金流水明细账",
      "公司互转台账",
      "待补合同暂付款",
      "银行流水认领"
    ]);
    expect(
      groupByLabel("资金与财务").items.filter((item) => item.lowFrequency).map((item) => item.label)
    ).toEqual([
      "施工企业扣款对账",
      "收尾与质保预留金",
      "争议冻结资金",
      "统一财务更正",
      "老项目旧欠抵扣台账",
      "历史费用核实入账",
      "历史全局发票记录",
      "历史资金移动（只读）"
    ]);

    expect(
      groupByLabel("项目与采购").items.filter((item) => item.lowFrequency).map((item) => item.label)
    ).toEqual(["历史经营接管"]);

    expect(childRoute("资金执行案件")?.meta?.title).toBe("银行流水认领");
    expect(childRoute("清分工作台")?.meta?.title).toBe("施工企业扣款对账");
    expect(childRoute("必要费用准备")?.meta?.title).toBe("收尾与质保预留金");
    expect(childRoute("一般争议资金")?.meta?.title).toBe("争议冻结资金");
    expect(childRoute("财务报表中心")?.meta?.title).toBe("财务报表中心");
    expect(childRoute("付款管理")?.meta?.title).toBe("合同付款台账");
  });

  it("ensures every non-redirect route defines a non-empty meta.title", () => {
    const shellChildren = webAdminRoutes.find((route) => route.path === "/")?.children ?? [];
    const topLevelPages = webAdminRoutes.filter((route) => route.path !== "/" && !route.redirect);
    const childPages = shellChildren.filter((route) => !route.redirect);
    for (const route of [...topLevelPages, ...childPages]) {
      expect(
        typeof route.meta?.title === "string" && route.meta.title.trim().length > 0,
        `路由 ${route.path} 缺少 meta.title`
      ).toBe(true);
    }
  });

  it("keeps every sidebar entry backed by a reload-safe route with matching access rules", () => {
    const shellChildren = webAdminRoutes.find((route) => route.path === "/")?.children ?? [];

    for (const item of adminNavigationItems) {
      if (item.externalAction) {
        const externalRoute = shellChildren.find((candidate) => candidate.path === item.path.slice(1));
        expect(externalRoute, `${item.path} 是外部系统跳转入口，不应注册为站内路由`).toBeUndefined();
        continue;
      }
      const route = shellChildren.find((candidate) => candidate.path === item.path.slice(1));

      expect(route?.component, `${item.path} 缺少可渲染路由`).toBeDefined();
      expect(route?.redirect, `${item.path} 不应仅指向兼容重定向`).toBeUndefined();
      const redirect = buildEncodedRouteRedirect({ path: encodeURI(item.path), query: {}, hash: "" });
      expect(redirect?.path, `${item.path} 硬刷新后必须回到规范路由`).toBe(item.path);
    }
  });

  it("groups navigation into 6 business domains ordered and collapsed by role persona", () => {
    expect(adminNavigationGroups.map((group) => group.label)).toEqual([
      "工作台与协同",
      "合同与结算",
      "资金与财务",
      "项目与采购",
      "模板与资料",
      "组织与运维"
    ]);
    expect(adminNavigationGroups.length).toBeLessThanOrEqual(6);
    expect(adminNavigationGroups.flatMap((group) => group.items.map((item) => item.label))).toEqual(
      adminNavigationItems.map((item) => item.label)
    );
    for (const group of adminNavigationGroups) {
      for (const item of group.items) expect(item.access.length).toBeGreaterThan(0);
    }
  });

  it("prioritizes role-specific groups, restricts employee to 2 groups / 6 items including global search, and strips business noise from super_admin", () => {
    expect(visibleAdminNavigationGroups(undefined).map((group) => group.label)).toEqual([
      "工作台与协同"
    ]);

    const employeeGroups = visibleAdminNavigationGroups(["employee"]);
    expect(employeeGroups.map((group) => group.label)).toEqual(["工作台与协同", "项目与采购"]);
    expect(employeeGroups.flatMap((group) => group.items.map((item) => item.path))).toEqual([
      "/首页",
      "/审批中心",
      "/全局搜索",
      "/费用与报销工作台",
      "/综合采购申请",
      "/零星采购工作台"
    ]);

    const financeGroups = visibleAdminNavigationGroups(["finance_staff"], ["finance_staff"]);
    expect(financeGroups.map((group) => group.label)).toEqual([
      "工作台与协同",
      "合同与结算",
      "资金与财务",
      "项目与采购",
      "模板与资料",
      "组织与运维"
    ]);
    expect(financeGroups[0]?.defaultCollapsed).toBe(false);
    expect(financeGroups.find((group) => group.label === "资金与财务")?.defaultCollapsed).toBe(false);
    expect(financeGroups.find((group) => group.label === "合同与结算")?.defaultCollapsed).toBe(true);

    const executiveGroups = visibleAdminNavigationGroups(["chairman"], ["chairman"]);
    expect(executiveGroups.map((group) => group.label)).toEqual([
      "工作台与协同",
      "合同与结算",
      "资金与财务",
      "项目与采购",
      "模板与资料",
      "组织与运维"
    ]);
    expect(executiveGroups[0]?.defaultCollapsed).toBe(false);
    expect(executiveGroups.find((group) => group.label === "资金与财务")?.defaultCollapsed).toBe(false);
    expect(
      executiveGroups
        .filter((group) => group.label !== "工作台与协同" && group.label !== "资金与财务")
        .every((group) => group.defaultCollapsed)
    ).toBe(true);

    const superAdminGroups = visibleAdminNavigationGroups(["super_admin"], ["super_admin"]);
    expect(superAdminGroups[0]?.label).toBe("工作台与协同");
    expect(superAdminGroups[0]?.defaultCollapsed).toBe(false);
    expect(superAdminGroups[superAdminGroups.length - 1]?.label).toBe("组织与运维");
    expect(superAdminGroups[superAdminGroups.length - 1]?.defaultCollapsed).toBe(false);
    const superAdminPaths = superAdminGroups.flatMap((group) => group.items.map((item) => item.path));
    expect(superAdminPaths).toEqual(
      expect.arrayContaining(["/员工管理", "/组织权限", "/审计日志", "/系统配置"])
    );
    expect(superAdminPaths).not.toContain("/结算模板工作台");
    expect(superAdminPaths).not.toContain("/资料库");
    for (const noise of [
      "/审批中心",
      "/项目经营",
      "/合同工作台",
      "/结算工作台",
      "/付款管理",
      "/零星采购工作台",
      "/综合采购申请",
      "/费用与报销工作台",
      "/合作单位档案"
    ]) {
      expect(superAdminPaths).not.toContain(noise);
    }

    expect(
      visibleAdminNavigationGroups(["contract_staff"], ["contract_staff"])
        .find((group) => group.label === "资金与财务")
        ?.items.map((item) => item.label)
    ).toEqual([
      "项目资金计划",
      "付款工作台",
      "公司互转台账",
      "待补合同暂付款",
      "争议冻结资金",
      "统一财务更正",
      "老项目旧欠抵扣台账"
    ]);
    expect(
      visibleAdminNavigationGroups(["finance_staff"], ["finance_staff"])
        .find((group) => group.label === "资金与财务")
        ?.items.map((item) => item.label)
    ).toEqual([
      "财务报表中心",
      "内部银行总表",
      "资金办理工作台",
      "项目资金计划",
      "资金账户",
      "合同付款台账",
      "付款工作台",
      "统一借款总台账",
      "资金流水明细账",
      "公司互转台账",
      "待补合同暂付款",
      "银行流水认领",
      "统一财务更正",
      "老项目旧欠抵扣台账",
      "历史费用核实入账",
      "历史资金移动（只读）"
    ]);
    expect(
      visibleAdminNavigationGroups(["finance_accountant"], ["finance_accountant"])
        .find((group) => group.label === "资金与财务")
        ?.items.map((item) => item.label)
    ).toEqual([
      "财务报表中心",
      "内部银行总表",
      "项目资金计划",
      "资金账户",
      "合同付款台账",
      "付款工作台",
      "统一借款总台账",
      "资金流水明细账",
      "公司互转台账",
      "待补合同暂付款",
      "银行流水认领",
      "施工企业扣款对账",
      "收尾与质保预留金",
      "争议冻结资金",
      "统一财务更正",
      "老项目旧欠抵扣台账",
      "历史费用核实入账",
      "历史全局发票记录",
      "历史资金移动（只读）"
    ]);
    const shellChildren = webAdminRoutes.find((route) => route.path === "/")?.children ?? [];
    expect(shellChildren.some((route) => route.path === "工资承担工作台")).toBe(false);
    expect(shellChildren.some((route) => route.path === "工资应付核销工作台")).toBe(false);
    expect(childRoute("审计日志")?.meta).toMatchObject({
      accessMode: "role_scoped",
      requiredGlobalRoleKeys: ["chairman", "finance_director", "super_admin"]
    });
  });

  it("mounts /财务报表中心 with exact backend role guards and keeps /合同台账/老项目旧欠抵扣 redirectable", () => {
    const reportsRoute = childRoute("财务报表中心");
    expect(String(reportsRoute?.component)).toContain("FinanceReportsHubPage.vue");
    expect(reportsRoute?.meta?.title).toBe("财务报表中心");
    const allowedRoles = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ] as const;
    for (const role of allowedRoles) {
      expect(
        resolveRouteAccess(
          { meta: reportsRoute?.meta ?? {}, fullPath: "/财务报表中心?tab=projects" },
          { isAuthenticated: true, roleKeys: [role], globalRoleKeys: [role] }
        ),
        `${role} 应能访问 /财务报表中心`
      ).toBe(true);
    }
    for (const denied of ["employee", "project_manager", "contract_staff", "material_director", "super_admin"] as const) {
      expect(
        resolveRouteAccess(
          { meta: reportsRoute?.meta ?? {}, fullPath: "/财务报表中心" },
          { isAuthenticated: true, roleKeys: [denied], globalRoleKeys: [denied] }
        ),
        `${denied} 不应访问 /财务报表中心`
      ).toEqual({ path: "/首页" });
    }
    const internalBankRoute = childRoute("资金账户/内部银行总表");
    expect(
      resolveRouteAccess(
        { meta: internalBankRoute?.meta ?? {}, fullPath: "/资金账户/内部银行总表" },
        { isAuthenticated: true, roleKeys: ["super_admin"], globalRoleKeys: ["super_admin"] }
      )
    ).toEqual({ path: "/首页" });
    expect(redirectOf("合同台账/老项目旧欠抵扣")).toBe("/合同管理/老项目旧欠抵扣");
  });

  it("declares an explicit, consistent accessMode on every component route (0 missing)", () => {
    const allowedModes = new Set(["public", "authenticated_any", "role_scoped"]);
    const missing: string[] = [];
    const mismatched: string[] = [];
    let componentRouteCount = 0;

    function checkRoutes(routes: typeof webAdminRoutes, prefix = "") {
      for (const route of routes) {
        const fullPath = `${prefix}/${route.path}`.replace(/\/+/g, "/");
        if (route.component) {
          componentRouteCount += 1;
          const meta = (route.meta ?? {}) as Record<string, unknown>;
          const mode = meta.accessMode;
          if (typeof mode !== "string" || !allowedModes.has(mode)) {
            missing.push(fullPath);
          } else {
            const isPublic = Boolean(meta.public);
            const hasRoleKeys =
              (Array.isArray(meta.requiredRoleKeys) && meta.requiredRoleKeys.length > 0) ||
              (Array.isArray(meta.requiredGlobalRoleKeys) && meta.requiredGlobalRoleKeys.length > 0) ||
              Boolean(meta.requiredServerAction);
            const expected = isPublic ? "public" : hasRoleKeys ? "role_scoped" : "authenticated_any";
            if (mode !== expected) {
              mismatched.push(`${fullPath}: expected=${expected} actual=${mode}`);
            }
          }
        }
        if (route.children?.length) {
          checkRoutes(route.children, fullPath);
        }
      }
    }

    checkRoutes(webAdminRoutes);
    expect(componentRouteCount).toBe(131);
    expect(missing).toEqual([]);
    expect(mismatched).toEqual([]);
  });

  it("derives each fixed entry from backend capabilities instead of a per-entry role list", () => {
    for (const item of adminNavigationItems) {
      expect("requiredRoleKeys" in item).toBe(false);
      expect("requiredGlobalRoleKeys" in item).toBe(false);
      expect(typeof item.access).toBe("string");
    }
  });

  it("shows the fixed funds account entry only to global company finance (including readonly accountant), comprehensive directors, and chairman", () => {
    for (const role of ["finance_staff", "finance_accountant", "finance_director", "comprehensive_director", "chairman"] as const) {
      expect(visibleAdminNavigationGroups([role], [role]).flatMap(group => group.items).some(item => item.path === "/资金账户")).toBe(true);
      expect(visibleAdminNavigationGroups([role], []).flatMap(group => group.items).some(item => item.path === "/资金账户")).toBe(false);
    }
    for (const role of ["employee", "contract_staff", "super_admin"] as const) {
      expect(visibleAdminNavigationGroups([role], [role]).flatMap(group => group.items).some(item => item.path === "/资金账户")).toBe(false);
    }
  });

  it("shows 借款总台账 only to the D11 7 global roles and enforces matching route guard", () => {
    const allowed = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ] as const;
    for (const role of allowed) {
      expect(
        visibleAdminNavigationGroups([role], [role])
          .flatMap((group) => group.items)
          .some((item) => item.path === "/借款总台账"),
        `${role} 应能看到借款总台账导航`
      ).toBe(true);
    }
    const denied = [
      "project_manager",
      "employee",
      "comprehensive_staff",
      "contract_staff",
      "contract_director",
      "budget_director",
      "material_director",
      "super_admin"
    ] as const;
    for (const role of denied) {
      expect(
        visibleAdminNavigationGroups([role], [role])
          .flatMap((group) => group.items)
          .some((item) => item.path === "/借款总台账"),
        `${role} 不应看到借款总台账导航`
      ).toBe(false);
    }
    const record = childRoute("借款总台账");
    expect(record?.meta?.requiredGlobalRoleKeys).toEqual([...allowed]);
    expect(String(record?.component)).toContain("LoanLedgerPage.vue");
  });

  it("shows 建材进销存 external entry only to authorized roles inside 项目与采购", () => {
    const allowedRoles = [
      "super_admin",
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "material_director",
      "material_staff"
    ] as const;
    for (const role of allowedRoles) {
      const entry = visibleAdminNavigationGroups([role], [role])
        .flatMap((g) => g.items)
        .find((item) => item.externalAction === "jxc_sso");
      expect(entry).toMatchObject({ label: "建材进销存", externalAction: "jxc_sso" });
    }
    for (const role of ["employee", "contract_staff", "contract_director", "project_manager", "budget_director", "comprehensive_director"] as const) {
      const entry = visibleAdminNavigationGroups([role], [role])
        .flatMap((g) => g.items)
        .find((item) => item.externalAction === "jxc_sso");
      expect(entry).toBeUndefined();
    }
    expect(
      visibleAdminNavigationGroups(undefined)
        .flatMap((g) => g.items)
        .find((item) => item.externalAction === "jxc_sso")
    ).toBeUndefined();
  });

  it("mounts NotFoundPage as the authenticated catch-all route while still normalizing encoded paths and redirecting guests", () => {
    const notFoundRoute = childRoute(":pathMatch(.*)*");
    expect(notFoundRoute?.name).toBe("not-found");
    expect(String(notFoundRoute?.component)).toContain("NotFoundPage.vue");
    expect(notFoundRoute?.meta).toMatchObject({
      accessMode: "authenticated_any",
      title: "页面不存在",
      isNotFound: true
    });
    expect(
      resolveRouteNavigation(
        {
          path: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90",
          fullPath: "/%E7%BB%84%E7%BB%87%E6%9D%83%E9%99%90?tab=roles",
          query: { tab: "roles" },
          hash: "",
          meta: { isNotFound: true },
          matched: [{}]
        },
        { matched: [{}] },
        { isAuthenticated: true, roleKeys: [] }
      )
    ).toEqual({
      path: "/组织权限",
      query: { tab: "roles" },
      hash: "",
      replace: true
    });
    expect(
      resolveRouteNavigation(
        {
          path: "/不存在的旧页面",
          fullPath: "/不存在的旧页面",
          query: {},
          hash: "",
          meta: { isNotFound: true },
          matched: [{}]
        },
        { matched: [{}] },
        { isAuthenticated: false, roleKeys: [] }
      )
    ).toEqual({ path: "/login", query: { redirect: "/不存在的旧页面" } });
  });

  it("keeps old create routes as redirects to the dedicated workbenches", () => {
    expect(redirectOf("结算管理/新建")).toBe("/结算工作台");
    expect(redirectOf("结算管理/新建", {}, { project: "project-1" })).toEqual({
      path: "/结算工作台",
      query: { project: "project-1" }
    });
    expect(redirectOf("结算管理/新建", {}, { draftId: "draft-2" })).toEqual({
      path: "/结算工作台/新建",
      query: { draftId: "draft-2" }
    });
    expect(redirectOf("settlements/new")).toBe("/结算工作台");
    expect(redirectOf("付款管理/新建")).toBe("/付款工作台");
    expect(redirectOf("payments/new")).toBe("/付款工作台");
    const paymentNewRedirect = childRoute("付款工作台/新建")?.redirect;
    expect(typeof paymentNewRedirect).toBe("function");
    if (typeof paymentNewRedirect === "function") {
      expect(
        paymentNewRedirect({ params: {}, query: { project: "project-1" } } as never, {} as never)
      ).toEqual({ path: "/付款工作台", query: { project: "project-1" } });
    }
  });

  it("keeps spot procurement detail routes highlighted under the merged spot procurement workbench", () => {
    expect(childRoute("零星采购/:procurementId")?.meta).toMatchObject({
      activeNavigationPath: "/零星采购工作台"
    });
    expect(childRoute("零星材料付款/:paymentId")?.meta).toMatchObject({
      activeNavigationPath: "/零星采购工作台"
    });
  });

  it("separates create workbenches from settlement and payment ledgers", () => {
    expect(String(childRoute("结算工作台")?.component)).toContain("SettlementListPage.vue");
    expect(String(childRoute("结算工作台/新建")?.component)).toContain("HistoricalSettlementDraftPage.vue");
    expect(String(childRoute("结算管理/:settlementId")?.component)).toContain("SettlementDetailPage.vue");
    expect(String(childRoute("付款工作台")?.component)).toContain("PaymentWorkbenchPage.vue");
    expect(String(childRoute("统一资金办理工作台")?.component)).toContain("FundsWorkbenchPage.vue");
    expect(String(childRoute("付款管理")?.component)).toContain("PaymentListPage.vue");
    expect(String(childRoute("付款管理/:paymentId")?.component)).toContain("PaymentDetailPage.vue");
  });

  it("hides project operations from nav when the user lacks funds overview roles", () => {
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).not.toContain("/项目经营");
    expect(visibleAdminNavigationItems(["employee"]).map((item) => item.path)).not.toContain("/项目经营");
    expect(visibleAdminNavigationItems(["finance_staff"]).map((item) => item.path)).toContain("/项目经营");
    expect(visibleAdminNavigationItems(["engineering_department_director"]).map((item) => item.path)).toContain(
      "/项目经营"
    );
    expect(visibleAdminNavigationItems(["material_director"]).map((item) => item.path)).toContain("/项目经营");
    expect(visibleAdminNavigationItems(undefined).map((item) => item.path)).not.toContain("/项目经营");
    expect(visibleAdminNavigationItems(undefined).map((item) => item.path)).not.toContain("/员工管理");
  });

  it("shows archives, audit logs and organization management only to their backend positions", () => {
    const employee = visibleAdminNavigationItems(["employee"]).map((item) => item.path);
    for (const denied of ["/资料库", "/审计日志", "/员工管理", "/我方公司主体"]) {
      expect(employee).not.toContain(denied);
    }
    const contractStaff = visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path);
    expect(contractStaff).toContain("/资料库");
    expect(contractStaff).not.toContain("/审计日志");
    expect(contractStaff).not.toContain("/员工管理");

    const chairman = visibleAdminNavigationItems(["chairman"], ["chairman"]).map((item) => item.path);
    for (const allowed of ["/资料库", "/审计日志", "/员工管理", "/我方公司主体"]) {
      expect(chairman).toContain(allowed);
    }

    const finance = visibleAdminNavigationItems(["finance_staff"]).map((item) => item.path);
    expect(finance).toContain("/资料库");
    expect(finance).not.toContain("/审计日志");
    expect(finance).not.toContain("/员工管理");

    const archiveRoute = childRoute("资料库");
    expect(archiveRoute?.meta?.accessMode).toBe("role_scoped");
    expect(archiveRoute?.meta?.requiredRoleKeys).toEqual(ARCHIVE_READ_ROLE_KEYS);
    expect(
      isRouteRoleForbidden(
        { fullPath: "/资料库", meta: archiveRoute!.meta! },
        { isAuthenticated: true, roleKeys: ["employee"] }
      )
    ).toBe(true);
    expect(
      isRouteRoleForbidden(
        { fullPath: "/资料库", meta: archiveRoute!.meta! },
        { isAuthenticated: true, roleKeys: ["contract_staff"] }
      )
    ).toBe(false);
    expect(
      isRouteRoleForbidden(
        { fullPath: "/资料库", meta: archiveRoute!.meta! },
        { isAuthenticated: true, roleKeys: ["finance_staff"] }
      )
    ).toBe(false);
    expect(
      isRouteRoleForbidden(
        { fullPath: "/资料库", meta: archiveRoute!.meta! },
        { isAuthenticated: true, roleKeys: ["chairman"] }
      )
    ).toBe(false);
    for (const addedArchiveRole of ["comprehensive_director", "comprehensive_staff", "project_manager"] as const) {
      expect(visibleAdminNavigationItems([addedArchiveRole]).map((item) => item.path)).toContain("/资料库");
      expect(visibleAdminNavigationItems([addedArchiveRole]).map((item) => item.path)).toContain("/结算台账");
      expect(visibleAdminNavigationItems([addedArchiveRole]).map((item) => item.path)).toContain("/付款管理");
      expect(
        isRouteRoleForbidden(
          { fullPath: "/资料库", meta: archiveRoute!.meta! },
          { isAuthenticated: true, roleKeys: [addedArchiveRole] }
        )
      ).toBe(false);
    }
    expect(visibleAdminNavigationItems(["budget_staff"]).map((item) => item.path)).not.toContain("/结算台账");
    expect(visibleAdminNavigationItems(["budget_staff"]).map((item) => item.path)).not.toContain("/付款管理");
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).not.toContain("/结算台账");
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).not.toContain("/付款管理");
  });

  it("keeps the mobile drawer and sidebar on one derived matrix, so dual positions union without duplicates", () => {
    const dual = visibleAdminNavigationItems(["finance_staff", "contract_staff"], ["finance_staff", "contract_staff"]).map((item) => item.path);
    expect(new Set(dual).size).toBe(dual.length);
    const finance = new Set(visibleAdminNavigationItems(["finance_staff"], ["finance_staff"]).map((item) => item.path));
    const contract = new Set(visibleAdminNavigationItems(["contract_staff"], ["contract_staff"]).map((item) => item.path));
    for (const path of new Set([...finance, ...contract])) expect(dual).toContain(path);
    expect(dual).toContain("/资金账户");
    expect(dual).toContain("/合同工作台");
    expect(dual).toContain("/资金移动工作台");
    expect(dual).not.toContain("/审计日志");
  });

  it("allows read-only ledger roles into signed contract/settlement detail routes and finance_director into batch reimbursement payment", () => {
    const signedContractRoute = childRoute("合同工作台/已签补录");
    const signedSettlementRoute = childRoute("结算工作台/已签登记");
    const batchPaymentRoute = childRoute("费用与报销/合并登记实付");
    const fundMovementRoute = childRoute("资金移动工作台");

    for (const role of [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_accountant",
      "finance_staff",
      "project_manager",
      "contract_director",
      "contract_staff"
    ] as const) {
      expect(
        resolveRouteAccess(
          { meta: signedContractRoute?.meta ?? {}, fullPath: "/合同工作台/已签补录?type=owner&projectId=p1" },
          { isAuthenticated: true, roleKeys: [role], globalRoleKeys: [role] }
        ),
        `${role} 应能只读进入已签合同补录详情`
      ).toBe(true);
      expect(
        resolveRouteAccess(
          { meta: signedSettlementRoute?.meta ?? {}, fullPath: "/结算工作台/已签登记?projectId=p1" },
          { isAuthenticated: true, roleKeys: [role], globalRoleKeys: [role] }
        ),
        `${role} 应能只读进入已签结算登记详情`
      ).toBe(true);
    }

    for (const denied of ["employee", "super_admin"] as const) {
      expect(
        resolveRouteAccess(
          { meta: signedContractRoute?.meta ?? {}, fullPath: "/合同工作台/已签补录" },
          { isAuthenticated: true, roleKeys: [denied], globalRoleKeys: [denied] }
        )
      ).toEqual({ path: "/首页" });
      expect(
        resolveRouteAccess(
          { meta: signedSettlementRoute?.meta ?? {}, fullPath: "/结算工作台/已签登记" },
          { isAuthenticated: true, roleKeys: [denied], globalRoleKeys: [denied] }
        )
      ).toEqual({ path: "/首页" });
    }

    for (const role of ["finance_staff", "finance_director", "comprehensive_director"] as const) {
      expect(
        resolveRouteAccess(
          { meta: batchPaymentRoute?.meta ?? {}, fullPath: "/费用与报销/合并登记实付" },
          { isAuthenticated: true, roleKeys: [role], globalRoleKeys: [role] }
        ),
        `${role} 应能进入合并登记报销实付`
      ).toBe(true);
    }
    expect(
      resolveRouteAccess(
        { meta: batchPaymentRoute?.meta ?? {}, fullPath: "/费用与报销/合并登记实付" },
        { isAuthenticated: true, roleKeys: ["finance_accountant"], globalRoleKeys: ["finance_accountant"] }
      )
    ).toEqual({ path: "/首页" });

    expect(
      resolveRouteAccess(
        { meta: fundMovementRoute?.meta ?? {}, fullPath: "/资金移动工作台?recordId=mv-1" },
        { isAuthenticated: true, roleKeys: ["finance_staff"], globalRoleKeys: ["finance_staff"] }
      )
    ).toBe(true);
    expect(
      resolveRouteAccess(
        { meta: fundMovementRoute?.meta ?? {}, fullPath: "/资金移动工作台?recordId=mv-1" },
        { isAuthenticated: true, roleKeys: ["finance_staff"], globalRoleKeys: [] }
      )
    ).toEqual({ path: "/首页" });
  });

  it("shows historical contract takeover to the approved contract, finance and comprehensive readers", () => {
    expect(visibleAdminNavigationItems(["finance_staff"]).map((item) => item.path)).toContain("/历史合同接管");
    expect(visibleAdminNavigationItems(["finance_director"]).map((item) => item.path)).toContain("/历史合同接管");
    expect(visibleAdminNavigationItems(["comprehensive_director"]).map((item) => item.path)).toContain("/历史合同接管");
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).toContain("/历史合同接管");
    expect(visibleAdminNavigationItems(["contract_director"]).map((item) => item.path)).toContain("/历史合同接管");
    expect(visibleAdminNavigationItems(["budget_staff"]).map((item) => item.path)).not.toContain("/历史合同接管");
    expect(
      visibleAdminNavigationGroups(["contract_staff"])
        .find((group) => group.label === "合同与结算")
        ?.items.map((item) => item.label)
    ).toEqual(["合同工作台", "结算工作台", "已签合同补录", "历史合同接管", "合同台账"]);
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).toContain("/合同工作台/已签补录");
    expect(visibleAdminNavigationItems(["contract_staff"]).map((item) => item.path)).not.toContain("/项目经营");
    expect(visibleAdminNavigationItems(["finance_staff"]).map((item) => item.path)).not.toContain("/合同工作台/已签补录");
  });

  it.each([
    ["合同管理/:contractId", "/合同管理/HT-01"],
    ["结算管理/:settlementId", "/结算管理/JS-01"],
    ["费用与报销/:claimId", "/费用与报销/claim-01"],
    ["费用与报销工作台/新建", "/费用与报销工作台/新建"],
    ["费用与报销/:claimId/办理审批", "/费用与报销/claim-01/办理审批"]
  ])("通知直达 %s 先要求登录，并保留原目标", (route, link) => {
    const record = childRoute(route);
    expect(record?.component).toBeDefined();
    expect(resolveRouteAccess({ meta: record?.meta ?? {}, fullPath: link }, { isAuthenticated: false, roleKeys: [] }))
      .toEqual({ path: "/login", query: { redirect: link } });
  });

  it("keeps read-only ledger users on the contract root while blocking new contract writes", () => {
    const readOnlyRoles = [
      "finance_staff",
      "finance_director",
      "comprehensive_director"
    ] as const;

    for (const role of readOnlyRoles) {
      const visiblePaths = visibleAdminNavigationItems([role]).map((item) => item.path);
      expect(visiblePaths).toContain("/合同工作台");
      expect(visiblePaths).toContain("/结算工作台");
      expect(
        resolveRouteAccess(
          {
            meta: childRoute("合同工作台")?.meta ?? {},
            fullPath: "/合同工作台"
          },
          { isAuthenticated: true, roleKeys: [role] }
        )
      ).toBe(true);
      expect(
        resolveRouteAccess(
          {
            meta: childRoute("合同工作台/新建")?.meta ?? {},
            fullPath: "/合同工作台/新建"
          },
          { isAuthenticated: true, roleKeys: [role] }
        )
      ).toEqual({ path: "/首页" });
      expect(
        resolveRouteAccess(
          {
            meta: childRoute("结算工作台")?.meta ?? {},
            fullPath: "/结算工作台"
          },
          { isAuthenticated: true, roleKeys: [role] }
        )
      ).toBe(true);
    }

    expect(childRoute("合同工作台/新建")?.meta?.requiredRoleKeys).toEqual(
      contractMaintenanceRoleKeys
    );
    expect(childRoute("结算工作台/新建")?.meta?.requiredRoleKeys).toEqual(
      settlementMaintenanceRoleKeys
    );
    expect(
      resolveRouteAccess(
        {
          meta: childRoute("合同工作台/新建")?.meta ?? {},
          fullPath: "/合同工作台/新建"
        },
        { isAuthenticated: true, roleKeys: ["contract_staff"] }
      )
    ).toBe(true);
    expect(
      resolveRouteAccess(
        {
          meta: childRoute("结算工作台")?.meta ?? {},
          fullPath: "/结算工作台"
        },
        { isAuthenticated: true, roleKeys: ["contract_staff"] }
      )
    ).toBe(true);
  });

  it("redirects authenticated users without funds overview roles away from project operations", () => {
    const projectRoute = {
      meta: childRoute("项目经营")?.meta ?? {},
      fullPath: "/项目经营"
    };

    expect(resolveRouteAccess(projectRoute, { isAuthenticated: false, roleKeys: [] })).toEqual({
      path: "/login",
      query: { redirect: "/项目经营" }
    });
    expect(resolveRouteAccess(projectRoute, { isAuthenticated: true, roleKeys: ["contract_staff"] })).toEqual({
      path: "/首页"
    });
    expect(resolveRouteAccess(projectRoute, { isAuthenticated: true, roleKeys: ["finance_director"] })).toBe(true);
    expect(
      resolveRouteAccess(projectRoute, {
        isAuthenticated: true,
        roleKeys: ["comprehensive_director"]
      })
    ).toBe(true);
  });

  it("forces temporary-password users to change password before business routes", () => {
    expect(
      resolveRouteAccess(
        {
          meta: {},
          fullPath: "/付款管理"
        },
        { isAuthenticated: true, mustChangePassword: true, roleKeys: ["finance_staff"] }
      )
    ).toEqual({
      path: "/change-password",
      query: { redirect: "/付款管理" }
    });
    expect(
      resolveRouteAccess(
        {
          meta: { passwordChange: true },
          fullPath: "/change-password"
        },
        { isAuthenticated: true, mustChangePassword: true, roleKeys: ["finance_staff"] }
      )
    ).toBe(true);
  });

  it("allows approved readers and redirects other authenticated users away from historical takeover", () => {
    const takeoverRoute = {
      meta: childRoute("历史合同接管")?.meta ?? {},
      fullPath: "/历史合同接管"
    };

    expect(resolveRouteAccess(takeoverRoute, { isAuthenticated: false, roleKeys: [] })).toEqual({
      path: "/login",
      query: { redirect: "/历史合同接管" }
    });
    expect(resolveRouteAccess(takeoverRoute, { isAuthenticated: true, roleKeys: ["finance_staff"] })).toBe(true);
    expect(resolveRouteAccess(takeoverRoute, { isAuthenticated: true, roleKeys: ["finance_director"] })).toBe(true);
    expect(
      resolveRouteAccess(takeoverRoute, {
        isAuthenticated: true,
        roleKeys: ["comprehensive_director"]
      })
    ).toBe(true);
    expect(resolveRouteAccess(takeoverRoute, { isAuthenticated: true, roleKeys: ["contract_director"] })).toBe(true);
    expect(resolveRouteAccess(takeoverRoute, { isAuthenticated: true, roleKeys: ["budget_staff"] })).toEqual({
      path: "/首页"
    });
  });

  it("exposes organization governance only to the global super admin", () => {
    const organizationRoute = childRoute("组织权限");
    const routeAccessInput = {
      meta: organizationRoute?.meta ?? {},
      fullPath: "/组织权限"
    };

    expect(String(organizationRoute?.component)).toContain("OrganizationManagementPage.vue");
    expect(organizationRoute?.meta).toMatchObject({
      title: "组织权限",
      requiredGlobalRoleKeys: organizationAdminRoleKeys
    });
    expect(visibleAdminNavigationItems(["super_admin"]).map((item) => item.path)).not.toContain("/组织权限");
    expect(visibleAdminNavigationItems(["super_admin"], ["super_admin"]).map((item) => item.path)).toContain(
      "/员工管理"
    );
    expect(visibleAdminNavigationItems(["general_manager"]).map((item) => item.path)).not.toContain("/组织权限");
    expect(visibleAdminNavigationItems(undefined).map((item) => item.path)).not.toContain("/组织权限");
    expect(
      resolveRouteAccess(routeAccessInput, {
        isAuthenticated: true,
        roleKeys: ["super_admin"],
        globalRoleKeys: []
      })
    ).toEqual({ path: "/首页" });
    expect(
      resolveRouteAccess(routeAccessInput, {
        isAuthenticated: true,
        roleKeys: ["super_admin"],
        globalRoleKeys: ["super_admin"]
      })
    ).toBe(true);
    expect(resolveRouteAccess(routeAccessInput, { isAuthenticated: true, roleKeys: ["general_manager"] })).toEqual({
      path: "/首页"
    });
    expect(resolveRouteAccess(routeAccessInput, { isAuthenticated: true, roleKeys: [] })).toEqual({ path: "/首页" });
  });

  it("exposes the company entity ledger only to approved company-global readers", () => {
    const route = childRoute("我方公司主体");
    const input = { meta: route?.meta ?? {}, fullPath: "/我方公司主体" };

    expect(String(route?.component)).toContain("CompanyEntityListPage.vue");
    expect(route?.meta).toMatchObject({
      title: "我方公司主体",
      requiredGlobalRoleKeys: companyEntityReaderRoleKeys
    });
    for (const role of companyEntityReaderRoleKeys) {
      expect(visibleAdminNavigationItems([role], [role]).map((item) => item.path)).toContain(
        "/我方公司主体"
      );
      expect(resolveRouteAccess(input, {
        isAuthenticated: true,
        roleKeys: [role],
        globalRoleKeys: [role]
      })).toBe(true);
    }
    expect(visibleAdminNavigationItems(["contract_staff"], []).map((item) => item.path)).not.toContain(
      "/我方公司主体"
    );
    expect(visibleAdminNavigationItems(["super_admin"], ["super_admin"]).map((item) => item.path)).not.toContain(
      "/我方公司主体"
    );
    expect(resolveRouteAccess(input, {
      isAuthenticated: true,
      roleKeys: ["contract_staff"],
      globalRoleKeys: []
    })).toEqual({ path: "/首页" });
    expect(resolveRouteAccess(input, {
      isAuthenticated: true,
      roleKeys: ["super_admin"],
      globalRoleKeys: ["super_admin"]
    })).toEqual({ path: "/首页" });
  });

  it("exposes settlement-template read routes to global contract_director, super_admin, and chairman while keeping editor routes admin-only", () => {
    const governanceRoute = childRoute("结算模板库");
    const governanceDetailRoute = childRoute("结算模板库/:templateId");
    const workbenchRoute = childRoute("结算模板工作台");
    const workbenchNewRoute = childRoute("结算模板工作台/新建");
    const workbenchEditRoute = childRoute("结算模板工作台/:templateId");
    const routeAccessInput = {
      meta: governanceRoute?.meta ?? {},
      fullPath: "/结算模板库"
    };

    expect(governanceRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: settlementTemplateReadRoleKeys,
      activeNavigationPath: "/结算模板工作台"
    });
    expect(governanceDetailRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: settlementTemplateReadRoleKeys
    });
    expect(workbenchRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: settlementTemplateReadRoleKeys
    });
    expect(workbenchNewRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys
    });
    expect(workbenchEditRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys
    });
    expect(visibleAdminNavigationItems(["contract_director"])).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "/结算模板工作台" })])
    );
    expect(
      visibleAdminNavigationItems(["contract_director"], ["contract_director"])
    ).toEqual(expect.arrayContaining([expect.objectContaining({ path: "/结算模板工作台" })]));
    expect(
      visibleAdminNavigationItems(["super_admin"], ["super_admin"])
    ).not.toEqual(expect.arrayContaining([expect.objectContaining({ path: "/结算模板工作台" })]));
    expect(
      visibleAdminNavigationItems(["chairman"], ["chairman"])
    ).toEqual(expect.arrayContaining([expect.objectContaining({ path: "/结算模板工作台" })]));
    expect(
      resolveRouteAccess(
        { meta: workbenchNewRoute?.meta ?? {}, fullPath: "/结算模板工作台/新建" },
        { isAuthenticated: true, roleKeys: ["chairman"], globalRoleKeys: ["chairman"] }
      )
    ).toEqual({ path: "/首页" });
    expect(
      visibleAdminNavigationItems(["employee"], ["employee"])
    ).not.toEqual(expect.arrayContaining([expect.objectContaining({ path: "/结算模板工作台" })]));
    expect(
      resolveRouteAccess(routeAccessInput, {
        isAuthenticated: true,
        roleKeys: ["contract_director"],
        globalRoleKeys: []
      })
    ).toEqual({ path: "/首页" });
    expect(
      resolveRouteAccess(routeAccessInput, {
        isAuthenticated: true,
        roleKeys: ["contract_director"],
        globalRoleKeys: ["contract_director"]
      })
    ).toBe(true);
  });

  it("keeps contract-scenario governance directly reachable but outside the primary navigation", () => {
    const governanceRoute = childRoute("合同业务场景");
    const routeAccessInput = {
      meta: governanceRoute?.meta ?? {},
      fullPath: "/合同业务场景"
    };

    expect(governanceRoute?.meta).toMatchObject({
      requiredGlobalRoleKeys: contractScenarioReadRoleKeys
    });
    expect(contractScenarioAdminRoleKeys).toEqual(["contract_director", "super_admin"]);
    expect(resolveRouteAccess(routeAccessInput, {
      isAuthenticated: true,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    })).toBe(true);
    expect(visibleAdminNavigationItems(["contract_director"])).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "/合同业务场景" })])
    );
    expect(
      visibleAdminNavigationItems(["contract_director"], ["contract_director"])
    ).not.toEqual(expect.arrayContaining([expect.objectContaining({ path: "/合同业务场景" })]));
    expect(resolveRouteAccess(routeAccessInput, {
      isAuthenticated: true,
      roleKeys: ["contract_director"],
      globalRoleKeys: []
    })).toEqual({ path: "/首页" });
    expect(resolveRouteAccess(routeAccessInput, {
      isAuthenticated: true,
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"]
    })).toBe(true);
  });

  it("blocks in-app protected navigation and redirects standalone protected routes to /首页 while screenLocked", () => {
    const lockedAuth = {
      isAuthenticated: true,
      roleKeys: ["chairman"] as const,
      globalRoleKeys: ["chairman"] as const,
      screenLocked: true
    };

    // In-app navigation between protected routes is aborted while locked
    expect(
      resolveRouteNavigation(
        {
          path: "/合同工作台",
          fullPath: "/合同工作台",
          query: {},
          hash: "",
          meta: {},
          matched: [{}]
        },
        { matched: [{}] },
        lockedAuth
      )
    ).toBe(false);

    // Public routes (/login, /forgot-password) remain reachable
    expect(
      resolveRouteNavigation(
        {
          path: "/login",
          fullPath: "/login",
          query: {},
          hash: "",
          meta: { public: true },
          matched: [{}]
        },
        { matched: [{}] },
        lockedAuth
      )
    ).toBe(true);

    // Direct load of non-AdminLayout protected route /手写签名 redirects into AdminLayout (/首页) so lock dialog takes over
    expect(
      resolveScreenLockNavigation(
        { path: "/手写签名", meta: {} },
        { matched: [] },
        lockedAuth
      )
    ).toEqual({ path: "/首页", replace: true });

    // Initial load of AdminLayout child route proceeds to mount AdminLayout (which unmounts router-view and locks)
    expect(
      resolveScreenLockNavigation(
        { path: "/合同工作台", meta: {} },
        { matched: [] },
        lockedAuth
      )
    ).toBeNull();
  });

  it("mounts all 13 outbound-loan and unified loan-ledger sub-routes without blocking project managers or approvers on approval details", () => {
    const expectedSubRoutes: Array<[string, string]> = [
      ["借款总台账/对外出借/新建", "OutboundLoanFormPage.vue"],
      ["借款总台账/对外出借/:id/修改", "OutboundLoanFormPage.vue"],
      ["借款总台账/对外出借/:id", "OutboundLoanDetailPage.vue"],
      ["借款总台账/补录已出借/新建", "OutboundLoanBackfillFormPage.vue"],
      ["借款总台账/补录已出借/:id/修改", "OutboundLoanBackfillFormPage.vue"],
      ["借款总台账/补录已出借/:id", "OutboundLoanBackfillDetailPage.vue"],
      ["借款总台账/收回本金/新建", "OutboundLoanRepaymentFormPage.vue"],
      ["借款总台账/收回本金/:id/修改", "OutboundLoanRepaymentFormPage.vue"],
      ["借款总台账/收回本金/:id", "OutboundLoanRepaymentDetailPage.vue"],
      ["借款总台账/坏账核销/:id", "OutboundLoanWriteOffDetailPage.vue"],
      ["借款总台账/双向互抵/新建", "LoanBilateralOffsetFormPage.vue"],
      ["借款总台账/双向互抵/:id/修改", "LoanBilateralOffsetFormPage.vue"],
      ["借款总台账/双向互抵/:id", "LoanBilateralOffsetDetailPage.vue"]
    ];

    for (const [routePath, componentFile] of expectedSubRoutes) {
      const record = childRoute(routePath);
      expect(record, `缺少路由 ${routePath}`).toBeDefined();
      expect(String(record?.component)).toContain(componentFile);
      expect(record?.meta?.activeNavigationPath).toBe("/借款总台账");
    }

    // 审批型对外出借新建/修改允许项目级项目经理与综合部经办进入
    expect(
      resolveRouteAccess(
        { meta: childRoute("借款总台账/对外出借/新建")?.meta ?? {}, fullPath: "/借款总台账/对外出借/新建" },
        { isAuthenticated: true, roleKeys: ["project_manager"], globalRoleKeys: [] }
      )
    ).toBe(true);
    expect(
      resolveRouteAccess(
        { meta: childRoute("借款总台账/对外出借/:id/修改")?.meta ?? {}, fullPath: "/借款总台账/对外出借/ol-1/修改" },
        { isAuthenticated: true, roleKeys: ["comprehensive_staff"], globalRoleKeys: ["comprehensive_staff"] }
      )
    ).toBe(true);

    // 审批详情与坏账核销详情不设 7 角色全局门禁，确保项目经理、各审批节点与委托人可直达
    for (const detailPath of ["借款总台账/对外出借/:id", "借款总台账/坏账核销/:id"]) {
      const detailRoute = childRoute(detailPath);
      expect(detailRoute?.meta?.requiredGlobalRoleKeys).toBeUndefined();
      expect(detailRoute?.meta?.requiredRoleKeys).toBeUndefined();
      expect(
        resolveRouteAccess(
          { meta: detailRoute?.meta ?? {}, fullPath: `/${detailPath}` },
          { isAuthenticated: true, roleKeys: ["project_manager"], globalRoleKeys: [] }
        )
      ).toBe(true);
    }

    // 双向互抵写入口仅允许出纳与财务主管（全局岗）
    expect(
      resolveRouteAccess(
        { meta: childRoute("借款总台账/双向互抵/新建")?.meta ?? {}, fullPath: "/借款总台账/双向互抵/新建" },
        { isAuthenticated: true, roleKeys: ["comprehensive_director"], globalRoleKeys: ["comprehensive_director"] }
      )
    ).toEqual({ path: "/首页" });
    expect(
      resolveRouteAccess(
        { meta: childRoute("借款总台账/双向互抵/新建")?.meta ?? {}, fullPath: "/借款总台账/双向互抵/新建" },
        { isAuthenticated: true, roleKeys: ["finance_director"], globalRoleKeys: ["finance_director"] }
      )
    ).toBe(true);
  });
});
