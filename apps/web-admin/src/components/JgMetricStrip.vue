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
</script>

<script setup lang="ts">
import { RouterLink } from "vue-router";

defineOptions({
  name: "JgMetricStrip"
});

withDefaults(
  defineProps<{
    items: readonly JgMetricStripItem[];
    ariaLabel?: string;
  }>(),
  {
    ariaLabel: "核心经营指标"
  }
);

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
    class="jg-metric-strip"
    :aria-label="ariaLabel"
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
        >{{ item.value }}</strong>
        <span
          v-if="item.meta"
          class="jg-metric-strip__meta"
        >{{ item.meta }}</span>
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
        >{{ item.value }}</strong>
        <span
          v-if="item.meta"
          class="jg-metric-strip__meta"
        >{{ item.meta }}</span>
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
  border: var(--jg-border-width-base) solid var(--jg-color-border);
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

.jg-metric-strip__cell--interactive:hover,
.jg-metric-strip__cell--interactive:focus-visible {
  background: var(--jg-color-bg-table-hover);
}

.jg-metric-strip__cell--interactive:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: calc(var(--jg-border-width-accent) * -1);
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

.jg-metric-strip__value--hero {
  font-size: var(--jg-metric-hero-size, var(--jg-font-size-hero-amount));
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
}

.jg-metric-strip__value.is-muted {
  color: var(--jg-color-text-secondary);
}

.jg-metric-strip__value.is-danger {
  color: var(--jg-color-danger);
}

.jg-metric-strip__meta {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-metric-strip__hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-metric-strip__cell--interactive:hover .jg-metric-strip__hint:not(.is-warning),
.jg-metric-strip__cell--interactive:focus-visible .jg-metric-strip__hint:not(.is-warning) {
  color: var(--jg-color-text-primary);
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
    grid-template-columns: minmax(0, 1fr);
  }

  .jg-metric-strip__cell {
    padding: var(--jg-space-md);
  }

  .jg-metric-strip__cell + .jg-metric-strip__cell {
    border-inline-start: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }
}

@media (max-width: 767px) {
  .jg-metric-strip {
    grid-template-columns: minmax(0, 1fr);
  }

  .jg-metric-strip__cell {
    padding: var(--jg-space-md);
  }

  .jg-metric-strip__cell + .jg-metric-strip__cell {
    border-inline-start: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .jg-metric-strip__value--hero {
    font-size: var(--jg-font-size-hero-amount);
  }
}
</style>
