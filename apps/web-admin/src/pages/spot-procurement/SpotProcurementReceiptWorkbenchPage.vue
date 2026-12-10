<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { fetchSpotProcurements, type SpotProcurementListItemReadModel, type SpotProcurementReceiptSummaryReadModel } from "../../api/spot-procurement.api";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { centsTextToYuanText } from "../../lib/money";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import ProcurementBusinessNav from "./components/ProcurementBusinessNav.vue";

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport(720);
const rows = ref<SpotProcurementListItemReadModel[]>([]);
const loading = ref(true);
const error = ref("");
const listMeta = ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
const lifecycleOptions = [
  { label: "全部收货记录", value: "" },
  { label: "尚未办结", value: "approved_in_progress" },
  { label: "已办结", value: "closed" }
];
const columns = [
  { colKey: "code", title: "采购/付款编号", width: 150 },
  { colKey: "projectName", title: "项目", width: 140 },
  { colKey: "materialSummary", title: "材料摘要", minWidth: 220 },
  { colKey: "actualPaidText", title: "已付金额", width: 120 },
  { colKey: "approvedQuantitySummary", title: "批准数量", minWidth: 150 },
  { colKey: "receiptResponsible", title: "收货责任人/受托人", minWidth: 180 },
  { colKey: "receiptStatus", title: "状态", width: 120 },
  { colKey: "updatedAtText", title: "更新时间", width: 150 },
  { colKey: "operation", title: "操作", width: 140 }
];
const status = computed(() => (
  route.query.status === "approved_in_progress" || route.query.status === "closed" ? route.query.status : ""
));
const currentPage = computed(() => {
  const page = Number(route.query.page);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
});
const ledgerQuery = (page: number, selectedStatus: string) => ({
  status: selectedStatus || undefined,
  page: page > 1 ? String(page) : undefined
});
const detailLocation = (id: string) => ({
  path: `/零星采购收货/${encodeURIComponent(id)}`,
  query: ledgerQuery(currentPage.value, status.value)
});

const tableRows = computed(() => rows.value.map((row) => {
  const receipt = row.receipt as SpotProcurementReceiptSummaryReadModel;
  const workbench = row.receiptWorkbench;
  return {
    ...row,
    projectName: row.project.name,
    materialSummary: workbench.materialSummary,
    actualPaidText: workbench.actualPaidAmountCents === null ? "待读取" : `¥${centsTextToYuanText(workbench.actualPaidAmountCents)}`,
    approvedQuantitySummary: workbench.approvedQuantitySummary,
    receiptResponsible: workbench.receiptDelegate
      ? `${workbench.receiptResponsible.name}（委托：${workbench.receiptDelegate.name}）`
      : workbench.receiptResponsible.name,
    updatedAtText: workbench.updatedAt.replace("T", " ").slice(0, 16),
    paymentStatus: row.payment.statusLabel ?? "付款事实待读取",
    receiptStatus: row.status === "closed" ? "已办结" : receipt.statusLabel
  };
}));
const mobileRows = computed(() => tableRows.value.map((row) => ({
  id: row.id,
  title: row.materialSummary,
  code: row.code,
  meta: row.projectName,
  status: row.receiptStatus,
  amount: `已实付 ${row.actualPaidText}`,
  facts: [
    { label: "批准数量", value: row.approvedQuantitySummary },
    { label: "收货责任", value: row.receiptResponsible },
    { label: "付款状态", value: row.paymentStatus },
    { label: "更新时间", value: row.updatedAtText }
  ],
  nextAction: "查看历史收货",
  to: detailLocation(row.id)
})));

let latestRequest = 0;
async function load() {
  const request = ++latestRequest;
  loading.value = true;
  error.value = "";
  try {
    const result = await fetchSpotProcurements({
      surface: "receipt",
      view: "active",
      status: status.value || undefined,
      page: currentPage.value,
      pageSize: listMeta.value.pageSize
    });
    if (request !== latestRequest) return;
    rows.value = result.items;
    listMeta.value = result.pagination;
  } catch (cause) {
    if (request === latestRequest) error.value = cause instanceof Error ? cause.message : "读取收货工作台失败";
  } finally {
    if (request === latestRequest) loading.value = false;
  }
}

function updateLedger(page: number, selectedStatus: string) {
  void router.replace({ query: ledgerQuery(page, selectedStatus) });
}

watch([currentPage, status], load, { immediate: true });
</script>

<template>
  <JgWorkbenchShell
    title="零星采购工作台"
  >
    <section
      class="jg-ledger-card receipt-ledger"
      aria-labelledby="receipt-ledger-heading"
    >
      <div class="jg-ledger-card__tabs receipt-ledger__head">
        <ProcurementBusinessNav />
        <h2
          id="receipt-ledger-heading"
          class="sr-only"
        >
          历史收货台账
        </h2>
        <label class="receipt-ledger__filter">
          <span>记录状态</span>
          <t-select
            :value="status"
            :options="lifecycleOptions"
            @change="updateLedger(1, String($event ?? ''))"
          />
        </label>
      </div>

      <JgResultState
        :loading="loading"
        :error="error"
        :has-results="!error && tableRows.length > 0"
        empty-title="当前条件下没有收货记录"
        @retry="load"
      >
        <div v-if="!isCompact" class="jg-table-region jg-table-region--wide jg-desktop-record-list">
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="columns"
            :data="tableRows"
            :loading="loading"
          >
            <template #code="{ row }">
              <JgBusinessRecordLink
                :to="detailLocation(row.id)"
                :label="row.code"
                mono
              />
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                class="receipt-ledger__link"
                :to="detailLocation(row.id)"
                label="查看"
              />
            </template>
          </t-table>
        </div>
        <div v-else class="receipt-ledger__mobile">
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openRouteInNewTab(router, detailLocation($event))"
          />
        </div>
      </JgResultState>

      <footer class="jg-ledger-card__footer receipt-ledger__pagination">
        <span>共 {{ listMeta.total }} 条 · 第 {{ listMeta.page }} 页</span>
        <t-pagination
          v-if="listMeta.total > listMeta.pageSize"
          size="small"
          :current="listMeta.page"
          :page-size="listMeta.pageSize"
          :total="listMeta.total"
          :show-total="false"
          :show-page-size="false"
          @current-change="updateLedger($event, status)"
        />
      </footer>
    </section>
  </JgWorkbenchShell>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.receipt-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.receipt-ledger__filter {
  display: flex;
  align-items: center;
  max-width: 100%;
  gap: var(--jg-space-sm);
}

.receipt-ledger__filter span,
.receipt-ledger__pagination span {
  flex-shrink: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.receipt-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.receipt-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.receipt-ledger__link {
  color: var(--jg-color-brand);
}

.receipt-ledger__mobile {
  display: none;
}

.receipt-ledger__pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 720px) {
  .receipt-ledger__filter {
    width: 100%;
    padding-bottom: var(--jg-space-sm);
  }
  .receipt-ledger__mobile {
    display: block;
    padding: var(--jg-space-sm);
  }
}
</style>
