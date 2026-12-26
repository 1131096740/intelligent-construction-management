<script setup lang="ts">
import { computed, useSlots } from "vue";
import { useCompactViewport } from "../composables/useCompactViewport";
import {
  nextLedgerCardHeadingId,
  type JgLedgerCardProps,
  type JgLedgerCardTab
} from "./jg-ledger-card.config";

const props = withDefaults(defineProps<JgLedgerCardProps>(), {
  tabs: undefined,
  activeTab: "",
  title: "",
  countText: "",
  tableWidthMode: "auto",
  ariaLabel: undefined,
  loading: false,
  hasData: undefined,
  skeletonVariant: "table",
  skeletonRows: 5
});

const emit = defineEmits<{
  "update:activeTab": [value: string];
  "tab-change": [value: string];
}>();

const slots = useSlots();
const isBrowserViewport =
  typeof window !== "undefined" && typeof window.matchMedia === "function";
const isCompact = useCompactViewport();
const headingId = nextLedgerCardHeadingId();
const hasTabs = computed(() => Boolean(props.tabs && props.tabs.length > 0));
const showHeaderRow = computed(() => Boolean(hasTabs.value || props.title || props.countText));
const showSkeleton = computed(() => Boolean(props.loading) && props.hasData !== true);
const skeletonRowCount = computed(() => Math.max(2, Math.min(10, Math.round(props.skeletonRows))));
const tableSkeletonRowCol = computed(() => [
  [
    { width: "16%", height: "16px" },
    { width: "26%", height: "16px" },
    { width: "20%", height: "16px" },
    { width: "16%", height: "16px" },
    { width: "12%", height: "16px" }
  ],
  ...Array.from({ length: skeletonRowCount.value }, () => [
    { width: "16%", height: "14px" },
    { width: "28%", height: "14px" },
    { width: "18%", height: "14px" },
    { width: "16%", height: "14px" },
    { width: "12%", height: "14px" }
  ])
]);
const cardSkeletonRowCol = [
  { width: "42%", height: "18px" },
  { width: "68%", height: "28px" },
  { width: "100%", height: "14px" },
  { width: "76%", height: "14px" }
];
const showDesktopTable = computed(() => {
  if (showSkeleton.value) return false;
  if (!slots.default) return false;
  if (!slots.mobile || !isBrowserViewport) return true;
  return !isCompact.value;
});
const showMobileCards = computed(() => {
  if (showSkeleton.value) return false;
  if (!slots.mobile) return false;
  if (!slots.default || !isBrowserViewport) return true;
  return isCompact.value;
});
const tableRegionClasses = computed(() => [
  "jg-table-region",
  "jg-ledger-card__table",
  props.tableWidthMode !== "auto" ? `jg-table-region--${props.tableWidthMode}` : ""
]);

function formatTabLabel(tab: JgLedgerCardTab): string {
  return tab.count !== undefined ? `${tab.label} ${tab.count}` : tab.label;
}

function handleTabChange(next: string | number) {
  const value = String(next);
  emit("update:activeTab", value);
  emit("tab-change", value);
}
</script>

<template>
  <section
    class="jg-ledger-card"
    :aria-busy="loading || undefined"
    :aria-label="ariaLabel || undefined"
    :aria-labelledby="!ariaLabel && title ? headingId : undefined"
  >
    <div
      v-if="showHeaderRow || $slots['tabs-extra']"
      class="jg-ledger-card__tabs jg-ledger-card-v3__header"
    >
      <div class="jg-ledger-card-v3__header-main">
        <t-tabs
          v-if="hasTabs"
          class="jg-ledger-card-v3__tabs"
          :value="activeTab"
          @change="handleTabChange"
        >
          <t-tab-panel
            v-for="tab in tabs"
            :key="tab.value"
            :value="tab.value"
            :label="formatTabLabel(tab)"
          />
        </t-tabs>
        <h2
          v-if="title"
          :id="headingId"
          :class="hasTabs ? 'sr-only' : 'jg-ledger-card-v3__title'"
        >
          {{ title }}
        </h2>
      </div>
      <div
        v-if="countText || $slots['tabs-extra']"
        class="jg-ledger-card-v3__header-extra"
      >
        <span
          v-if="countText && !showSkeleton"
          class="jg-ledger-card-v3__count"
        >{{ countText }}</span>
        <slot name="tabs-extra" />
      </div>
    </div>

    <div
      v-if="$slots.toolbar"
      class="jg-ledger-card-v3__toolbar"
    >
      <slot name="toolbar" />
    </div>

    <div
      v-if="$slots.banners"
      class="jg-ledger-card-v3__banners"
    >
      <slot name="banners" />
    </div>

    <div
      v-if="showSkeleton"
      class="jg-ledger-card-v3__skeleton"
      role="status"
      aria-label="正在加载数据"
    >
      <div
        v-if="skeletonVariant === 'cards'"
        class="jg-ledger-card-v3__skeleton-cards"
      >
        <div
          v-for="idx in 3"
          :key="idx"
          class="jg-ledger-card-v3__skeleton-card"
        >
          <t-skeleton
            animation="gradient"
            :loading="true"
            :row-col="cardSkeletonRowCol"
          />
        </div>
      </div>
      <t-skeleton
        v-else
        animation="gradient"
        :loading="true"
        :row-col="tableSkeletonRowCol"
      />
      <span class="sr-only">正在加载数据…</span>
    </div>

    <div
      v-if="showDesktopTable"
      :class="tableRegionClasses"
    >
      <slot />
    </div>

    <div
      v-if="showMobileCards"
      class="jg-mobile-record-list jg-ledger-card-v3__mobile"
    >
      <slot name="mobile" />
    </div>

    <footer
      v-if="$slots.footer"
      class="jg-ledger-card__footer"
    >
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped>
.jg-ledger-card-v3__header {
  min-height: 44px;
}

.jg-ledger-card-v3__header-main {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1 1 auto;
}

.jg-ledger-card-v3__tabs {
  min-width: 0;
  flex: 1 1 auto;
}

.jg-ledger-card-v3__tabs :deep(.t-tabs__nav-container.t-is-top::after) {
  display: none;
}

.jg-ledger-card-v3__title {
  margin: 0;
  padding: var(--jg-space-md) 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-ledger-card-v3__header-extra {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-ledger-card-v3__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.jg-ledger-card-v3__toolbar {
  min-width: 0;
}

.jg-ledger-card-v3__banners {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-ledger-card-v3__mobile {
  padding: var(--jg-space-md);
}

.jg-ledger-card-v3__skeleton {
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-ledger-card-v3__skeleton-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: var(--jg-space-md);
}

.jg-ledger-card-v3__skeleton-card {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
