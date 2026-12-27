<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useSlots, watch } from "vue";
import { useCompactViewport } from "../composables/useCompactViewport";
import JgNavIcon from "./JgNavIcon.vue";

export type JgFilterMode = "server" | "client-all";

export interface JgFilterChip {
  key: string;
  label: string;
  valueLabel: string;
}

export interface JgFilterBarProps {
  /** Required explicit filter mode to eliminate silent page-only pseudo-search */
  filterMode: JgFilterMode;
  /** Optional keyword v-model; pass a string to enable the built-in search input */
  keyword?: string;
  keywordPlaceholder?: string;
  keywordAriaLabel?: string;
  /** Collapsible advanced filter row state (v-model:expanded) */
  expanded?: boolean;
  /** Active advanced filter count shown on the toggle button badge */
  activeFilterCount?: number;
  /** Removable active filter chips rendered under the main filter row */
  activeChips?: readonly JgFilterChip[];
  showSearchButton?: boolean;
  showReset?: boolean;
  hasActiveFilters?: boolean;
  loading?: boolean;
  /** Embedded inside JgLedgerCard by default; set false for standalone t-card wrapper */
  embedded?: boolean;
  /** Optional title/description only rendered when embedded is false */
  title?: string;
  description?: string;
  /** Opt-in mobile (<=767px) compact single-row search + bottom filter sheet */
  mobileDrawer?: boolean;
  mobileDrawerTitle?: string;
  mobileResultCount?: number | null;
  mobileActiveFilterCount?: number;
}

const props = withDefaults(defineProps<JgFilterBarProps>(), {
  keyword: undefined,
  keywordPlaceholder: "搜索编号、名称或关键字",
  keywordAriaLabel: "",
  expanded: false,
  activeFilterCount: 0,
  activeChips: () => [],
  showSearchButton: false,
  showReset: true,
  hasActiveFilters: false,
  loading: false,
  embedded: true,
  title: "",
  description: "",
  mobileDrawer: false,
  mobileDrawerTitle: "筛选条件",
  mobileResultCount: null,
  mobileActiveFilterCount: undefined
});

const emit = defineEmits<{
  "update:keyword": [value: string];
  "update:expanded": [value: boolean];
  search: [];
  reset: [];
  "remove-chip": [key: string];
}>();

const slots = useSlots();
const isCompactViewport = useCompactViewport();
const mobileDrawerOpen = ref(false);

const hasBuiltInKeyword = computed(() => props.keyword !== undefined);
const hasAdvancedSlot = computed(() => Boolean(slots.advanced));
const hasDrawerFilters = computed(() =>
  Boolean(slots.primary || slots.default || slots.advanced || slots.actions)
);
const useMobileDrawerMode = computed(() => props.mobileDrawer && isCompactViewport.value);
const effectiveActiveCount = computed(() => Math.max(0, Math.floor(props.activeFilterCount || 0)));
const effectiveHasActiveFilters = computed(
  () =>
    props.hasActiveFilters ||
    Boolean(props.keyword && props.keyword.trim().length > 0) ||
    effectiveActiveCount.value > 0 ||
    props.activeChips.length > 0
);
const mobileActiveChips = computed(() =>
  props.activeChips.filter((chip) => chip.key !== "keyword")
);
const mobileDrawerBadgeCount = computed(() => {
  if (props.mobileActiveFilterCount !== undefined) {
    return Math.max(0, Math.floor(props.mobileActiveFilterCount || 0));
  }
  return Math.max(mobileActiveChips.value.length, effectiveActiveCount.value);
});
const mobileTriggerLabel = computed(() =>
  mobileDrawerBadgeCount.value > 0 ? `筛选 (${mobileDrawerBadgeCount.value})` : "筛选"
);
const mobileTriggerAriaLabel = computed(() =>
  mobileDrawerBadgeCount.value > 0
    ? `打开筛选条件（已选 ${mobileDrawerBadgeCount.value} 项）`
    : "打开筛选条件"
);
const mobileConfirmLabel = computed(() => {
  if (typeof props.mobileResultCount === "number" && Number.isFinite(props.mobileResultCount)) {
    return `完成（共 ${props.mobileResultCount} 条）`;
  }
  return "完成";
});
const hasMobileStrip = computed(
  () => Boolean(slots["mobile-quick"]) || mobileActiveChips.value.length > 0
);
const keywordWrapRef = ref<HTMLElement | null>(null);
const resolvedKeywordAriaLabel = computed(
  () => props.keywordAriaLabel.trim() || props.keywordPlaceholder.trim() || "关键词搜索"
);

function syncKeywordInputAria() {
  const wrapEl = keywordWrapRef.value;
  if (!wrapEl || typeof wrapEl.querySelector !== "function") return;
  const inputEl = wrapEl.querySelector<HTMLInputElement>("input");
  if (!inputEl || typeof inputEl.setAttribute !== "function") return;
  inputEl.setAttribute("aria-label", resolvedKeywordAriaLabel.value);
}

onMounted(() => {
  syncKeywordInputAria();
});

watch(
  [resolvedKeywordAriaLabel, hasBuiltInKeyword, useMobileDrawerMode],
  () => {
    void nextTick(syncKeywordInputAria);
  },
  { flush: "post" }
);

watch(useMobileDrawerMode, (enabled) => {
  if (!enabled) {
    mobileDrawerOpen.value = false;
  }
});
const advancedToggleLabel = computed(() => {
  if (props.expanded) return "收起筛选";
  return effectiveActiveCount.value > 0 ? `更多筛选 (${effectiveActiveCount.value})` : "更多筛选";
});
const advancedToggleAriaLabel = computed(() => {
  if (props.expanded) return "收起更多筛选条件";
  return effectiveActiveCount.value > 0
    ? `展开更多筛选条件（已选 ${effectiveActiveCount.value} 项）`
    : "展开更多筛选条件";
});
const hasRightActions = computed(
  () =>
    hasAdvancedSlot.value ||
    (props.showReset && effectiveHasActiveFilters.value) ||
    props.showSearchButton ||
    Boolean(slots.actions)
);

function handleKeywordInput(next: unknown) {
  emit("update:keyword", typeof next === "string" ? next : String(next ?? ""));
}

function handleKeywordClear() {
  emit("update:keyword", "");
  emit("search");
}

function toggleExpanded() {
  emit("update:expanded", !props.expanded);
}

function openMobileDrawer() {
  mobileDrawerOpen.value = true;
}

function closeMobileDrawer() {
  mobileDrawerOpen.value = false;
}

function handleMobileDrawerReset() {
  emit("reset");
}

function handleMobileDrawerConfirm() {
  mobileDrawerOpen.value = false;
  emit("search");
}
</script>

<template>
  <div
    v-if="embedded"
    class="jg-filter-bar jg-ledger-card__toolbar jg-filter-bar--embedded"
    :class="{ 'jg-filter-bar--mobile-drawer': useMobileDrawerMode }"
    role="search"
    aria-label="筛选与搜索"
    :data-filter-mode="filterMode"
    :data-mobile-drawer="useMobileDrawerMode ? 'true' : undefined"
  >
    <template v-if="useMobileDrawerMode">
      <div class="jg-filter-bar__mobile-row">
        <div
          v-if="hasBuiltInKeyword"
          ref="keywordWrapRef"
          class="jg-filter-bar__mobile-keyword"
        >
          <t-input
            :model-value="keyword"
            size="medium"
            clearable
            :placeholder="keywordPlaceholder"
            :aria-label="resolvedKeywordAriaLabel"
            @update:model-value="handleKeywordInput"
            @enter="emit('search')"
            @clear="handleKeywordClear"
          >
            <template #prefix-icon>
              <JgNavIcon
                name="search"
                :size="15"
              />
            </template>
          </t-input>
        </div>
        <t-button
          v-if="hasDrawerFilters"
          class="jg-filter-bar__mobile-trigger"
          :variant="mobileDrawerBadgeCount > 0 ? 'base' : 'outline'"
          :theme="mobileDrawerBadgeCount > 0 ? 'primary' : 'default'"
          size="medium"
          :aria-expanded="mobileDrawerOpen"
          :aria-label="mobileTriggerAriaLabel"
          data-testid="jg-filter-bar-mobile-trigger"
          @click="openMobileDrawer"
        >
          {{ mobileTriggerLabel }}
        </t-button>
      </div>

      <div
        v-if="hasMobileStrip"
        class="jg-filter-bar__mobile-strip"
        role="region"
        aria-label="快捷与已选筛选条件"
      >
        <slot name="mobile-quick" />
        <t-tag
          v-for="chip in mobileActiveChips"
          :key="chip.key"
          size="small"
          variant="light-outline"
          closable
          class="jg-filter-bar__mobile-chip"
          :aria-label="`${chip.label}：${chip.valueLabel}`"
          @close="emit('remove-chip', chip.key)"
        >
          {{ chip.label }}：{{ chip.valueLabel }}
        </t-tag>
        <t-button
          v-if="showReset && mobileActiveChips.length > 0"
          variant="text"
          size="small"
          class="jg-filter-bar__mobile-clear"
          aria-label="清空全部已选筛选条件"
          @click="emit('reset')"
        >
          清空
        </t-button>
      </div>

      <t-dialog
        v-if="hasDrawerFilters"
        :visible="mobileDrawerOpen"
        attach="body"
        placement="center"
        :header="mobileDrawerTitle"
        class="jg-filter-bar__drawer-ctx"
        dialog-class-name="jg-filter-bar__drawer-sheet"
        :close-on-overlay-click="true"
        :close-on-esc-keydown="true"
        @update:visible="(val: boolean) => { mobileDrawerOpen = val; }"
        @close="closeMobileDrawer"
      >
        <div
          class="jg-filter-bar__drawer-body"
          role="group"
          aria-label="筛选条件"
        >
          <slot name="primary" />
          <slot />
          <slot name="advanced" />
          <slot name="actions" />
        </div>
        <template #footer>
          <div class="jg-filter-bar__drawer-footer">
            <t-button
              v-if="showReset"
              variant="outline"
              size="large"
              class="jg-filter-bar__drawer-btn"
              aria-label="重置筛选条件"
              data-testid="jg-filter-bar-mobile-reset"
              @click="handleMobileDrawerReset"
            >
              重置
            </t-button>
            <t-button
              theme="primary"
              size="large"
              class="jg-filter-bar__drawer-btn jg-filter-bar__drawer-btn--confirm"
              :loading="loading"
              aria-label="完成筛选"
              data-testid="jg-filter-bar-mobile-confirm"
              @click="handleMobileDrawerConfirm"
            >
              {{ mobileConfirmLabel }}
            </t-button>
          </div>
        </template>
      </t-dialog>
    </template>

    <template v-else>
      <div class="jg-filter-bar__row">
        <div
          class="jg-filter-bar__filters"
          role="group"
          aria-label="筛选条件"
        >
          <div
            v-if="hasBuiltInKeyword"
            ref="keywordWrapRef"
            class="jg-filter-bar__keyword"
          >
            <t-input
              :model-value="keyword"
              size="medium"
              clearable
              :placeholder="keywordPlaceholder"
              :aria-label="resolvedKeywordAriaLabel"
              @update:model-value="handleKeywordInput"
              @enter="emit('search')"
              @clear="handleKeywordClear"
            >
              <template #prefix-icon>
                <JgNavIcon
                  name="search"
                  :size="15"
                />
              </template>
            </t-input>
          </div>
          <slot name="primary" />
          <slot />
        </div>

        <div
          v-if="hasRightActions"
          class="jg-filter-bar__actions"
          role="group"
          aria-label="筛选操作"
        >
          <t-button
            v-if="hasAdvancedSlot"
            variant="outline"
            size="medium"
            :aria-expanded="expanded"
            :aria-label="advancedToggleAriaLabel"
            @click="toggleExpanded"
          >
            {{ advancedToggleLabel }}
          </t-button>
          <t-button
            v-if="showReset && effectiveHasActiveFilters"
            variant="text"
            size="medium"
            aria-label="重置筛选条件"
            @click="emit('reset')"
          >
            重置
          </t-button>
          <t-button
            v-if="showSearchButton"
            theme="primary"
            variant="outline"
            size="medium"
            aria-label="执行筛选查询"
            :loading="loading"
            @click="emit('search')"
          >
            查询
          </t-button>
          <slot name="actions" />
        </div>
      </div>

      <div
        v-if="hasAdvancedSlot && expanded"
        class="jg-filter-bar__advanced"
        role="region"
        aria-label="更多筛选条件"
      >
        <slot name="advanced" />
      </div>

      <div
        v-if="activeChips.length > 0"
        class="jg-filter-bar__chips"
        role="list"
        aria-label="已选筛选条件"
      >
        <span class="jg-filter-bar__chips-label">已选条件：</span>
        <t-tag
          v-for="chip in activeChips"
          :key="chip.key"
          size="small"
          variant="light-outline"
          closable
          role="listitem"
          :aria-label="`${chip.label}：${chip.valueLabel}`"
          @close="emit('remove-chip', chip.key)"
        >
          {{ chip.label }}：{{ chip.valueLabel }}
        </t-tag>
        <t-button
          v-if="showReset"
          variant="text"
          size="small"
          aria-label="清空全部已选筛选条件"
          @click="emit('reset')"
        >
          清空全部
        </t-button>
      </div>
    </template>
  </div>

  <t-card
    v-else
    class="jg-filter-bar jg-filter-bar--standalone"
    :class="{ 'jg-filter-bar--mobile-drawer': useMobileDrawerMode }"
    :bordered="true"
    role="search"
    aria-label="筛选与搜索"
    :data-filter-mode="filterMode"
    :data-mobile-drawer="useMobileDrawerMode ? 'true' : undefined"
  >
    <header
      v-if="title || description"
      class="jg-filter-bar__header"
    >
      <div>
        <h2 v-if="title">
          {{ title }}
        </h2>
        <p v-if="description">
          {{ description }}
        </p>
      </div>
    </header>

    <template v-if="useMobileDrawerMode">
      <div class="jg-filter-bar__mobile-row">
        <div
          v-if="hasBuiltInKeyword"
          ref="keywordWrapRef"
          class="jg-filter-bar__mobile-keyword"
        >
          <t-input
            :model-value="keyword"
            size="medium"
            clearable
            :placeholder="keywordPlaceholder"
            :aria-label="resolvedKeywordAriaLabel"
            @update:model-value="handleKeywordInput"
            @enter="emit('search')"
            @clear="handleKeywordClear"
          >
            <template #prefix-icon>
              <JgNavIcon
                name="search"
                :size="15"
              />
            </template>
          </t-input>
        </div>
        <t-button
          v-if="hasDrawerFilters"
          class="jg-filter-bar__mobile-trigger"
          :variant="mobileDrawerBadgeCount > 0 ? 'base' : 'outline'"
          :theme="mobileDrawerBadgeCount > 0 ? 'primary' : 'default'"
          size="medium"
          :aria-expanded="mobileDrawerOpen"
          :aria-label="mobileTriggerAriaLabel"
          data-testid="jg-filter-bar-mobile-trigger"
          @click="openMobileDrawer"
        >
          {{ mobileTriggerLabel }}
        </t-button>
      </div>

      <div
        v-if="hasMobileStrip"
        class="jg-filter-bar__mobile-strip"
        role="region"
        aria-label="快捷与已选筛选条件"
      >
        <slot name="mobile-quick" />
        <t-tag
          v-for="chip in mobileActiveChips"
          :key="chip.key"
          size="small"
          variant="light-outline"
          closable
          class="jg-filter-bar__mobile-chip"
          :aria-label="`${chip.label}：${chip.valueLabel}`"
          @close="emit('remove-chip', chip.key)"
        >
          {{ chip.label }}：{{ chip.valueLabel }}
        </t-tag>
        <t-button
          v-if="showReset && mobileActiveChips.length > 0"
          variant="text"
          size="small"
          class="jg-filter-bar__mobile-clear"
          aria-label="清空全部已选筛选条件"
          @click="emit('reset')"
        >
          清空
        </t-button>
      </div>

      <t-dialog
        v-if="hasDrawerFilters"
        :visible="mobileDrawerOpen"
        attach="body"
        placement="center"
        :header="mobileDrawerTitle"
        class="jg-filter-bar__drawer-ctx"
        dialog-class-name="jg-filter-bar__drawer-sheet"
        :close-on-overlay-click="true"
        :close-on-esc-keydown="true"
        @update:visible="(val: boolean) => { mobileDrawerOpen = val; }"
        @close="closeMobileDrawer"
      >
        <div
          class="jg-filter-bar__drawer-body"
          role="group"
          aria-label="筛选条件"
        >
          <slot name="primary" />
          <slot />
          <slot name="advanced" />
          <slot name="actions" />
        </div>
        <template #footer>
          <div class="jg-filter-bar__drawer-footer">
            <t-button
              v-if="showReset"
              variant="outline"
              size="large"
              class="jg-filter-bar__drawer-btn"
              aria-label="重置筛选条件"
              data-testid="jg-filter-bar-mobile-reset"
              @click="handleMobileDrawerReset"
            >
              重置
            </t-button>
            <t-button
              theme="primary"
              size="large"
              class="jg-filter-bar__drawer-btn jg-filter-bar__drawer-btn--confirm"
              :loading="loading"
              aria-label="完成筛选"
              data-testid="jg-filter-bar-mobile-confirm"
              @click="handleMobileDrawerConfirm"
            >
              {{ mobileConfirmLabel }}
            </t-button>
          </div>
        </template>
      </t-dialog>
    </template>

    <template v-else>
      <div class="jg-filter-bar__row">
        <div
          class="jg-filter-bar__filters"
          role="group"
          aria-label="筛选条件"
        >
          <div
            v-if="hasBuiltInKeyword"
            ref="keywordWrapRef"
            class="jg-filter-bar__keyword"
          >
            <t-input
              :model-value="keyword"
              size="medium"
              clearable
              :placeholder="keywordPlaceholder"
              :aria-label="resolvedKeywordAriaLabel"
              @update:model-value="handleKeywordInput"
              @enter="emit('search')"
              @clear="handleKeywordClear"
            >
              <template #prefix-icon>
                <JgNavIcon
                  name="search"
                  :size="15"
                />
              </template>
            </t-input>
          </div>
          <slot name="primary" />
          <slot />
        </div>

        <div
          v-if="hasRightActions"
          class="jg-filter-bar__actions"
          role="group"
          aria-label="筛选操作"
        >
          <t-button
            v-if="hasAdvancedSlot"
            variant="outline"
            size="medium"
            :aria-expanded="expanded"
            :aria-label="advancedToggleAriaLabel"
            @click="toggleExpanded"
          >
            {{ advancedToggleLabel }}
          </t-button>
          <t-button
            v-if="showReset && effectiveHasActiveFilters"
            variant="text"
            size="medium"
            aria-label="重置筛选条件"
            @click="emit('reset')"
          >
            重置
          </t-button>
          <t-button
            v-if="showSearchButton"
            theme="primary"
            variant="outline"
            size="medium"
            aria-label="执行筛选查询"
            :loading="loading"
            @click="emit('search')"
          >
            查询
          </t-button>
          <slot name="actions" />
        </div>
      </div>

      <div
        v-if="hasAdvancedSlot && expanded"
        class="jg-filter-bar__advanced"
        role="region"
        aria-label="更多筛选条件"
      >
        <slot name="advanced" />
      </div>

      <div
        v-if="activeChips.length > 0"
        class="jg-filter-bar__chips"
        role="list"
        aria-label="已选筛选条件"
      >
        <span class="jg-filter-bar__chips-label">已选条件：</span>
        <t-tag
          v-for="chip in activeChips"
          :key="chip.key"
          size="small"
          variant="light-outline"
          closable
          role="listitem"
          :aria-label="`${chip.label}：${chip.valueLabel}`"
          @close="emit('remove-chip', chip.key)"
        >
          {{ chip.label }}：{{ chip.valueLabel }}
        </t-tag>
        <t-button
          v-if="showReset"
          variant="text"
          size="small"
          aria-label="清空全部已选筛选条件"
          @click="emit('reset')"
        >
          清空全部
        </t-button>
      </div>
    </template>
  </t-card>
</template>

<style scoped>
.jg-filter-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-md) var(--jg-space-lg);
  container-name: jg-filter-bar;
  container-type: inline-size;
}

.jg-filter-bar--standalone {
  display: block;
  padding: 0;
}

.jg-filter-bar--standalone :deep(.t-card__body) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-filter-bar__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-filter-bar__header h2 {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}

.jg-filter-bar__header p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-filter-bar__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-filter-bar__filters {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-filter-bar :deep(.t-input:not(.t-is-error)),
.jg-filter-bar :deep(.t-select-input .t-input:not(.t-is-error)),
.jg-filter-bar :deep(.t-range-input:not(.t-is-error)) {
  background: var(--jg-color-bg-subtle);
  border-color: transparent;
  transition: background-color var(--jg-transition-fast), border-color var(--jg-transition-fast);
}

.jg-filter-bar :deep(.t-range-input .t-input),
.jg-filter-bar :deep(.t-range-input .t-input:hover),
.jg-filter-bar :deep(.t-range-input .t-input:focus-within) {
  background: transparent;
  border-color: transparent;
}

.jg-filter-bar :deep(.t-input:not(.t-is-disabled):not(.t-is-error):hover),
.jg-filter-bar :deep(.t-select-input:not(.t-is-disabled):hover .t-input:not(.t-is-error)),
.jg-filter-bar :deep(.t-range-input:not(.t-is-disabled):not(.t-is-error):hover) {
  background: var(--jg-color-border);
  border-color: transparent;
}

.jg-filter-bar :deep(.t-input:not(.t-is-disabled):not(.t-is-error):focus-within),
.jg-filter-bar :deep(.t-input.t-input--focused:not(.t-is-disabled):not(.t-is-error)),
.jg-filter-bar :deep(.t-select-input.t-select-input--popup-visible:not(.t-is-disabled) .t-input:not(.t-is-error)),
.jg-filter-bar :deep(.t-select-input:not(.t-is-disabled):focus-within .t-input:not(.t-is-error)),
.jg-filter-bar :deep(.t-range-input:not(.t-is-disabled):not(.t-is-error):focus-within),
.jg-filter-bar :deep(.t-range-input.t-is-focused:not(.t-is-disabled):not(.t-is-error)) {
  background: var(--jg-color-bg-surface);
  border-color: var(--jg-color-brand);
}

.jg-filter-bar__keyword,
:where(.jg-filter-bar__filters :deep(.filter-field--keyword)) {
  flex: 0 1 var(--jg-layout-filter-keyword-width);
  min-width: 220px;
  max-width: 320px;
}

:where(.jg-filter-bar__filters :deep(.filter-field)),
:where(.jg-filter-bar__advanced :deep(.filter-field)) {
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

:where(.jg-filter-bar__filters :deep(.filter-field .t-date-picker)),
:where(.jg-filter-bar__advanced :deep(.filter-field .t-date-picker)),
:where(.jg-filter-bar__filters :deep(label > .t-date-picker)),
:where(.jg-filter-bar__advanced :deep(label > .t-date-picker)) {
  width: 100%;
  min-width: 0;
}

:where(.jg-filter-bar__filters :deep(.t-date-picker)),
:where(.jg-filter-bar__advanced :deep(.t-date-picker)) {
  min-width: 0;
  max-width: 100%;
}

.jg-filter-bar__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-filter-bar__advanced {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  min-width: 0;
}

.jg-filter-bar__chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  padding-top: var(--jg-space-xs);
  min-width: 0;
}

.jg-filter-bar__chips-label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

@container jg-filter-bar (max-width: 560px) {
  .jg-filter-bar__row {
    flex-direction: column;
    align-items: stretch;
  }

  .jg-filter-bar__keyword,
  .jg-filter-bar__filters :deep(.filter-field--keyword) {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
    max-width: 100%;
  }

  .jg-filter-bar__actions {
    justify-content: flex-start;
  }
}

@media (max-width: 767px) {
  .jg-filter-bar:not(.jg-filter-bar--standalone) {
    padding: var(--jg-space-md);
  }

  .jg-filter-bar--standalone :deep(.t-card__body) {
    padding: var(--jg-space-md);
  }

  .jg-filter-bar__row {
    flex-direction: column;
    align-items: stretch;
  }

  .jg-filter-bar__keyword,
  .jg-filter-bar__filters :deep(.filter-field--keyword) {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
    max-width: 100%;
  }

  .jg-filter-bar__actions {
    justify-content: flex-start;
  }

  .jg-filter-bar--mobile-drawer:not(.jg-filter-bar--standalone) {
    gap: var(--jg-space-xs);
    padding: var(--jg-space-xs) var(--jg-space-md);
  }

  .jg-filter-bar--mobile-drawer.jg-filter-bar--standalone :deep(.t-card__body) {
    gap: var(--jg-space-xs);
    padding: var(--jg-space-xs) var(--jg-space-md);
  }
}

.jg-filter-bar__mobile-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  min-height: 44px;
}

.jg-filter-bar__mobile-keyword {
  flex: 1 1 0;
  min-width: 0;
}

.jg-filter-bar__mobile-keyword :deep(.t-input) {
  min-height: 44px;
}

.jg-filter-bar__mobile-trigger {
  flex: 0 0 auto;
  min-height: 44px;
  white-space: nowrap;
}

.jg-filter-bar__mobile-strip {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}

.jg-filter-bar__mobile-strip::-webkit-scrollbar {
  display: none;
}

.jg-filter-bar__mobile-strip :deep(.t-space) {
  flex-wrap: nowrap;
  flex: 0 0 auto;
}

.jg-filter-bar__mobile-strip :deep(.t-button),
.jg-filter-bar__mobile-chip,
.jg-filter-bar__mobile-clear {
  flex: 0 0 auto;
  white-space: nowrap;
}

.jg-filter-bar__drawer-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-filter-bar__drawer-body :deep(.t-select__wrap),
.jg-filter-bar__drawer-body :deep(.t-date-picker),
.jg-filter-bar__drawer-body :deep(.t-input__wrap) {
  width: 100%;
  min-width: 0;
}

.jg-filter-bar__drawer-footer {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  width: 100%;
}

.jg-filter-bar__drawer-btn {
  flex: 1 1 0;
  min-height: 44px;
}

.jg-filter-bar__drawer-btn--confirm {
  flex: 2 1 0;
}

:global(.t-dialog__ctx.jg-filter-bar__drawer-ctx .t-dialog__wrap),
:global(.t-dialog__ctx.jg-filter-bar__drawer-ctx .t-dialog__position) {
  align-items: flex-end;
  padding: 0;
}

:global(.t-dialog__ctx.jg-filter-bar__drawer-ctx .t-dialog.jg-filter-bar__drawer-sheet) {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  max-height: min(78dvh, 560px);
  margin: 0;
  padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom));
  border-radius: var(--jg-radius-overlay) var(--jg-radius-overlay) 0 0;
}

:global(.t-dialog__ctx.jg-filter-bar__drawer-ctx .t-dialog.jg-filter-bar__drawer-sheet .t-dialog__body) {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding-block: var(--jg-space-sm);
}

:global(.t-dialog__ctx.jg-filter-bar__drawer-ctx .t-dialog.jg-filter-bar__drawer-sheet .t-dialog__footer) {
  position: sticky;
  bottom: 0;
  background: var(--jg-color-bg-surface);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  padding-top: var(--jg-space-sm);
  padding-bottom: 0;
}
</style>
