<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import {
  downloadExpenseClaimLedger,
  fetchExpenseClaimLedger,
  type ExpenseClaimLedgerQuery,
  type ExpenseClaimLedgerRow,
  type ExpenseClaimWorkbenchView
} from "../../api/expense-claim.api";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import { displayExpenseAmount } from "./expense-claim-money";
import {
  mergeAddedDefaultColumns,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences,
  type PersonalTableSort
} from "../../app/personal-table-preferences";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { centsTextToYuanText } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

interface ExpenseLedgerPosition {
  userId: string;
  claimId: string;
  query: ExpenseClaimLedgerQuery;
  sort: PersonalTableSort | null;
  filtersExpanded: boolean;
}

const historyPosition = window.history.state?.expenseLedgerPosition as ExpenseLedgerPosition | undefined;
const returnPosition = historyPosition?.userId === auth.user?.id ? historyPosition : undefined;
const returnQuery = returnPosition?.query;
const view = ref<ExpenseClaimWorkbenchView>(returnQuery?.view ?? "all");
const results = ref<HTMLElement | null>(null);
const mobileResults = ref<HTMLElement | null>(null);
const searchField = ref<HTMLElement | null>(null);
let pendingReturnFocus = returnPosition?.claimId;
const loading = ref(false);
const loadError = ref("");
const rows = ref<ExpenseClaimLedgerRow[]>([]);
const projects = ref<ProjectOptionReadModel[]>([]);
const total = ref(0);
const currentPage = ref(returnQuery?.page ?? 1);
const pageSize = 20;
const summary = ref({ total: 0, drafts: 0, inProgress: 0, pendingFunds: 0, ended: 0, knownAmountRows: 0 });
const summaryItems = computed(() => [
  { label: "当前记录", value: `${summary.value.total} 条` },
  { label: "草稿", value: `${summary.value.drafts} 条` },
  { label: "审批中", value: `${summary.value.inProgress} 条` },
  { label: "待付款 / 待冲销", value: `${summary.value.pendingFunds} 条`, tone: "primary" as const },
  { label: "已结束", value: `${summary.value.ended ?? 0} 条` }
]);
const projectId = ref(returnQuery?.projectId ?? "");
const dateFrom = ref(returnQuery?.dateFrom ?? "");
const dateTo = ref(returnQuery?.dateTo ?? "");
const keyword = ref(returnQuery?.keyword ?? "");
const status = ref(returnQuery?.status ?? "");
function normalizeClaimTypeParam(value: unknown): "" | "reimbursement" | "incidental_expense" | "loan" {
  return value === "reimbursement" || value === "incidental_expense" || value === "loan" ? value : "";
}
const claimType = ref<"" | "reimbursement" | "incidental_expense" | "loan">(
  normalizeClaimTypeParam(route.query.type) || (returnQuery?.claimType ?? "")
);
const claimTypeOptions = [
  { label: "全部类型", value: "" },
  { label: "员工报销", value: "reimbursement" },
  { label: "无合同直接付款", value: "incidental_expense" },
  { label: "暂支备用金", value: "loan" }
];
const tableSort = ref<PersonalTableSort | null>(returnPosition?.sort ?? null);
const filtersExpanded = ref(returnPosition?.filtersExpanded ?? false);
const showColumnSettings = ref(false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");
let latestRequest = 0;
let displayedPosition: Pick<ExpenseLedgerPosition, "query" | "sort"> | undefined;

const viewOptions: ReadonlyArray<{ label: string; value: ExpenseClaimWorkbenchView }> = [
  { label: "当前", value: "all" },
  { label: "我的草稿", value: "drafts" },
  { label: "审批中", value: "in_progress" },
  { label: "待付款 / 待冲销", value: "pending_funds" },
  { label: "已结束", value: "ended" }
];

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "审批中", value: "审批中" },
  { label: "待公司付款", value: "待公司付款" },
  { label: "部分公司付款", value: "部分公司付款" },
  { label: "待放款", value: "待放款" },
  { label: "已放款", value: "已放款" },
  { label: "借款冲销完成", value: "借款冲销完成" },
  { label: "已驳回", value: "已驳回" },
  { label: "已放弃", value: "已放弃" }
];

const baseColumns = [
  { key: "code", title: "报销编号", width: 184, minWidth: 184, required: true },
  { key: "projectName", title: "项目或使用单位", width: 200, minWidth: 200, required: true },
  { key: "companyName", title: "报销单位", width: 190, required: true },
  { key: "applicantName", title: "报销人 / 借款人", width: 140, required: true },
  { key: "claimTypeLabel", title: "业务类型", width: 120 },
  { key: "categoryLabel", title: "费用类别", width: 130 },
  { key: "reason", title: "事由摘要", minWidth: 220 },
  { key: "payeeName", title: "收款对象", width: 140 },
  { key: "requestedAmount", title: "申请金额", width: 164, minWidth: 164, align: "right" as const },
  { key: "settledAmount", title: "已付款/冲销", width: 164, minWidth: 164, align: "right" as const },
  { key: "outstandingAmount", title: "待付金额", width: 164, minWidth: 164, align: "right" as const },
  { key: "statusLabel", title: "状态", width: 140 },
  { key: "currentNodeName", title: "当前节点", width: 156 },
  { key: "pendingApproverNames", title: "当前处理人", width: 140 },
  { key: "returnReason", title: "退回原因", minWidth: 180 },
  { key: "handledByName", title: "经办人", width: 110 },
  { key: "updatedAt", title: "更新时间", width: 160 }
];
const NEWLY_ADDED_EXPENSE_COLUMNS = [
  "currentNodeName",
  "pendingApproverNames",
  "returnReason"
] as const;

const allColumnKeys = baseColumns.map((column) => column.key);
const preferenceKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:expense-claim-ledger:${auth.user.id}` : ""
);
const preferences = ref({
  visibleColumnKeys: [...allColumnKeys],
  columnOrder: [...allColumnKeys],
  columnWidths: {} as Record<string, number>
});

const orderedColumns = computed(() => {
  const byKey = new Map(baseColumns.map((column) => [column.key, column]));
  return preferences.value.columnOrder
    .map((key) => byKey.get(key))
    .filter((column): column is (typeof baseColumns)[number] => Boolean(column))
    .map((column) => ({
      colKey: column.key,
      title: column.title,
      width: preferences.value.columnWidths[column.key] ?? ("width" in column ? column.width : undefined),
      minWidth: "minWidth" in column ? column.minWidth : undefined,
      ellipsis: true,
      align: "align" in column ? column.align : undefined,
      sorter: column.key === "updatedAt" || column.key === "requestedAmount"
    }));
});

const visibleTableColumns = computed(() => {
  const visible = new Set(preferences.value.visibleColumnKeys);
  return [
    ...orderedColumns.value.filter((column) => visible.has(String(column.colKey))),
    { colKey: "operation", title: "操作", width: 96, align: "left" as const, fixed: "right" as const }
  ];
});

const visibleColumnOptions = computed(() =>
  baseColumns.map((column) => ({
    key: column.key,
    label: column.title,
    required: Boolean(column.required)
  }))
);

const exportFilters = computed(() => {
  const filters: Array<{ label: string; value: string }> = [];
  const project = projects.value.find((item) => item.id === projectId.value);
  if (project) filters.push({ label: "项目", value: project.name });
  if (dateFrom.value) filters.push({ label: "开始日期", value: dateFrom.value });
  if (dateTo.value) filters.push({ label: "结束日期", value: dateTo.value });
  if (status.value) filters.push({ label: "状态", value: status.value });
  if (claimType.value) {
    filters.push({
      label: "业务类型",
      value: claimTypeOptions.find((item) => item.value === claimType.value)?.label ?? claimType.value
    });
  }
  if (keyword.value.trim()) filters.push({ label: "关键词", value: keyword.value.trim() });
  if (view.value !== "all") {
    filters.push({
      label: "办理视图",
      value: viewOptions.find((item) => item.value === view.value)?.label ?? view.value
    });
  }
  return filters;
});

const mobileRows = computed(() => rows.value.map((row) => ({
  id: row.id,
  title: row.reason || row.claimTypeLabel,
  code: row.code,
  meta: row.projectName,
  status: row.statusLabel,
  tone: statusTone(row.status, Boolean(row.latestRejection)),
  amount: `申请 ${displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents)}`,
  facts: [
    ...(row.latestRejection
      ? [{ label: "驳回意见", value: `${row.latestRejection.actorName}：${row.latestRejection.comment || "已驳回，请核对修改"}` }]
      : []),
    ...(row.currentNodeName && row.currentNodeName !== "—"
      ? [{ label: "当前节点", value: row.currentNodeName }]
      : []),
    ...(row.pendingApproverNames && row.pendingApproverNames !== "—"
      ? [{ label: "当前处理人", value: row.pendingApproverNames }]
      : []),
    { label: "报销单位", value: row.companyName },
    { label: "报销人 / 借款人", value: row.applicantName },
    { label: "收款对象", value: row.payeeName }
  ],
  nextAction: row.status === "voided" || row.status === "withdrawn"
    ? "查看已结束留痕"
    : row.latestRejection
      ? "查看驳回意见并修改重提"
      : row.status === "draft"
        ? "继续填写"
        : "查看办理进度"
})));

function claimTypeLabel(value: string) {
  return value === "loan" ? "暂支备用金" : value === "incidental_expense" ? "无合同直接付款" : "员工报销";
}

function statusTone(value: string, hasRejection = false) {
  if (["offset_completed", "disbursed"].includes(value)) return "success" as const;
  if (value === "rejected" || (value === "draft" && hasRejection)) return "danger" as const;
  if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(value)) return "warning" as const;
  return "default" as const;
}

function settledAmount(row: ExpenseClaimLedgerRow) {
  return `¥${centsTextToYuanText((BigInt(row.loanOffsetAmountCents) + BigInt(row.fundedAmountCents)).toString())}`;
}

function outstandingAmount(row: ExpenseClaimLedgerRow) {
  if (row.claimType === "loan") {
    const remaining = BigInt(row.requestedAmountCents) - BigInt(row.fundedAmountCents);
    return `¥${centsTextToYuanText((remaining > 0n ? remaining : 0n).toString())}`;
  }
  const remaining = BigInt(row.companyPayableAmountCents) - BigInt(row.fundedAmountCents);
  return `¥${centsTextToYuanText((remaining > 0n ? remaining : 0n).toString())}`;
}

function dateTime(value: string) {
  return formatBeijingDateTime(value, { seconds: true });
}

function openDetail(claimId: string) {
  if (auth.user?.id) {
    const expenseLedgerPosition: ExpenseLedgerPosition = {
      userId: auth.user.id,
      claimId,
      query: displayedPosition?.query ?? queryParams(),
      sort: displayedPosition ? displayedPosition.sort : tableSort.value,
      filtersExpanded: filtersExpanded.value
    };
    window.history.replaceState({ ...window.history.state, expenseLedgerPosition }, "");
  }
  void router.push(`/费用与报销/${encodeURIComponent(claimId)}`);
}

function openCreate() {
  void router.push(
    claimType.value
      ? { path: "/费用与报销工作台/新建", query: { type: claimType.value } }
      : "/费用与报销工作台/新建"
  );
}

function queryParams(page = currentPage.value): ExpenseClaimLedgerQuery {
  return {
    view: view.value,
    claimType: claimType.value || undefined,
    page,
    pageSize,
    projectId: projectId.value || undefined,
    dateFrom: dateFrom.value || undefined,
    dateTo: dateTo.value || undefined,
    status: status.value || undefined,
    keyword: keyword.value.trim() || undefined,
    sort: tableSort.value
      ? `${tableSort.value.key === "requestedAmount" ? "requestedAmountCents" : tableSort.value.key}:${tableSort.value.direction}`
      : undefined
  };
}

async function loadWorkbench(page = 1) {
  const request = ++latestRequest;
  const query = queryParams(page);
  const sort = tableSort.value;
  loading.value = true;
  loadError.value = "";
  try {
    const result = await fetchExpenseClaimLedger(query);
    if (request !== latestRequest) return;
    const lastPage = Math.max(1, result.pagination.totalPages);
    if (page > lastPage) {
      await loadWorkbench(lastPage);
      return;
    }
    rows.value = result.rows;
    total.value = result.pagination.total;
    currentPage.value = result.pagination.page;
    summary.value = {
      ...result.summary,
      ended: result.summary.ended ?? 0
    };
    displayedPosition = { query: { ...query, page: result.pagination.page }, sort };
  } catch (error) {
    if (request !== latestRequest) return;
    loadError.value = formatUnknownApiError(error, "费用与报销台账读取失败");
  } finally {
    if (request === latestRequest) loading.value = false;
  }
  if (request !== latestRequest || !pendingReturnFocus || loadError.value) return;
  // The router focuses main content first after navigation.
  await new Promise<void>((ready) => window.setTimeout(ready, 0));
  if (request !== latestRequest) return;
  const rowLink = Array.from(results.value?.querySelectorAll<HTMLElement>("[data-expense-claim-id]") ?? [])
    .find(link => link.dataset.expenseClaimId === pendingReturnFocus && link.getClientRects().length);
  const rowIndex = rows.value.findIndex(row => row.id === pendingReturnFocus);
  const mobileAction = rowIndex === -1 ? undefined : mobileResults.value?.querySelectorAll("article button")[rowIndex];
  pendingReturnFocus = undefined;
  (rowLink ?? (mobileAction instanceof HTMLElement && mobileAction.getClientRects().length ? mobileAction : undefined)
    ?? searchField.value?.querySelector("input"))?.focus();
}

function resetFilters() {
  projectId.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  keyword.value = "";
  status.value = "";
  claimType.value = "";
  tableSort.value = null;
  void loadWorkbench(1);
}

function onSortChange(context: { sortBy?: string; descending?: boolean }) {
  tableSort.value = context.sortBy
    ? { key: context.sortBy, direction: context.descending ? "desc" : "asc" }
    : null;
  savePreferences();
  void loadWorkbench(1);
}

function onColumnsChange(keys: string[]) {
  preferences.value.visibleColumnKeys = normalizeVisibleColumnKeys(keys, allColumnKeys);
  savePreferences();
}

function onColumnOrderChange(order: string[]) {
  preferences.value.columnOrder = normalizeColumnOrder(order, allColumnKeys);
  savePreferences();
}

function onColumnWidthsChange(widths: Record<string, number>) {
  preferences.value.columnWidths = normalizeColumnWidths(widths, allColumnKeys);
  savePreferences();
}

function savePreferences() {
  if (!preferenceKey.value) return;
  writePersonalTablePreferences(getStorage(), preferenceKey.value, {
    query: keyword.value,
    visibleColumnKeys: preferences.value.visibleColumnKeys,
    columnOrder: preferences.value.columnOrder,
    columnWidths: preferences.value.columnWidths,
    sort: tableSort.value,
    knownColumnKeys: allColumnKeys
  });
}

function loadPreferences() {
  if (!preferenceKey.value) return;
  const storage = getStorage();
  const saved = readPersonalTablePreferences(storage, preferenceKey.value, allColumnKeys);
  preferences.value = {
    visibleColumnKeys: mergeAddedDefaultColumns(
      storage,
      preferenceKey.value,
      saved.visibleColumnKeys,
      allColumnKeys,
      NEWLY_ADDED_EXPENSE_COLUMNS
    ),
    columnOrder: normalizeColumnOrder(saved.columnOrder, allColumnKeys),
    columnWidths: normalizeColumnWidths(saved.columnWidths, allColumnKeys)
  };
  if (!returnPosition) {
    tableSort.value = saved.sort;
    if (saved.query && !keyword.value) keyword.value = saved.query;
  }
}

function getStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const EXPORT_COLUMN_KEY_MAP: Record<string, string> = {
  requestedAmount: "requestedAmountYuan",
  settledAmount: "settledAmountYuan",
  outstandingAmount: "outstandingAmountYuan",
  updatedAt: "updatedAtIso"
};

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    const mappedColumns = preferences.value.visibleColumnKeys.map(
      (key) => EXPORT_COLUMN_KEY_MAP[key] ?? key
    );
    await downloadExpenseClaimLedger({
      ...queryParams(1),
      columns: mappedColumns.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出费用与报销台账失败");
  } finally {
    exporting.value = false;
  }
}

watch(view, () => void loadWorkbench(1));
watch(claimType, () => void loadWorkbench(1));
watch(
  () => route.query.type,
  (nextType) => {
    const normalized = normalizeClaimTypeParam(nextType);
    if (normalized !== claimType.value && nextType !== undefined) {
      claimType.value = normalized;
    }
  }
);
watch(preferenceKey, loadPreferences, { immediate: true });
onMounted(async () => {
  void loadWorkbench(currentPage.value);
  try {
    projects.value = await fetchProjects();
  } catch {
    projects.value = [];
  }
});
</script>

<template>
  <JgWorkbenchShell
    class="jg-responsive-ledger expense-claim-workbench"
    title="费用与报销工作台"
  >
    <template #actions>
      <t-button
        variant="outline"
        size="small"
        @click="showExport = true"
      >
        导出当前筛选
      </t-button>
      <t-button
        theme="primary"
        size="small"
        @click="openCreate"
      >
        新建费用申请
      </t-button>
    </template>

    <section class="jg-ledger-card expense-ledger-card">
      <div class="jg-ledger-card__tabs expense-ledger-card__head">
        <div
          class="expense-claim-workbench__views"
          role="group"
          aria-label="办理视图"
        >
          <t-button
            v-for="option in viewOptions"
            :key="option.value"
            variant="text"
            size="small"
            :class="['expense-view-tab', { 'expense-view-tab--active': view === option.value }]"
            :aria-pressed="view === option.value"
            :disabled="loading"
            @click="view = option.value"
          >
            {{ option.label }}
          </t-button>
        </div>
        <div
          class="expense-metrics-inline"
          aria-label="费用申请概览"
        >
          <span
            v-for="item in summaryItems"
            :key="item.label"
            class="expense-metric-chip"
          >
            <span>{{ item.label }}</span>
            <strong :class="item.tone ? `tone-${item.tone}` : ''">{{ item.value }}</strong>
          </span>
        </div>
      </div>

      <div class="jg-ledger-card__toolbar expense-ledger-toolbar">
        <div class="expense-claim-workbench__toolbar-row">
          <div class="expense-claim-workbench__quick-filters">
            <label class="expense-claim-workbench__filter-field">
              <span class="sr-only">业务类型</span>
              <t-select
                v-model="claimType"
                aria-label="业务类型"
                :options="claimTypeOptions"
              />
            </label>
            <label class="expense-claim-workbench__filter-field expense-claim-workbench__filter-field--project">
              <span class="sr-only">项目或使用单位</span>
              <t-select
                v-model="projectId"
                :options="[{ label: '全部项目或使用单位', value: '' }, ...projects.map((project) => ({ label: project.name, value: project.id }))]"
              />
            </label>
            <label
              ref="searchField"
              class="expense-claim-workbench__filter-field expense-claim-workbench__filter-field--keyword"
            >
              <span class="sr-only">关键词</span>
              <t-input
                v-model="keyword"
                aria-label="关键词"
                clearable
                placeholder="编号、事由、报销人、收款对象"
                @enter="loadWorkbench(1)"
              />
            </label>
          </div>
          <div class="expense-claim-workbench__filter-actions">
            <t-button
              variant="outline"
              size="small"
              :loading="loading"
              @click="loadWorkbench(1)"
            >
              查询
            </t-button>
            <t-button
              variant="outline"
              size="small"
              :aria-expanded="filtersExpanded"
              aria-controls="expense-ledger-advanced-filters"
              @click="filtersExpanded = !filtersExpanded"
            >
              {{ filtersExpanded ? "收起筛选" : "更多筛选" }}
            </t-button>
            <t-button
              variant="text"
              size="small"
              :aria-expanded="showColumnSettings"
              @click="showColumnSettings = !showColumnSettings"
            >
              {{ showColumnSettings ? "收起列设置" : "列设置" }}
            </t-button>
            <t-button
              v-if="filtersExpanded || keyword || projectId || status || claimType || dateFrom || dateTo"
              variant="text"
              size="small"
              @click="resetFilters"
            >
              重置筛选
            </t-button>
          </div>
        </div>
        <div
          v-show="filtersExpanded"
          id="expense-ledger-advanced-filters"
          class="expense-claim-workbench__advanced-filters"
        >
          <label class="expense-claim-workbench__filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="dateFrom"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
          <label class="expense-claim-workbench__filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="dateTo"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
          <label class="expense-claim-workbench__filter-field">
            <span>状态</span>
            <t-select
              v-model="status"
              aria-label="状态"
              :options="statusOptions"
            />
          </label>
        </div>
      </div>

      <div
        v-if="showColumnSettings"
        class="expense-column-panel"
      >
        <LedgerColumnSettings
          :columns="visibleColumnOptions"
          :visible-column-keys="preferences.visibleColumnKeys"
          :column-order="preferences.columnOrder"
          :column-widths="preferences.columnWidths"
          @update:visible-column-keys="onColumnsChange"
          @update:column-order="onColumnOrderChange"
          @update:column-widths="onColumnWidthsChange"
        />
      </div>

      <JgResultState
        :loading="loading"
        :has-results="rows.length > 0"
        :error="loadError"
        empty-title="当前条件下暂无费用申请"
        empty-description="可调整筛选条件；新建费用报销和借款进入本台账。"
        @retry="loadWorkbench(currentPage)"
      >
        <div
          ref="results"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="visibleTableColumns"
            :data="rows"
            :loading="loading"
            :sort="tableSort ? { sortBy: tableSort.key, descending: tableSort.direction === 'desc' } : undefined"
            horizontal-scroll-affixed-bottom
            @sort-change="onSortChange"
          >
            <template #code="{ row }">
              <t-link
                class="jg-mono-code"
                :data-expense-claim-id="row.id"
                tabindex="0"
                :href="router.resolve(`/费用与报销/${encodeURIComponent(row.id)}`).href"
                theme="primary"
                @click.exact.prevent="openDetail(row.id)"
              >
                {{ row.code }}
              </t-link>
            </template>
            <template #claimTypeLabel="{ row }">
              {{ claimTypeLabel(row.claimType) }}
            </template>
            <template #requestedAmount="{ row }">
              <span class="expense-amount expense-amount--strong">{{ displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents) }}</span>
            </template>
            <template #settledAmount="{ row }">
              <span class="expense-amount">{{ settledAmount(row) }}</span>
            </template>
            <template #outstandingAmount="{ row }">
              <span class="expense-amount">{{ outstandingAmount(row) }}</span>
            </template>
            <template #statusLabel="{ row }">
              <div class="expense-status-cell">
                <JgStatusTag
                  :label="row.statusLabel"
                  :tone="statusTone(row.status, Boolean(row.latestRejection))"
                />
                <small
                  v-if="row.latestRejection"
                  class="expense-status-cell__rejection"
                  :title="`${row.latestRejection.nodeName}·${row.latestRejection.actorName}：${row.latestRejection.comment || '已驳回'}`"
                >
                  {{ row.latestRejection.actorName }}：{{ row.latestRejection.comment || "已驳回，请修改" }}
                </small>
              </div>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(row.updatedAt) }}</span>
            </template>
            <template #operation="{ row }">
              <t-space size="small">
                <t-link
                  theme="primary"
                  hover="color"
                  @click="openDetail(row.id)"
                >
                  查看详情
                </t-link>
              </t-space>
            </template>
          </t-table>
        </div>
        <div
          ref="mobileResults"
          class="jg-mobile-record-list expense-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openDetail"
          />
        </div>
      </JgResultState>

      <footer class="jg-ledger-card__footer expense-ledger-footer">
        <span>共 {{ total }} 条 · 第 {{ currentPage }} 页</span>
        <t-pagination
          v-if="total > pageSize"
          size="small"
          :current="currentPage"
          :page-size="pageSize"
          :total="total"
          @current-change="loadWorkbench"
        />
      </footer>
    </section>

    <p
      v-if="exportError"
      class="expense-claim-workbench__error"
      role="alert"
    >
      {{ exportError }}
    </p>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出费用与报销台账"
      :row-count="total"
      :filters="exportFilters"
      :columns="visibleColumnOptions"
      :visible-column-keys="preferences.visibleColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />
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

.expense-ledger-card__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.expense-claim-workbench__views {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.expense-view-tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.expense-view-tab--active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-view-tab--active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}

.expense-metrics-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}

.expense-metric-chip {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

.expense-metric-chip strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.expense-metric-chip strong.tone-primary {
  color: var(--jg-color-brand);
}

.expense-ledger-toolbar {
  display: grid;
  gap: var(--jg-space-sm);
}

.expense-claim-workbench__toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  width: 100%;
}

.expense-claim-workbench__quick-filters {
  display: flex;
  flex: 1 1 480px;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.expense-claim-workbench__filter-field--project {
  flex: 0 1 220px;
}

.expense-claim-workbench__filter-field--keyword {
  flex: 1 1 260px;
}

.expense-claim-workbench__advanced-filters {
  display: grid;
  align-items: end;
  min-width: 0;
  width: 100%;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
}

.expense-claim-workbench__filter-field {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-workbench__filter-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.expense-column-panel {
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.expense-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-ledger-card :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.expense-amount {
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-secondary);
}

.expense-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.expense-status-cell {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: start;
}

.expense-status-cell__rejection {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: 1.35;
}

.expense-mobile-wrap {
  padding: var(--jg-space-sm);
}

.expense-ledger-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.expense-claim-workbench__error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 720px) {
  .expense-metrics-inline {
    display: none;
  }
  .expense-claim-workbench__filter-field--project,
  .expense-claim-workbench__filter-field--keyword {
    flex-basis: 100%;
  }
}
</style>
