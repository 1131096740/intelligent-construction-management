<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { useMobileShellHeader } from "../lib/mobile-shell-header";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import type { JgAmountTone } from "./jg-amount.config";
import JgAmount from "./JgAmount.vue";
import JgCopyText from "./JgCopyText.vue";
import JgStatusTag from "./JgStatusTag.vue";

export interface JgDetailHeaderPartyFact {
  label: string;
  value: string;
}

export interface JgDetailHeaderKpiItem {
  label: string;
  value?: string;
  cents?: string | number | bigint | null;
  subtitle?: string;
  isHero?: boolean;
  tone?: JgAmountTone;
}

export interface JgDetailHeaderProps {
  businessCode: string;
  title: string;
  status: string;
  statusTone?: BusinessSummaryTone;
  owner: string;
  currentNode: string;
  nextStep: string;
  requestedAmount?: string;
  amountLabel?: string;
  primaryActionLabel?: string;
  primaryActionDisabled?: boolean;
  eyebrowItems?: readonly string[];
  subtitle?: string;
  statusVariant?: "light" | "dot";
  partyFacts?: ReadonlyArray<JgDetailHeaderPartyFact>;
  kpiItems?: ReadonlyArray<JgDetailHeaderKpiItem>;
  collapsible?: boolean;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
}

const props = withDefaults(defineProps<JgDetailHeaderProps>(), {
  statusTone: "default",
  requestedAmount: "",
  amountLabel: "申请金额",
  primaryActionLabel: "",
  primaryActionDisabled: false,
  eyebrowItems: () => [],
  subtitle: "",
  statusVariant: "light",
  partyFacts: () => [],
  kpiItems: () => [],
  collapsible: false,
  backTo: null,
  backLabel: ""
});

useMobileShellHeader(() => ({
  title: props.title,
  backTo: props.backTo,
  backLabel: props.backLabel,
  hasBack: Boolean(props.backTo || props.backLabel.trim()),
  keepBodyTitleVisible: true,
  priority: 30
}));

const emit = defineEmits<{
  "primary-action": [];
}>();

function isValidExplicitCents(value?: string | number | bigint | null): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "bigint") return true;
  if (typeof value === "number") return Number.isSafeInteger(value);
  const normalized = value.trim().replace(/\u2212/gu, "-");
  return /^[+-]?\d+$/u.test(normalized);
}

function parseDisplayYuanAmount(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\u2212/gu, "-");
  if (!/[¥￥]/u.test(trimmed) && !/^[+-]?\d[\d,]*(?:\.\d{1,4})?$/u.test(trimmed)) {
    return null;
  }
  const cleaned = trimmed.replace(/[¥￥,\s]/gu, "").replace(/元$/u, "");
  if (!/^[+-]?\d+(?:\.\d{1,4})?$/u.test(cleaned)) {
    return null;
  }
  return cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
}

function normalizeHeaderText(value: unknown): string {
  return String(value ?? "").trim();
}

const visibleEyebrowItems = computed(() =>
  (props.eyebrowItems ?? [])
    .map((item) => normalizeHeaderText(item))
    .filter((item, index, list) => item && item !== "-" && list.indexOf(item) === index)
);

const normalizedSubtitle = computed(() => normalizeHeaderText(props.subtitle));

const visiblePartyFacts = computed(() =>
  (props.partyFacts ?? [])
    .map((item) => ({
      label: normalizeHeaderText(item?.label),
      value: normalizeHeaderText(item?.value)
    }))
    .filter((item) => item.label && item.value && item.value !== "-")
);

const visibleKpiItems = computed(() =>
  (props.kpiItems ?? [])
    .filter((item) => {
      const hasCents = isValidExplicitCents(item?.cents);
      const valueText = normalizeHeaderText(item?.value);
      const hasValue = Boolean(valueText && valueText !== "-");
      return Boolean(normalizeHeaderText(item?.label) && (hasCents || hasValue));
    })
    .map((item) => {
      const hasCents = isValidExplicitCents(item.cents);
      const parsedYuan = hasCents ? null : parseDisplayYuanAmount(normalizeHeaderText(item.value));
      return {
        ...item,
        label: normalizeHeaderText(item.label),
        value: item.value !== undefined ? normalizeHeaderText(item.value) : undefined,
        subtitle: item.subtitle !== undefined ? normalizeHeaderText(item.subtitle) : undefined,
        hasCents,
        parsedYuan
      };
    })
);

const visibleFacts = computed(() =>
  [
    { label: props.amountLabel, value: props.requestedAmount, isAmount: true },
    { label: "责任人/部门", value: props.owner, isAmount: false },
    { label: "当前待办", value: props.currentNode, isAmount: false },
    { label: "下一步", value: props.nextStep, isAmount: false }
  ].filter(
    (item, index, facts) =>
      item.value &&
      item.value !== "-" &&
      item.value !== props.status &&
      facts.findIndex((candidate) => candidate.value === item.value) === index
  )
);

const stickyPrimaryAmount = computed(() => {
  const heroKpi =
    visibleKpiItems.value.find((item) => item.isHero) ?? visibleKpiItems.value[0];
  if (heroKpi) {
    return {
      hasCents: heroKpi.hasCents,
      cents: heroKpi.cents,
      parsedYuan: heroKpi.parsedYuan,
      rawText: heroKpi.value ?? "",
      tone: heroKpi.tone ?? "neutral"
    };
  }
  const parsedRequested = parseDisplayYuanAmount(props.requestedAmount);
  if (parsedRequested || (props.requestedAmount && props.requestedAmount !== "-")) {
    return {
      hasCents: false,
      cents: null,
      parsedYuan: parsedRequested,
      rawText: props.requestedAmount,
      tone: "neutral" as JgAmountTone
    };
  }
  return null;
});

const headerRef = ref<HTMLElement | null>(null);
const isStickyCollapsed = ref(false);
const stickyBarStyle = ref<CSSProperties>({});
let collapseObserver: IntersectionObserver | null = null;
let geometryResizeObserver: ResizeObserver | null = null;
let activeScrollRoot: HTMLElement | null = null;
let windowResizeBound = false;

function resolveScrollRoot(el: HTMLElement): HTMLElement | null {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  let parent = el.parentElement;
  while (parent) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

function resolveDesktopTopOffsetPx(): number {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return 52;
  }
  const styles = window.getComputedStyle(document.documentElement);
  const headerHeight = Number.parseFloat(styles.getPropertyValue("--jg-layout-header-height")) || 52;
  const continuousOffset =
    Number.parseFloat(styles.getPropertyValue("--jg-layout-continuous-bar-offset")) || 0;
  return Math.max(0, Math.round(headerHeight + continuousOffset));
}

function syncStickyBarGeometry() {
  const target = headerRef.value;
  if (!target || typeof window === "undefined") {
    stickyBarStyle.value = {};
    return;
  }
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0) {
    return;
  }
  const nextStyle: CSSProperties = {
    left: `${Math.round(rect.left)}px`,
    width: `${Math.round(rect.width)}px`
  };
  if (activeScrollRoot) {
    const rootTop = Math.max(0, Math.round(activeScrollRoot.getBoundingClientRect().top));
    nextStyle.top = `${rootTop}px`;
  }
  stickyBarStyle.value = nextStyle;
}

function teardownCollapseObserver() {
  collapseObserver?.disconnect();
  collapseObserver = null;
  geometryResizeObserver?.disconnect();
  geometryResizeObserver = null;
  activeScrollRoot = null;
  if (windowResizeBound && typeof window !== "undefined") {
    window.removeEventListener("resize", syncStickyBarGeometry);
    windowResizeBound = false;
  }
}

function setupCollapseObserver() {
  teardownCollapseObserver();
  if (!props.collapsible) {
    isStickyCollapsed.value = false;
    stickyBarStyle.value = {};
    return;
  }
  const target = headerRef.value;
  if (!target || typeof IntersectionObserver === "undefined") {
    return;
  }
  const scrollRoot = resolveScrollRoot(target);
  activeScrollRoot = scrollRoot;
  const topMarginPx = scrollRoot ? 0 : resolveDesktopTopOffsetPx();
  collapseObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const rootTop = entry.rootBounds
        ? entry.rootBounds.top
        : scrollRoot
          ? scrollRoot.getBoundingClientRect().top
          : topMarginPx;
      const collapsed = !entry.isIntersecting && entry.boundingClientRect.bottom <= rootTop + 1;
      isStickyCollapsed.value = collapsed;
      if (collapsed) {
        syncStickyBarGeometry();
      }
    },
    {
      root: scrollRoot,
      rootMargin: topMarginPx > 0 ? `-${topMarginPx}px 0px 0px 0px` : "0px",
      threshold: 0
    }
  );
  collapseObserver.observe(target);
  if (typeof ResizeObserver !== "undefined") {
    geometryResizeObserver = new ResizeObserver(() => {
      if (isStickyCollapsed.value) {
        syncStickyBarGeometry();
      }
    });
    geometryResizeObserver.observe(target);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("resize", syncStickyBarGeometry, { passive: true });
    windowResizeBound = true;
  }
}

watch([() => props.collapsible, headerRef], setupCollapseObserver, { flush: "post" });
onMounted(setupCollapseObserver);
onBeforeUnmount(teardownCollapseObserver);
</script>

<template>
  <header
    ref="headerRef"
    class="jg-detail-header business-detail-header"
  >
    <div class="jg-detail-header__layout">
      <div class="jg-detail-header__main">
        <div class="jg-detail-header__eyebrow">
          <JgCopyText
            class="jg-detail-header__code"
            :text="businessCode"
            label="业务编号"
          />
          <span
            v-for="item in visibleEyebrowItems"
            :key="item"
            class="jg-detail-header__eyebrow-item"
          >
            {{ item }}
          </span>
        </div>

        <div class="jg-detail-header__title-row">
          <div>
            <h1>{{ title }}</h1>
          </div>
          <JgStatusTag
            :label="status"
            :tone="statusTone"
            :variant="statusVariant"
            size="medium"
          />
        </div>

        <p
          v-if="normalizedSubtitle"
          class="jg-detail-header__subtitle"
        >
          {{ normalizedSubtitle }}
        </p>

        <dl
          v-if="visiblePartyFacts.length"
          class="jg-detail-header__party-facts"
          data-testid="jg-detail-header-party-facts"
        >
          <div
            v-for="party in visiblePartyFacts"
            :key="`${party.label}:${party.value}`"
            class="jg-detail-header__party-item"
          >
            <dt>{{ party.label }}</dt>
            <dd>{{ party.value }}</dd>
          </div>
        </dl>
      </div>

      <div class="jg-detail-header__actions">
        <t-button
          v-if="primaryActionLabel"
          theme="primary"
          size="medium"
          :disabled="primaryActionDisabled"
          @click="emit('primary-action')"
        >
          {{ primaryActionLabel }}
        </t-button>
        <slot name="actions" />
      </div>
    </div>

    <dl
      v-if="visibleKpiItems.length"
      class="jg-detail-header__kpi-dock"
      data-testid="jg-detail-header-kpi-dock"
    >
      <div
        v-for="item in visibleKpiItems"
        :key="item.label"
        class="jg-detail-header__kpi-item"
        :class="{ 'jg-detail-header__kpi-item--hero': item.isHero }"
      >
        <dt>{{ item.label }}</dt>
        <dd class="jg-detail-header__kpi-value">
          <JgAmount
            v-if="item.hasCents || item.parsedYuan !== null"
            :cents="item.hasCents ? item.cents : undefined"
            :value="item.hasCents ? undefined : item.parsedYuan"
            :size="item.isHero ? 'hero' : undefined"
            :tone="item.tone ?? 'neutral'"
            align="left"
            :class="{ 'jg-detail-header__kpi-amount--secondary': !item.isHero }"
          />
          <span
            v-else
            class="jg-detail-header__kpi-text"
          >{{ item.value }}</span>
        </dd>
        <dd
          v-if="item.subtitle"
          class="jg-detail-header__kpi-subtitle"
        >
          {{ item.subtitle }}
        </dd>
      </div>
    </dl>

    <dl
      v-else-if="visibleFacts.length"
      class="jg-detail-header__facts"
    >
      <div
        v-for="fact in visibleFacts"
        :key="fact.label"
        :class="{ 'jg-detail-header__fact--amount': fact.isAmount }"
      >
        <dt>{{ fact.label }}</dt>
        <dd>{{ fact.value }}</dd>
      </div>
    </dl>
    <Teleport to="body">
      <div
        v-if="collapsible && isStickyCollapsed"
        class="jg-detail-header__sticky-bar jg-no-print"
        :style="stickyBarStyle"
        role="region"
        :aria-label="`${title} 吸顶摘要栏`"
        data-testid="jg-detail-header-sticky-bar"
      >
        <div class="jg-detail-header__sticky-main">
          <span
            class="jg-detail-header__sticky-title"
            :title="title"
          >{{ title }}</span>
          <JgStatusTag
            :label="status"
            :tone="statusTone"
            variant="dot"
            size="small"
          />
        </div>
        <div class="jg-detail-header__sticky-right">
          <div
            v-if="stickyPrimaryAmount"
            class="jg-detail-header__sticky-amount"
          >
            <JgAmount
              v-if="stickyPrimaryAmount.hasCents || stickyPrimaryAmount.parsedYuan !== null"
              :cents="stickyPrimaryAmount.hasCents ? stickyPrimaryAmount.cents : undefined"
              :value="stickyPrimaryAmount.hasCents ? undefined : stickyPrimaryAmount.parsedYuan"
              :tone="stickyPrimaryAmount.tone"
              size="body"
              align="right"
            />
            <span v-else>{{ stickyPrimaryAmount.rawText }}</span>
          </div>
          <t-button
            v-if="primaryActionLabel"
            theme="primary"
            size="small"
            :disabled="primaryActionDisabled"
            @click="emit('primary-action')"
          >
            {{ primaryActionLabel }}
          </t-button>
        </div>
      </div>
    </Teleport>
  </header>
</template>

<style scoped>
.jg-detail-header {
  min-width: 0;
  padding: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-surface);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-card);
  overflow: hidden;
  container-name: jg-detail-header;
  container-type: inline-size;
}

.jg-detail-header__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) fit-content(52%);
  align-items: start;
  gap: var(--jg-space-md) var(--jg-space-xl);
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
}

.jg-detail-header__main {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.jg-detail-header__eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: var(--jg-space-md);
  row-gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-detail-header__eyebrow-item {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: break-word;
}

.jg-detail-header__code {
  max-width: 100%;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.jg-detail-header__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm-plus);
}

.jg-detail-header__title-row > div {
  min-width: 0;
  flex: 0 1 auto;
}

.jg-detail-header h1 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  word-break: keep-all;
  overflow-wrap: break-word;
  text-wrap: balance;
}

.jg-detail-header__title-row :deep(.t-tag) {
  width: max-content;
  flex: 0 0 auto;
  align-self: center;
}

.jg-detail-header__subtitle {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-body);
  overflow-wrap: break-word;
}

.jg-detail-header__party-facts {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-xl);
  row-gap: var(--jg-space-xs);
  margin: var(--jg-space-md) 0 0;
}

.jg-detail-header__party-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
  min-width: 0;
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.jg-detail-header__party-item dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-regular);
  flex: 0 0 auto;
}

.jg-detail-header__party-item dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: break-word;
}

.jg-detail-header__kpi-dock {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  column-gap: var(--jg-space-xxl);
  row-gap: var(--jg-space-md);
  margin: 0;
  padding: var(--jg-space-md-plus) var(--jg-space-xl);
  background: var(--jg-color-bg-muted);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-detail-header__kpi-item {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 112px;
}

.jg-detail-header__kpi-item dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-detail-header__kpi-value {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
}

.jg-detail-header__kpi-amount--secondary {
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
}

.jg-detail-header__kpi-text {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
}

.jg-detail-header__kpi-item--hero .jg-detail-header__kpi-value {
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
}

.jg-detail-header__kpi-subtitle {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: break-word;
}

.jg-detail-header__facts {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  column-gap: var(--jg-space-xl);
  row-gap: var(--jg-space-md-plus);
  margin: 0;
  padding: var(--jg-space-md-plus) var(--jg-space-xl);
  background: var(--jg-color-bg-muted);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-detail-header__facts > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 112px;
}

.jg-detail-header__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
}

.jg-detail-header__facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-body);
}

.jg-detail-header__fact--amount dd {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
}

.jg-detail-header__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  max-width: 100%;
}

.jg-detail-header__sticky-bar {
  position: fixed;
  top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset, 0px));
  z-index: var(--jg-z-sticky-bar);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  min-height: 48px;
  padding: var(--jg-space-sm) var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-surface);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-sticky);
}

.jg-detail-header__sticky-main {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-detail-header__sticky-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}

.jg-detail-header__sticky-right {
  display: flex;
  align-items: center;
  gap: var(--jg-space-md);
  flex: 0 0 auto;
}

.jg-detail-header__sticky-amount {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

@container jg-detail-header (max-width: 900px) {
  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr) fit-content(46%);
    gap: var(--jg-space-md) var(--jg-space-lg);
  }
}

@container jg-detail-header (max-width: 760px) {
  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-md-plus);
    padding: var(--jg-space-lg);
  }

  .jg-detail-header__actions {
    width: 100%;
  }

  .jg-detail-header__kpi-dock,
  .jg-detail-header__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md) var(--jg-space-lg);
    align-items: start;
    padding: var(--jg-space-md) var(--jg-space-lg);
  }

  .jg-detail-header__kpi-item,
  .jg-detail-header__facts > div {
    min-width: 0;
  }

  .jg-detail-header__kpi-item--hero,
  .jg-detail-header__fact--amount {
    grid-column: 1 / -1;
  }
}

@media (max-width: 767px) {
  .jg-detail-header__subtitle {
    display: none;
  }

  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-md);
    padding: var(--jg-space-md);
  }

  .jg-detail-header__actions {
    width: 100%;
  }

  .jg-detail-header__kpi-dock,
  .jg-detail-header__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md) var(--jg-space-lg);
    align-items: start;
    padding: var(--jg-space-md);
  }

  .jg-detail-header__kpi-item,
  .jg-detail-header__facts > div {
    min-width: 0;
  }

  .jg-detail-header__kpi-item--hero,
  .jg-detail-header__fact--amount {
    grid-column: 1 / -1;
  }

  .jg-detail-header__sticky-bar {
    padding: var(--jg-space-xs) var(--jg-space-md);
    border-radius: 0;
  }
}
</style>
