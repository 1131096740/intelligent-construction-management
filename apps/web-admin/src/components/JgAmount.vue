<script setup lang="ts">
import { computed } from "vue";
import {
  resolveJgAmountToneClass,
  resolveJgAmountView,
  type JgAmountTone,
  type JgAmountUnit
} from "./jg-amount.config";
import JgCopyText from "./JgCopyText.vue";

const props = withDefaults(defineProps<{
  value?: string | number | bigint | null;
  cents?: string | number | bigint | null;
  unit?: JgAmountUnit;
  prefix?: string;
  emptyText?: string;
  tone?: JgAmountTone;
  align?: "right" | "left";
  copyable?: boolean;
  copyLabel?: string;
}>(), {
  value: undefined,
  cents: undefined,
  unit: "yuan",
  prefix: "¥",
  emptyText: "—",
  tone: "neutral",
  align: "right",
  copyable: false,
  copyLabel: "金额"
});

const view = computed(() =>
  resolveJgAmountView({
    value: props.value,
    cents: props.cents,
    unit: props.unit,
    prefix: props.prefix,
    emptyText: props.emptyText
  })
);

const toneClass = computed(() => resolveJgAmountToneClass(view.value, props.tone));
const rootClasses = computed(() => [
  "jg-amount",
  toneClass.value,
  props.align === "left" ? "jg-amount--left" : "jg-amount--right"
]);
</script>

<template>
  <span
    :class="rootClasses"
    :title="view.tooltipText"
  >
    <t-tooltip
      v-if="view.hasSubCentPrecision && view.tooltipText"
      :content="view.tooltipText"
      placement="top"
    >
      <span
        class="jg-amount__approx"
        aria-hidden="true"
      >≈</span>
    </t-tooltip>
    <JgCopyText
      v-if="copyable && view.copyValue"
      :text="view.copyValue"
      :display-text="view.displayText"
      :label="copyLabel"
      :mono="false"
    />
    <span
      v-else
      class="jg-amount__value"
    >{{ view.displayText }}</span>
    <span
      v-if="view.hasSubCentPrecision"
      class="jg-amount__sr-only"
    >（精确金额 {{ view.exactText }}）</span>
  </span>
</template>

<style scoped>
.jg-amount {
  display: inline-flex;
  align-items: baseline;
  gap: 0.15em;
  max-width: 100%;
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
  word-break: keep-all;
}

.jg-amount--right {
  justify-content: flex-end;
  text-align: right;
}

.jg-amount--left {
  justify-content: flex-start;
  text-align: left;
}

.jg-amount--zero {
  color: var(--jg-color-text-zero);
}

.jg-amount--neutral {
  color: var(--jg-color-text-primary);
}

.jg-amount--inflow {
  color: var(--jg-status-success-ink);
}

.jg-amount--outflow {
  color: var(--jg-color-text-primary);
}

.jg-amount--risk {
  color: var(--jg-color-danger);
}

.jg-amount__approx {
  display: inline-flex;
  align-items: center;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  cursor: help;
}

.jg-amount__value {
  white-space: nowrap;
}

.jg-amount__sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
