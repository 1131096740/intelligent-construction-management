<template>
  <t-layout
    class="admin-shell"
    :class="{
      'admin-shell--home': homeChrome,
      'admin-shell--continuous-approval': showGlobalContinuousBar,
      'admin-shell--mobile-focus-subpage': isMobileFocusSubpage
    }"
  >
    <a
      class="skip-link"
      :inert="navigationOpen || screenLocked ? true : undefined"
      href="#main-content"
    >跳到主内容</a>
    <t-aside
      v-if="!compactNavigation"
      class="aside"
      :class="{ 'aside--collapsed': sidebarCollapsed }"
      :inert="navigationOpen || screenLocked ? true : undefined"
      :width="sidebarCollapsed ? 'var(--jg-layout-sidebar-collapsed-width)' : 'var(--jg-layout-sidebar-width)'"
    >
      <div class="brand">
        <JgBrandMark
          :collapsed="sidebarCollapsed"
          size="md"
        />
      </div>
      <BusinessNavigation
        :key="`desktop:${navigationResetKey}`"
        :groups="adminNavigationGroups"
        :active-path="activePath"
        :counts="navigationBadgeCounts"
        :collapsed="sidebarCollapsed"
        @navigate="closeNavigation"
        @external="handleExternalNavigation"
      />
    </t-aside>
    <t-drawer
      v-if="compactNavigation"
      v-model:visible="navigationOpen"
      attach="body"
      destroy-on-close
      class="navigation-drawer"
      :header="false"
      :close-btn="false"
      placement="left"
      size="min(336px, calc(100dvw - 48px))"
      :footer="false"
      :inert="navigationOpen ? undefined : true"
      @focus="handleDrawerFocus"
    >
      <div
        ref="compactNavigationContent"
        class="navigation-dialog"
        role="dialog"
        aria-label="业务导航"
        aria-modal="true"
        tabindex="-1"
        @keydown="handleNavigationKeydown"
      >
        <header class="navigation-dialog__header">
          <strong>业务导航</strong>
          <t-button
            variant="text"
            aria-label="关闭导航"
            @click="closeNavigation"
          >
            关闭
          </t-button>
        </header>
        <BusinessNavigation
          id="compact-business-navigation"
          class="navigation-dialog__body"
          :key="`compact:${navigationResetKey}`"
          :groups="adminNavigationGroups"
          :active-path="activePath"
          :counts="navigationBadgeCounts"
          compact-drawer
          @navigate="closeNavigation"
          @external="handleExternalNavigation"
        />
        <footer
          v-if="auth.user"
          class="navigation-dialog__footer"
        >
          <span
            class="navigation-dialog__user"
            :title="currentUserText"
          >{{ currentUserText }}</span>
          <t-button
            class="navigation-dialog__logout"
            variant="outline"
            size="small"
            @click="logoutAndRedirect"
          >
            退出登录
          </t-button>
        </footer>
      </div>
    </t-drawer>
    <t-layout
      class="main-shell"
      :inert="navigationOpen || screenLocked ? true : undefined"
    >
      <t-header class="header">
        <div
          v-if="!compactNavigation"
          class="header-left"
        >
          <t-button
            class="sidebar-toggle"
            variant="text"
            size="small"
            :aria-label="sidebarCollapsed ? '展开左侧导航' : '收起左侧导航'"
            :aria-expanded="!sidebarCollapsed"
            @click="toggleSidebarCollapsed"
          >
            <JgNavIcon :name="sidebarCollapsed ? 'unfold' : 'fold'" :size="16" />
          </t-button>
          <div
            class="header-breadcrumb"
            aria-label="当前位置"
            :title="activeGroupLabel ? `${activeGroupLabel} / ${activeTitle}` : activeTitle"
          >
            <span
              v-if="activeGroupLabel"
              class="header-breadcrumb__group"
            >{{ activeGroupLabel }}</span>
            <span
              v-if="activeGroupLabel"
              class="header-breadcrumb__sep"
              aria-hidden="true"
            >/</span>
            <span class="header-breadcrumb__current">{{ activeTitle }}</span>
          </div>
        </div>
        <div
          v-if="compactNavigation"
          class="header-compact-left"
        >
          <t-button
            v-if="isMobileFocusSubpage"
            class="header-back-btn"
            variant="text"
            :aria-label="mobileBackAriaLabel"
            data-testid="mobile-shell-back-btn"
            @click="handleMobileShellBack"
          >
            <JgNavIcon
              name="chevron-right"
              :size="20"
              class="header-back-btn__icon"
            />
          </t-button>
          <t-button
            ref="headerNavigationToggle"
            class="header-nav-toggle"
            variant="text"
            aria-label="打开导航"
            aria-controls="compact-business-navigation"
            :aria-expanded="navigationOpen"
            @click="openNavigation"
          >
            <JgNavIcon name="menu" :size="18" />
          </t-button>
          <span class="header-title">
            <JgBrandMark
              v-if="homeChrome"
              size="sm"
            />
            <template v-else>{{ mobileHeaderTitle }}</template>
          </span>
        </div>
        <div class="header-tools">
          <t-button
            v-if="!compactNavigation"
            variant="text"
            class="header-search-link jg-cmd-trigger"
            aria-label="打开快捷跳转面板"
            @click="openCommandPalette"
          >
            <span class="header-search-link__inner">
              <JgNavIcon name="search" :size="14" />
              <span>快捷跳转 / 搜索</span>
              <kbd class="jg-cmd-trigger__kbd">{{ commandShortcutHint }}</kbd>
            </span>
          </t-button>
          <t-button
            v-else
            variant="text"
            class="header-compact-search jg-cmd-trigger"
            aria-label="快捷搜索"
            @click="openCommandPalette"
          >
            <JgNavIcon name="search" :size="18" />
          </t-button>
          <WorkItemNotifications
            v-if="auth.user?.id && !screenLocked"
            id="workbench-header-notices"
            :key="auth.user.id"
            header
            :pending="pendingNotifications"
            :count="pendingNotificationCount"
            :newest="newWorkItemNotices"
            :newest-count="newWorkItemNoticeCount"
            :offset="workItemNoticePage.offset"
            :page-size="workItemNoticePage.size"
            @page="loadWorkItemPage"
            @dismiss="dismissWorkItemNotices"
          />
          <span
            class="header-divider"
            aria-hidden="true"
          />
          <t-dropdown
            :options="headerUserDropdownOptions"
            trigger="click"
            placement="bottom-right"
            @click="handleHeaderUserAction"
          >
            <t-button
              variant="text"
              class="header-user"
              :title="currentUserText"
              :aria-label="`当前账号：${currentUserText}`"
            >
              <span class="header-user__inner">
                <span
                  v-if="auth.user"
                  class="account-mark"
                  aria-hidden="true"
                >{{ auth.user.name.slice(0, 1) }}</span>
                <span class="header-user__text">{{ currentUserText }}</span>
              </span>
            </t-button>
          </t-dropdown>
        </div>
      </t-header>
      <JgGlobalContinuousApprovalBar v-if="showGlobalContinuousBar" />
      <t-content
        id="main-content"
        class="content"
        tabindex="-1"
      >
        <div
          class="content__main"
          :class="{ 'jg-lock-content-reveal': unlockRevealing }"
        >
          <t-card
            v-if="routeRenderError && !screenLocked"
            class="route-recovery-card"
            :bordered="true"
          >
            <t-alert
              theme="error"
              title="当前页面加载遇到异常"
              :message="routeRenderError"
              :close="false"
            />
            <div class="route-recovery-card__actions">
              <t-button
                theme="primary"
                @click="retryCurrentRoute"
              >
                重试当前页面
              </t-button>
              <t-button
                variant="outline"
                @click="reloadPage"
              >
                刷新浏览器页面
              </t-button>
              <t-button
                variant="text"
                @click="goHomeFromRecovery"
              >
                返回首页
              </t-button>
            </div>
          </t-card>
          <router-view
            v-else-if="!screenLocked && auth.isAuthenticated"
            :key="routeViewKey"
          />
        </div>
        <div
          class="jg-lock-content-surface"
          :class="{ 'jg-lock-content-surface--visible': screenLocked }"
          aria-hidden="true"
        />
        <SiteFilingFooter />
      </t-content>
      <nav
        class="mobile-bottom"
        aria-label="常用工作导航"
      >
        <t-button
          variant="text"
          :class="{ 'is-active': activePath === '/首页' }"
          :aria-current="activePath === '/首页' ? 'page' : undefined"
          :aria-label="homeTodoCount > 0 ? `首页，${homeTodoCount > 99 ? '99+' : homeTodoCount} 项待我办理` : '首页'"
          @click="go('/首页')"
        >
          <span class="mobile-bottom__item">
            <span class="mobile-bottom__icon-slot">
              <t-badge
                class="mobile-bottom__badge"
                :count="homeTodoCount"
                :max-count="99"
                size="small"
                data-testid="mobile-bottom-home-badge"
              >
                <JgNavIcon name="home" :size="22" />
              </t-badge>
            </span>
            <span>首页</span>
          </span>
        </t-button>
        <t-button
          v-if="canViewApprovalCenter"
          variant="text"
          :class="{ 'is-active': activePath === '/审批中心' }"
          :aria-current="activePath === '/审批中心' ? 'page' : undefined"
          @click="go('/审批中心')"
        >
          <span class="mobile-bottom__item">
            <span class="mobile-bottom__icon-slot">
              <t-badge
                class="mobile-bottom__badge"
                :count="approvalTodoCount"
                :max-count="99"
                size="small"
              >
                <JgNavIcon name="approval" :size="22" />
              </t-badge>
            </span>
            <span>待办审批</span>
          </span>
        </t-button>
        <t-button
          v-if="hasQuickActions"
          variant="text"
          class="mobile-bottom__create"
          aria-label="快速发起业务"
          :aria-expanded="quickActionOpen"
          @click="openQuickActions"
        >
          <span class="mobile-bottom__item">
            <span
              class="mobile-bottom__plus"
              aria-hidden="true"
            >＋</span>
            <span>发起</span>
          </span>
        </t-button>
        <t-button
          v-if="canViewProjects"
          variant="text"
          :class="{ 'is-active': activePath === '/项目经营' }"
          :aria-current="activePath === '/项目经营' ? 'page' : undefined"
          @click="go('/项目经营')"
        >
          <span class="mobile-bottom__item">
            <JgNavIcon name="project" :size="22" />
            <span>项目</span>
          </span>
        </t-button>
        <t-button
          ref="navigationToggle"
          variant="text"
          aria-label="打开导航"
          aria-controls="compact-business-navigation"
          :aria-expanded="navigationOpen"
          @click="openNavigation"
        >
          <span class="mobile-bottom__item">
            <JgNavIcon name="menu" :size="22" />
            <span>全部业务</span>
          </span>
        </t-button>
      </nav>
    </t-layout>
    <JgCommandPalette
      v-model:visible="commandPaletteOpen"
      :disabled="screenLocked"
      :user-id="auth.user?.id"
      :role-keys="auth.user?.roleKeys"
      :global-role-keys="auth.user?.globalRoleKeys"
      @launch-external="handleExternalNavigation"
    />
    <MobileQuickActionSheet
      v-if="compactNavigation && hasQuickActions"
      v-model:visible="quickActionOpen"
      :role-keys="auth.user?.roleKeys"
      :global-role-keys="auth.user?.globalRoleKeys"
      @select="handleQuickActionSelect"
    />
    <t-drawer
      v-if="showGlobalContinuousBar"
      :visible="continuousApproval.drawerVisible"
      attach="body"
      class="continuous-approval-drawer"
      placement="right"
      size="min(420px, calc(100dvw - 32px))"
      :footer="false"
      :header="`连续审批队列（已处理 ${continuousApproval.handledCount} / 共 ${continuousApproval.totalCount}）`"
      destroy-on-close
      @close="continuousApproval.closeDrawer()"
    >
      <div class="continuous-queue-drawer">
        <p
          v-if="continuousApproval.filterSummary"
          class="continuous-queue-drawer__filter"
        >
          {{ continuousApproval.filterSummary }}
        </p>

        <section
          v-if="continuousApproval.pendingEntries.length"
          class="continuous-queue-drawer__section"
          aria-label="剩余待处理"
        >
          <h3 class="continuous-queue-drawer__section-title">
            剩余待处理（{{ continuousApproval.pendingEntries.length }}）
          </h3>
          <ul class="continuous-queue-drawer__list">
            <li
              v-for="entry in continuousApproval.pendingEntries"
              :key="entry.id"
              class="continuous-queue-drawer__item"
              :class="{ 'continuous-queue-drawer__item--active': entry.id === continuousApproval.currentId }"
            >
              <t-button
                variant="text"
                class="continuous-queue-drawer__item-btn"
                @click="handleSelectContinuousEntry(entry.id)"
              >
                <span class="continuous-queue-drawer__item-body">
                  <span class="continuous-queue-drawer__item-head">
                    <span class="continuous-queue-drawer__item-title">{{ entry.title }}</span>
                    <t-tag
                      v-if="entry.id === continuousApproval.currentId"
                      theme="primary"
                      variant="light"
                      size="small"
                    >
                      当前
                    </t-tag>
                  </span>
                  <span class="continuous-queue-drawer__item-meta">
                    <span v-if="entry.projectName">{{ entry.projectName }}</span>
                    <span v-if="entry.payerName || entry.payeeName">{{ [entry.payerName, entry.payeeName].filter(Boolean).join(" → ") }}</span>
                    <span v-if="entry.businessCode" class="jg-mono-code">{{ entry.businessCode }}</span>
                    <span v-if="entry.currentNode">{{ entry.currentNode }}</span>
                    <span v-if="entry.amountText" class="jg-money">{{ entry.amountText }}</span>
                  </span>
                </span>
              </t-button>
            </li>
          </ul>
        </section>

        <section
          v-if="continuousApproval.deferredEntries.length"
          class="continuous-queue-drawer__section"
          aria-label="已暂缓待办"
        >
          <h3 class="continuous-queue-drawer__section-title">
            已暂缓（{{ continuousApproval.deferredEntries.length }}）
          </h3>
          <ul class="continuous-queue-drawer__list">
            <li
              v-for="entry in continuousApproval.deferredEntries"
              :key="entry.id"
              class="continuous-queue-drawer__item"
              :class="{ 'continuous-queue-drawer__item--active': entry.id === continuousApproval.currentId }"
            >
              <t-button
                variant="text"
                class="continuous-queue-drawer__item-btn"
                @click="handleSelectContinuousEntry(entry.id)"
              >
                <span class="continuous-queue-drawer__item-body">
                  <span class="continuous-queue-drawer__item-head">
                    <span class="continuous-queue-drawer__item-title">{{ entry.title }}</span>
                    <t-tag
                      theme="warning"
                      variant="light"
                      size="small"
                    >
                      已暂缓
                    </t-tag>
                  </span>
                  <span class="continuous-queue-drawer__item-meta">
                    <span v-if="entry.projectName">{{ entry.projectName }}</span>
                    <span v-if="entry.payerName || entry.payeeName">{{ [entry.payerName, entry.payeeName].filter(Boolean).join(" → ") }}</span>
                    <span v-if="entry.businessCode" class="jg-mono-code">{{ entry.businessCode }}</span>
                    <span v-if="entry.currentNode">{{ entry.currentNode }}</span>
                    <span v-if="entry.amountText" class="jg-money">{{ entry.amountText }}</span>
                  </span>
                </span>
              </t-button>
            </li>
          </ul>
        </section>

        <section
          v-if="continuousApproval.completedEntries.length"
          class="continuous-queue-drawer__section"
          aria-label="已处理事项"
        >
          <h3 class="continuous-queue-drawer__section-title">
            已处理（{{ continuousApproval.completedEntries.length }}）
          </h3>
          <ul class="continuous-queue-drawer__list">
            <li
              v-for="entry in continuousApproval.completedEntries"
              :key="entry.id"
              class="continuous-queue-drawer__item continuous-queue-drawer__item--done"
            >
              <t-button
                variant="text"
                class="continuous-queue-drawer__item-btn"
                @click="handleSelectContinuousEntry(entry.id)"
              >
                <span class="continuous-queue-drawer__item-body">
                  <span class="continuous-queue-drawer__item-head">
                    <span class="continuous-queue-drawer__item-title">{{ entry.title }}</span>
                    <t-tag
                      theme="default"
                      variant="light"
                      size="small"
                    >
                      {{ entry.status === "skipped_external" ? "已自动跳过" : "已处理" }}
                    </t-tag>
                  </span>
                  <span class="continuous-queue-drawer__item-meta">
                    <span v-if="entry.projectName">{{ entry.projectName }}</span>
                    <span v-if="entry.payerName || entry.payeeName">{{ [entry.payerName, entry.payeeName].filter(Boolean).join(" → ") }}</span>
                    <span v-if="entry.businessCode" class="jg-mono-code">{{ entry.businessCode }}</span>
                    <span v-if="entry.amountText" class="jg-money">{{ entry.amountText }}</span>
                  </span>
                </span>
              </t-button>
            </li>
          </ul>
        </section>
      </div>
    </t-drawer>
    <JgIdleLockDialog
      v-if="auth.user"
      :visible="screenLocked"
      :mode="lockDialogMode"
      :user-name="auth.user.name"
      :user-phone="auth.user.phone"
      @unlocked="handleScreenUnlocked"
      @logout="logoutAndRedirect"
    />
    <div
      v-if="screenWatermarkContent"
      class="jg-screen-watermark-layer"
      aria-hidden="true"
    >
      <t-watermark
        class="jg-screen-watermark"
        :watermark-content="screenWatermarkContent"
        :movable="false"
        :removable="false"
        :is-repeat="true"
        :alpha="1"
        :rotate="-22"
        :x="140"
        :y="110"
        :width="176"
        :height="56"
        :line-space="20"
        :z-index="1"
        layout="hexagonal"
      />
    </div>
  </t-layout>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onErrorCaptured, onMounted, ref, watch } from "vue";
import { type DropdownOption } from "tdesign-vue-next";
import { toastError } from "../lib/feedback-toast";
import { useRoute, useRouter } from "vue-router";
import { fetchWorkItemNoticeDetails, fetchWorkItemNoticeKeys, fetchWorkItems, type WorkItemReadModel, type WorkItemsReadModel } from "../api/core-flow-read.api";
import { useAuthStore } from "../auth/auth.store";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";
import { useWorkItemsStore } from "../stores/work-items.store";
import { attemptStaleChunkReload, isStaleChunkError } from "./chunk-reload-guard";
import BusinessNavigation from "../components/BusinessNavigation.vue";
import JgBrandMark from "../components/JgBrandMark.vue";
import JgCommandPalette from "../components/JgCommandPalette.vue";
import JgGlobalContinuousApprovalBar from "../components/JgGlobalContinuousApprovalBar.vue";
import JgIdleLockDialog, { type LockDialogMode } from "../components/JgIdleLockDialog.vue";
import JgNavIcon from "../components/JgNavIcon.vue";
import MobileQuickActionSheet, {
  resolveMobileQuickActions,
  type MobileQuickAction
} from "../components/MobileQuickActionSheet.vue";
import SiteFilingFooter from "../components/SiteFilingFooter.vue";
import { canOpenJxcSystem, openJxcSystem } from "../integrations/jxc-sso";
import {
  createIdleLockController,
  resolveConfiguredIdleLockMs,
  type IdleLockController
} from "../lib/idle-lock";
import {
  broadcastScreenLockMessage,
  clearScreenLockState,
  installScreenLockSync,
  readScreenLockState,
  writeScreenLockState,
  type ScreenLockReason
} from "../lib/screen-lock-state";
import {
  classifyRecentRecordPath,
  clearRecentCommandRecords,
  recordRecentCommandRecord
} from "../lib/command-palette";
import {
  hasInAppRouterHistory,
  isMobileSecondarySubpageRoute,
  provideMobileShellHeader,
  resolveMobileShellBackTarget
} from "../lib/mobile-shell-header";
import { buildRouteViewKey } from "../lib/route-instance-key";
import { roleLabels } from "../pages/settings/approval-flow-readonly.config";
import {
  adminNavigationGroups as allAdminNavigationGroups,
  resolveRolePersona,
  visibleAdminNavigationGroups,
  type AdminNavigationItem
} from "../routes/route-records";
import { resolveBreadcrumbGroupLabel } from "./business-navigation";
import {
  AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY,
  COMPACT_NAVIGATION_MEDIA_QUERY,
  isMobileFocusSubpageRoute,
  readExplicitSidebarPreference,
  resolveSidebarCollapsedState,
  sidebarCollapsedStorageKey
} from "./admin-layout-breakpoints";
import { clearLegacyRecentBusinessRoutes } from "./legacy-layout-storage";
import { navigationWorkItemBadgeCounts } from "./navigation-work-item-badges";
import { installWorkItemsSync } from "./work-item-sync";
import { buildScreenWatermarkContent } from "./screen-watermark";
import WorkItemNotifications from "./WorkItemNotifications.vue";
import {
  addedWorkItemNoticeKeys,
  collectWorkItemNotices,
  persistWorkItemNoticeIndex,
  readWorkItemNoticeIndex,
  resolveAdminWorkItemSnapshot,
  type WorkItemNoticeIndex
} from "./work-item-notifications";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const workItemsStore = useWorkItemsStore();
const continuousApproval = useContinuousApprovalStore();
continuousApproval.bindRouter(router);
const compactNavigationQuery = window.matchMedia(COMPACT_NAVIGATION_MEDIA_QUERY);
const autoCollapseSidebarQuery = window.matchMedia(AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY);
const compactNavigation = ref(compactNavigationQuery.matches);
const mobileShellHeader = provideMobileShellHeader();
const homeChrome = computed(() => route.path === "/首页");
const isMobileFocusSubpage = computed(
  () =>
    isMobileFocusSubpageRoute(route) ||
    isMobileSecondarySubpageRoute(route, mobileShellHeader.current.value)
);
const navigationOpen = ref(false);
const quickActionOpen = ref(false);
const commandPaletteOpen = ref(false);
function safeLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
function resolveInitialLockReason(): ScreenLockReason | null {
  if (auth.sessionExpired && auth.user) {
    return "session_expired";
  }
  const userId = auth.user?.id;
  if (!userId) {
    return null;
  }
  return readScreenLockState(userId, safeLocalStorage())?.reason ?? null;
}
const lockReason = ref<ScreenLockReason | null>(resolveInitialLockReason());
const screenLocked = computed(() => Boolean(lockReason.value) || auth.sessionExpired);
const showGlobalContinuousBar = computed(
  () => continuousApproval.active && !screenLocked.value && auth.isAuthenticated
);
const lockDialogMode = computed<LockDialogMode>(() =>
  auth.sessionExpired ? "session_expired" : (lockReason.value ?? "idle")
);
const unlockRevealing = ref(false);
let unlockRevealTimer: ReturnType<typeof setTimeout> | undefined;
let explicitLogoutInFlight = false;
let lastActivityBroadcastAt = 0;
let stopScreenLockSync: () => void = () => undefined;
let stopWorkItemsSync: () => void = () => undefined;
function engageScreenLock(
  reason: ScreenLockReason,
  options: { broadcast?: boolean; persist?: boolean } = {}
) {
  const { broadcast = true, persist = true } = options;
  commandPaletteOpen.value = false;
  quickActionOpen.value = false;
  closeNavigation();
  continuousApproval.handleScreenLockOrSessionExpired();
  workItemBadgeRequestId += 1;
  lockReason.value = reason;
  idleLockController.stop();
  const userId = auth.user?.id;
  if (userId) {
    if (persist) {
      writeScreenLockState({ userId, reason }, safeLocalStorage());
    }
    if (broadcast) {
      broadcastScreenLockMessage({
        type: "lock",
        userId,
        reason,
        lockedAt: Date.now()
      });
    }
  }
}
const idleLockController: IdleLockController = createIdleLockController({
  timeoutMs: resolveConfiguredIdleLockMs(
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_IDLE_LOCK_MINUTES
  ),
  onLock: (reason) => {
    if (auth.isAuthenticated) {
      engageScreenLock(reason);
    }
  },
  onActivity: (timestampMs) => {
    const userId = auth.user?.id;
    if (!userId || !auth.isAuthenticated || screenLocked.value) return;
    if (timestampMs - lastActivityBroadcastAt < 5_000) return;
    lastActivityBroadcastAt = timestampMs;
    broadcastScreenLockMessage({ type: "activity", userId, at: timestampMs });
  }
});
function readSidebarCollapsed(userId: string | null | undefined): boolean {
  return resolveSidebarCollapsedState({
    userId,
    autoCollapseMatches: autoCollapseSidebarQuery.matches
  });
}

const sidebarCollapsed = ref(readSidebarCollapsed(auth.user?.id));
const commandShortcutHint = computed(() =>
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
    ? "⌘K"
    : "Ctrl K"
);
const headerNavigationToggle = ref<{ $el: HTMLElement } | null>(null);
const navigationToggle = ref<{ $el: HTMLElement } | null>(null);
const compactNavigationContent = ref<HTMLElement | null>(null);
let navigationFocusFrame: number | undefined;
let recentRecordTimer: ReturnType<typeof setTimeout> | undefined;
let navigationFocusAttempts = 0;
const MAX_NAVIGATION_FOCUS_FRAMES = 20;
let navigationReturnTarget: HTMLElement | null = null;
const routeRenderError = ref<string | null>(null);
const routeRecoveryKey = ref(0);
const routeViewKey = computed(() => buildRouteViewKey(route, routeRecoveryKey.value));
const navigationBadgeCounts = ref<Record<string, number>>({});
const homeTodoCount = computed(() => navigationBadgeCounts.value["/首页"] ?? 0);
const approvalTodoCount = computed(() => navigationBadgeCounts.value["/审批中心"] ?? 0);
let workItemBadgeRequestId = 0;
let notificationRefreshTimer: number | undefined;
const pendingNotifications = ref<WorkItemReadModel[]>([]);
const pendingNotificationCount = ref(0);
const workItemNoticePage = ref({ offset: 0, size: 30 });
const requestedNoticeOffset = ref(0);
watch(
  () =>
    [
      workItemsStore.fullData,
      workItemsStore.fullDataUpdatedAt,
      workItemsStore.fullDataSeq,
      workItemsStore.noticeData,
      workItemsStore.noticeDataUpdatedAt,
      workItemsStore.noticeDataSeq
    ] as const,
  ([
    latestFull,
    fullDataUpdatedAt,
    fullDataSeq,
    latestNotice,
    noticeDataUpdatedAt,
    noticeDataSeq
  ]) => {
    if (!auth.user?.id || workItemsStore.ownerUserId !== auth.user.id || screenLocked.value) {
      return;
    }
    const resolved = resolveAdminWorkItemSnapshot({
      fullData: latestFull,
      fullDataUpdatedAt,
      fullDataSeq,
      noticeData: latestNotice,
      noticeDataUpdatedAt,
      noticeDataSeq,
      currentNoticeOffset: requestedNoticeOffset.value,
      currentPageSize: workItemNoticePage.value.size
    });
    if (resolved.summarySource) {
      navigationBadgeCounts.value = navigationWorkItemBadgeCounts(resolved.summarySource);
      pendingNotificationCount.value =
        resolved.summarySource.queueMeta?.pending?.total ??
        resolved.summarySource.queues.pending.length;
    }
    if (resolved.pendingItems !== undefined) {
      pendingNotifications.value = resolved.pendingItems;
    }
    if (resolved.noticePage) {
      workItemNoticePage.value = resolved.noticePage;
    }
  }
);
const newWorkItemNotices = ref<WorkItemReadModel[]>([]);
const newWorkItemNoticeCount = ref(0);
const activeNoticeKeys = new Set<string>();
let noticeIndex: WorkItemNoticeIndex | null = null;
const seenNotices = new Set<string>();
const adminNavigationGroups = computed(() => visibleAdminNavigationGroups(auth.user?.roleKeys, auth.user?.globalRoleKeys));
const navigationResetKey = computed(() =>
  `${auth.user?.id ?? "anon"}:${resolveRolePersona(auth.user?.roleKeys, auth.user?.globalRoleKeys)}`
);
const items = computed(() => adminNavigationGroups.value.flatMap((group) => group.items));
const activePath = computed(() => {
  const explicitPath = typeof route.meta.activeNavigationPath === "string" ? route.meta.activeNavigationPath : "";
  if (explicitPath && items.value.some((item) => item.path === explicitPath)) return explicitPath;
  const exact = items.value.find((item) => item.path === route.path);
  if (exact) return exact.path;
  return items.value.filter((item) => route.path.startsWith(item.path + "/"))
    .sort((left, right) => right.path.length - left.path.length)[0]?.path ?? route.path;
});
const activeTitle = computed(() => {
  if (typeof route.meta.title === "string" && route.meta.title.trim()) {
    return route.meta.title;
  }
  const entry = items.value.find((item) => item.path === activePath.value);
  if (entry) return entry.label;
  return "业务办理";
});
const mobileHeaderTitle = computed(() => {
  const registered = mobileShellHeader.current.value;
  if (registered.title && !registered.keepBodyTitleVisible) {
    return registered.title;
  }
  if (activeTitle.value && activeTitle.value !== "业务办理") {
    return activeTitle.value;
  }
  return registered.title || activeTitle.value;
});
const mobileBackAriaLabel = computed(() => {
  const label = mobileShellHeader.current.value.backLabel;
  return label || "返回上一页";
});
const activeGroupLabel = computed(() =>
  resolveBreadcrumbGroupLabel({
    visibleGroups: adminNavigationGroups.value,
    allGroups: allAdminNavigationGroups,
    activePath: activePath.value,
    explicitNavigationPath:
      typeof route.meta.activeNavigationPath === "string" ? route.meta.activeNavigationPath : "",
    routePath: route.path
  })
);
const canViewApprovalCenter = computed(() => items.value.some((item) => item.path === "/审批中心"));
const canViewProjects = computed(() => items.value.some((item) => item.path === "/项目经营"));
const hasQuickActions = computed(() =>
  resolveMobileQuickActions(auth.user?.roleKeys, auth.user?.globalRoleKeys).length > 0
);
const currentUserText = computed(() => {
  if (!auth.user) return "未登录";
  const roles = auth.user.roleKeys.map((role) => roleLabels[role]).filter(Boolean);
  return roles.length ? auth.user.name + " · " + roles.join("、") : auth.user.name;
});
const screenWatermarkContent = computed(() =>
  buildScreenWatermarkContent(auth.user, route.path)
);
const headerUserDropdownOptions = computed<DropdownOption[]>(() => [
  { content: currentUserText.value, value: "identity", disabled: true, divider: true },
  { content: "账号与安全", value: "settings" },
  { content: "锁定屏幕", value: "lock" },
  { content: "退出登录", value: "logout", theme: "error" }
]);

onMounted(() => {
  compactNavigationQuery.addEventListener("change", updateNavigationLayout);
  autoCollapseSidebarQuery.addEventListener("change", updateAutoCollapseSidebar);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  document.addEventListener("click", handleGlobalDocumentClick, true);
  notificationRefreshTimer = window.setInterval(() => refreshVisibleWorkItems(false), 30_000);
  try { clearLegacyRecentBusinessRoutes(window.localStorage); } catch { /* Storage may be unavailable. */ }
  sidebarCollapsed.value = readSidebarCollapsed(auth.user?.id);
  stopScreenLockSync = installScreenLockSync({
    getUserId: () => auth.user?.id,
    onLock: ({ reason }) => {
      if (auth.user?.id && !explicitLogoutInFlight) {
        engageScreenLock(reason, { broadcast: false, persist: false });
      }
    },
    onUnlock: () => {
      if (auth.isAuthenticated && !auth.sessionExpired) {
        releaseScreenLock({ broadcast: false, clearStorage: false });
      }
    },
    onActivity: (at) => {
      idleLockController.syncExternalActivity(at);
    }
  });
  if (auth.isAuthenticated && !screenLocked.value) {
    idleLockController.start();
  }
  stopWorkItemsSync = installWorkItemsSync({
    getUserId: () => auth.user?.id,
    onRefresh: (source) => {
      workItemsStore.invalidate();
      refreshVisibleWorkItems(true);
      if (source === "broadcast") {
        void continuousApproval.handleCrossTabWorkItemsMutated();
      }
    }
  });
});
onBeforeUnmount(() => {
  stopWorkItemsSync();
  stopScreenLockSync();
  idleLockController.stop();
  compactNavigationQuery.removeEventListener("change", updateNavigationLayout);
  autoCollapseSidebarQuery.removeEventListener("change", updateAutoCollapseSidebar);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  document.removeEventListener("click", handleGlobalDocumentClick, true);
  continuousApproval.bindRouter(null);
  window.clearInterval(notificationRefreshTimer);
  if (recentRecordTimer) clearTimeout(recentRecordTimer);
  if (unlockRevealTimer) clearTimeout(unlockRevealTimer);
  workItemBadgeRequestId += 1;
  window.cancelAnimationFrame(navigationFocusFrame ?? 0);
});
watch(() => auth.user?.id, (userId, previousUserId) => {
  if (previousUserId && previousUserId !== userId) {
    clearRecentCommandRecords(previousUserId);
  }
  if (!userId) {
    clearRecentCommandRecords();
    commandPaletteOpen.value = false;
    quickActionOpen.value = false;
    closeNavigation();
    lockReason.value = null;
    idleLockController.stop();
    if (previousUserId && !explicitLogoutInFlight && route.path !== "/login") {
      void router.replace({
        path: "/login",
        ...(route.fullPath && route.fullPath !== "/" ? { query: { redirect: route.fullPath } } : {})
      });
    }
  } else {
    if (previousUserId && previousUserId !== userId) {
      commandPaletteOpen.value = false;
      quickActionOpen.value = false;
      closeNavigation();
      lockReason.value = null;
      idleLockController.stop();
    }
    sidebarCollapsed.value = readSidebarCollapsed(userId);
    const persistedLock = auth.sessionExpired
      ? { reason: "session_expired" as const }
      : readScreenLockState(userId, safeLocalStorage());
    if (persistedLock) {
      engageScreenLock(persistedLock.reason, { broadcast: false, persist: false });
    } else if (!auth.sessionExpired) {
      idleLockController.start();
    }
  }
  workItemBadgeRequestId += 1;
  workItemsStore.reset();
  continuousApproval.resetSession({ clearStorage: true });
  navigationBadgeCounts.value = {};
  workItemNoticePage.value = { offset: 0, size: 30 };
  requestedNoticeOffset.value = 0;
  pendingNotifications.value = [];
  pendingNotificationCount.value = 0;
  dismissWorkItemNotices();
  noticeIndex = null;
  seenNotices.clear();
}, { flush: "sync" });
watch(() => auth.sessionExpired, (expired) => {
  if (expired) {
    engageScreenLock("session_expired", { broadcast: true, persist: true });
  } else if (auth.isAuthenticated && !lockReason.value) {
    idleLockController.start();
  }
});
function toggleSidebarCollapsed() {
  const next = !sidebarCollapsed.value;
  sidebarCollapsed.value = next;
  const userId = auth.user?.id;
  if (!userId) return;
  try {
    window.localStorage.setItem(sidebarCollapsedStorageKey(userId), next ? "1" : "0");
  } catch { /* Storage may be unavailable. */ }
}
watch(() => [auth.user?.id, route.path], () => {
  quickActionOpen.value = false;
  closeNavigation();
  if (screenLocked.value) {
    if (recentRecordTimer) clearTimeout(recentRecordTimer);
    return;
  }
  refreshVisibleWorkItems();
  if (recentRecordTimer) clearTimeout(recentRecordTimer);
  const userId = auth.user?.id;
  const currentPath = route.path;
  const subtitle = classifyRecentRecordPath(currentPath);
  if (userId && subtitle) {
    const capture = () => {
      if (screenLocked.value || auth.user?.id !== userId || route.path !== currentPath) return;
      recordRecentCommandRecord(userId, {
        path: currentPath,
        title: document.title || activeTitle.value,
        subtitle
      });
    };
    capture();
    recentRecordTimer = setTimeout(capture, 700);
  }
}, { immediate: true });
watch(() => route.fullPath, () => {
  routeRenderError.value = null;
  void continuousApproval.syncWithRoute({
    path: route.path,
    fullPath: route.fullPath,
    query: route.query,
    hash: route.hash,
    userId: auth.user?.id,
    router
  });
}, { immediate: true });
watch(screenLocked, (locked, wasLocked) => {
  if (unlockRevealTimer) {
    clearTimeout(unlockRevealTimer);
    unlockRevealTimer = undefined;
  }
  if (locked) {
    unlockRevealing.value = false;
    return;
  }
  if (wasLocked && !explicitLogoutInFlight && auth.isAuthenticated) {
    unlockRevealing.value = true;
    unlockRevealTimer = setTimeout(() => {
      unlockRevealing.value = false;
      unlockRevealTimer = undefined;
    }, 420);
  }
});
watch(navigationOpen, async (open) => {
  window.cancelAnimationFrame(navigationFocusFrame ?? 0);
  navigationFocusAttempts = 0;
  await nextTick();
  if (open) focusVisibleNavigationLink();
  else returnNavigationFocus();
});
onErrorCaptured((error) => {
  if (isStaleChunkError(error) && attemptStaleChunkReload({ targetKey: route.fullPath })) {
    return false;
  }
  routeRenderError.value = "页面内容暂时无法正常展示，你可以重试当前页面或刷新后继续办理。";
  console.error("[web-admin] 页面渲染异常", route.fullPath, error);
  return false;
});
function retryCurrentRoute() {
  routeRenderError.value = null;
  routeRecoveryKey.value += 1;
}
function reloadPage() {
  window.location.reload();
}
async function goHomeFromRecovery() {
  routeRenderError.value = null;
  routeRecoveryKey.value += 1;
  await router.push("/首页");
}
function updateNavigationLayout(event: MediaQueryListEvent) {
  compactNavigation.value = event.matches;
  quickActionOpen.value = false;
  closeNavigation();
}
function openQuickActions() {
  if (screenLocked.value || !hasQuickActions.value) return;
  closeNavigation();
  quickActionOpen.value = true;
}
async function handleQuickActionSelect(action: MobileQuickAction) {
  quickActionOpen.value = false;
  await go(action.path);
}
function updateAutoCollapseSidebar(event: MediaQueryListEvent) {
  if (readExplicitSidebarPreference(auth.user?.id) !== null) return;
  sidebarCollapsed.value = event.matches;
}
function openCommandPalette() {
  if (screenLocked.value) return;
  commandPaletteOpen.value = true;
}
function openNavigation(event: MouseEvent) {
  if (screenLocked.value) return;
  navigationReturnTarget =
    event.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : headerNavigationToggle.value?.$el ?? navigationToggle.value?.$el ?? null;
  navigationOpen.value = true;
}
function closeNavigation() {
  navigationOpen.value = false;
}
async function handleExternalNavigation(item: AdminNavigationItem) {
  closeNavigation();
  if (item.externalAction !== "jxc_sso") return;
  if (!canOpenJxcSystem(auth.user)) {
    toastError("当前账号岗位未获授权访问建材进销存");
    return;
  }
  await openJxcSystem({
    onError: (message) => {
      toastError(message);
    }
  });
}
function returnNavigationFocus() {
  const target = navigationReturnTarget?.isConnected
    ? navigationReturnTarget
    : headerNavigationToggle.value?.$el ?? navigationToggle.value?.$el;
  target?.focus();
}
function focusVisibleNavigationLink() {
  if (!navigationOpen.value || !compactNavigationContent.value) return;
  const link = compactNavigationContent.value.querySelector<HTMLAnchorElement>("a[href]");
  const bounds = link?.getBoundingClientRect();
  if (link && bounds && bounds.width > 0 && bounds.left >= 0 && bounds.right <= window.innerWidth &&
    getComputedStyle(link).visibility === "visible") {
    link.scrollIntoView({ block: "center", inline: "nearest" });
    link.focus({ preventScroll: true });
    if (document.activeElement === link) {
      navigationFocusAttempts = 0;
      return;
    }
  }
  if (navigationFocusAttempts >= MAX_NAVIGATION_FOCUS_FRAMES) {
    navigationFocusAttempts = 0;
    return;
  }
  navigationFocusAttempts += 1;
  navigationFocusFrame = window.requestAnimationFrame(focusVisibleNavigationLink);
}
function handleDrawerFocus() {
  // TDesign also focuses its wrapper during opening/closing; retain our dialog target.
  void nextTick(() => {
    if (navigationOpen.value) {
      window.cancelAnimationFrame(navigationFocusFrame ?? 0);
      navigationFocusAttempts = 0;
      focusVisibleNavigationLink();
    } else returnNavigationFocus();
  });
}
function handleNavigationKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeNavigation();
    return;
  }
  if (event.key !== "Tab") return;
  const controls = [...(compactNavigationContent.value?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? [])];
  event.preventDefault();
  if (!controls.length) return;
  const current = controls.indexOf(document.activeElement as HTMLElement);
  const next = current < 0
    ? (event.shiftKey ? controls.length - 1 : 0)
    : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
  controls[next]?.focus();
}
async function go(path: string) {
  if (screenLocked.value) return;
  const failure = await router.push(path);
  if (!failure) closeNavigation();
}
async function handleMobileShellBack() {
  if (screenLocked.value) return;
  const registered = mobileShellHeader.current.value;
  if (registered.onBack) {
    registered.onBack();
    return;
  }
  if (hasInAppRouterHistory()) {
    router.back();
    return;
  }
  const fallbackTarget = resolveMobileShellBackTarget({
    registeredBackTo: registered.backTo,
    activeNavigationPath: activePath.value,
    currentPath: route.path
  });
  await router.push(fallbackTarget);
}
async function handleHeaderUserAction(option: DropdownOption) {
  if (screenLocked.value && option.value !== "logout") return;
  if (option.value === "settings") {
    await go("/系统配置");
  } else if (option.value === "lock") {
    idleLockController.lockNow();
  } else if (option.value === "logout") {
    await logoutAndRedirect();
  }
}
function releaseScreenLock(
  options: { broadcast?: boolean; clearStorage?: boolean } = {}
) {
  const { broadcast = true, clearStorage = true } = options;
  const userId = auth.user?.id;
  lockReason.value = null;
  idleLockController.unlock();
  if (userId) {
    if (clearStorage) {
      clearScreenLockState(userId, safeLocalStorage());
    }
    if (broadcast) {
      broadcastScreenLockMessage({ type: "unlock", userId });
    }
  }
  if (auth.isAuthenticated && !auth.sessionExpired) {
    idleLockController.start();
    refreshVisibleWorkItems();
  }
}
function handleScreenUnlocked() {
  releaseScreenLock({ broadcast: true, clearStorage: true });
}
async function logoutAndRedirect() {
  explicitLogoutInFlight = true;
  try {
    const userId = auth.user?.id;
    lockReason.value = null;
    idleLockController.stop();
    closeNavigation();
    quickActionOpen.value = false;
    commandPaletteOpen.value = false;
    clearRecentCommandRecords();
    if (userId) {
      clearScreenLockState(userId, safeLocalStorage());
    }
    await auth.logout();
    await router.replace("/login");
  } finally {
    explicitLogoutInFlight = false;
  }
}
function handleSelectContinuousEntry(entryId: string) {
  void continuousApproval.jumpToEntry(entryId, { router });
}
function handleGlobalDocumentClick(event: MouseEvent) {
  if (continuousApproval.phase !== "countdown") return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const actionEl = target.closest("a, button");
  if (!actionEl) return;
  if (actionEl.hasAttribute("download")) {
    continuousApproval.handleDownloadTriggered();
    return;
  }
  const labelText = `${actionEl.getAttribute("aria-label") ?? ""} ${actionEl.textContent ?? ""}`;
  if (/下载|导出/u.test(labelText)) {
    continuousApproval.handleDownloadTriggered();
  }
}
function handleVisibilityChange() {
  continuousApproval.handleVisibilityChange(document.hidden === true);
  refreshVisibleWorkItems(false);
}
function refreshVisibleWorkItems(force = false) {
  loadWorkItemPage(workItemNoticePage.value.offset, force);
}
function loadWorkItemPage(offset: number, force = false) {
  const userId = auth.user?.id;
  if (
    !screenLocked.value &&
    userId &&
    auth.isAuthenticated &&
    !auth.sessionExpired &&
    (force || document.visibilityState === "visible")
  ) {
    const normalizedOffset = Math.max(0, offset);
    requestedNoticeOffset.value = normalizedOffset;
    void loadNavigationBadges(++workItemBadgeRequestId, userId, normalizedOffset, force);
  }
}
function dismissWorkItemNotices() {
  newWorkItemNotices.value = [];
  newWorkItemNoticeCount.value = 0;
  activeNoticeKeys.clear();
}

async function syncNoticeIndex(workItems: WorkItemsReadModel, requestId: number, userId: string, storage: Storage | null) {
  const version = workItems.noticeIndexVersion;
  if (!version) return;
  const saved = readWorkItemNoticeIndex(storage, userId);
  const previous = noticeIndex ?? saved;
  if (previous?.version === version) {
    noticeIndex = previous;
    return;
  }
  newWorkItemNotices.value = [];
  newWorkItemNoticeCount.value = 0;
  const isCurrent = () => requestId === workItemBadgeRequestId && document.visibilityState === "visible";
  const keys: string[] = [];
  let cursor: string | undefined;
  while (isCurrent()) {
    const page = await fetchWorkItemNoticeKeys(version, cursor);
    if (!isCurrent()) return;
    if (page.version !== version) return;
    keys.push(...page.keys);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  if (!isCurrent()) return;
  const next = { version, keys };
  const currentKeys = new Set(keys);
  const initial = previous ? [] : collectWorkItemNotices(storage, userId, seenNotices, workItems.recentNotices ?? []);
  const added = previous ? addedWorkItemNoticeKeys(previous, next) : initial.flatMap(item => item.noticeKey ? [item.noticeKey] : []);
  const nextActive = new Set([...activeNoticeKeys].filter(key => currentKeys.has(key)));
  for (const key of added) nextActive.add(key);
  const [only] = nextActive;
  let details: WorkItemReadModel[] = [];
  if (nextActive.size === 1) {
    const response = await fetchWorkItemNoticeDetails(version, [only]);
    if (!isCurrent() || response.version !== version) return;
    details = response.items;
  }
  if (!isCurrent()) return;
  noticeIndex = next;
  persistWorkItemNoticeIndex(storage, userId, next);
  activeNoticeKeys.clear();
  for (const key of nextActive) activeNoticeKeys.add(key);
  newWorkItemNoticeCount.value = nextActive.size;
  newWorkItemNotices.value = details;
}

async function loadNavigationBadges(requestId: number, userId: string, offset: number, force = false) {
  try {
    const workItems = await workItemsStore.load(userId, fetchWorkItems, {
      noticeOffset: offset,
      force
    });
    if (force && workItemsStore.fullData) {
      void workItemsStore.load(userId, fetchWorkItems, { force: true }).catch(() => undefined);
    }
    if (requestId === workItemBadgeRequestId) {
      navigationBadgeCounts.value = navigationWorkItemBadgeCounts(workItems);
      pendingNotifications.value = workItems.queues.pending;
      pendingNotificationCount.value = workItems.queueMeta?.pending?.total ?? workItems.queues.pending.length;
      const resolvedPage = workItems.noticePage ?? { offset, size: workItemNoticePage.value.size };
      workItemNoticePage.value = resolvedPage;
      requestedNoticeOffset.value = resolvedPage.offset;
      if (document.visibilityState !== "visible") return;
      let storage: Storage | null = null;
      try { storage = window.localStorage; } catch { /* Storage may be unavailable. */ }
      if (workItems.noticeIndexVersion) {
        await syncNoticeIndex(workItems, requestId, userId, storage);
        return;
      }
      const recent = workItems.recentNotices ?? pendingNotifications.value;
      const latest = collectWorkItemNotices(storage, userId, seenNotices, recent);
      if (latest.length) newWorkItemNotices.value = latest;
      else {
        const pendingIds = new Set([...recent, ...pendingNotifications.value].map(item => item.id));
        newWorkItemNotices.value = newWorkItemNotices.value.filter(item => pendingIds.has(item.id));
      }
      newWorkItemNoticeCount.value = newWorkItemNotices.value.length;
    }
  } catch { /* Keep the last successful work-item snapshot during a temporary refresh failure. */ }
}
</script>

<style scoped>
.admin-shell { width: 100%; min-height: 100vh; background: var(--jg-color-bg-surface); color: var(--jg-color-text-primary); font-family: var(--jg-font-family-sans); }
.admin-shell :deep(.t-badge--circle),
.admin-shell :deep(.t-badge--round) {
  font-variant-numeric: tabular-nums lining-nums;
}
.brand {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm-plus);
  height: var(--jg-layout-header-height);
  min-height: var(--jg-layout-header-height);
  padding: 0 var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}
.header {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: 0 var(--jg-layout-content-padding);
  min-height: var(--jg-layout-header-height);
  height: var(--jg-layout-header-height);
  background: var(--jg-color-bg-surface);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  position: sticky;
  top: 0;
  z-index: var(--jg-z-header);
}
.header-left {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  gap: var(--jg-space-sm);
  min-width: 0;
  overflow: hidden;
}
.sidebar-toggle {
  flex: 0 0 auto;
  min-width: 30px;
  height: 30px;
  padding: 0;
  color: var(--jg-color-text-secondary);
}
.header-breadcrumb {
  display: flex;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--jg-font-size-body);
}
.header-breadcrumb__group,
.header-breadcrumb__sep {
  color: var(--jg-color-text-tertiary);
}
.header-breadcrumb__group {
  flex: 0 2 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: var(--jg-line-height-compact);
}
.header-breadcrumb__sep {
  flex: 0 0 auto;
}
.header-breadcrumb__current {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}
.header-tools {
  display: flex;
  align-items: center;
  gap: var(--jg-space-md);
  margin-inline-start: auto;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
}
.header-search-link {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  min-width: 212px;
  height: 32px;
  padding: 0 var(--jg-space-sm-plus);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  text-decoration: none;
}
.header-search-link__inner {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  width: 100%;
}
.jg-cmd-trigger__kbd {
  margin-inline-start: auto;
  padding: 1px var(--jg-space-xs);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-tertiary);
  font-family: var(--jg-font-family-mono);
  font-size: var(--jg-font-size-mini);
  line-height: var(--jg-line-height-title);
}
.header-search-link:hover {
  border-color: var(--jg-color-border-strong);
  color: var(--jg-color-text-primary);
  background: var(--jg-color-bg-surface);
}
.header-compact-search {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  color: var(--jg-color-text-secondary);
}
.header-divider {
  flex: 0 0 auto;
  width: var(--jg-border-width-base);
  height: 18px;
  background: var(--jg-color-border);
}
#workbench-header-notices { margin-inline-start: 0; flex: none; }
.header-user {
  min-width: 0;
  max-width: 100%;
  height: auto;
  min-height: 36px;
  padding: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}
.header-user :deep(.t-button__text) {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}
.header-user__inner {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  max-width: 100%;
  white-space: nowrap;
}
.header-user__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
  line-height: var(--jg-line-height-compact);
}
.account-mark {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 30px;
  block-size: 30px;
  border-radius: 50%;
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}
.admin-shell--home .header-title { display: inline-flex; flex: none; align-items: center; gap: var(--jg-space-sm); }
.content {
  position: relative;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
  padding: var(--jg-layout-content-padding);
  overflow-x: clip;
  background: var(--jg-color-bg-page);
  container-name: jg-content;
  container-type: inline-size;
}
.content__main {
  flex: 1 0 auto;
  width: 100%;
  max-width: var(--jg-layout-content-max-width);
  margin-inline: auto;
  min-width: 0;
}
.mobile-bottom__item {
  display: grid;
  justify-items: center;
  gap: 2px;
  font-size: var(--jg-font-size-mini);
  line-height: var(--jg-line-height-tight);
  font-variant-numeric: tabular-nums lining-nums;
}
.mobile-bottom__icon-slot {
  position: relative;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  inline-size: 26px;
  block-size: 24px;
}
.mobile-bottom__badge :deep(.t-badge--circle),
.mobile-bottom__badge :deep(.t-badge--round) {
  top: -3px;
  right: -6px;
  transform: translate(35%, -25%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 var(--jg-space-xs);
  font-size: var(--jg-font-size-mini);
  line-height: var(--jg-line-height-none);
  border: 1.5px solid var(--jg-color-bg-surface);
  box-sizing: border-box;
}
.mobile-bottom .is-active .mobile-bottom__badge :deep(.t-badge--circle),
.mobile-bottom .is-active .mobile-bottom__badge :deep(.t-badge--round) {
  border-color: var(--jg-color-bg-surface);
}

.skip-link { position: fixed; top: 8px; left: 8px; z-index: var(--jg-z-skip-link); padding: var(--jg-space-sm) var(--jg-space-md); background: var(--jg-color-text-primary); color: var(--jg-color-text-inverse); border-radius: var(--jg-radius-control); transform: translateY(-160%); }
.skip-link:focus-visible { transform: translateY(0); }
.aside { box-sizing: border-box; flex: 0 0 var(--jg-layout-sidebar-width); min-width: var(--jg-layout-sidebar-width); max-width: var(--jg-layout-sidebar-width); padding: 0; position: sticky; top: 0; height: 100dvh; overflow-y: auto; background: var(--jg-color-bg-sidebar); border-right: var(--jg-border-width-base) solid var(--jg-color-border); }
.aside--collapsed { flex: 0 0 var(--jg-layout-sidebar-collapsed-width); min-width: var(--jg-layout-sidebar-collapsed-width); max-width: var(--jg-layout-sidebar-collapsed-width); }
.aside--collapsed .brand { justify-content: center; padding: 0; }
.main-shell { flex: 1 1 auto; width: 100%; min-width: 0; min-height: 100dvh; }
.header-compact-left {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.header-back-btn {
  display: none;
  flex: 0 0 auto;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  color: var(--jg-color-text-primary);
}
.header-back-btn__icon {
  transform: rotate(180deg);
}
.header-nav-toggle {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  color: var(--jg-color-text-secondary);
}
.header-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-bold); line-height: var(--jg-line-height-title); color: var(--jg-color-text-primary); }
:global(.t-drawer.navigation-drawer .t-drawer__body) { display: flex; flex-direction: column; padding: 0; height: 100%; min-height: 0; overflow: hidden; }
:global(.t-drawer.continuous-approval-drawer .t-drawer__header) { font-variant-numeric: tabular-nums lining-nums; }
:global(.t-drawer.continuous-approval-drawer .t-drawer__body) { padding-bottom: max(var(--jg-space-lg), env(safe-area-inset-bottom)); }
.navigation-dialog { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; height: 100%; overflow: hidden; }
.navigation-dialog__header { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; min-height: var(--jg-layout-header-height); padding: max(var(--jg-space-sm), env(safe-area-inset-top)) var(--jg-space-lg) var(--jg-space-sm) max(var(--jg-space-lg), env(safe-area-inset-left)); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); background: var(--jg-color-bg-surface); color: var(--jg-color-text-primary); }
.navigation-dialog__body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.navigation-dialog__footer { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom)) max(var(--jg-space-lg), env(safe-area-inset-left)); border-top: var(--jg-border-width-base) solid var(--jg-color-border); background: var(--jg-color-bg-muted); }
.navigation-dialog__user { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-compact); color: var(--jg-color-text-secondary); }
.navigation-dialog__logout { flex: 0 0 auto; flex-shrink: 0; white-space: nowrap; }
.navigation-dialog__logout :deep(.t-button__text) { white-space: nowrap; }
.continuous-queue-drawer { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); }
.continuous-queue-drawer__filter { margin: 0; padding: var(--jg-space-xs) var(--jg-space-sm); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.continuous-queue-drawer__section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); }
.continuous-queue-drawer__section-title { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums lining-nums; }
.continuous-queue-drawer__list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); }
.continuous-queue-drawer__item { border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-surface); }
.continuous-queue-drawer__item--active { border-color: var(--jg-color-brand); background: var(--jg-color-bg-brand-soft); }
.continuous-queue-drawer__item--done { background: var(--jg-color-bg-muted); }
.continuous-queue-drawer__item-btn { width: 100%; height: auto; justify-content: flex-start; text-align: left; padding: var(--jg-space-sm); }
.continuous-queue-drawer__item-btn :deep(.t-button__text) { width: 100%; min-width: 0; }
.continuous-queue-drawer__item-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); width: 100%; min-width: 0; }
.continuous-queue-drawer__item-head { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-xs); min-width: 0; }
.continuous-queue-drawer__item-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-compact); }
.continuous-queue-drawer__item-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs) var(--jg-space-sm); color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); font-variant-numeric: tabular-nums lining-nums; }
.route-recovery-card { max-width: 560px; margin: var(--jg-space-xl) auto; }
.route-recovery-card__actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); }
.mobile-bottom { display: none; }
@media (max-width: 1280px) {
  .header,
  .content { padding-inline: var(--jg-layout-content-padding-compact); }
}
@media (min-width: 768px) and (max-width: 1280px) {
  .admin-shell--home .content { padding-inline: var(--jg-layout-content-padding-compact); }
  .header { gap: var(--jg-space-sm); }
  .header-tools { gap: var(--jg-space-sm); }
  .header-search-link { min-width: 168px; }
  .header-user__text { max-width: 160px; }
}
@media (max-width: 767px) {
  .admin-shell { min-height: 0; }
  .header-nav-toggle { display: none; }
  html[data-keyboard="open"] .header-nav-toggle { display: inline-flex; }
  .header-divider { display: none; }
  .header-tools { gap: var(--jg-space-xs); margin-inline-start: 0; }
  .main-shell { position: fixed; inset-inline: 0; top: var(--jg-visible-top, 0px); height: var(--jg-visible-height, 100dvh); min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
  .header { flex: 0 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; height: var(--jg-layout-header-height); min-height: var(--jg-layout-header-height); padding: var(--jg-space-xs) var(--jg-space-md); gap: var(--jg-space-sm); }
  .header-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .header-user { min-width: 44px; min-height: 44px; padding: 0; justify-content: center; }
  .header-user__text {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .content { flex: 1 1 0%; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; -webkit-overflow-scrolling: touch; scroll-padding-bottom: calc(var(--jg-layout-mobile-bottom-nav-height) + var(--jg-space-lg-plus)); padding: var(--jg-space-md) var(--jg-layout-content-padding-compact) var(--jg-space-xl); }
  .mobile-bottom { box-sizing: border-box; flex: 0 0 auto; display: flex; align-items: center; height: calc(var(--jg-layout-mobile-bottom-nav-height) + env(safe-area-inset-bottom)); min-height: calc(var(--jg-layout-mobile-bottom-nav-height) + env(safe-area-inset-bottom)); gap: var(--jg-space-xs); padding: var(--jg-space-xs) var(--jg-space-sm) calc(var(--jg-space-xs) + env(safe-area-inset-bottom)); border-top: var(--jg-border-width-base) solid var(--jg-color-border); background: var(--jg-color-bg-surface); }
  .mobile-bottom .t-button { flex: 1; box-sizing: border-box; height: 48px; padding: var(--jg-space-xs); min-height: var(--jg-layout-table-row-height); overflow: visible; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
  .mobile-bottom .t-button :deep(.t-button__text) { overflow: visible; }
  .mobile-bottom .is-active { color: var(--jg-color-brand); font-weight: var(--jg-font-weight-semibold); background: transparent; }
  .mobile-bottom__create { height: 56px; padding: 0 var(--jg-space-xs); color: var(--jg-color-text-secondary); font-weight: var(--jg-font-weight-regular); }
  .mobile-bottom__plus { display: inline-grid; place-items: center; inline-size: 40px; block-size: 40px; border-radius: 50%; background: var(--jg-color-brand); color: var(--jg-color-text-inverse); font-size: var(--jg-font-size-page-title); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-none); }
  .admin-shell--mobile-focus-subpage {
    --jg-mobile-bottom-chrome-offset: 0px;
    --jg-mobile-sticky-safe-bottom: env(safe-area-inset-bottom);
  }
  .admin-shell--mobile-focus-subpage .mobile-bottom { display: none; }
  .admin-shell--mobile-focus-subpage .header-nav-toggle { display: none; }
  html[data-keyboard="open"] .admin-shell--mobile-focus-subpage .header-nav-toggle { display: none; }
  .admin-shell--mobile-focus-subpage .header-back-btn { display: inline-flex; align-items: center; justify-content: center; }
  .admin-shell--mobile-focus-subpage .content :deep(.detail-back-bar) { display: none; }
  .admin-shell--mobile-focus-subpage .content {
    scroll-padding-bottom: calc(var(--jg-layout-mobile-bottom-nav-height) + var(--jg-space-md) + env(safe-area-inset-bottom));
    padding-bottom: 0;
  }
  .admin-shell--mobile-focus-subpage .content :deep(.jg-responsive-detail:not(:has(.jg-mobile-sticky-bar))) {
    padding-bottom: max(var(--jg-space-xl), env(safe-area-inset-bottom));
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-grid) {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile) {
    min-height: 76px;
    padding: var(--jg-space-sm) var(--jg-space-xs);
    justify-content: center;
    text-align: center;
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile__inner) {
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--jg-space-xs);
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile__icon) {
    inline-size: 36px;
    block-size: 36px;
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile__copy) {
    justify-items: center;
    gap: 0;
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile__label) {
    font-size: var(--jg-font-size-compact);
    line-height: var(--jg-line-height-tight);
  }
  :global(.t-dialog__ctx.mobile-quick-action-sheet .quick-action-tile__desc) {
    display: none;
  }
  html[data-keyboard="open"] .mobile-bottom { display: none; }
}
.jg-screen-watermark-layer {
  position: fixed;
  inset: 0;
  z-index: var(--jg-z-watermark);
  pointer-events: none;
}
.jg-screen-watermark {
  width: 100%;
  height: 100%;
}
@media print {
  .jg-screen-watermark-layer { display: none; }
}
</style>
