<script setup lang="ts">
import { computed } from "vue";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import { toJgStatusTagView } from "./jg-status-tag.config";

const props = withDefaults(defineProps<{
  label: string;
  tone?: BusinessSummaryTone;
  size?: "small" | "medium";
  dot?: boolean;
  variant?: "light" | "dot";
}>(), {
  tone: "default",
  size: "small",
  dot: true,
  variant: "light"
});

const view = computed(() => toJgStatusTagView(props.label, props.tone));
</script>

<template>
  <span
    v-if="variant === 'dot'"
    class="jg-status-tag jg-status-tag--dot"
    :class="[`jg-status-tag--${view.tone}`, `jg-status-tag--size-${size}`]"
    data-variant="dot"
    :data-theme="view.tone"
    :data-size="size"
  >
    <span class="jg-status-tag__content">
      <span
        class="jg-status-tag__dot"
        aria-hidden="true"
      />
      <span class="jg-status-tag__label">{{ view.label }}</span>
    </span>
  </span>
  <t-tag
    v-else
    class="jg-status-tag jg-status-tag--light"
    :class="`jg-status-tag--${view.tone}`"
    :size="size"
    :theme="view.tone"
    variant="light"
  >
    <span class="jg-status-tag__content">
      <span
        v-if="dot"
        class="jg-status-tag__dot"
        aria-hidden="true"
      />
      <span class="jg-status-tag__label">{{ view.label }}</span>
    </span>
  </t-tag>
</template>

<style scoped>
.jg-status-tag {
  width: max-content;
  max-width: 100%;
  border-radius: var(--jg-radius-tag);
  font-weight: var(--jg-font-weight-medium);
}

.jg-status-tag--dot {
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.jg-status-tag--dot.jg-status-tag--size-medium {
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-status-tag__content {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-status-tag__dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.jg-status-tag__label {
  white-space: nowrap;
}

.jg-status-tag--light.jg-status-tag--default {
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
}

.jg-status-tag--light.jg-status-tag--primary {
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand-hover);
}

.jg-status-tag--light.jg-status-tag--success {
  background: var(--jg-color-bg-success-soft);
  color: var(--jg-status-success-ink);
}

.jg-status-tag--light.jg-status-tag--warning {
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
}

.jg-status-tag--light.jg-status-tag--danger {
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
}

.jg-status-tag--dot.jg-status-tag--default {
  color: var(--jg-color-text-secondary);
}

.jg-status-tag--dot.jg-status-tag--default .jg-status-tag__dot {
  background: var(--jg-color-text-tertiary);
}

.jg-status-tag--dot.jg-status-tag--primary {
  color: var(--jg-color-text-secondary);
}

.jg-status-tag--dot.jg-status-tag--primary .jg-status-tag__dot {
  background: var(--jg-color-brand);
}

.jg-status-tag--dot.jg-status-tag--success {
  color: var(--jg-color-text-secondary);
}

.jg-status-tag--dot.jg-status-tag--success .jg-status-tag__dot {
  background: var(--jg-status-success-ink);
}

.jg-status-tag--dot.jg-status-tag--warning {
  color: var(--jg-status-warning-ink);
}

.jg-status-tag--dot.jg-status-tag--warning .jg-status-tag__dot {
  background: var(--jg-color-warning);
}

.jg-status-tag--dot.jg-status-tag--danger {
  color: var(--jg-color-danger);
}

.jg-status-tag--dot.jg-status-tag--danger .jg-status-tag__dot {
  background: var(--jg-color-danger);
}
</style>
