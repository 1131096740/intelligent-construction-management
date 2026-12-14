<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchFundMovements,
  type FundMovementKind,
  type FundMovementListItem
} from "../../api/fund-movement.api";
import { centsTextToYuanText } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";

const rows = ref<FundMovementListItem[]>([]);
const selectedMovement = ref<FundMovementListItem | null>(null);
const loading = ref(false);
const isCompact = useCompactViewport();
const errorMessage = ref("");

const kindLabels: Record<FundMovementKind, string> = {
  cross_project_payment: "跨项目支付",
  same_project_company_transfer: "同项目公司持有调拨",
  temporary_project_fund_use: "临时使用项目资金",
  temporary_project_fund_return: "归还临时使用资金",
  company_advance: "公司为项目垫资",
  company_advance_recovery: "收回项目垫资",
  profit_distribution_execution: "利润分配执行"
};
const statusLabels: Record<string, string> = {
  draft: "草稿",
  submitted: "待确认",
  review_returned: "已退回",
  confirmed: "已确认"
};
const columns = [
  { colKey: "kind", title: "资金用途", width: 190 },
  { colKey: "scope", title: "项目与公司范围", minWidth: 230 },
  { colKey: "paymentAmountCents", title: "金额（元）", width: 150, align: "right" as const },
  { colKey: "legs", title: "分腿", width: 100 },
  { colKey: "repayment", title: "已有往来及归还", minWidth: 240 },
  { colKey: "status", title: "状态", width: 110 },
  { colKey: "createdAt", title: "创建时间", width: 170 }
];

function amount(value: string) {
  return `¥${centsTextToYuanText(value)}`;
}
function kindLabel(kind: string) {
  return kindLabels[kind as FundMovementKind] ?? "资金移动";
}
function statusTone(status: string) {
  return status === "confirmed" ? "success" as const : status === "review_returned" ? "warning" as const : "default" as const;
}
function dateTime(value: string) {
  return formatBeijingDateTime(value);
}
const mobileRows = computed(() => rows.value.map((row) => ({
  id: row.id,
  title: kindLabel(row.kind),
  meta: `来源项目与受益项目已冻结 · ${row.legs.length} 条项目腿`,
  status: statusLabels[row.status] ?? "待处理",
  tone: statusTone(row.status),
  amount: amount(row.paymentAmountCents),
  facts: [
    { label: "项目资金", value: amount(row.projectFundUsedCents) },
    { label: "公司垫资", value: amount(row.companyAdvanceCents) },
    { label: "创建时间", value: dateTime(row.createdAt) }
  ],
  nextAction: "查看详情"
})));
function openMovement(id: string) {
  selectedMovement.value = rows.value.find((row) => row.id === id) ?? null;
}
function loadError(error: unknown) {
  errorMessage.value = formatUnknownApiError(error, "读取资金移动工作台失败");
}
async function load() {
  loading.value = true;
  errorMessage.value = "";
  try {
    rows.value = await fetchFundMovements();
  } catch (error) {
    loadError(error);
  } finally {
    loading.value = false;
  }
}
onMounted(() => void load());
</script>

<template>
  <section class="fund-movement-page jg-responsive-ledger">
    <JgPageHeader title="跨项目挪用与垫资" />

    <section class="jg-ledger-card movement-ledger">
      <div class="jg-ledger-card__tabs movement-ledger__head">
        <h2>跨项目挪用与垫资台账</h2>
        <details class="movement-rules-toggle">
          <summary>办理说明</summary>
          <p>每条资金移动按项目分腿形成经营事实；确认前会重新核验分腿、往来、余额和职责分离，本页不直接执行付款。</p>
        </details>
      </div>

      <JgResultState
        :loading="loading"
        :has-results="rows.length > 0"
        :error="errorMessage"
        empty-title="暂无资金移动"
        empty-description="资金移动由受控来源流程产生，本页不创建银行付款事实。"
        @retry="load"
      >
        <div v-if="!isCompact" class="jg-table-region jg-table-region--wide jg-desktop-record-list">
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="columns"
            :data="rows"
            :loading="loading"
            :scroll="{ x: 980 }"
            horizontal-scroll-affixed-bottom
          >
            <template #kind="{ row }">
              {{ kindLabel(row.kind) }}
            </template>
            <template #scope="{ row }">
              来源项目与受益项目已冻结（{{ row.legs.length }} 条项目腿）
            </template>
            <template #paymentAmountCents="{ row }">
              <span class="movement-amount">{{ amount(row.paymentAmountCents) }}</span>
            </template>
            <template #legs="{ row }">
              {{ row.legs.length }} 条项目腿
            </template>
            <template #repayment="{row}"><p v-for="debt in row.repaymentBalances??[]" :key="debt.originalId" class="movement-repayment">未清 {{ amount(debt.remainingCents) }} · 可申请 {{ amount(debt.availableCents) }} <JgBusinessRecordLink class="movement-link" :to="{path:'/公司互转台账',query:{originalFundMovementRelationshipId:debt.originalId}}" label="申请归还" :new-tab="true" /></p></template>
            <template #status="{ row }">
              <JgStatusTag :label='statusLabels[row.status] ?? "待处理"' :tone="statusTone(row.status)" />
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(row.createdAt) }}</span>
            </template>
          </t-table>
        </div>
        <div v-else class="movement-mobile-wrap">
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMovement"
          />
        </div>
      </JgResultState>

      <footer
        v-if="rows.length"
        class="jg-ledger-card__footer"
      >
        <span>共 {{ rows.length }} 条资金移动记录</span>
      </footer>
    </section>
    <t-dialog
      v-if="selectedMovement"
      :visible="true"
      :header="kindLabel(selectedMovement.kind)"
      :footer="false"
      @close="selectedMovement = null"
    >
      <dl class="fund-movement-page__facts">
        <div><dt>状态</dt><dd>{{ statusLabels[selectedMovement.status] ?? "待处理" }}</dd></div>
        <div><dt>移动金额</dt><dd>{{ amount(selectedMovement.paymentAmountCents) }}</dd></div>
        <div><dt>项目资金</dt><dd>{{ amount(selectedMovement.projectFundUsedCents) }}</dd></div>
        <div><dt>公司垫资</dt><dd>{{ amount(selectedMovement.companyAdvanceCents) }}</dd></div>
        <div><dt>项目范围</dt><dd>来源与受益项目已冻结 · {{ selectedMovement.legs.length }} 条项目腿</dd></div>
      </dl>
      <p
        v-for="debt in selectedMovement.repaymentBalances ?? []"
        :key="debt.originalId"
      >
        未清 {{ amount(debt.remainingCents) }} · 可申请 {{ amount(debt.availableCents) }}
        <JgBusinessRecordLink
          :new-tab="true"
          :to="{ path: '/公司互转台账', query: { originalFundMovementRelationshipId: debt.originalId } }"
          label="申请归还"
        />
      </p>
    </t-dialog>
  </section>
</template>

<style scoped>
.fund-movement-page { display: grid; gap: var(--jg-space-md); min-width: 0; }
.movement-ledger__head { justify-content: space-between; flex-wrap: wrap; min-height: 44px; gap: var(--jg-space-sm); }
.movement-ledger__head h2 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.movement-rules-toggle { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.movement-rules-toggle summary { cursor: pointer; user-select: none; }
.movement-rules-toggle p { margin: var(--jg-space-xs) 0 var(--jg-space-sm); padding: var(--jg-space-xs) var(--jg-space-sm); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); }
.movement-ledger :deep(.t-table th) { background: var(--jg-color-bg-muted); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); }
.movement-ledger :deep(.t-table td) { font-size: var(--jg-font-size-body); }
.movement-amount { font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; color: var(--jg-color-text-primary); }
.movement-repayment { margin: 0; font-size: var(--jg-font-size-meta); }
.movement-link { color: var(--jg-color-brand); }
.movement-mobile-wrap { display: none; }
.fund-movement-page__facts { display: grid; gap: var(--jg-space-sm); margin: 0; }
.fund-movement-page__facts div { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--jg-space-sm); }
.fund-movement-page__facts dt { color: var(--jg-color-text-tertiary); }
.fund-movement-page__facts dd { margin: 0; overflow-wrap: anywhere; }
@media (max-width: 767px) { .movement-mobile-wrap { display: block; padding: var(--jg-space-sm); } }
</style>
