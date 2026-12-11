<template>
  <section
    class="tab-content"
    aria-label="合同结算与付款"
  >
    <section class="content-panel">
      <header class="section-heading">
        <div>
          <h2>合同资金事实</h2>
          <p>展示系统已核定的结算与付款事实，不在本页推导可付额度或改写历史版本。</p>
        </div>
      </header>
      <div
        v-if="summary.length"
        class="money-summary"
      >
        <div
          v-for="item in summary"
          :key="item.label"
          class="money-summary-item"
        >
          <span>{{ item.label }}</span>
          <strong :class="item.tone ? `tone-${item.tone}` : undefined">
            {{ item.value }}
          </strong>
        </div>
      </div>
      <p class="calculation-note">
        {{ calculationNote }}
      </p>
    </section>

    <section class="content-panel">
      <header class="section-heading">
        <div>
          <h2>资金链时间轴</h2>
          <p>按日期汇总已经存在的结算与实付记录。</p>
        </div>
      </header>
      <div
        v-if="fundTimeline.length"
        class="fund-timeline-list"
      >
        <div
          v-for="item in fundTimeline"
          :key="item.id"
          class="fund-timeline-item"
        >
          <span :class="['fund-dot', `flow-dot--${item.tone}`]" />
          <div>
            <strong>{{ item.title }}</strong>
            <small>{{ item.date }} · {{ item.description }}</small>
          </div>
          <b>{{ item.amount }}</b>
        </div>
      </div>
      <JgResultState
        v-else
        empty-title="暂无资金记录"
        empty-description="结算生效或发生实付后，将在此按时间展示资金链记录。"
      />
    </section>

    <section class="content-panel table-panel">
      <header class="section-heading">
        <div>
          <h2>结算台账</h2>
          <p>保留结算期次、累计金额、审批和归档状态。</p>
        </div>
      </header>
      <t-table
        v-if="settlementRows.length"
        row-key="id"
        size="small"
        table-layout="fixed"
        :columns="contractSettlementLedgerColumns"
        :data="settlementRows"
      >
        <template #operation="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath || `/结算管理/${encodeURIComponent(row.settlementNo)}`"
            size="small"
            label="查看详情"
          />
        </template>
      </t-table>
      <JgResultState
        v-else
        empty-title="暂无结算记录"
        empty-description="基于当前合同版本创建结算后，将在此显示关联记录。"
      />
    </section>

    <section class="content-panel table-panel">
      <header class="section-heading">
        <div>
          <h2>付款台账</h2>
          <p>审批金额、已实付金额和凭证状态均以系统核定事实为准。</p>
        </div>
      </header>
      <t-table
        v-if="paymentRows.length"
        row-key="id"
        size="small"
        table-layout="fixed"
        :columns="contractPaymentLedgerColumns"
        :data="paymentRows"
      >
        <template #operation="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath || `/付款管理/${encodeURIComponent(row.paymentNo)}`"
            size="small"
            label="查看详情"
          />
        </template>
      </t-table>
      <JgResultState
        v-else
        empty-title="暂无付款记录"
        empty-description="基于生效结算创建付款申请后，将在此显示关联记录。"
      />
    </section>
  </section>
</template>

<script setup lang="ts">
import JgResultState from "../../../components/JgResultState.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import {
  contractPaymentLedgerColumns,
  contractSettlementLedgerColumns,
  type ContractFundTimelineItem,
  type ContractPaymentLedgerRow,
  type ContractSettlementLedgerRow,
  type DetailMetaItem
} from "../contract-detail.config";

defineProps<{
  summary: DetailMetaItem[];
  calculationNote: string;
  fundTimeline: ContractFundTimelineItem[];
  settlementRows: ContractSettlementLedgerRow[];
  paymentRows: ContractPaymentLedgerRow[];
}>();

defineEmits<{
  "open-chain-link": [to: string];
}>();
</script>

<style scoped>
.money-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-summary-item-min-width), 1fr));
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.money-summary-item {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-lg);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
}

.money-summary-item:last-child {
  border-right: 0;
}

.money-summary-item span {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
}

.money-summary-item strong {
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.calculation-note {
  margin: var(--jg-space-md) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.fund-timeline-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.fund-timeline-item {
  display: grid;
  grid-template-columns: var(--jg-layout-detail-timeline-marker-width) minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.fund-timeline-item:last-child {
  border-bottom: 0;
}

.fund-timeline-item div {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
}

.fund-timeline-item small {
  color: var(--jg-color-text-tertiary);
}

.fund-timeline-item b {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.fund-dot {
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  margin-top: var(--jg-space-xs);
  border-radius: 50%;
  background: var(--jg-color-text-muted);
}

@container jg-page (max-width: 960px) {
  .money-summary {
    grid-template-columns: 1fr;
  }

  .money-summary-item {
    border-right: 0;
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  }

  .money-summary-item:last-child {
    border-bottom: 0;
  }
}
</style>
