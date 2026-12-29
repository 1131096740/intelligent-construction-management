<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  MyNotificationCategory,
  MyNotificationItem
} from "../api/core-flow-read.api";
import type { BusinessSummaryTone } from "../components/business-status-summary.config";
import JgBusinessRecordLink from "../components/JgBusinessRecordLink.vue";
import JgNavIcon from "../components/JgNavIcon.vue";
import JgStatusTag from "../components/JgStatusTag.vue";
import {
  formatBeijingDateTime,
  formatBeijingNodeTimestamp
} from "../lib/date-display";
import { useFocusTrap } from "../lib/use-focus-trap";
import {
  countNotificationsByCategory,
  countUnreadNotifications,
  filterNotificationsByCategory,
  type MyNotificationFilterKey
} from "./work-item-notifications";

const CATEGORY_TABS: ReadonlyArray<{
  key: MyNotificationFilterKey;
  label: string;
}> = [
  { key: "all", label: "全部" },
  { key: "reminder", label: "催办" },
  { key: "returned_or_voided", label: "退回作废" },
  { key: "overdue", label: "超期" },
  { key: "result", label: "审批结果" }
];

const props = withDefaults(
  defineProps<{
    header?: boolean;
    items: MyNotificationItem[];
    seenIds: ReadonlySet<string>;
    loading?: boolean;
    canViewApprovalCenter?: boolean;
  }>(),
  {
    header: true,
    loading: false,
    canViewApprovalCenter: true
  }
);

const emit = defineEmits<{
  open: [];
  "mark-read": [id: string];
  "mark-all-read": [];
  navigate: [path: string];
}>();

const open = ref(false);
const activeCategory = ref<MyNotificationFilterKey>("all");
const popupPanelRef = ref<HTMLElement | null>(null);
const toggle = ref<{ $el: HTMLElement }>();
const toggleEl = computed(() => toggle.value?.$el ?? null);

const popupPopperOptions = {
  modifiers: [
    {
      name: "preventOverflow",
      options: {
        boundary: "viewport",
        padding: 12
      }
    }
  ]
};

watch(open, (visible) => {
  if (visible) {
    emit("open");
  }
});

function close() {
  open.value = false;
}

useFocusTrap({
  active: open,
  containerRef: popupPanelRef,
  returnFocusRef: toggleEl,
  onEscape: close
});

const unreadCount = computed(() =>
  countUnreadNotifications(props.items, props.seenIds)
);
const categoryCounts = computed(() =>
  countNotificationsByCategory(props.items)
);
const filteredItems = computed(() =>
  filterNotificationsByCategory(props.items, activeCategory.value)
);

const triggerAriaLabel = computed(() =>
  unreadCount.value > 0
    ? `消息通知，${unreadCount.value} 条未读`
    : "消息通知，暂无未读"
);

function isUnread(id: string): boolean {
  return Boolean(id) && !props.seenIds.has(id);
}

function categoryTabLabel(tab: { key: MyNotificationFilterKey; label: string }): string {
  const count = categoryCounts.value[tab.key];
  return count > 0 ? `${tab.label} ${count}` : tab.label;
}

function resolveCategoryTone(category: MyNotificationCategory): BusinessSummaryTone {
  if (category === "reminder") return "warning";
  if (category === "returned_or_voided") return "danger";
  if (category === "overdue") return "danger";
  return "success";
}

function handleItemClick(item: MyNotificationItem) {
  emit("mark-read", item.id);
  open.value = false;
}

function handleMarkAllRead() {
  emit("mark-all-read");
}

function handleEmptyNavigate(path: string) {
  open.value = false;
  emit("navigate", path);
}
</script>

<template>
  <section
    class="work-notices"
    :class="{ 'work-notices--header': header }"
    aria-label="消息通知"
    @keydown.esc="close"
  >
    <t-popup
      v-model:visible="open"
      trigger="click"
      placement="bottom-right"
      attach="body"
      :z-index="2550"
      :overlay-class-name="header ? 'work-notices__popup work-notices__popup--header' : 'work-notices__popup'"
      :overlay-inner-style="{ padding: 0 }"
      :popper-options="popupPopperOptions"
      destroy-on-close
    >
      <t-button
        ref="toggle"
        :variant="header ? 'text' : 'outline'"
        :aria-expanded="open"
        :aria-label="triggerAriaLabel"
        aria-controls="work-notices-list"
      >
        <span class="work-notices__trigger">
          <JgNavIcon
            name="notification"
            :size="15"
          />
          <span class="work-notices__label">消息</span>
          <t-badge
            v-if="unreadCount > 0"
            class="work-notices__count-badge"
            :count="unreadCount"
            :max-count="99"
            size="small"
            data-testid="header-notices-badge"
          />
        </span>
      </t-button>

      <template #content>
        <div
          id="work-notices-list"
          ref="popupPanelRef"
          class="work-notices__list"
          role="dialog"
          aria-modal="true"
          aria-label="消息通知列表"
          tabindex="-1"
          @keydown.esc="close"
        >
          <header class="work-notices__header">
            <div class="work-notices__title-group">
              <h2>消息通知</h2>
              <span
                v-if="unreadCount > 0"
                class="work-notices__unread-meta"
              >{{ unreadCount }} 条未读</span>
            </div>
            <t-button
              v-if="unreadCount > 0"
              size="small"
              variant="text"
              @click="handleMarkAllRead"
            >
              全部标为已读
            </t-button>
          </header>

          <t-tabs
            v-model="activeCategory"
            class="work-notices__tabs"
            size="medium"
          >
            <t-tab-panel
              v-for="tab in CATEGORY_TABS"
              :key="tab.key"
              :value="tab.key"
              :label="categoryTabLabel(tab)"
            />
          </t-tabs>

          <div
            v-if="loading && !items.length"
            class="work-notices__empty"
          >
            <p class="work-notices__empty-text">
              正在加载最新消息通知…
            </p>
          </div>
          <div
            v-else-if="!filteredItems.length"
            class="work-notices__empty"
          >
            <template v-if="activeCategory === 'all'">
              <p class="work-notices__empty-text">
                暂无新消息通知。日常待办与待审批单据请前往首页或审批中心办理。
              </p>
              <div class="work-notices__empty-actions">
                <t-button
                  size="small"
                  variant="outline"
                  @click="handleEmptyNavigate('/首页')"
                >
                  前往首页
                </t-button>
                <t-button
                  v-if="canViewApprovalCenter"
                  size="small"
                  variant="outline"
                  @click="handleEmptyNavigate('/审批中心')"
                >
                  前往审批中心
                </t-button>
              </div>
            </template>
            <template v-else>
              <p class="work-notices__empty-text">
                当前分类下暂无提醒。
              </p>
              <t-button
                size="small"
                variant="text"
                @click="activeCategory = 'all'"
              >
                查看全部消息
              </t-button>
            </template>
          </div>
          <ol
            v-else
            class="work-notices__items"
          >
            <li
              v-for="item in filteredItems"
              :key="item.id"
              class="work-notices__item"
              :class="{ 'work-notices__item--unread': isUnread(item.id) }"
            >
              <div class="work-notices__item-head">
                <div class="work-notices__item-badges">
                  <span
                    v-if="isUnread(item.id)"
                    class="work-notices__unread-dot"
                    aria-label="未读"
                  />
                  <JgStatusTag
                    :label="item.categoryLabel"
                    :tone="resolveCategoryTone(item.category)"
                    variant="light"
                  />
                </div>
                <time
                  class="work-notices__item-time"
                  :datetime="item.eventAt"
                  :title="formatBeijingDateTime(item.eventAt)"
                >
                  {{ formatBeijingNodeTimestamp(item.eventAt) }}
                </time>
              </div>
              <div class="work-notices__item-title">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="item.targetPath"
                  @click="handleItemClick(item)"
                >
                  {{ item.title }}<template v-if="item.businessCode"> · {{ item.businessCode }}</template>
                </JgBusinessRecordLink>
              </div>
              <div
                v-if="item.projectName || item.actorName"
                class="work-notices__item-meta"
              >
                <span
                  v-if="item.projectName"
                  class="work-notices__item-project"
                >{{ item.projectName }}</span>
                <span
                  v-if="item.actorName"
                  class="work-notices__item-actor"
                >操作人：{{ item.actorName }}</span>
              </div>
              <p
                v-if="item.summary"
                class="work-notices__item-summary"
              >
                {{ item.summary }}
              </p>
              <div class="work-notices__item-actions">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="item.targetPath"
                  size="small"
                  :label="item.actionLabel || '查看详情'"
                  @click="handleItemClick(item)"
                />
              </div>
            </li>
          </ol>
        </div>
      </template>
    </t-popup>
  </section>
</template>

<style scoped>
.work-notices {
  position: fixed;
  inset-inline-end: var(--jg-space-lg);
  bottom: var(--jg-space-lg);
  z-index: var(--jg-z-header);
  display: grid;
  justify-items: end;
  gap: var(--jg-space-xs);
}
.work-notices__list {
  box-sizing: border-box;
  width: min(26rem, calc(100vw - 2rem));
  max-height: 60dvh;
  overflow-y: auto;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-overlay);
  padding: var(--jg-space-sm) var(--jg-space-md);
  overflow-wrap: anywhere;
}
.work-notices__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-xs);
}
.work-notices__title-group {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  min-width: 0;
}
.work-notices__list h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}
.work-notices__unread-meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.work-notices__tabs {
  margin-bottom: var(--jg-space-xs);
}
.work-notices__items {
  list-style: none;
  margin: var(--jg-space-xs) 0 0;
  padding: 0;
  display: grid;
  gap: var(--jg-space-sm);
}
.work-notices__item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}
.work-notices__item--unread {
  background: var(--jg-color-bg-muted);
  border-color: var(--jg-color-border);
}
.work-notices__item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}
.work-notices__item-badges {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}
.work-notices__unread-dot {
  width: var(--jg-space-xs);
  height: var(--jg-space-xs);
  border-radius: var(--jg-radius-pill);
  background: var(--jg-color-danger);
  flex: 0 0 auto;
}
.work-notices__item-time {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.work-notices__item-title {
  min-width: 0;
  line-height: var(--jg-line-height-compact);
}
.work-notices__item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.work-notices__item-project,
.work-notices__item-actor {
  min-width: 0;
}
.work-notices__item-summary {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}
.work-notices__item-actions {
  display: flex;
  justify-content: flex-end;
}
.work-notices__empty {
  display: grid;
  justify-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-lg) var(--jg-space-sm);
  text-align: center;
}
.work-notices__empty-text {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}
.work-notices__empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--jg-space-xs);
}
.work-notices--header {
  position: relative;
  inset: auto;
  padding: 0;
}
.work-notices--header :deep(.t-button) {
  min-height: 40px;
  padding-inline: var(--jg-space-xs);
}
.work-notices__trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  line-height: var(--jg-line-height-none);
}
.work-notices__count-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
}
.work-notices__count-badge :deep(.t-badge--circle),
.work-notices__count-badge :deep(.t-badge--round) {
  position: static;
  transform: none;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 767px) {
  .work-notices {
    position: relative;
    inset: auto;
    justify-items: stretch;
    padding: var(--jg-space-xs) var(--jg-space-md);
  }
  .work-notices--header {
    padding: 0;
  }
  .work-notices--header :deep(.t-button) {
    min-width: 44px;
    min-height: 44px;
    padding: 0;
  }
  .work-notices--header .work-notices__label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .work-notices--header .work-notices__trigger {
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
  }
  .work-notices--header .work-notices__count-badge {
    position: absolute;
    top: 2px;
    inset-inline-end: 0;
    transform: translate(18%, -12%);
  }
  :global(.work-notices__popup--header.t-popup) {
    position: fixed !important;
    left: var(--jg-space-md) !important;
    right: var(--jg-space-md) !important;
    top: calc(var(--jg-visible-top, 0px) + var(--jg-layout-header-height) + var(--jg-space-sm)) !important;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    transform: none !important;
  }
  :global(.work-notices__popup--header .work-notices__list) {
    width: calc(100vw - 24px);
    max-width: 100%;
    max-height: min(60dvh, calc(var(--jg-visible-height, 100dvh) - var(--jg-layout-header-height) - var(--jg-space-xl)));
  }
}
</style>
