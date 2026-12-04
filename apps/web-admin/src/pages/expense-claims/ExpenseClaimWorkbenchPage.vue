<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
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
import ExpenseClaimCreateDrawer from "./components/ExpenseClaimCreateDrawer.vue";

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
const createVisible = ref(false);
const projects = ref<ProjectOptionReadModel[]>([]);
const total = ref(0);
const currentPage = ref(returnQuery?.page ?? 1);
const pageSize = 20;
const summary = ref({ total: 0, drafts: 0, inProgress: 0, pendingFunds: 0, knownAmountRows: 0 });
const summaryItems = computed(() => [
  { label: "当前记录", value: `${summary.value.total} 条` },
  { label: "草稿", value: `${summary.value.drafts} 条` },
  { label: "审批中", value: `${summary.value.inProgress} 条` },
  { label: "待付款 / 待冲销", value: `${summary.value.pendingFunds} 条`, tone: "primary" as const }
]);
const projectId = ref(returnQuery?.projectId ?? "");
const dateFrom = ref(returnQuery?.dateFrom ?? "");
const dateTo = ref(returnQuery?.dateTo ?? "");
const keyword = ref(returnQuery?.keyword ?? "");
const status = ref(returnQuery?.status ?? "");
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
  { label: "待付款 / 待冲销", value: "pending_funds" }
];

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "审批中", value: "审批中" },
  { label: "待公司付款", value: "待公司付款" },
  { label: "部分公司付款", value: "部分公司付款" },
  { label: "待放款", value: "待放款" },
  { label: "已放款", value: "已放款" },
  { label: "借款冲销完成", value: "借款冲销完成" },
  { label: "已驳回", value: "已驳回" }
];

const baseColumns = [
  { key: "code", title: "报销编号", width: 150, required: true },
  { key: "projectName", title: "项目或使用单位", width: 200, required: true },
  { key: "companyName", title: "报销单位", width: 190, required: true },
  { key: "applicantName", title: "报销人 / 借款人", width: 140, required: true },
  { key: "claimTypeLabel", title: "业务类型", width: 120 },
  { key: "categoryLabel", title: "费用类别", width: 130 },
  { key: "reason", title: "事由摘要", minWidth: 220 },
  { key: "payeeName", title: "收款对象", width: 140 },
  { key: "requestedAmount", title: "申请金额", width: 130, align: "right" as const },
  { key: "settledAmount", title: "已付款/冲销", width: 150, align: "right" as const },
  { key: "outstandingAmount", title: "待付金额", width: 130, align: "right" as const },
  { key: "statusLabel", title: "状态", width: 140 },
  { key: "handledByName", title: "经办人", width: 110 },
  { key: "updatedAt", title: "更新时间", width: 160 }
];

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
  return orderedColumns.value.filter((column) => visible.has(String(column.colKey)));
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
  tone: statusTone(row.status),
  amount: `申请 ${displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents)}`,
  facts: [
    { label: "报销单位", value: row.companyName },
    { label: "报销人 / 借款人", value: row.applicantName },
    { label: "收款对象", value: row.payeeName }
  ],
  nextAction: row.status === "draft" && row.claimType !== "loan" ? "继续填写" : "查看办理进度"
})));

function claimTypeLabel(value: string) {
  return value === "loan" ? "借款申请" : value === "incidental_expense" ? "费用付款" : "费用报销";
}

function statusTone(value: string) {
  if (["offset_completed", "disbursed"].includes(value)) return "success" as const;
  if (value === "rejected") return "danger" as const;
  if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(value)) return "warning" as const;
  return "default" as const;
}

function settledAmount(row: ExpenseClaimLedgerRow) {
  return `¥${centsTextToYuanText((BigInt(row.loanOffsetAmountCents) + BigInt(row.fundedAmountCents)).toString())}`;
}

function outstandingAmount(row: ExpenseClaimLedgerRow) {
  return `¥${centsTextToYuanText(row.companyPayableAmountCents)}`;
}

function dateTime(value: string) {
  return value.replace("T", " ").slice(0, 16);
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

function created(claim: { id: string }) {
  openDetail(claim.id);
}

function queryParams(page = currentPage.value): ExpenseClaimLedgerQuery {
  return {
    view: view.value,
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
    summary.value = result.summary;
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
    sort: tableSort.value
  });
}

function loadPreferences() {
  if (!preferenceKey.value) return;
  const saved = readPersonalTablePreferences(getStorage(), preferenceKey.value, allColumnKeys);
  preferences.value = {
    visibleColumnKeys: saved.visibleColumnKeys,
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

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    await downloadExpenseClaimLedger({
      ...queryParams(1),
      columns: preferences.value.visibleColumnKeys.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出费用与报销台账失败");
  } finally {
    exporting.value = false;
  }
}

watch(view, () => void loadWorkbench(1));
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
        theme="primary"
        @click="createVisible = true"
      >
        新建费用申请
      </t-button>
      <t-button
        variant="outline"
        :loading="loading"
        @click="loadWorkbench(currentPage)"
      >
        刷新数据
      </t-button>
      <t-button
        variant="outline"
        @click="showExport = true"
      >
        导出当前筛选
      </t-button>
    </template>

    <template #filters>
      <div
        class="jg-responsive-actions expense-claim-workbench__views"
        role="group"
        aria-label="办理视图"
      >
        <t-button
          v-for="option in viewOptions"
          :key="option.value"
          variant="text"
          :theme="view === option.value ? 'primary' : 'default'"
          :aria-pressed="view === option.value"
          :disabled="loading"
          @click="view = option.value"
        >
          {{ option.label }}
        </t-button>
      </div>
      <t-card
        class="expense-claim-workbench__filters"
        :bordered="true"
      >
        <div class="expense-claim-workbench__quick-filters">
          <label
            ref="searchField"
            class="expense-claim-workbench__filter-field"
          >
            <span>关键词</span>
            <t-input
              v-model="keyword"
              aria-label="关键词"
              clearable
              placeholder="编号、事由、报销人、收款对象"
              @enter="loadWorkbench(1)"
            />
          </label>
          <label class="expense-claim-workbench__filter-field">
            <span>项目或使用单位</span>
            <t-select
              v-model="projectId"
              :options="[{ label: '全部', value: '' }, ...projects.map((project) => ({ label: project.name, value: project.id }))]"
            />
          </label>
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
        <div class="jg-responsive-actions expense-claim-workbench__filter-actions">
          <t-button
            theme="primary"
            :loading="loading"
            @click="loadWorkbench(1)"
          >
            查询
          </t-button>
          <t-button
            variant="outline"
            :aria-expanded="filtersExpanded"
            aria-controls="expense-ledger-advanced-filters"
            @click="filtersExpanded = !filtersExpanded"
          >
            {{ filtersExpanded ? "收起筛选" : "更多筛选" }}
          </t-button>
          <t-button
            variant="text"
            @click="resetFilters"
          >
            重置筛选
          </t-button>
          <t-button
            variant="text"
            :aria-expanded="showColumnSettings"
            @click="showColumnSettings = !showColumnSettings"
          >
            {{ showColumnSettings ? "收起列设置" : "列设置" }}
          </t-button>
        </div>
      </t-card>
      <LedgerColumnSettings
        v-if="showColumnSettings"
        :columns="visibleColumnOptions"
        :visible-column-keys="preferences.visibleColumnKeys"
        :column-order="preferences.columnOrder"
        :column-widths="preferences.columnWidths"
        @update:visible-column-keys="onColumnsChange"
        @update:column-order="onColumnOrderChange"
        @update:column-widths="onColumnWidthsChange"
      />
    </template>

    <JgResultState
      :loading="loading"
      :has-results="rows.length > 0"
      :error="loadError"
      empty-title="当前条件下暂无费用申请"
      empty-description="可以调整筛选条件；新建费用报销和借款进入本台账。"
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
            {{ displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents) }}
          </template>
          <template #settledAmount="{ row }">
            {{ settledAmount(row) }}
          </template>
          <template #outstandingAmount="{ row }">
            {{ outstandingAmount(row) }}
          </template>
          <template #statusLabel="{ row }">
            <JgStatusTag
              :label="row.statusLabel"
              :tone="statusTone(row.status)"
            />
          </template>
          <template #updatedAt="{ row }">
            {{ dateTime(row.updatedAt) }}
          </template>
        </t-table>
      </div>
      <div
        ref="mobileResults"
        class="jg-mobile-record-list"
      >
        <BusinessMobileCards
          :items="mobileRows"
          :loading="loading"
          @open="openDetail"
        />
      </div>
      <t-pagination
        v-if="total > pageSize"
        :current="currentPage"
        :page-size="pageSize"
        :total="total"
        @current-change="loadWorkbench"
      />
    </JgResultState>

    <BusinessStatusSummary
      :items="summaryItems"
      appearance="metrics"
    />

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

    <ExpenseClaimCreateDrawer
      v-model="createVisible"
      @saved="created"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
.expense-claim-workbench__views {
  margin-bottom: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.expense-claim-workbench__views :deep([aria-pressed="true"]) {
  border-bottom: var(--jg-border-width-accent) solid var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-claim-workbench__filters :deep(.t-card__body) {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
}

.expense-claim-workbench__quick-filters,
.expense-claim-workbench__advanced-filters {
  display: grid;
  align-items: end;
  min-width: 0;
  width: 100%;
  gap: var(--jg-space-md);
}

.expense-claim-workbench__quick-filters {
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  max-width: var(--jg-layout-workspace-min-width-compact);
}

.expense-claim-workbench__advanced-filters {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--jg-layout-form-field-min-width-wide)), 1fr));
}

.expense-claim-workbench__filter-field {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-workbench__filter-actions {
  width: 100%;
}

.expense-claim-workbench__error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@container jg-workbench-shell (max-width: 480px) {
  .expense-claim-workbench__quick-filters {
    grid-template-columns: minmax(0, 1fr);
  }

  .expense-claim-workbench__filter-actions :deep(.t-button) {
    padding-inline: var(--jg-space-sm);
  }
}
</style>
