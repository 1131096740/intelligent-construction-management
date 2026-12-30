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
            :theme="versionStatusTagTheme(version.status)"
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
      <div
        v-if="!isMobile && paymentTermStages.length"
        class="jg-table-region jg-table-region--standard jg-desktop-record-list"
      >
        <t-table
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="displayPaymentTermColumns"
          :data="paymentTermStages"
        />
      </div>
      <div
        v-else-if="isMobile && paymentTermStages.length"
        class="payment-term-mobile-cards jg-mobile-record-list"
      >
        <article
          v-for="stage in paymentTermStages"
          :key="stage.id"
          class="payment-term-mobile-card"
        >
          <header class="payment-term-mobile-card__head">
            <div class="payment-term-mobile-card__title">
              <strong>{{ stage.version }}</strong>
              <t-tag
                size="small"
                variant="light"
                theme="default"
              >
                {{ stage.status }}
              </t-tag>
            </div>
            <strong class="payment-term-mobile-card__ratio">{{ stage.ratio }}</strong>
          </header>
          <dl class="payment-term-mobile-card__facts">
            <div>
              <dt>适用合同版本</dt>
              <dd>{{ stage.contractVersion }}</dd>
            </div>
            <div>
              <dt>计算依据</dt>
              <dd>{{ stage.basis }}</dd>
            </div>
            <div>
              <dt>账期</dt>
              <dd>{{ stage.accountPeriod }}</dd>
            </div>
            <div class="payment-term-mobile-card__wide">
              <dt>触发事件</dt>
              <dd>{{ stage.triggerEvent }}</dd>
            </div>
          </dl>
        </article>
      </div>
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
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  contractPaymentTermColumns,
  type PaymentTermStage
} from "../contract-detail.config";

const isMobile = useCompactViewport();

const displayPaymentTermColumns = computed(() =>
  contractPaymentTermColumns.filter((column) => column.colKey !== "operation")
);

function versionStatusTagTheme(status: string): "success" | "warning" | "danger" | "default" {
  if (status === "effective") return "success";
  if (status === "superseded" || status === "abandoned" || status === "withdrawn") return "default";
  if (status === "voided" || status === "approval_rejected" || status === "rejected") return "danger";
  return "warning";
}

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

.payment-term-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  min-width: 0;
}

.payment-term-mobile-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}

.payment-term-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.payment-term-mobile-card__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.payment-term-mobile-card__ratio {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}

.payment-term-mobile-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.payment-term-mobile-card__facts > div {
  min-width: 0;
}

.payment-term-mobile-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-term-mobile-card__facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.payment-term-mobile-card__wide {
  grid-column: 1 / -1;
}
</style>
