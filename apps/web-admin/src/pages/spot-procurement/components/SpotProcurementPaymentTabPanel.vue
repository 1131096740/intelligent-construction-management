<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import type { SpotProcurementPaymentStatus } from "@jiangkong/shared-domain";
import { fetchProjects, type ProjectOptionReadModel } from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  fetchSpotProcurementPayments,
  type SpotPaymentListAmountSummary,
  type SpotPaymentWorkbenchView,
  type SpotProcurementPaymentListItemReadModel
} from "../../../api/spot-procurement.api";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import BusinessMobileCards from "../../../components/BusinessMobileCards.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../../components/jg-status-tag.config";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { centsTextToYuanText } from "../../../lib/money";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { openRouteInNewTab } from "../../../lib/new-tab-navigation";
import { spotPaymentTaskPresentation } from "../spot-payment-workbench.config";
import PaymentTaskQueue from "./PaymentTaskQueue.vue";

const router = useRouter();
const isCompact = useCompactViewport(767);
const loading = ref(false);
const loadError = ref("");
const projectError = ref("");
const rows = ref<SpotProcurementPaymentListItemReadModel[]>([]);
const projects = ref<ProjectOptionReadModel[]>([]);
const activeView = ref<SpotPaymentWorkbenchView>("mine");
const viewCounts = ref<Record<SpotPaymentWorkbenchView, number>>({
  mine: 0,
  all: 0,
  closed: 0
});
const amountSummary = ref<SpotPaymentListAmountSummary | null>(null);
const listMeta = ref({ maxCount: 0, truncated: false });
const currentPage = ref(1);
const pageSize = ref(20);
let latestPaymentRequestId = 0;

const filters = reactive({
  projectId: "",
  status: "" as SpotProcurementPaymentStatus | "",
  keyword: ""
});

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "付款草稿", value: "draft" },
  { label: "付款审批中", value: "approval_pending" },
  { label: "已批待付", value: "approved_pending_payment" },
  { label: "部分已付", value: "partially_paid" },
  { label: "公司付款已付", value: "paid" },
  { label: "已结清", value: "settled" },
  { label: "已退回", value: "returned" },
  { label: "草稿已放弃", value: "invalidated" },
  { label: "已作废", value: "voided" }
];

const columns = [
  { colKey: "code", title: "付款编号", width: 150, fixed: "left" as const },
  { colKey: "procurementCode", title: "采购编号", width: 150 },
  { colKey: "project", title: "项目", width: 180, ellipsis: true },
  { colKey: "payerCompanyName", title: "付款主体（我方公司）", width: 170, ellipsis: true },
  { colKey: "merchantPayee", title: "商户 / 收款对象", width: 190, ellipsis: true },
  { colKey: "handlerName", title: "经办人 / 申请人", width: 124 },
  { colKey: "approvalAmount", title: "审批金额", width: 120, align: "right" as const },
  { colKey: "paymentProgress", title: "实付 / 退款 / 剩余", width: 190, align: "right" as const },
  { colKey: "receiptInvoice", title: "发票资料", width: 140 },
  { colKey: "statusTask", title: "状态 / 当前办理人", width: 190 },
  { colKey: "updatedAt", title: "更新时间", width: 150 },
  { colKey: "operation", title: "操作", width: 90, fixed: "right" as const }
];

const projectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
]);

const hasActiveFilters = computed(() =>
  Boolean(filters.projectId || filters.status || filters.keyword.trim())
);

const pagedRows = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  return rows.value.slice(start, start + pageSize.value);
});

function money(cents: string | null | undefined) {
  if (cents === null || cents === undefined) return "待确定";
  try {
    return `¥${centsTextToYuanText(cents)}`;
  } catch {
    return "金额异常";
  }
}

function taskPresentation(row: SpotProcurementPaymentListItemReadModel) {
  return spotPaymentTaskPresentation(row.currentTask);
}

function paymentProgress(row: SpotProcurementPaymentListItemReadModel) {
  const actualPaidAmountCents = row.actualPaidAmountCents ?? row.paidAmountCents;
  const remainingAmountCents =
    row.remainingAmountCents ?? row.remainingCompanyPaymentAmountCents;
  if (actualPaidAmountCents === undefined || remainingAmountCents === undefined) {
    return "历史付款事实待迁移";
  }
  return `实付 ${money(actualPaidAmountCents)} / 退款 ${money(row.refundAmountCents ?? "0")} / 剩余 ${money(remainingAmountCents)}`;
}

function receiptInvoice(row: SpotProcurementPaymentListItemReadModel) {
  return row.invoice?.statusLabel ?? "待补发票";
}

function updatedAt(value: string) {
  return formatBeijingDateTime(value);
}

function openDetail(paymentId: string) {
  openRouteInNewTab(router, `/零星材料付款/${encodeURIComponent(paymentId)}`);
}

async function loadPayments() {
  const requestId = ++latestPaymentRequestId;
  loading.value = true;
  loadError.value = "";
  try {
    const result = await fetchSpotProcurementPayments({
      view: activeView.value,
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      keyword: filters.keyword.trim() || undefined
    });
    if (requestId !== latestPaymentRequestId) return;
    activeView.value = result.view;
    rows.value = result.items;
    currentPage.value = 1;
    viewCounts.value = result.viewCounts;
    amountSummary.value = result.amountSummary;
    listMeta.value = { maxCount: result.limit, truncated: result.truncated };
  } catch (error) {
    if (requestId !== latestPaymentRequestId) return;
    loadError.value = formatUnknownApiError(error, "零星材料付款台账读取失败");
  } finally {
    if (requestId === latestPaymentRequestId) loading.value = false;
  }
}

function changeView(view: SpotPaymentWorkbenchView) {
  if (view === activeView.value) return;
  activeView.value = view;
  rows.value = [];
  currentPage.value = 1;
  amountSummary.value = null;
  listMeta.value = { maxCount: 0, truncated: false };
  void loadPayments();
}

async function loadProjects() {
  projectError.value = "";
  try {
    projects.value = await fetchProjects();
  } catch (error) {
    projectError.value = formatUnknownApiError(error, "项目筛选选项读取失败");
  }
}

function resetFilters() {
  filters.projectId = "";
  filters.status = "";
  filters.keyword = "";
  currentPage.value = 1;
  void loadPayments();
}

function handlePageChange(pageInfo: { current: number; pageSize: number }) {
  currentPage.value = pageInfo.current;
  pageSize.value = pageInfo.pageSize;
}

const mobileRows = computed(() =>
  pagedRows.value.map((row) => ({
    id: row.id,
    title: row.merchantName ?? row.payee?.name ?? row.payeeName ?? "材料付款",
    code: row.code,
    meta: `${row.project.code} · ${row.project.name}`,
    status: row.statusLabel,
    amount: `审批金额 ${money(row.approvalAmountCents)}`,
    facts: [
      { label: "采购编号", value: row.procurement.code },
      ...(row.payerCompanyName ? [{ label: "付款主体", value: row.payerCompanyName }] : []),
      ...(row.handler?.name ? [{ label: "经办人", value: row.handler.name }] : []),
      { label: "付款进度", value: paymentProgress(row) },
      { label: "发票资料", value: receiptInvoice(row) },
      { label: "当前办理", value: row.currentTask.label }
    ],
    nextAction: taskPresentation(row).actionLabel,
    to: `/零星材料付款/${encodeURIComponent(row.id)}`
  }))
);

onMounted(() => void Promise.all([loadProjects(), loadPayments()]));
</script>

<template>
  <section class="spot-payment-tab-panel">
    <PaymentTaskQueue
      :rows="rows"
      :counts="viewCounts"
      :active-view="activeView"
      :loading="loading"
      @view-change="changeView"
      @open-detail="openDetail"
    />

    <JgFilterBar
      v-model:keyword="filters.keyword"
      filter-mode="server"
      keyword-placeholder="付款编号、采购编号、付款主体或商户"
      keyword-aria-label="付款申请关键词搜索"
      :show-search-button="true"
      :has-active-filters="hasActiveFilters"
      :loading="loading"
      @search="loadPayments"
      @reset="resetFilters"
    >
      <template #primary>
        <t-select
          v-model="filters.projectId"
          class="payment-filter-select"
          size="medium"
          clearable
          :options="projectOptions"
          placeholder="全部项目"
          aria-label="按项目筛选"
          @change="loadPayments"
        />
        <t-select
          v-model="filters.status"
          class="payment-filter-select"
          size="medium"
          :options="statusOptions"
          placeholder="全部状态"
          aria-label="按付款状态筛选"
          @change="loadPayments"
        />
      </template>
    </JgFilterBar>

    <BusinessFeedback
      v-if="projectError"
      state="info"
      title="项目筛选暂不可用"
      :description="projectError"
      action-label="重新读取"
      @action="loadProjects"
    />
    <BusinessFeedback
      v-if="loading && !rows.length"
      state="loading"
      title="正在读取零星材料付款"
      description="系统正在读取当前视图、任务和付款台账。"
    />
    <BusinessFeedback
      v-else-if="loadError"
      state="error"
      title="零星材料付款暂不可用"
      :description="loadError"
      action-label="重新加载"
      @action="loadPayments"
    />

    <section
      v-else
      class="data-panel"
      aria-labelledby="spot-payment-table-title"
    >
      <section
        v-if="amountSummary !== null"
        class="amount-summary"
        aria-label="当前真实付款金额摘要"
      >
        <div>
          <span>审批金额</span>
          <strong>{{ money(amountSummary.approvalAmountCents) }}</strong>
        </div>
        <div>
          <span>累计实付</span>
          <strong>{{ money(amountSummary.actualPaidAmountCents) }}</strong>
        </div>
        <div>
          <span>累计退款</span>
          <strong>{{ money(amountSummary.refundAmountCents) }}</strong>
        </div>
        <div>
          <span>净付金额</span>
          <strong>{{ money(amountSummary.netPaidAmountCents) }}</strong>
        </div>
      </section>
      <t-alert
        v-if="amountSummary !== null && !amountSummary.complete"
        theme="warning"
        title="汇总未覆盖全部可见记录"
        message="当前金额摘要仅涵盖系统已确认可汇总的付款记录，请以各付款详情为准。"
      />

      <header class="section-heading">
        <h2 id="spot-payment-table-title">
          付款申请
        </h2>
        <span>共 {{ rows.length }} 条（单次上限 {{ listMeta.maxCount || "—" }} 条）</span>
      </header>
      <t-alert
        v-if="listMeta.truncated"
        theme="warning"
        title="结果已截断"
        message="为保护查询性能，当前只返回可访问结果的前一部分；请缩小项目、状态或关键词范围。"
      />
      <BusinessMobileCards
        v-if="isCompact && pagedRows.length"
        :items="mobileRows"
        :loading="loading"
        @open="openDetail"
      />
      <div
        v-else-if="pagedRows.length"
        class="jg-table-region jg-table-region--wide jg-desktop-record-list"
      >
        <t-table
          row-key="id"
          size="small"
          table-layout="fixed"
          table-content-width="1864px"
          :columns="columns"
          :data="pagedRows"
          :loading="loading"
          horizontal-scroll-affixed-bottom
        >
          <template #code="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="spot_procurement_payment"
              :record-id="row.id"
              :label="row.code"
              mono
            />
          </template>
          <template #procurementCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="spot_procurement"
              :record-id="row.procurement.id"
              :label="row.procurement.code"
              mono
            />
          </template>
          <template #project="{ row }">
            {{ row.project.code }} · {{ row.project.name }}
          </template>
          <template #payerCompanyName="{ row }">
            {{ row.payerCompanyName || "待确定" }}
          </template>
          <template #merchantPayee="{ row }">
            {{ row.merchantName ?? row.payee?.name ?? row.payeeName ?? row.procurement.supplierName ?? "待填写" }}
          </template>
          <template #handlerName="{ row }">
            {{ row.handler?.name || "待确定" }}
          </template>
          <template #approvalAmount="{ row }">
            <strong class="amount-cell">{{ money(row.approvalAmountCents) }}</strong>
          </template>
          <template #paymentProgress="{ row }">
            <span class="progress-cell">{{ paymentProgress(row) }}</span>
          </template>
          <template #receiptInvoice="{ row }">
            {{ receiptInvoice(row) }}
          </template>
          <template #statusTask="{ row }">
            <JgStatusTag
              :label="`${row.statusLabel} / ${row.currentTask.label}`"
              :tone="statusSemanticToTone(taskPresentation(row).semantic)"
            />
          </template>
          <template #updatedAt="{ row }">
            {{ updatedAt(row.updatedAt) }}
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="spot_procurement_payment"
              :record-id="row.id"
              :label="taskPresentation(row).actionLabel"
            />
          </template>
        </t-table>
      </div>
      <t-empty
        v-else
        description="当前视图暂无可查看的零星材料付款申请"
      />
      <div
        v-if="rows.length > pageSize"
        class="payment-pagination"
      >
        <t-pagination
          :current="currentPage"
          :page-size="pageSize"
          :total="rows.length"
          size="small"
          :show-page-size="false"
          @change="handlePageChange"
        />
      </div>
      <t-alert
        v-if="rows.some((row) => row.voucherStatus === 'anomaly')"
        theme="error"
        title="存在凭证异常"
        message="异常付款禁止继续登记新的实际付款，请由获权财务人员先核对付款凭证事实。"
      />
    </section>
  </section>
</template>

<style scoped>
.spot-payment-tab-panel,
.data-panel {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.payment-filter-select {
  width: 180px;
}

.amount-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.amount-summary > div {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  min-width: 0;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.amount-summary span,
.section-heading > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.amount-summary strong {
  font-size: var(--jg-font-size-section-title);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.section-heading {
  display: flex;
  gap: var(--jg-space-lg);
  align-items: flex-end;
  justify-content: space-between;
}

.section-heading h2 {
  margin: 0;
}

.amount-cell {
  display: block;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.payment-pagination {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 767px) {
  .amount-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .section-heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .payment-filter-select {
    width: 100%;
  }
}
</style>
