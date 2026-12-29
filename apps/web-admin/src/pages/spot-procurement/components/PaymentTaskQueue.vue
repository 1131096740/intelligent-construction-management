<script setup lang="ts">
import type { SpotPaymentWorkbenchView } from "../../../api/spot-procurement.api";
import { spotPaymentWorkbenchViews } from "../spot-payment-workbench.config";

defineProps<{
  counts: Record<SpotPaymentWorkbenchView, number>;
  activeView: SpotPaymentWorkbenchView;
  loading?: boolean;
}>();

const emit = defineEmits<{
  viewChange: [view: SpotPaymentWorkbenchView];
}>();
</script>

<template>
  <section
    class="payment-task-queue"
    aria-label="付款办理视图"
  >
    <div class="payment-task-queue__bar">
      <nav
        class="payment-task-queue__views"
        aria-label="付款工作台视图"
      >
        <t-button
          v-for="view in spotPaymentWorkbenchViews"
          :key="view.value"
          variant="text"
          size="small"
          :class="['payment-view-tab', { 'payment-view-tab--active': activeView === view.value }]"
          :disabled="loading"
          :aria-pressed="activeView === view.value"
          @click="emit('viewChange', view.value)"
        >
          <span>{{ view.label }}</span>
          <span class="payment-view-tab__count">{{ counts[view.value] }}</span>
        </t-button>
      </nav>
      <div
        v-if="$slots.summary"
        class="payment-task-queue__summary"
      >
        <slot name="summary" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.payment-task-queue {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.payment-task-queue__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-height: var(--jg-layout-table-row-height);
  padding: 0 var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-muted);
}

.payment-task-queue__views {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-view-tab {
  position: relative;
  height: var(--jg-layout-table-row-height);
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.payment-view-tab--active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.payment-view-tab--active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: var(--jg-border-width-accent);
  background: var(--jg-color-brand);
}

.payment-view-tab__count {
  margin-left: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-view-tab--active .payment-view-tab__count {
  color: var(--jg-color-brand);
}

.payment-task-queue__summary {
  display: flex;
  align-items: center;
  min-width: 0;
}

@media (max-width: 767px) {
  .payment-task-queue__bar {
    padding: 0 var(--jg-space-md);
  }

  .payment-task-queue__summary {
    width: 100%;
    padding-bottom: var(--jg-space-sm);
  }
}
</style>
