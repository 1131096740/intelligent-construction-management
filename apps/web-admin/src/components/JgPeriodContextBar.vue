<script lang="ts">
export type JgPeriodContextIntegrityTone = "success" | "warning" | "danger" | "default";
</script>

<script setup lang="ts">
import { computed } from "vue";
import JgStatusTag from "./JgStatusTag.vue";

defineOptions({
  name: "JgPeriodContextBar"
});

const props = withDefaults(
  defineProps<{
    title: string;
    asOfDate?: string | null;
    modeLabel?: string;
    integrityLabel?: string;
    integrityTone?: JgPeriodContextIntegrityTone;
  }>(),
  {
    asOfDate: null,
    modeLabel: undefined,
    integrityLabel: undefined,
    integrityTone: "default"
  }
);

const normalizedModeLabel = computed(() => props.modeLabel?.trim() || "");
const normalizedIntegrityLabel = computed(() => props.integrityLabel?.trim() || "");
const normalizedAsOfDate = computed(() => props.asOfDate?.trim() || "");
</script>

<template>
  <header class="jg-period-context-bar jg-surface-panel">
    <div class="jg-period-context-bar__main">
      <div class="jg-period-context-bar__identity">
        <h1 class="jg-period-context-bar__title">
          {{ title }}
        </h1>
        <div
          v-if="$slots.picker"
          class="jg-period-context-bar__picker"
        >
          <slot name="picker" />
        </div>
        <span
          v-if="normalizedModeLabel"
          class="jg-period-context-bar__mode"
        >
          {{ normalizedModeLabel }}
        </span>
        <JgStatusTag
          v-if="normalizedIntegrityLabel"
          variant="dot"
          :label="normalizedIntegrityLabel"
          :tone="integrityTone"
        />
        <dl
          v-if="normalizedAsOfDate"
          class="jg-period-context-bar__as-of"
        >
          <dt>基准日</dt>
          <dd>{{ normalizedAsOfDate }}</dd>
        </dl>
      </div>
      <div
        v-if="$slots.actions"
        class="jg-period-context-bar__actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </header>
</template>

<style scoped>
.jg-period-context-bar {
  overflow: hidden;
}

.jg-period-context-bar__main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-period-context-bar__identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
}

.jg-period-context-bar__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-period-context-bar__picker {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}

.jg-period-context-bar__mode {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-tag);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}

.jg-period-context-bar__as-of {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  margin: 0;
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  color: var(--jg-color-text-tertiary);
}

.jg-period-context-bar__as-of dt {
  margin: 0;
  color: var(--jg-color-text-tertiary);
}

.jg-period-context-bar__as-of dd {
  margin: 0;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-period-context-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-period-context-bar__actions :deep(.jg-business-link--button-outline:not(:hover):not(:focus-visible)) {
  border-color: var(--jg-color-border-control);
}

@container jg-page (max-width: 840px) {
  .jg-period-context-bar__main {
    padding: var(--jg-space-md);
  }

  .jg-period-context-bar__identity,
  .jg-period-context-bar__picker,
  .jg-period-context-bar__actions {
    width: 100%;
  }
}

@media (max-width: 767px) {
  .jg-period-context-bar__main {
    padding: var(--jg-space-md);
  }

  .jg-period-context-bar__identity,
  .jg-period-context-bar__picker,
  .jg-period-context-bar__actions {
    width: 100%;
  }
}
</style>
