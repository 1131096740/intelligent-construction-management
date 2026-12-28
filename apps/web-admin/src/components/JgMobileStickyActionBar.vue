<script lang="ts">
const AMOUNT_TOKEN_SOURCE =
  "(?:[≈~]\\s*)?(?:[-+\\u2212]\\s*[¥￥]|[¥￥]\\s*[-+\\u2212]?)\\s*\\d[\\d,]*(?:\\.\\d+)?(?:\\s*元)?";
const STANDALONE_AMOUNT_RE = new RegExp(`^${AMOUNT_TOKEN_SOURCE}$`, "u");
const TRAILING_AMOUNT_RE = new RegExp(
  `^(.*?)(?:\\s*[·•]\\s*|\\s+)(${AMOUNT_TOKEN_SOURCE})$`,
  "u"
);

export function splitStickySummary(
  summaryLabel: string,
  summaryAmount = ""
): { title: string; amount: string } {
  const trimmedLabel = summaryLabel.trim();
  const trimmedAmount = summaryAmount.trim();
  if (trimmedAmount) {
    return { title: trimmedLabel, amount: trimmedAmount };
  }
  if (!trimmedLabel) {
    return { title: "", amount: "" };
  }
  if (STANDALONE_AMOUNT_RE.test(trimmedLabel)) {
    return { title: "", amount: trimmedLabel };
  }
  const match = TRAILING_AMOUNT_RE.exec(trimmedLabel);
  if (!match) {
    return { title: trimmedLabel, amount: "" };
  }
  const title = match[1]?.trim() ?? "";
  const amount = match[2]?.trim() ?? "";
  if (!title) {
    return { title: "", amount: trimmedLabel };
  }
  return { title, amount };
}
export type JgMobileStickySummaryVisibility = "auto" | "always" | "on-scroll" | "hidden";
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import JgActionButton from "./JgActionButton.vue";

const props = withDefaults(
  defineProps<{
    visible?: boolean;
    hiddenByTarget?: boolean;
    summaryLabel?: string;
    summaryAmount?: string;
    showSummary?: boolean;
    summaryVisibility?: JgMobileStickySummaryVisibility;
    primaryLabel?: string;
    secondaryLabel?: string;
    primaryTheme?: "primary" | "success" | "warning" | "danger";
    secondaryTheme?: "default" | "danger" | "warning";
    primaryLoading?: boolean;
    secondaryLoading?: boolean;
    primaryDisabled?: boolean;
    secondaryDisabled?: boolean;
    primaryDisabledReason?: string;
    secondaryDisabledReason?: string;
    showSecondary?: boolean;
    ariaLabel?: string;
  }>(),
  {
    visible: true,
    hiddenByTarget: false,
    summaryLabel: "",
    summaryAmount: "",
    showSummary: true,
    summaryVisibility: "auto",
    primaryLabel: "通过",
    secondaryLabel: "驳回",
    primaryTheme: "primary",
    secondaryTheme: "danger",
    primaryLoading: false,
    secondaryLoading: false,
    primaryDisabled: false,
    secondaryDisabled: false,
    primaryDisabledReason: "",
    secondaryDisabledReason: "",
    showSecondary: true,
    ariaLabel: "移动端快捷审批操作栏"
  }
);

const parsedSummary = computed(() =>
  splitStickySummary(props.summaryLabel, props.summaryAmount)
);
const hasSummaryContent = computed(() =>
  Boolean(parsedSummary.value.title || parsedSummary.value.amount)
);
const detailHeaderDetected = ref(false);
const detailHeaderInViewport = ref(false);

const shouldRenderSummary = computed(() => {
  if (!props.showSummary || !hasSummaryContent.value) return false;
  if (props.summaryVisibility === "hidden") return false;
  if (props.summaryVisibility === "always") return true;
  if (props.summaryVisibility === "on-scroll") {
    return detailHeaderDetected.value ? !detailHeaderInViewport.value : false;
  }
  // "auto": hide redundant summary row on mobile first screen while .jg-detail-header is visible,
  // and reveal once the user scrolls past the header (SSR / non-detail pages stay visible).
  if (detailHeaderDetected.value) {
    return !detailHeaderInViewport.value;
  }
  return true;
});

const emit = defineEmits<{
  primary: [event: MouseEvent];
  secondary: [event: MouseEvent];
}>();

const barRef = ref<HTMLElement | null>(null);
const measuredBarHeight = ref(0);
let barResizeObserver: ResizeObserver | null = null;
let detailHeaderObserver: IntersectionObserver | null = null;

function teardownDetailHeaderObserver() {
  detailHeaderObserver?.disconnect();
  detailHeaderObserver = null;
  detailHeaderDetected.value = false;
  detailHeaderInViewport.value = false;
}

function bindDetailHeaderObserver() {
  teardownDetailHeaderObserver();
  if (
    !props.visible ||
    !props.showSummary ||
    (props.summaryVisibility !== "auto" && props.summaryVisibility !== "on-scroll") ||
    typeof document === "undefined" ||
    typeof IntersectionObserver === "undefined"
  ) {
    return;
  }
  const headerEl = document.querySelector<HTMLElement>(".jg-detail-header");
  if (!headerEl) return;
  detailHeaderDetected.value = true;
  detailHeaderInViewport.value = true;
  detailHeaderObserver = new IntersectionObserver(
    (entries) => {
      const latest = entries[entries.length - 1];
      if (!latest) return;
      detailHeaderInViewport.value = latest.isIntersecting;
    },
    { threshold: 0.05 }
  );
  detailHeaderObserver.observe(headerEl);
}

function syncBarHeight() {
  const el = barRef.value;
  if (!el || typeof el.getBoundingClientRect !== "function") {
    measuredBarHeight.value = 0;
    return;
  }
  const height = Math.ceil(el.getBoundingClientRect().height);
  if (height > 0) {
    measuredBarHeight.value = height;
  }
}

function bindBarObserver() {
  barResizeObserver?.disconnect();
  barResizeObserver = null;
  const el = barRef.value;
  if (!props.visible || !el) {
    measuredBarHeight.value = 0;
    return;
  }
  syncBarHeight();
  if (typeof ResizeObserver !== "undefined") {
    barResizeObserver = new ResizeObserver(() => {
      syncBarHeight();
    });
    barResizeObserver.observe(el);
  }
}

const spacerStyle = computed(() =>
  measuredBarHeight.value > 0
    ? { height: `calc(${measuredBarHeight.value}px + var(--jg-space-md))` }
    : undefined
);

watch([() => props.visible, barRef, shouldRenderSummary], bindBarObserver, { flush: "post" });
watch(
  () => props.hiddenByTarget,
  (hidden) => {
    if (!hidden || typeof document === "undefined") return;
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && barRef.value?.contains(activeEl) && typeof activeEl.blur === "function") {
      activeEl.blur();
    }
  }
);
watch(
  [() => props.visible, () => props.showSummary, () => props.summaryVisibility],
  bindDetailHeaderObserver,
  { flush: "post" }
);
onMounted(() => {
  bindBarObserver();
  bindDetailHeaderObserver();
});
onBeforeUnmount(() => {
  barResizeObserver?.disconnect();
  barResizeObserver = null;
  teardownDetailHeaderObserver();
});
</script>

<template>
  <template v-if="visible">
    <div
      class="jg-mobile-sticky-bar__spacer jg-no-print"
      :style="spacerStyle"
      aria-hidden="true"
    />
    <div
      ref="barRef"
      class="jg-mobile-sticky-bar jg-no-print"
      :class="{ 'jg-mobile-sticky-bar--target-in-view': hiddenByTarget }"
      role="region"
      :aria-label="ariaLabel"
      :aria-hidden="hiddenByTarget ? 'true' : undefined"
      :inert="hiddenByTarget ? true : undefined"
    >
      <div
        v-if="shouldRenderSummary"
        class="jg-mobile-sticky-bar__summary"
      >
        <span
          v-if="parsedSummary.title"
          class="jg-mobile-sticky-bar__summary-title"
          :title="parsedSummary.title"
        >{{ parsedSummary.title }}</span>
        <span
          v-if="parsedSummary.amount"
          class="jg-mobile-sticky-bar__summary-amount"
        >{{ parsedSummary.amount }}</span>
      </div>
      <div class="jg-mobile-sticky-bar__actions">
        <slot>
          <div
            v-if="showSecondary && secondaryLabel"
            class="jg-mobile-sticky-bar__slot jg-mobile-sticky-bar__slot--secondary"
          >
            <JgActionButton
              class="jg-mobile-sticky-bar__btn jg-mobile-sticky-bar__btn--secondary"
              :theme="secondaryTheme"
              variant="outline"
              :loading="secondaryLoading"
              :disabled="secondaryDisabled || primaryLoading"
              :disabled-reason="primaryLoading ? '正在提交操作，请稍候' : secondaryDisabledReason"
              @click="(event: MouseEvent) => emit('secondary', event)"
            >
              {{ secondaryLabel }}
            </JgActionButton>
          </div>
          <div class="jg-mobile-sticky-bar__slot jg-mobile-sticky-bar__slot--primary">
            <JgActionButton
              class="jg-mobile-sticky-bar__btn jg-mobile-sticky-bar__btn--primary"
              :theme="primaryTheme"
              :loading="primaryLoading"
              :disabled="primaryDisabled || secondaryLoading"
              :disabled-reason="secondaryLoading ? '正在提交操作，请稍候' : primaryDisabledReason"
              @click="(event: MouseEvent) => emit('primary', event)"
            >
              {{ primaryLabel }}
            </JgActionButton>
          </div>
        </slot>
      </div>
    </div>
  </template>
</template>

<style scoped>
.jg-mobile-sticky-bar,
.jg-mobile-sticky-bar__spacer {
  display: none;
}

@media (max-width: 767px) {
  .jg-mobile-sticky-bar__spacer {
    display: block;
    height: 96px;
    flex-shrink: 0;
  }

  .jg-mobile-sticky-bar {
    position: fixed;
    left: 0;
    right: 0;
    top: calc(
      var(--jg-visible-top, 0px) + var(--jg-visible-height, 100dvh) -
        var(
          --jg-mobile-bottom-chrome-offset,
          calc(var(--jg-layout-mobile-bottom-nav-height, 60px) + env(safe-area-inset-bottom))
        )
    );
    bottom: auto;
    transform: translateY(-100%);
    z-index: var(--jg-z-sticky-bar);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
    padding:
      var(--jg-space-sm)
      max(var(--jg-space-md), env(safe-area-inset-right))
      max(var(--jg-space-sm), var(--jg-mobile-sticky-safe-bottom, 0px))
      max(var(--jg-space-md), env(safe-area-inset-left));
    background: var(--jg-color-bg-panel);
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
    transition:
      opacity var(--jg-duration-fast) var(--jg-ease-standard),
      visibility var(--jg-duration-fast) var(--jg-ease-standard);
  }

  .jg-mobile-sticky-bar--target-in-view {
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }

  .jg-mobile-sticky-bar__summary {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--jg-space-sm);
    min-width: 0;
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
    font-variant-numeric: tabular-nums lining-nums;
    padding-bottom: var(--jg-space-xs);
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-mobile-sticky-bar__summary-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .jg-mobile-sticky-bar__summary-amount {
    flex: 0 0 auto;
    white-space: nowrap;
    color: var(--jg-color-text-primary);
    font-weight: var(--jg-font-weight-semibold);
    font-variant-numeric: tabular-nums lining-nums;
  }

  .jg-mobile-sticky-bar__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--jg-space-sm);
    min-width: 0;
  }

  .jg-mobile-sticky-bar__slot {
    display: flex;
    min-width: 0;
  }

  .jg-mobile-sticky-bar__slot--secondary {
    flex: 1 1 0;
  }

  .jg-mobile-sticky-bar__slot--primary {
    flex: 2 1 0;
  }

  .jg-mobile-sticky-bar__slot :deep(.t-popup__reference),
  .jg-mobile-sticky-bar__slot :deep(.jg-disabled-btn-wrap),
  .jg-mobile-sticky-bar__slot .jg-mobile-sticky-bar__btn {
    width: 100%;
    min-height: 44px;
    height: 44px;
  }

  .jg-mobile-sticky-bar__actions :deep(.jg-disabled-btn-wrap),
  .jg-mobile-sticky-bar__btn {
    flex: 1 1 112px;
    min-height: 44px;
    height: 44px;
  }

  .jg-mobile-sticky-bar__actions :deep(.jg-disabled-btn-wrap .jg-action-button) {
    width: 100%;
    height: 44px;
  }

  html[data-keyboard="open"] .jg-mobile-sticky-bar,
  html[data-keyboard="open"] .jg-mobile-sticky-bar__spacer {
    display: none;
  }
}

@media print {
  .jg-mobile-sticky-bar,
  .jg-mobile-sticky-bar__spacer {
    display: none !important;
  }
}
</style>
