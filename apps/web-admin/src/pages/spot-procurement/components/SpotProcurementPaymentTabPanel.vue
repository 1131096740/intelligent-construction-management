<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import type { SpotProcurementPaymentStatus } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../../auth/auth.store";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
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
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgPendingHandlerCell from "../../../components/JgPendingHandlerCell.vue";
import { appendUpcomingTurnMobileText } from "../../../components/jg-pending-handler.helpers";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import JgResultState from "../../../components/JgResultState.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../../components/jg-status-tag.config";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { centsTextToYuanText } from "../../../lib/money";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { sanitizeLedgerDisplayText } from "../../../lib/ledger-plain-text";
import {
  isFinanceAccountantOnly,
  resolveEffectiveRoleKeys
} from "../../../lib/payment-execution-role";
import {
  paymentTaskRoute,
  resolveSpotPaymentMerchantPayeeDisplay,
  spotPaymentStatusSemantic,
  spotPaymentTaskPresentation
} from "../spot-payment-workbench.config";
import PaymentTaskQueue from "./PaymentTaskQueue.vue";

const router = useRouter();
const auth = useAuthStore();
const isAccountantReadonly = computed(() =>
  isFinanceAccountantOnly(resolveEffectiveRoleKeys(auth.user))
);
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

const DEFAULT_SPOT_PAYMENT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const PAYMENT_COLUMNS: JgLedgerColumnDefinition<SpotProcurementPaymentListItemReadModel>[] = [
  { key: "code", label: "付款编号", required: true, fixed: "left", defaultWidth: 164, minWidth: 144, cellRole: "code", sortable: true },
  { key: "procurementCode", label: "采购编号", defaultVisible: true, defaultWidth: 164, minWidth: 144, cellRole: "code" },
  { key: "procurementSummary", label: "采购材料 / 付款事由", defaultVisible: true, defaultWidth: 260, minWidth: 180, cellRole: "summary" },
  { key: "project", label: "项目", defaultVisible: true, defaultWidth: 200, minWidth: 160, cellRole: "full-name" },
  { key: "merchantPayee", label: "商户 / 收款对象", defaultVisible: true, defaultWidth: 210, minWidth: 160, cellRole: "full-name" },
  { key: "approvalAmount", label: "审批金额", defaultVisible: true, defaultWidth: 136, minWidth: 116, cellRole: "money", sortable: true },
  { key: "paymentProgress", label: "实付 / 退款 / 剩余", defaultVisible: true, defaultWidth: 196, minWidth: 168, cellRole: "full-name" },
  { key: "statusTask", label: "状态 / 当前待办人", defaultVisible: true, defaultWidth: 196, minWidth: 152, cellRole: "full-name" },
  { key: "createdAt", label: "提交时间", defaultVisible: true, defaultWidth: 160, minWidth: 144, cellRole: "time", sortable: true },
  { key: "payerCompanyName", label: "付款主体（我方公司）", defaultVisible: false, defaultWidth: 190, minWidth: 150, cellRole: "full-name" },
  { key: "handlerName", label: "经办人 / 申请人", defaultVisible: false, defaultWidth: 130, minWidth: 108, cellRole: "full-name" },
  { key: "receiptInvoice", label: "发票资料", defaultVisible: false, defaultWidth: 140, minWidth: 110, cellRole: "short" },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 160, minWidth: 144, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 112, minWidth: 96, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<SpotProcurementPaymentListItemReadModel>({
  pageId: "spot-procurement-payment-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: PAYMENT_COLUMNS,
  defaultSort: DEFAULT_SPOT_PAYMENT_SORT
});

const tableSort = tablePrefs.sort;
let lastEffectiveSort: PersonalTableSort = tableSort.value
  ? { ...tableSort.value }
  : { ...DEFAULT_SPOT_PAYMENT_SORT };

function parseSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const candidate = Array.isArray(context) ? context[0] : context;
  if (!candidate || typeof candidate !== "object" || !("sortBy" in candidate)) return null;
  if (typeof candidate.sortBy !== "string" || !candidate.sortBy) return null;
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

function resolveNextSpotPaymentSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_SPOT_PAYMENT_SORT;
  if (prev.key === DEFAULT_SPOT_PAYMENT_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_SPOT_PAYMENT_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_SPOT_PAYMENT_SORT };
}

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

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : 0;
}

function parseAmountBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

const sortedRows = computed(() => {
  const activeSort = tableSort.value;
  if (!activeSort) return rows.value;
  const direction = activeSort.direction === "asc" ? 1 : -1;
  return [...rows.value].sort((a, b) => {
    if (activeSort.key === "approvalAmount") {
      const left = parseAmountBigInt(a.approvalAmountCents);
      const right = parseAmountBigInt(b.approvalAmountCents);
      if (left !== right) return left < right ? -direction : direction;
    } else if (activeSort.key === "createdAt") {
      const diff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
      if (diff !== 0) return diff * direction;
    } else if (activeSort.key === "updatedAt") {
      const diff = parseTimestamp(a.updatedAt) - parseTimestamp(b.updatedAt);
      if (diff !== 0) return diff * direction;
    } else if (activeSort.key === "code") {
      const cmp = a.code.localeCompare(b.code, "zh-CN");
      if (cmp !== 0) return cmp * direction;
    }
    const fallback = parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt);
    if (fallback !== 0) return fallback;
    return b.code.localeCompare(a.code, "zh-CN");
  });
});

const pagedRows = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  return sortedRows.value.slice(start, start + pageSize.value);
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

function normalizeTaskForActor(row: SpotProcurementPaymentListItemReadModel) {
  if (isAccountantReadonly.value && paymentTaskRoute(row.currentTask.key) === "payer") {
    return {
      ...row.currentTask,
      key: "view_only" as const,
      enabled: true,
      scope: "none" as const,
      priority: 0 as const,
      label: "查看详情",
      hint: "当前为会计只读查账视图，付款主体由经办/出纳/主管维护。"
    };
  }
  return row.currentTask;
}

const queueRows = computed<SpotProcurementPaymentListItemReadModel[]>(() =>
  isAccountantReadonly.value
    ? rows.value.map((row) =>
        paymentTaskRoute(row.currentTask.key) === "payer"
          ? { ...row, currentTask: normalizeTaskForActor(row) }
          : row
      )
    : rows.value
);

function taskPresentation(row: SpotProcurementPaymentListItemReadModel) {
  return spotPaymentTaskPresentation(normalizeTaskForActor(row));
}

function paymentMatterSummary(row: SpotProcurementPaymentListItemReadModel): string {
  const direct = typeof row.procurementSummary === "string" ? row.procurementSummary.trim() : "";
  if (direct) return direct;
  const material = typeof row.procurement.materialSummary === "string" ? row.procurement.materialSummary.trim() : "";
  const reason = typeof row.procurement.reason === "string" ? row.procurement.reason.trim() : "";
  if (material && reason) return `${material}（${reason}）`;
  return material || reason || "";
}

function paymentProgressBreakdown(row: SpotProcurementPaymentListItemReadModel): {
  actualPaid: string;
  refund: string;
  remaining: string;
  hasRefund: boolean;
} | null {
  const actualPaidAmountCents = row.actualPaidAmountCents ?? row.paidAmountCents;
  const remainingAmountCents =
    row.remainingAmountCents ?? row.remainingCompanyPaymentAmountCents;
  if (actualPaidAmountCents === undefined || remainingAmountCents === undefined) {
    return null;
  }
  const refundCents = row.refundAmountCents ?? "0";
  return {
    actualPaid: money(actualPaidAmountCents),
    refund: money(refundCents),
    remaining: money(remainingAmountCents),
    hasRefund: parseAmountBigInt(refundCents) > 0n
  };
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

function formatDateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value, { emptyText: "—" });
}

function sortQueryParam(): string | undefined {
  const activeSort = tableSort.value;
  if (!activeSort) return undefined;
  const field = activeSort.key === "approvalAmount" ? "approvalAmountCents" : activeSort.key;
  return `${field}:${activeSort.direction}`;
}

function openDetail(paymentId: string) {
  void router.push(`/零星材料付款/${encodeURIComponent(paymentId)}`);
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
      keyword: filters.keyword.trim() || undefined,
      sort: sortQueryParam()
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
  tablePrefs.setSort({ ...DEFAULT_SPOT_PAYMENT_SORT });
  lastEffectiveSort = { ...DEFAULT_SPOT_PAYMENT_SORT };
  currentPage.value = 1;
  void loadPayments();
}

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSpotPaymentSort(parseSortContext(context), lastEffectiveSort);
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_PAYMENT_SORT };
  currentPage.value = 1;
  void loadPayments();
}

function onResetPreferences() {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_PAYMENT_SORT };
  currentPage.value = 1;
  void loadPayments();
}

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_PAYMENT_SORT };
});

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
        ...(paymentMatterSummary(row) ? [{ label: "采购材料 / 事由", value: paymentMatterSummary(row) }] : []),
        ...(merchantPayee.merchantSubtext ? [{ label: "关联商户", value: merchantPayee.merchantSubtext }] : []),
        { label: "采购编号", value: row.procurement.code },
        ...(row.payerCompanyName ? [{ label: "付款主体", value: row.payerCompanyName }] : []),
        ...(row.handler?.name ? [{ label: "经办人", value: row.handler.name }] : []),
        { label: "付款进度", value: paymentProgress(row) },
        { label: "发票资料", value: receiptInvoice(row) },
        {
          label: "当前待办人",
          value: appendUpcomingTurnMobileText(
            row.currentHandlerNames?.length
              ? row.currentHandlerNames.join(row.currentHandlerMode === "any" ? " / " : "、")
              : sanitizeLedgerDisplayText(row.currentTask.label, "—"),
            {
              myApprovalTurnState: row.myApprovalTurnState ?? row.approval?.myApprovalTurnState,
              nodesAheadCount: row.nodesAheadCount ?? row.approval?.nodesAheadCount,
              myUpcomingNodeName: row.myUpcomingNodeName ?? row.approval?.myUpcomingNodeName
            }
          )
        }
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
      :rows="queueRows"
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
        class="jg-desktop-record-list jg-ledger-card__table"
      >
        <JgLedgerTable
          scroll-mode="viewport"
          row-key="id"
          size="small"
          table-width-mode="wide"
          :preferences="tablePrefs"
          :data="pagedRows"
          :loading="loading"
          @sort-change="onSortChange"
          @reset-preferences="onResetPreferences"
        >
          <template #toolbar-left>
            <span class="payment-table-count">
              共 {{ rows.length }} 条 · 第 {{ currentPage }} / {{ totalPages }} 页
            </span>
          </template>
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
          <template #procurementSummary="{ row }">
            <JgLedgerSummaryCell :text="paymentMatterSummary(row)" />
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
            <div
              v-if="paymentProgressBreakdown(row)"
              class="payment-progress-stack"
              :title="paymentProgress(row)"
            >
              <div class="payment-progress-line">
                <span class="payment-progress-line__label">实付</span>
                <span class="payment-progress-line__value">{{ paymentProgressBreakdown(row)!.actualPaid }}</span>
              </div>
              <div
                v-if="paymentProgressBreakdown(row)!.hasRefund"
                class="payment-progress-line payment-progress-line--refund"
              >
                <span class="payment-progress-line__label">退款</span>
                <span class="payment-progress-line__value">{{ paymentProgressBreakdown(row)!.refund }}</span>
              </div>
              <div class="payment-progress-line">
                <span class="payment-progress-line__label">剩余</span>
                <span class="payment-progress-line__value payment-progress-line__value--strong">{{ paymentProgressBreakdown(row)!.remaining }}</span>
              </div>
            </div>
            <span
              v-else
              class="payment-progress"
            >{{ paymentProgress(row) }}</span>
          </template>
          <template #receiptInvoice="{ row }">
            {{ receiptInvoice(row) }}
          </template>
          <template #statusTask="{ row }">
            <div class="payment-status-cell">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                :tone="statusSemanticToTone(spotPaymentStatusSemantic(row.status))"
              />
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :fallback="row.currentTask.label"
                :my-approval-turn-state="row.myApprovalTurnState ?? row.approval?.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount ?? row.approval?.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName ?? row.approval?.myUpcomingNodeName"
              />
            </div>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.createdAt) }}</span>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.updatedAt) }}</span>
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="spot_procurement_payment"
              :record-id="row.id"
              :label="taskPresentation(row).actionLabel"
            />
          </template>
        </JgLedgerTable>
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

.payment-table-count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-progress {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-progress-stack {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-progress-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  white-space: nowrap;
}

.payment-progress-line__label {
  color: var(--jg-color-text-tertiary);
}

.payment-progress-line__value {
  color: var(--jg-color-text-secondary);
}

.payment-progress-line__value--strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.payment-progress-line--refund .payment-progress-line__value {
  color: var(--jg-color-warning);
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
