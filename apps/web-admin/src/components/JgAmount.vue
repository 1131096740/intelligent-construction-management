<script setup lang="ts">
import { computed } from "vue";
import {
  resolveJgAmountSizeClass,
  resolveJgAmountToneClass,
  resolveJgAmountView,
  type JgAmountSize,
  type JgAmountTone,
  type JgAmountUnit
} from "./jg-amount.config";
import JgCopyText from "./JgCopyText.vue";

const props = withDefaults(defineProps<{
  value?: string | number | bigint | null;
  cents?: string | number | bigint | null;
  unit?: JgAmountUnit;
  prefix?: string;
  hideSymbol?: boolean;
  emptyText?: string;
  tone?: JgAmountTone;
  size?: JgAmountSize;
  align?: "right" | "left";
  copyable?: boolean;
  copyLabel?: string;
}>(), {
  value: undefined,
  cents: undefined,
  unit: "yuan",
  prefix: "¥",
  hideSymbol: false,
  emptyText: "—",
  tone: "neutral",
  size: undefined,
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
    hideSymbol: props.hideSymbol,
    emptyText: props.emptyText
  })
);

const toneClass = computed(() => resolveJgAmountToneClass(view.value, props.tone));
const sizeClass = computed(() => resolveJgAmountSizeClass(props.size));
const rootClasses = computed(() => [
  "jg-amount",
  toneClass.value,
  sizeClass.value,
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
    >
      <span class="jg-amount__value"><template v-if="view.signText">{{ view.signText }}</template><span
        v-if="view.symbolText"
        class="jg-amount__symbol"
      >{{ view.symbolText }}</span>{{ view.integerText }}<span
        v-if="view.fractionText"
        class="jg-amount__fraction"
      >{{ view.fractionText }}</span><span
        v-if="view.suffixText"
        class="jg-amount__suffix"
      >{{ view.suffixText }}</span></span>
    </JgCopyText>
    <span
      v-else
      class="jg-amount__value"
    ><template v-if="view.signText">{{ view.signText }}</template><span
      v-if="view.symbolText"
      class="jg-amount__symbol"
    >{{ view.symbolText }}</span>{{ view.integerText }}<span
      v-if="view.fractionText"
      class="jg-amount__fraction"
    >{{ view.fractionText }}</span><span
      v-if="view.suffixText"
      class="jg-amount__suffix"
    >{{ view.suffixText }}</span></span>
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

.jg-amount--size-body {
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-amount--size-summary {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
  letter-spacing: var(--jg-letter-spacing-title);
}

.jg-amount--size-hero {
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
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

.jg-amount__symbol {
  font-size: 0.88em;
  margin-inline-end: 0.08em;
  font-weight: var(--jg-font-weight-medium);
}

.jg-amount__fraction {
  color: var(--jg-color-text-tertiary);
}

.jg-amount--size-hero .jg-amount__symbol {
  font-size: 0.62em;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  margin-inline-end: 0.08em;
  vertical-align: baseline;
}

.jg-amount--size-hero .jg-amount__fraction {
  font-size: 0.62em;
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-tertiary);
  vertical-align: baseline;
}

.jg-amount--inflow .jg-amount__fraction,
.jg-amount--risk .jg-amount__fraction {
  color: inherit;
  opacity: 0.72;
}

.jg-amount--inflow.jg-amount--size-hero .jg-amount__symbol,
.jg-amount--risk.jg-amount--size-hero .jg-amount__symbol {
  color: inherit;
  opacity: 0.78;
}

.jg-amount__suffix {
  font-size: 0.78em;
  margin-inline-start: 0.1em;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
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
