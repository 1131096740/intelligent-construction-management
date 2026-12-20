<script setup lang="ts">
import JgActionButton from "./JgActionButton.vue";

withDefaults(
  defineProps<{
    selectedCount: number;
    summaryText?: string;
    primaryLabel: string;
    primaryDisabled?: boolean;
    primaryDisabledReason?: string;
    clearLabel?: string;
  }>(),
  {
    summaryText: "",
    primaryDisabled: false,
    primaryDisabledReason: "",
    clearLabel: "清空"
  }
);

const emit = defineEmits<{
  clear: [];
  primary: [];
}>();
</script>

<template>
  <section
    v-if="selectedCount > 0"
    class="jg-batch-selection-bar jg-no-print"
    role="region"
    aria-label="多选批量操作栏"
  >
    <div class="jg-batch-selection-bar__info">
      <t-tag
        size="small"
        theme="primary"
        variant="light"
      >
        已选 {{ selectedCount }} 张
      </t-tag>
      <span
        v-if="summaryText"
        class="jg-batch-selection-bar__summary"
      >
        {{ summaryText }}
      </span>
      <span
        v-if="primaryDisabled && primaryDisabledReason"
        class="jg-batch-selection-bar__reason"
      >
        {{ primaryDisabledReason }}
      </span>
    </div>
    <div class="jg-batch-selection-bar__actions">
      <t-button
        size="small"
        variant="outline"
        @click="emit('clear')"
      >
        {{ clearLabel }}
      </t-button>
      <JgActionButton
        size="small"
        theme="primary"
        :disabled="primaryDisabled"
        :disabled-reason="primaryDisabled ? (primaryDisabledReason || '当前所选单据暂不满足批量操作条件') : ''"
        @click="emit('primary')"
      >
        {{ primaryLabel }}
      </JgActionButton>
    </div>
  </section>
</template>

<style scoped>
.jg-batch-selection-bar {
  position: sticky;
  bottom: var(--jg-space-sm);
  z-index: var(--jg-z-batch-bar);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  background: var(--jg-color-bg-brand-soft);
  border: var(--jg-border-width-base) solid var(--jg-color-brand);
  border-radius: var(--jg-radius-panel);
}

.jg-batch-selection-bar__info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}

.jg-batch-selection-bar__summary {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  font-variant-numeric: tabular-nums;
}

.jg-batch-selection-bar__reason {
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}

.jg-batch-selection-bar__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .jg-batch-selection-bar {
    bottom: calc(var(--jg-layout-mobile-bottom-nav-height, 60px) + env(safe-area-inset-bottom) + var(--jg-space-xs));
  }

  .jg-batch-selection-bar__actions {
    width: 100%;
    justify-content: flex-end;
  }

  :global(html[data-keyboard="open"]) .jg-batch-selection-bar {
    bottom: var(--jg-space-xs);
  }
}

@media print {
  .jg-batch-selection-bar {
    display: none;
  }
}
</style>
