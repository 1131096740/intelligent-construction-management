<script setup lang="ts">
import { computed } from "vue";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import { toJgStatusTagView } from "./jg-status-tag.config";

const props = withDefaults(defineProps<{
  label: string;
  tone?: BusinessSummaryTone;
  size?: "small" | "medium";
  dot?: boolean;
}>(), {
  tone: "default",
  size: "small",
  dot: true
});

const view = computed(() => toJgStatusTagView(props.label, props.tone));
</script>

<template>
  <t-tag
    class="jg-status-tag"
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
  border-radius: var(--jg-radius-control);
  font-weight: var(--jg-font-weight-medium);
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

.jg-status-tag--default {
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
}

.jg-status-tag--primary {
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand-hover);
}

.jg-status-tag--success {
  background: var(--jg-color-bg-success-soft);
  color: var(--jg-status-success-ink);
}

.jg-status-tag--warning {
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
}

.jg-status-tag--danger {
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
}
</style>
