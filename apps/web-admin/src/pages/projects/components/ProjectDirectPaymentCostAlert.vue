<template>
  <t-alert
    v-if="summary && summary.count > 0"
    theme="warning"
    title="直接付款合同待确认成本提醒"
    class="project-direct-payment-cost-alert"
    data-testid="project-direct-payment-cost-alert"
  >
    <div class="direct-payment-cost-alert__body">
      <p class="direct-payment-cost-alert__summary">
        本项目有 {{ summary.count }} 份直接付款合同已实付但尚未确认项目成本（合计
        <strong class="jg-money">{{ formatCentsDisplay(summary.totalUnconfirmedPaidCents) }}</strong>），实付不会自动入成本，请及时补办履约确认。
      </p>
      <ul
        v-if="summary.items.length"
        class="direct-payment-cost-alert__list"
      >
        <li
          v-for="item in summary.items"
          :key="item.contractVersionId || item.contractId"
          class="direct-payment-cost-alert__item"
        >
          <JgBusinessRecordLink
            :to="item.detailPath"
            :label="formatContractLabel(item)"
            :new-tab="true"
            class="direct-payment-cost-alert__link"
          />
          <span class="direct-payment-cost-alert__metrics">
            <strong class="jg-money">未确认 {{ formatCentsDisplay(item.unconfirmedPaidCents) }}</strong>
            <span class="direct-payment-cost-alert__detail">
              （已实付 {{ formatCentsDisplay(item.paidCents) }}，已确认 {{ formatCentsDisplay(item.confirmedWorkCompletionCents) }}）
            </span>
          </span>
        </li>
      </ul>
    </div>
  </t-alert>
</template>

<script setup lang="ts">
import type {
  ProjectDirectPaymentUnconfirmedCostItemReadModel,
  ProjectDirectPaymentUnconfirmedCostSummaryReadModel
} from "@jiangkong/shared-domain";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import { formatCentsDisplay } from "../../../lib/money";

defineProps<{
  summary: ProjectDirectPaymentUnconfirmedCostSummaryReadModel | null | undefined;
}>();

function formatContractLabel(item: ProjectDirectPaymentUnconfirmedCostItemReadModel): string {
  const base = [item.contractCode, item.contractName].filter(Boolean).join(" · ") || item.contractId;
  return item.counterpartyName ? `${base}（${item.counterpartyName}）` : base;
}
</script>

<style scoped>
.direct-payment-cost-alert__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.direct-payment-cost-alert__summary {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.direct-payment-cost-alert__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.direct-payment-cost-alert__item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.direct-payment-cost-alert__link {
  min-width: 0;
  overflow-wrap: anywhere;
}

.direct-payment-cost-alert__metrics {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
}

.direct-payment-cost-alert__detail {
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .direct-payment-cost-alert__item {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
