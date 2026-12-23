<template>
  <section
    class="tab-content"
    aria-label="合同版本与条款"
  >
    <section class="content-panel">
      <header class="section-heading">
        <div>
          <h2>合同补充与变更记录</h2>
          <p>补充协议归档生效后替代旧协议，历史结算和付款仍保留当时的合同依据。</p>
        </div>
      </header>
      <div
        v-if="versions.length"
        class="version-history"
      >
        <div
          v-for="version in versions"
          :key="version.versionNo"
          class="version-history-row"
        >
          <div>
            <strong>{{ version.versionLabel }}</strong>
            <span>{{ version.reasonText }}</span>
          </div>
          <t-tag
            :theme="version.status === 'effective' ? 'success' : version.status === 'superseded' ? 'default' : 'warning'"
            variant="light"
          >
            {{ version.statusLabel }}
          </t-tag>
          <span>审批：{{ version.approvalRouteText }}</span>
          <span>{{ version.archiveEffectText }}</span>
        </div>
      </div>
      <JgResultState
        v-else
        empty-title="暂无版本历史"
        empty-description="合同产生新变更版本后，将在此显示版本替代关系。"
      />
    </section>

    <section class="content-panel table-panel">
      <header class="section-heading">
        <div>
          <h2>合同付款约定</h2>
          <p>付款阶段、比例、账期和触发事件随对应合同版本确定，不在本页重算。</p>
        </div>
      </header>
      <t-table
        v-if="paymentTermStages.length"
        row-key="id"
        size="small"
        table-layout="fixed"
        :columns="displayPaymentTermColumns"
        :data="paymentTermStages"
      />
      <JgResultState
        v-else
        empty-title="暂无付款约定"
        empty-description="合同录入并保存付款阶段后，将在此展示对应的付款约定。"
      />
    </section>

    <BusinessFeedback
      v-if="notice"
      state="info"
      title="条款位置"
      :description="notice"
    />
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgResultState from "../../../components/JgResultState.vue";
import {
  contractPaymentTermColumns,
  type PaymentTermStage
} from "../contract-detail.config";

const displayPaymentTermColumns = computed(() =>
  contractPaymentTermColumns.filter((column) => column.colKey !== "operation")
);

export interface ContractVersionHistoryItem {
  versionNo: number;
  versionLabel: string;
  reasonText: string;
  status: string;
  statusLabel: string;
  approvalRouteText: string;
  archiveEffectText: string;
}

defineProps<{
  versions: ContractVersionHistoryItem[];
  paymentTermStages: PaymentTermStage[];
  notice: string;
}>();

defineEmits<{
  "show-notice": [message: string];
}>();
</script>

<style scoped>
.version-history {
  display: grid;
  gap: var(--jg-space-sm);
}

.version-history-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) minmax(0, 1.4fr);
  align-items: center;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.version-history-row:last-child {
  border-bottom: 0;
}

.version-history-row div {
  display: grid;
  gap: var(--jg-space-xs);
}

.version-history-row span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 960px) {
  .version-history-row {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 767px) {
  .version-history-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
