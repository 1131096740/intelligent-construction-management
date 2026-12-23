<script setup lang="ts">
import { computed } from "vue";
import type {
  SpotPaymentWorkbenchView,
  SpotProcurementPaymentListItemReadModel
} from "../../../api/spot-procurement.api";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../../components/jg-status-tag.config";
import {
  selectSpotPaymentTaskCards,
  spotPaymentTaskPresentation,
  spotPaymentWorkbenchViews
} from "../spot-payment-workbench.config";

const props = defineProps<{
  rows: SpotProcurementPaymentListItemReadModel[];
  counts: Record<SpotPaymentWorkbenchView, number>;
  activeView: SpotPaymentWorkbenchView;
  loading?: boolean;
}>();

const emit = defineEmits<{
  viewChange: [view: SpotPaymentWorkbenchView];
  openDetail: [paymentId: string];
}>();

const taskCards = computed(() => selectSpotPaymentTaskCards(
  props.rows.filter((row) => row.currentTask.scope !== "none")
).map((row) => ({
  row,
  presentation: spotPaymentTaskPresentation(row.currentTask)
})));
</script>

<template>
  <section
    class="payment-task-queue"
    aria-label="付款办理视图与当前任务"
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

    <div
      v-if="taskCards.length"
      class="payment-task-queue__strip"
      aria-labelledby="payment-task-queue-title"
    >
      <div class="payment-task-queue__strip-head">
        <h2
          id="payment-task-queue-title"
          class="payment-task-queue__heading"
        >
          当前待办任务（{{ taskCards.length }}）
        </h2>
        <span class="payment-task-queue__hint">先处理当前责任，再查询下方付款台账</span>
      </div>
      <div class="payment-task-queue__cards">
        <article
          v-for="card in taskCards"
          :key="card.row.id"
          class="payment-task-item"
        >
          <div class="payment-task-item__content">
            <div class="payment-task-item__top">
              <JgStatusTag
                :label="card.row.currentTask.label"
                :tone="statusSemanticToTone(card.presentation.semantic)"
              />
              <span class="payment-task-item__meta jg-mono-code">{{ card.row.code }}</span>
            </div>
            <strong class="payment-task-item__title">{{ card.row.currentTask.hint }}</strong>
            <span class="payment-task-item__meta">{{ card.row.project.name }}</span>
          </div>
          <t-button
            size="small"
            theme="primary"
            variant="outline"
            :disabled="!card.presentation.actionable"
            @click="emit('openDetail', card.row.id)"
          >
            {{ card.presentation.actionLabel }}
          </t-button>
        </article>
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

.payment-task-queue__strip {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.payment-task-queue__strip-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.payment-task-queue__heading {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.payment-task-queue__hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-task-queue__cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  gap: var(--jg-space-sm);
}

.payment-task-item {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.payment-task-item__content {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-task-item__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}

.payment-task-item__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.payment-task-item__meta {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .payment-task-queue__bar {
    padding: 0 var(--jg-space-md);
  }

  .payment-task-queue__summary {
    width: 100%;
    padding-bottom: var(--jg-space-sm);
  }

  .payment-task-queue__strip {
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  .payment-task-queue__cards {
    grid-template-columns: minmax(0, 1fr);
  }

  .payment-task-item {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
