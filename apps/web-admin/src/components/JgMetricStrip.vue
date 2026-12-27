<script lang="ts">
import type { RouteLocationRaw } from "vue-router";

export type JgMetricStripTone = "" | "muted" | "danger";

export interface JgMetricStripItem {
  label: string;
  value: string;
  meta?: string;
  hint?: string;
  warningHint?: string;
  tone?: JgMetricStripTone;
  to?: RouteLocationRaw;
  isHero?: boolean;
}

export interface ParsedMetricCurrencyValue {
  sign: string;
  currency: string;
  integer: string;
  fraction: string;
}

export interface MetricMetaSegment {
  text: string;
  nowrap: boolean;
}

const METRIC_CURRENCY_VALUE_RE = /^([+\-\u2212])?(¥)([\d,]+)(\.\d+)$/u;
const MAX_NOWRAP_META_SEGMENT_LEN = 24;

export function parseMetricCurrencyValue(value: string): ParsedMetricCurrencyValue | null {
  const match = METRIC_CURRENCY_VALUE_RE.exec(value);
  if (!match) return null;
  return {
    sign: match[1] ?? "",
    currency: match[2]!,
    integer: match[3]!,
    fraction: match[4]!
  };
}

export function resolveMetricMetaSegments(meta?: string): MetricMetaSegment[] {
  if (!meta || !meta.includes("·")) return [];
  const parts = meta
    .split(/\s*·\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length <= 1) return [];
  return parts.map((text) => ({
    text,
    nowrap: text.length <= MAX_NOWRAP_META_SEGMENT_LEN
  }));
}
</script>

<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";

defineOptions({
  name: "JgMetricStrip"
});

const props = withDefaults(
  defineProps<{
    items: readonly JgMetricStripItem[];
    ariaLabel?: string;
  }>(),
  {
    ariaLabel: "核心经营指标"
  }
);

const mobileLayout = computed<"single" | "lead-span" | "grid-2">(() => {
  if (props.items.length <= 1) return "single";
  return props.items.length % 2 === 1 ? "lead-span" : "grid-2";
});

function resolveHintText(item: JgMetricStripItem): string {
  return (item.warningHint ?? item.hint ?? "").trim();
}

function resolveAriaLabel(item: JgMetricStripItem): string {
  const hint = resolveHintText(item);
  return hint ? `${item.label} ${item.value}，${hint}` : `${item.label} ${item.value}`;
}
</script>

<template>
  <section
    v-if="items.length"
    class="jg-metric-strip jg-elevation-hero"
    :aria-label="ariaLabel"
    :data-count="items.length"
    :data-mobile-layout="mobileLayout"
  >
    <template
      v-for="(item, index) in items"
      :key="`${index}-${item.label}`"
    >
      <RouterLink
        v-if="item.to"
        :to="item.to"
        class="jg-metric-strip__cell jg-metric-strip__cell--interactive"
        :class="{ 'jg-metric-strip__cell--hero': Boolean(item.isHero) }"
        :data-hero="item.isHero ? 'true' : 'false'"
        :aria-label="resolveAriaLabel(item)"
      >
        <span class="jg-metric-strip__label">{{ item.label }}</span>
        <strong
          class="jg-metric-strip__value jg-money"
          :class="[
            item.isHero ? 'jg-metric-strip__value--hero' : '',
            item.tone ? `is-${item.tone}` : ''
          ]"
        ><template v-if="parseMetricCurrencyValue(item.value)"><template v-if="parseMetricCurrencyValue(item.value)!.sign">{{ parseMetricCurrencyValue(item.value)!.sign }}</template><span class="jg-metric-strip__currency">{{ parseMetricCurrencyValue(item.value)!.currency }}</span>{{ parseMetricCurrencyValue(item.value)!.integer }}<span class="jg-metric-strip__fraction">{{ parseMetricCurrencyValue(item.value)!.fraction }}</span></template><template v-else>{{ item.value }}</template></strong>
        <span
          v-if="item.meta"
          class="jg-metric-strip__meta"
        ><template v-if="resolveMetricMetaSegments(item.meta).length"><template
          v-for="(segment, segIdx) in resolveMetricMetaSegments(item.meta)"
          :key="`${segIdx}-${segment.text}`"
        ><span
          v-if="segIdx > 0"
          class="jg-metric-strip__meta-sep"
          aria-hidden="true"
        > · </span><span
          class="jg-metric-strip__meta-segment"
          :class="{ 'jg-metric-strip__meta-segment--nowrap': segment.nowrap }"
        >{{ segment.text }}</span></template></template><template v-else>{{ item.meta }}</template></span>
        <span
          v-if="resolveHintText(item)"
          class="jg-metric-strip__hint"
          :class="{ 'is-warning': Boolean(item.warningHint) }"
        >{{ resolveHintText(item) }}</span>
      </RouterLink>
      <div
        v-else
        class="jg-metric-strip__cell"
        :class="{ 'jg-metric-strip__cell--hero': Boolean(item.isHero) }"
        :data-hero="item.isHero ? 'true' : 'false'"
      >
        <span class="jg-metric-strip__label">{{ item.label }}</span>
        <strong
          class="jg-metric-strip__value jg-money"
          :class="[
            item.isHero ? 'jg-metric-strip__value--hero' : '',
            item.tone ? `is-${item.tone}` : ''
          ]"
        ><template v-if="parseMetricCurrencyValue(item.value)"><template v-if="parseMetricCurrencyValue(item.value)!.sign">{{ parseMetricCurrencyValue(item.value)!.sign }}</template><span class="jg-metric-strip__currency">{{ parseMetricCurrencyValue(item.value)!.currency }}</span>{{ parseMetricCurrencyValue(item.value)!.integer }}<span class="jg-metric-strip__fraction">{{ parseMetricCurrencyValue(item.value)!.fraction }}</span></template><template v-else>{{ item.value }}</template></strong>
        <span
          v-if="item.meta"
          class="jg-metric-strip__meta"
        ><template v-if="resolveMetricMetaSegments(item.meta).length"><template
          v-for="(segment, segIdx) in resolveMetricMetaSegments(item.meta)"
          :key="`${segIdx}-${segment.text}`"
        ><span
          v-if="segIdx > 0"
          class="jg-metric-strip__meta-sep"
          aria-hidden="true"
        > · </span><span
          class="jg-metric-strip__meta-segment"
          :class="{ 'jg-metric-strip__meta-segment--nowrap': segment.nowrap }"
        >{{ segment.text }}</span></template></template><template v-else>{{ item.meta }}</template></span>
        <span
          v-if="resolveHintText(item)"
          class="jg-metric-strip__hint"
          :class="{ 'is-warning': Boolean(item.warningHint) }"
        >{{ resolveHintText(item) }}</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.jg-metric-strip {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) repeat(3, minmax(0, 1fr));
  min-width: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-surface);
  border-radius: var(--jg-radius-panel);
  overflow: hidden;
}

.jg-metric-strip__cell {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
  overflow: hidden;
  padding: var(--jg-space-md) var(--jg-space-lg);
  color: inherit;
  text-decoration: none;
  background: transparent;
}

.jg-metric-strip__cell + .jg-metric-strip__cell {
  border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-metric-strip__cell--interactive {
  cursor: pointer;
  transition: background-color var(--jg-duration-fast) var(--jg-ease-standard);
}

@media (hover: hover) {
  .jg-metric-strip__cell--interactive:hover {
    background: var(--jg-color-bg-table-hover);
  }

  .jg-metric-strip__cell--interactive:hover .jg-metric-strip__hint:not(.is-warning) {
    color: var(--jg-color-text-primary);
  }
}

.jg-metric-strip__cell--interactive:focus-visible {
  background: var(--jg-color-bg-table-hover);
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: calc(var(--jg-border-width-accent) * -1);
}

.jg-metric-strip__cell--interactive:focus-visible .jg-metric-strip__hint:not(.is-warning) {
  color: var(--jg-color-text-primary);
}

.jg-metric-strip__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-metric-strip__value {
  max-width: 100%;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
  letter-spacing: var(--jg-letter-spacing-title);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-metric-strip__currency {
  font-size: 0.88em;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  margin-inline-end: 0.08em;
  vertical-align: baseline;
}

.jg-metric-strip__fraction {
  color: var(--jg-color-text-tertiary);
  vertical-align: baseline;
}

.jg-metric-strip__value--hero {
  font-size: var(--jg-metric-hero-size, var(--jg-font-size-hero-amount));
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
}

.jg-metric-strip__value--hero .jg-metric-strip__currency {
  font-size: 0.62em;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  margin-inline-end: 0.08em;
}

.jg-metric-strip__value--hero .jg-metric-strip__fraction {
  font-size: 0.62em;
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-tertiary);
}

.jg-metric-strip__value.is-muted {
  color: var(--jg-color-text-secondary);
}

.jg-metric-strip__value.is-muted .jg-metric-strip__currency,
.jg-metric-strip__value.is-muted .jg-metric-strip__fraction {
  color: var(--jg-color-text-tertiary);
}

.jg-metric-strip__value.is-danger {
  color: var(--jg-color-danger);
}

.jg-metric-strip__value.is-danger .jg-metric-strip__currency,
.jg-metric-strip__value.is-danger .jg-metric-strip__fraction {
  color: inherit;
  opacity: 0.72;
}

.jg-metric-strip__meta {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: break-word;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-metric-strip__meta-segment {
  display: inline-block;
  max-width: 100%;
}

.jg-metric-strip__meta-segment--nowrap {
  white-space: nowrap;
}

.jg-metric-strip__meta-sep {
  white-space: pre;
}

.jg-metric-strip__hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-metric-strip__hint.is-warning {
  color: var(--jg-status-warning-ink);
  font-weight: var(--jg-font-weight-medium);
}

@container jg-page (max-width: 1100px) {
  .jg-metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .jg-metric-strip__cell:nth-child(odd) {
    border-inline-start: 0;
  }

  .jg-metric-strip__cell:nth-child(n + 3) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }
}

@media (max-width: 1023px) {
  .jg-metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .jg-metric-strip__cell:nth-child(odd) {
    border-inline-start: 0;
  }

  .jg-metric-strip__cell:nth-child(n + 3) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }
}

@container jg-page (max-width: 620px) {
  .jg-metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .jg-metric-strip__cell {
    padding: var(--jg-space-sm-plus) var(--jg-space-md);
    border-inline-start: 0;
    border-top: 0;
  }

  .jg-metric-strip__cell:nth-child(even) {
    border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip__cell:nth-child(n + 3) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip[data-mobile-layout="single"] .jg-metric-strip__cell:first-child,
  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:first-child {
    grid-column: 1 / -1;
    border-inline-start: 0;
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(n + 2) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(even) {
    border-inline-start: 0;
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(odd):not(:first-child) {
    border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip__cell--interactive {
    position: relative;
  }

  .jg-metric-strip__cell--interactive .jg-metric-strip__label {
    padding-inline-end: var(--jg-space-md);
  }

  .jg-metric-strip__cell--interactive::after {
    content: "\203A";
    position: absolute;
    top: var(--jg-space-sm-plus);
    inset-inline-end: var(--jg-space-sm-plus);
    color: var(--jg-color-text-tertiary);
    font-size: var(--jg-font-size-body);
    line-height: var(--jg-line-height-none);
    pointer-events: none;
  }

  .jg-metric-strip__meta,
  .jg-metric-strip__hint:not(.is-warning) {
    display: none;
  }

  .jg-metric-strip__hint.is-warning {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .jg-metric-strip__value {
    font-size: clamp(var(--jg-font-size-section-title), 4.1vw, var(--jg-font-size-summary-value));
  }

  .jg-metric-strip__value--hero {
    font-size: clamp(var(--jg-font-size-card-title), 4.4vw, var(--jg-font-size-hero-amount));
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__value--hero,
  .jg-metric-strip[data-mobile-layout="single"] .jg-metric-strip__value--hero {
    font-size: var(--jg-font-size-hero-amount);
  }
}

@media (max-width: 767px) {
  .jg-metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .jg-metric-strip__cell {
    padding: var(--jg-space-sm-plus) var(--jg-space-md);
    border-inline-start: 0;
    border-top: 0;
  }

  .jg-metric-strip__cell:nth-child(even) {
    border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip__cell:nth-child(n + 3) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip[data-mobile-layout="single"] .jg-metric-strip__cell:first-child,
  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:first-child {
    grid-column: 1 / -1;
    border-inline-start: 0;
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(n + 2) {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(even) {
    border-inline-start: 0;
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__cell:nth-child(odd):not(:first-child) {
    border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip__cell--interactive {
    position: relative;
  }

  .jg-metric-strip__cell--interactive .jg-metric-strip__label {
    padding-inline-end: var(--jg-space-md);
  }

  .jg-metric-strip__cell--interactive::after {
    content: "\203A";
    position: absolute;
    top: var(--jg-space-sm-plus);
    inset-inline-end: var(--jg-space-sm-plus);
    color: var(--jg-color-text-tertiary);
    font-size: var(--jg-font-size-body);
    line-height: var(--jg-line-height-none);
    pointer-events: none;
  }

  .jg-metric-strip__meta,
  .jg-metric-strip__hint:not(.is-warning) {
    display: none;
  }

  .jg-metric-strip__hint.is-warning {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .jg-metric-strip__value {
    font-size: clamp(var(--jg-font-size-section-title), 4.1vw, var(--jg-font-size-summary-value));
  }

  .jg-metric-strip__value--hero {
    font-size: clamp(var(--jg-font-size-card-title), 4.4vw, var(--jg-font-size-hero-amount));
  }

  .jg-metric-strip[data-mobile-layout="lead-span"] .jg-metric-strip__value--hero,
  .jg-metric-strip[data-mobile-layout="single"] .jg-metric-strip__value--hero {
    font-size: var(--jg-font-size-hero-amount);
  }
}
</style>
