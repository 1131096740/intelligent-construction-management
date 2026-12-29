import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY,
  COMPACT_NAVIGATION_MEDIA_QUERY,
  isMobileFocusSubpageRoute,
  readExplicitSidebarPreference,
  resolveSidebarCollapsedState,
  sidebarCollapsedStorageKey
} from "./admin-layout-breakpoints";

const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const layout = source("./AdminLayout.vue");
const navigation = source("../components/BusinessNavigation.vue");
const indexHtml = source("../../index.html");

describe("admin navigation accessibility and responsive boundary", () => {
  it("shares the same complete role-filtered navigation between sidebar and mobile drawer", () => {
    expect(layout.match(/:groups="adminNavigationGroups"/g)).toHaveLength(2);
    expect(layout).toContain("visibleAdminNavigationGroups(auth.user?.roleKeys, auth.user?.globalRoleKeys)");
    expect(navigation).toContain('v-for="group in groups"');
    expect(navigation).toContain('v-for="item in group.items"');
    expect(navigation).toContain(":aria-current=");
    expect(navigation).toContain("<h2>");
  });

  it("uses backend work items and rejects outdated badge responses", () => {
    expect(layout).toContain("fetchWorkItems");
    expect(layout).toContain("navigationWorkItemBadgeCounts");
    expect(layout).toContain("requestId === workItemBadgeRequestId");
    expect(layout).toContain("[auth.user?.id, route.path]");
    expect(layout).not.toContain("[auth.user?.id, route.fullPath]");
    expect(layout.match(/:counts="navigationBadgeCounts"/g)).toHaveLength(2);
    expect(layout).toContain("fetchMyNotifications");
    expect(layout).toContain(':items="notificationItems"');
    expect(layout).toContain(':seen-ids="seenNotificationIds"');
    expect(layout).toContain("requestId !== notificationsRequestId");
    expect(navigation).toContain(':max-count="99"');
    expect(navigation).toContain("counts[item.path] > 0");
  });

  it("honors an explicit workbench target and provides keyboard navigation", () => {
    expect(layout).toContain("route.meta.activeNavigationPath");
    expect(layout).toContain("items.value.some((item) => item.path === explicitPath)");
    expect(layout).toContain('href="#main-content"');
    expect(layout).toContain('id="main-content"');
    expect(layout).toContain('aria-label="打开导航"');
    expect(navigation).toContain("<router-link");
    expect(navigation).toContain(':to="item.path"');
    expect(layout.match(/@navigate="closeNavigation"/g)).toHaveLength(2);
  });

  it("keeps compact navigation focus inside its dialog and returns it to the opener", () => {
    expect(COMPACT_NAVIGATION_MEDIA_QUERY).toBe("(max-width: 1023px)");
    expect(AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY).toBe("(min-width: 1024px) and (max-width: 1280px)");
    expect(layout).toContain("window.matchMedia(COMPACT_NAVIGATION_MEDIA_QUERY)");
    expect(layout).toContain("window.matchMedia(AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY)");
    expect(layout).toContain('v-if="compactNavigation"');
    expect(layout).toContain("destroy-on-close");
    expect(layout).not.toContain('v-if="compactNavigation && navigationOpen"');
    expect(layout).toContain('role="dialog"');
    expect(layout).toContain(':inert="navigationOpen ? undefined : true"');
    expect(layout).toContain(':inert="navigationOpen || screenLocked ? true : undefined"');
    expect(layout).toContain(':disabled="screenLocked"');
    expect(layout).toContain("requestAnimationFrame(focusVisibleNavigationLink)");
    expect(layout).toContain("cancelAnimationFrame");
    expect(layout).toContain('event.key !== "Tab"');
    expect(layout).toContain("controls[next]?.focus()");
    expect(layout).toContain("navigationReturnTarget?.isConnected");
    expect(layout).toContain("compact-drawer");
    expect(layout).toContain("headerUserDropdownOptions");
  });

  it("auto-collapses the sidebar to 56px on 1024px-1280px laptops without rendering a mobile bottom bar", () => {
    const tabletBlock = layout.match(/@media\s*\(721px\s*<=\s*width\s*<=\s*1280px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(tabletBlock).not.toContain(".mobile-bottom");
    expect(indexHtml).toContain("<title>建工智管</title>");
    expect(indexHtml).not.toContain("Web Admin");

    const store = new Map<string, string>();
    const storage: Pick<Storage, "getItem"> = {
      getItem: (key) => store.get(key) ?? null
    };

    expect(
      resolveSidebarCollapsedState({
        userId: "user-1",
        autoCollapseMatches: true,
        storage
      })
    ).toBe(true);
    expect(
      resolveSidebarCollapsedState({
        userId: "user-1",
        autoCollapseMatches: false,
        storage
      })
    ).toBe(false);

    store.set(sidebarCollapsedStorageKey("user-1"), "0");
    expect(readExplicitSidebarPreference("user-1", storage)).toBe(false);
    expect(
      resolveSidebarCollapsedState({
        userId: "user-1",
        autoCollapseMatches: true,
        storage
      })
    ).toBe(false);

    store.set(sidebarCollapsedStorageKey("user-1"), "1");
    expect(readExplicitSidebarPreference("user-1", storage)).toBe(true);
    expect(
      resolveSidebarCollapsedState({
        userId: "user-1",
        autoCollapseMatches: false,
        storage
      })
    ).toBe(true);
  });

  it("keeps mobile scroll and persistent navigation in separate regions", () => {
    expect(layout).toContain("container-name: jg-content");
    expect(layout).toContain("container-type: inline-size");
    expect(layout).toContain("overflow-x: clip");
    expect(layout).toContain("@media (max-width: 767px)");
    expect(layout).toContain("height: var(--jg-visible-height, 100dvh)");
    expect(layout).toContain("overflow-y: auto");
    expect(layout).toContain('html[data-keyboard="open"]');
    expect(layout).not.toContain("min-width: var(--jg-layout-page-min-width-fallback)");
    expect(layout).toContain('class="navigation-dialog__body"');
    expect(layout).toContain("height: calc(var(--jg-layout-mobile-bottom-nav-height) + env(safe-area-inset-bottom))");
    expect(navigation).toContain(".business-navigation__more-toggle");
    expect(navigation).toMatch(/@media\s*\(max-width:\s*1023px\)\s*\{[\s\S]*?\.business-navigation__more-toggle[\s\S]*?min-height:\s*44px/);
  });

  it("mounts the style-decoupled external launch action for 建材进销存 without router navigation", () => {
    expect(layout.match(/@external="handleExternalNavigation"/g)).toHaveLength(2);
    expect(layout).toContain('from "../integrations/jxc-sso"');
    expect(layout).toContain("canOpenJxcSystem(auth.user)");
    expect(layout).toContain("openJxcSystem(");
    expect(navigation).toContain('v-if="item.externalAction"');
    expect(navigation).toContain("新窗口打开");
    expect(navigation).toContain("↗");
  });

  it("prevents narrow-desktop header clipping and keeps sidebar badges inline", () => {
    expect(layout).toContain("flex: 1 1 auto;");
    expect(layout).toMatch(/\.header-breadcrumb\s*\{[^}]*overflow:\s*hidden;[^}]*white-space:\s*nowrap;/s);
    expect(layout).toMatch(/\.header-breadcrumb__current\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);
    expect(layout).toMatch(/\.header-tools\s*\{[^}]*flex:\s*0 1 auto;[^}]*min-width:\s*0;/s);
    expect(navigation).toMatch(/\.business-navigation__badge\s*:deep\(\.t-badge--circle\)[\s\S]*position:\s*static;\s*transform:\s*none;/);
  });

  it("hides mobile bottom tab bar on secondary focus subpages and prevents badge top clipping", () => {
    expect(isMobileFocusSubpageRoute({ path: "/首页", params: {}, meta: {} })).toBe(false);
    expect(isMobileFocusSubpageRoute({ path: "/审批中心", params: {}, meta: {} })).toBe(false);
    expect(isMobileFocusSubpageRoute({ path: "/项目经营", params: {}, meta: {} })).toBe(false);
    expect(isMobileFocusSubpageRoute({ path: "/付款管理", params: {}, meta: {} })).toBe(false);
    expect(isMobileFocusSubpageRoute({ path: "/费用与报销工作台/新建", params: {}, meta: {} })).toBe(true);
    expect(isMobileFocusSubpageRoute({ path: "/付款管理/pay-1", params: { paymentId: "pay-1" }, meta: {} })).toBe(true);
    expect(isMobileFocusSubpageRoute({ path: "/合同管理/c-1", params: { contractId: "c-1" }, meta: {} })).toBe(true);
    expect(isMobileFocusSubpageRoute({ path: "/费用与报销/claim-1/修改草稿", params: { claimId: "claim-1" }, meta: {} })).toBe(true);
    expect(layout).toContain("admin-shell--mobile-focus-subpage");
    expect(layout).toContain("mobile-bottom__icon-slot");
    expect(layout).toContain("mobile-bottom__badge");
    expect(layout).toContain('data-testid="mobile-bottom-home-badge"');
    expect(layout).toContain(':count="homeTodoCount"');
    expect(layout).toContain('const homeTodoCount = computed(() => navigationBadgeCounts.value["/首页"] ?? 0);');
    expect(layout).toContain("overflow: visible;");
  });

  it("provides mobile shell header context, renders <=767px top-left back button on secondary subpages, prevents logout button wrap, and refines mobile bottom TabBar and 3-column quick sheet", () => {
    expect(layout).toContain("provideMobileShellHeader()");
    expect(layout).toContain("isMobileSecondarySubpageRoute(route, mobileShellHeader.current.value)");
    expect(layout).toContain('data-testid="mobile-shell-back-btn"');
    expect(layout).toContain("handleMobileShellBack");
    expect(layout).toContain("hasInAppRouterHistory()");
    expect(layout).toContain("resolveMobileShellBackTarget(");
    expect(layout).toContain(".admin-shell--mobile-focus-subpage .header-nav-toggle { display: none; }");
    expect(layout).toContain(".admin-shell--mobile-focus-subpage .header-back-btn { display: inline-flex;");
    expect(layout).toContain(".admin-shell--mobile-focus-subpage .content :deep(.detail-back-bar) { display: none; }");

    // Drawer logout button anti-wrap
    expect(layout).toMatch(/\.navigation-dialog__user\s*\{[^}]*flex:\s*1 1 auto;/s);
    expect(layout).toMatch(/\.navigation-dialog__logout\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/s);

    // Refined 5-TabBar: transparent active background, 22px icons, 40px brand-blue circle + neutral label
    expect(layout).toContain(":size=\"22\"");
    expect(layout).toContain("background: transparent;");
    expect(layout).toContain("inline-size: 40px; block-size: 40px;");
    expect(layout).toMatch(/\.mobile-bottom__create\s*\{[^}]*color:\s*var\(--jg-color-text-secondary\);/s);

    // Compact 3-column quick action sheet
    expect(layout).toContain(":global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-grid)");
    expect(layout).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
  });
});
