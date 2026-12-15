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
import JgResultState from "../../../components/JgResultState.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../../components/jg-status-tag.config";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { centsTextToYuanText } from "../../../lib/money";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { LEDGER_STICKY_HEADER_AFFIX } from "../../../lib/ledger-totals";
import { openRouteInNewTab } from "../../../lib/new-tab-navigation";
import {
  resolveSpotPaymentMerchantPayeeDisplay,
  spotPaymentStatusSemantic,
  spotPaymentTaskPresentation
} from "../spot-payment-workbench.config";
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
  { colKey: "merchantPayee", title: "商户 / 收款对象", width: 210 },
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

const totalPages = computed(() =>
  Math.max(1, Math.ceil(rows.value.length / pageSize.value))
);

const hasVoucherAnomaly = computed(() =>
  rows.value.some((row) => row.voucherStatus === "anomaly")
);

const hasBanners = computed(() =>
  Boolean(
    projectError.value ||
    (amountSummary.value !== null && !amountSummary.value.complete) ||
    listMeta.value.truncated ||
    hasVoucherAnomaly.value
  )
);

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
  pagedRows.value.map((row) => {
    const merchantPayee = resolveSpotPaymentMerchantPayeeDisplay(row, "材料付款");
    return {
      id: row.id,
      title: merchantPayee.primary,
      code: row.code,
      meta: `${row.project.code} · ${row.project.name}`,
      status: row.statusLabel,
      tone: statusSemanticToTone(spotPaymentStatusSemantic(row.status)),
      amount: `审批金额 ${money(row.approvalAmountCents)}`,
      facts: [
        ...(merchantPayee.merchantSubtext ? [{ label: "关联商户", value: merchantPayee.merchantSubtext }] : []),
        { label: "采购编号", value: row.procurement.code },
        ...(row.payerCompanyName ? [{ label: "付款主体", value: row.payerCompanyName }] : []),
        ...(row.handler?.name ? [{ label: "经办人", value: row.handler.name }] : []),
        { label: "付款进度", value: paymentProgress(row) },
        { label: "发票资料", value: receiptInvoice(row) },
        { label: "当前办理", value: row.currentTask.label }
      ],
      nextAction: taskPresentation(row).actionLabel,
      to: `/零星材料付款/${encodeURIComponent(row.id)}`
    };
  })
);

onMounted(() => void Promise.all([loadProjects(), loadPayments()]));
</script>

<template>
  <section
    class="spot-payment-tab-panel"
    aria-labelledby="spot-payment-table-title"
  >
    <h2
      id="spot-payment-table-title"
      class="sr-only"
    >
      付款申请
    </h2>

    <PaymentTaskQueue
      :rows="rows"
      :counts="viewCounts"
      :active-view="activeView"
      :loading="loading"
      @view-change="changeView"
      @open-detail="openDetail"
    >
      <template #summary>
        <div
          v-if="amountSummary !== null"
          class="payment-metrics-inline"
          aria-label="当前真实付款金额摘要"
        >
          <span class="payment-metric-chip">
            <span>审批金额</span>
            <strong>{{ money(amountSummary.approvalAmountCents) }}</strong>
          </span>
          <span class="payment-metric-chip">
            <span>累计实付</span>
            <strong>{{ money(amountSummary.actualPaidAmountCents) }}</strong>
          </span>
          <span class="payment-metric-chip">
            <span>累计退款</span>
            <strong>{{ money(amountSummary.refundAmountCents) }}</strong>
          </span>
          <span class="payment-metric-chip">
            <span>净付金额</span>
            <strong class="tone-primary">{{ money(amountSummary.netPaidAmountCents) }}</strong>
          </span>
        </div>
      </template>
    </PaymentTaskQueue>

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

    <div
      v-if="hasBanners"
      class="payment-banners"
    >
      <BusinessFeedback
        v-if="projectError"
        state="info"
        title="项目筛选暂不可用"
        :description="projectError"
        action-label="重新读取"
        @action="loadProjects"
      />
      <t-alert
        v-if="amountSummary !== null && !amountSummary.complete"
        theme="warning"
        title="汇总未覆盖全部可见记录"
        message="当前金额摘要仅涵盖系统已确认可汇总的付款记录，请以各付款详情为准。"
      />
      <t-alert
        v-if="listMeta.truncated"
        theme="warning"
        title="结果已截断"
        message="为保护查询性能，当前只返回可访问结果的前一部分；请缩小项目、状态或关键词范围。"
      />
      <t-alert
        v-if="hasVoucherAnomaly"
        theme="error"
        title="存在凭证异常"
        message="异常付款禁止继续登记新的实际付款，请由获权财务人员先核对付款凭证事实。"
      />
    </div>

    <JgResultState
      :loading="loading"
      :has-results="pagedRows.length > 0"
      :error="loadError"
      empty-title="当前视图暂无可查看的零星材料付款申请"
      empty-description="可切换上方办理视图，或调整项目、状态与关键词筛选条件。"
      @retry="loadPayments"
    >
      <div
        v-if="isCompact"
        class="jg-mobile-record-list payment-mobile-wrap"
      >
        <BusinessMobileCards
          :items="mobileRows"
          :loading="loading"
          @open="openDetail"
        />
      </div>
      <div
        v-else
        class="jg-table-region jg-table-region--wide jg-desktop-record-list jg-ledger-card__table"
      >
        <t-table
          row-key="id"
          size="small"
          table-layout="fixed"
          table-content-width="1864px"
          :columns="columns"
          :data="pagedRows"
          :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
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
            <div class="payment-payee-cell">
              <span class="payment-payee-cell__primary">{{ resolveSpotPaymentMerchantPayeeDisplay(row).primary }}</span>
              <span
                v-if="resolveSpotPaymentMerchantPayeeDisplay(row).merchantSubtext"
                class="payment-payee-cell__sub"
              >
                商户：{{ resolveSpotPaymentMerchantPayeeDisplay(row).merchantSubtext }}
              </span>
            </div>
          </template>
          <template #handlerName="{ row }">
            {{ row.handler?.name || "待确定" }}
          </template>
          <template #approvalAmount="{ row }">
            <span class="payment-amount payment-amount--strong">{{ money(row.approvalAmountCents) }}</span>
          </template>
          <template #paymentProgress="{ row }">
            <span class="payment-progress">{{ paymentProgress(row) }}</span>
          </template>
          <template #receiptInvoice="{ row }">
            {{ receiptInvoice(row) }}
          </template>
          <template #statusTask="{ row }">
            <div class="payment-status-cell">
              <JgStatusTag
                :label="row.statusLabel"
                :tone="statusSemanticToTone(spotPaymentStatusSemantic(row.status))"
              />
              <span class="payment-status-cell__task">{{ row.currentTask.label }}</span>
            </div>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ updatedAt(row.updatedAt) }}</span>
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
    </JgResultState>

    <footer class="jg-ledger-card__footer payment-ledger-footer">
      <span>
        共 {{ rows.length }} 条 · 第 {{ currentPage }} / {{ totalPages }} 页<template v-if="listMeta.maxCount">（单次上限 {{ listMeta.maxCount }} 条）</template>
      </span>
      <t-pagination
        v-if="rows.length > pageSize"
        :current="currentPage"
        :page-size="pageSize"
        :total="rows.length"
        size="small"
        :show-page-size="false"
        @change="handlePageChange"
      />
    </footer>
  </section>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.spot-payment-tab-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.payment-metrics-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.payment-metric-chip {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

.payment-metric-chip strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.payment-metric-chip strong.tone-primary {
  color: var(--jg-color-brand);
}

.payment-filter-select {
  width: 180px;
}

.payment-banners {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.payment-mobile-wrap {
  padding: var(--jg-space-sm);
}

.payment-amount {
  display: block;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-secondary);
}

.payment-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.payment-progress {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-status-cell {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: start;
}

.payment-status-cell__task {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-payee-cell {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-payee-cell__primary {
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.payment-payee-cell__sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.payment-ledger-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .payment-filter-select {
    width: 100%;
  }

  .payment-banners {
    padding: var(--jg-space-sm) var(--jg-space-md);
  }
}
</style>
