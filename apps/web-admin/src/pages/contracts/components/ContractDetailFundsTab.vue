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
      <template v-if="settlementRows.length">
        <div
          v-if="isCompact"
          class="funds-mobile-cards"
        >
          <JgMobileRecordCard
            v-for="row in settlementRows"
            :key="row.id"
            :title="row.period || row.settlementNo"
            :code="row.settlementNo"
            :status-label="row.archiveStatus || row.approvalStatus"
            :status-tone="settlementMobileTone(row)"
            :amount="row.currentAmount"
            amount-label="本期结算金额"
            :facts="mobileSettlementFacts(row)"
            primary-action-label="查看详情"
            :primary-action-to="row.detailPath || `/结算管理/${encodeURIComponent(row.settlementNo)}`"
            :primary-action-new-tab="true"
          />
        </div>
        <div
          v-else
          class="jg-table-region"
        >
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="settlementTableColumns"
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
        </div>
      </template>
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
      <template v-if="paymentRows.length">
        <div
          v-if="isCompact"
          class="funds-mobile-cards"
        >
          <JgMobileRecordCard
            v-for="row in paymentRows"
            :key="row.id"
            :title="row.paymentNo"
            :code="row.settlementNo && row.settlementNo !== '-' ? `结算 ${row.settlementNo}` : undefined"
            :status-label="row.paymentStatus || row.approvalStatus"
            :status-tone="paymentMobileTone(row)"
            :amount="row.paidAmount"
            amount-label="已实付金额"
            :facts="mobilePaymentFacts(row)"
            primary-action-label="查看详情"
            :primary-action-to="row.detailPath || `/付款管理/${encodeURIComponent(row.paymentNo)}`"
            :primary-action-new-tab="true"
          />
        </div>
        <div
          v-else
          class="jg-table-region"
        >
          <t-table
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
        </div>
      </template>
      <JgResultState
        v-else
        empty-title="暂无付款记录"
        empty-description="基于生效结算创建付款申请后，将在此显示关联记录。"
      />
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { PrimaryTableCol } from "tdesign-vue-next";
import JgResultState from "../../../components/JgResultState.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  contractPaymentLedgerColumns,
  contractSettlementLedgerColumns,
  type ContractFundTimelineItem,
  type ContractPaymentLedgerRow,
  type ContractSettlementLedgerRow,
  type DetailMetaItem
} from "../contract-detail.config";

const isCompact = useCompactViewport();

function settlementMobileTone(row: ContractSettlementLedgerRow): "default" | "primary" | "warning" | "danger" | "success" {
  const text = `${row.archiveStatus} ${row.approvalStatus}`;
  if (text.includes("生效") || text.includes("已确认") || text.includes("通过")) return "success";
  if (text.includes("驳回") || text.includes("作废")) return "danger";
  if (text.includes("待") || text.includes("审批中")) return "warning";
  return "default";
}

function paymentMobileTone(row: ContractPaymentLedgerRow): "default" | "primary" | "warning" | "danger" | "success" {
  const text = `${row.paymentStatus} ${row.approvalStatus}`;
  if (text.includes("已实付") || text.includes("已付款") || text.includes("完成")) return "success";
  if (text.includes("驳回") || text.includes("作废")) return "danger";
  if (text.includes("待") || text.includes("部分") || text.includes("审批中")) return "warning";
  return "default";
}

function mobileSettlementFacts(row: ContractSettlementLedgerRow): JgMobileRecordFact[] {
  return [
    { key: "settlementDate", label: "结算日期", value: row.settlementDate || "—", mono: true },
    { key: "settlementMethod", label: "结算方式", value: row.settlementMethod || "—" },
    ...(row.deductionAmount
      ? [{ key: "deductionAmount", label: "结算扣款", value: row.deductionAmount, mono: true }]
      : []),
    ...(row.retentionWithheldAmount
      ? [
          {
            key: "retentionWithheldAmount",
            label: "质保金扣留",
            value: row.retentionWithheldAmount,
            mono: true
          }
        ]
      : []),
    ...(row.payableAmount
      ? [{ key: "payableAmount", label: "当期应付", value: row.payableAmount, mono: true }]
      : []),
    { key: "cumulativeBeforeAmount", label: "期前累计", value: row.cumulativeBeforeAmount || "—", mono: true },
    { key: "cumulativeAfterAmount", label: "期后累计", value: row.cumulativeAfterAmount || "—", mono: true },
    { key: "approvalStatus", label: "审批状态", value: row.approvalStatus || "—" },
    { key: "archiveStatus", label: "归档状态", value: row.archiveStatus || "—" }
  ];
}

function mobilePaymentFacts(row: ContractPaymentLedgerRow): JgMobileRecordFact[] {
  return [
    { key: "requestedAmount", label: "申请金额", value: row.requestedAmount || "—", mono: true },
    { key: "approvedAmount", label: "批复金额", value: row.approvedAmount || "—", mono: true },
    { key: "paymentDate", label: "实付日期", value: row.paymentDate || "—", mono: true },
    { key: "approvalStatus", label: "审批状态", value: row.approvalStatus || "—" },
    { key: "voucherStatus", label: "凭证状态", value: row.voucherStatus || "—" }
  ];
}

const props = defineProps<{
  summary: DetailMetaItem[];
  calculationNote: string;
  fundTimeline: ContractFundTimelineItem[];
  settlementRows: ContractSettlementLedgerRow[];
  paymentRows: ContractPaymentLedgerRow[];
}>();

const settlementTableColumns = computed<PrimaryTableCol<ContractSettlementLedgerRow>[]>(() => {
  const hasDeduction = props.settlementRows.some((row) => Boolean(row.deductionAmount));
  const hasRetention = props.settlementRows.some((row) => Boolean(row.retentionWithheldAmount));
  if (!hasDeduction && !hasRetention) {
    return contractSettlementLedgerColumns;
  }
  const extra: PrimaryTableCol<ContractSettlementLedgerRow>[] = [
    ...(hasDeduction
      ? [{ colKey: "deductionAmount", title: "结算扣款", width: 120, align: "right" as const }]
      : []),
    ...(hasRetention
      ? [
          { colKey: "retentionWithheldAmount", title: "质保金扣留", width: 120, align: "right" as const },
          { colKey: "payableAmount", title: "当期应付", width: 128, align: "right" as const }
        ]
      : [])
  ];
  const insertIdx = contractSettlementLedgerColumns.findIndex(
    (col) => col.colKey === "currentAmount"
  );
  if (insertIdx < 0) return [...contractSettlementLedgerColumns, ...extra];
  return [
    ...contractSettlementLedgerColumns.slice(0, insertIdx + 1),
    ...extra,
    ...contractSettlementLedgerColumns.slice(insertIdx + 1)
  ];
});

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

.funds-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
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

@media (max-width: 767px) {
  .money-summary {
    grid-template-columns: minmax(0, 1fr);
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
