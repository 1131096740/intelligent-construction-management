<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  formatCentsBigIntYuan,
  sumCentsValues,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  downloadProcurementLedger,
  fetchProcurementList,
  fetchProcurementOptions,
  type ProcurementListItem,
  type ProcurementOptions
} from "../../api/general-procurement.api";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import {
  mergeAddedDefaultColumns,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences,
  type PersonalTableSort
} from "../../app/personal-table-preferences";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import BatchSelectionActionBar from "../../components/BatchSelectionActionBar.vue";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import JgResultState from "../../components/JgResultState.vue";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import ProcurementDraftDrawer from "./components/ProcurementDraftDrawer.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();
const loading = ref(true);
const error = ref("");
const rows = ref<ProcurementListItem[]>([]);
const canCreate = ref(false);

const createVisible = ref(false);
const generalProcurementLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(() => createVisible.value),
  message: "当前综合采购新建窗口仍在编辑中，离开后未保存的内容将丢失，确定要离开吗？"
});
watch(createVisible, (open) => {
  if (open) generalProcurementLeaveGuard.resetSubmitted();
});
const options = ref<ProcurementOptions | null>(null);
const total = ref(0);
const currentPage = ref(1);
const pageSize = 20;
let loadGeneration = 0;

const statusFilter = ref("all");
const scopeFilter = ref("all");
const projectFilter = ref("");
const dateFrom = ref("");
const dateTo = ref("");
const keyword = ref("");
let syncingExternalQuery = false;
const gpUrlSync = useUrlQuerySync({
  route,
  router,
  fields: {
    status: {
      type: "enum",
      state: statusFilter,
      allowed: [
        "all",
        "drafts",
        "approval_pending",
        "approved_pending_procurement",
        "closed",
        "approved_pending_archive",
        "archived",
        "abandoned"
      ],
      defaultValue: "all",
      debounceMs: 0
    },
    scope: {
      type: "enum",
      state: scopeFilter,
      allowed: ["all", "project", "company_daily"],
      defaultValue: "all",
      debounceMs: 0
    },
    q: { type: "string", state: keyword },
    page: { type: "page", state: currentPage }
  },
  onExternalSync: () => {
    syncingExternalQuery = true;
    void load(currentPage.value);
    queueMicrotask(() => {
      syncingExternalQuery = false;
    });
  }
});
function openCreateDialog() {
  gpUrlSync.flush();
  createVisible.value = true;
}
const selectedMap = ref<Map<string, ProcurementListItem>>(new Map());
const selectedRows = computed(() => [...selectedMap.value.values()]);
const selectedCount = computed(() => selectedRows.value.length);

function procurementScope(row: ProcurementListItem): "project" | "company_daily" {
  if (row.scope === "company_daily") return "company_daily";
  return row.projectId ? "project" : "company_daily";
}

function rowSelectionDisabledReason(row: ProcurementListItem): string | null {
  if (selectedMap.value.has(row.id)) return null;
  if (!row.canAdvanceReimburse) {
    return row.advanceReimburseBlockedReason || "当前状态或已关联付款不可合并报销";
  }
  if (selectedMap.value.size >= 20) {
    return "单次最多合并 20 张采购单";
  }
  const anchor = selectedRows.value[0];
  if (!anchor) return null;
  const anchorScope = procurementScope(anchor);
  const rowScope = procurementScope(row);
  if (anchorScope !== rowScope) {
    return "项目与公司日常不可混报";
  }
  if (anchorScope === "project" && (anchor.projectId ?? null) !== (row.projectId ?? null)) {
    return "不同项目不可合并";
  }
  return null;
}

function toggleRowSelection(row: ProcurementListItem, checked: boolean) {
  const next = new Map(selectedMap.value);
  if (!checked) {
    next.delete(row.id);
    selectedMap.value = next;
    return;
  }
  if (rowSelectionDisabledReason(row)) return;
  next.set(row.id, row);
  selectedMap.value = next;
}

function clearSelection() {
  if (selectedMap.value.size === 0) return;
  selectedMap.value = new Map();
}

const selectionSummaryText = computed(() => {
  if (selectedRows.value.length === 0) return "";
  const anchor = selectedRows.value[0]!;
  const scopeLabel = procurementScope(anchor) === "company_daily" ? "公司日常" : anchor.projectName;
  const estimated = sumDisplayAmounts(selectedRows.value.map((row) => estimatedAmountText(row)));
  const amountPart = estimated.count > 0 ? ` · 预计参考 ${formatCentsBigIntYuan(estimated.totalCents)}` : "";
  return `${scopeLabel}${amountPart}`;
});

function startMergedReimbursement() {
  if (selectedRows.value.length === 0) return;
  const anchor = selectedRows.value[0]!;
  const anchorScope = procurementScope(anchor);
  const ids = selectedRows.value.map((row) => row.id);
  void router.push({
    path: "/费用与报销工作台/新建",
    query: {
      generalProcurementIds: ids.join(","),
      ...(anchorScope === "company_daily"
        ? { scope: "company_daily" }
        : anchor.projectId
          ? { projectId: anchor.projectId }
          : {})
    }
  });
}

const gpPageFootData = computed(() => {
  if (!rows.value.length) return [];
  const estimated = sumDisplayAmounts(rows.value.map((row) => estimatedAmountText(row)));
  const seenMergedClaimIds = new Set<string>();
  const dedupedActualCents: Array<string | null | undefined> = [];
  let hasMergedRows = false;
  for (const row of rows.value) {
    const merged = row.mergedReimbursement;
    if (merged && (merged.isMergedReimbursement || merged.linkedProcurementCount > 1)) {
      hasMergedRows = true;
      if (seenMergedClaimIds.has(merged.claimId)) {
        continue;
      }
      seenMergedClaimIds.add(merged.claimId);
    }
    dedupedActualCents.push(row.actualAmountCents);
  }
  const actual = sumCentsValues(dedupedActualCents);
  const firstColKey = String(
    visibleTableColumns.value.find((col) => col.colKey !== "selection")?.colKey ?? "code"
  );
  const actualText = actual.count > 0
    ? `${formatCentsBigIntYuan(actual.totalCents)}${hasMergedRows ? "（不含合并整单）" : ""}`
    : hasMergedRows
      ? "—（含合并整单）"
      : "—";
  return [
    {
      [firstColKey]: `本页合计（${rows.value.length} 笔）`,
      estimatedAmount: estimated.count > 0 ? formatCentsBigIntYuan(estimated.totalCents) : "—",
      actualAmount: actualText
    }
  ];
});
const tableSort = ref<PersonalTableSort | null>(null);
const showColumnSettings = ref(false);
const advancedFiltersOpen = ref(false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");

const statusOptions = [
  { label: "进行中与已办结", value: "all" },
  { label: "草稿／待修改", value: "drafts" },
  { label: "审批中", value: "approval_pending" },
  { label: "待综合部采购", value: "approved_pending_procurement" },
  { label: "已办结", value: "closed" },
  { label: "历史待归档", value: "approved_pending_archive" },
  { label: "历史已归档", value: "archived" },
  { label: "已结束（已放弃）", value: "abandoned" }
];
const scopeOptions = [
  { label: "全部范围", value: "all" },
  { label: "项目采购", value: "project" },
  { label: "公司日常", value: "company_daily" }
];

const quickViewTabs = [
  { label: "全部有效", value: "all" },
  { label: "草稿／待修改", value: "drafts" },
  { label: "已结束", value: "abandoned" }
] as const;

const baseColumns = [
  { key: "code", title: "采购编号", width: 184, minWidth: 184, required: true, sortable: false },
  { key: "projectName", title: "项目", width: 200, minWidth: 200, required: true, sortable: false },
  { key: "companyName", title: "采购单位", width: 190, required: true, sortable: false },
  { key: "applicantName", title: "申请人", width: 110, required: false, sortable: false },
  { key: "categoryLabel", title: "费用类别", width: 130, required: false, sortable: false },
  { key: "reason", title: "采购内容与用途", minWidth: 220, required: false, sortable: false },
  { key: "supplierName", title: "供应商", width: 160, required: false, sortable: false },
  { key: "estimatedAmount", title: "预计金额（元）", width: 164, minWidth: 164, required: false, sortable: true, sortKey: "estimatedAmount" },
  { key: "actualAmount", title: "实际采购金额（元）", width: 164, minWidth: 164, required: false, sortable: false },
  { key: "statusLabel", title: "状态", width: 130, required: false, sortable: false },
  { key: "currentNodeName", title: "当前节点", width: 156, required: false, sortable: false },
  { key: "pendingApproverNames", title: "当前处理人", width: 140, required: false, sortable: false },
  { key: "returnReason", title: "退回原因", minWidth: 180, required: false, sortable: false },
  { key: "createdAt", title: "提交时间", width: 160, required: false, sortable: true, sortKey: "createdAt" },
  { key: "updatedAt", title: "更新时间", width: 160, required: false, sortable: true, sortKey: "updatedAt" }
];
const NEWLY_ADDED_GP_COLUMNS = [
  "currentNodeName",
  "pendingApproverNames",
  "returnReason",
  "createdAt"
] as const;

const allColumnKeys = baseColumns.map((column) => column.key);
const preferenceKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:general-procurement-ledger:${auth.user.id}` : ""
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
      align: column.key === "estimatedAmount" || column.key === "actualAmount" ? ("right" as const) : ("left" as const),
      ellipsis: true,
      sorter: column.sortable
    }));
});

const visibleTableColumns = computed(() => {
  const visible = new Set(preferences.value.visibleColumnKeys);
  return [
    { colKey: "selection", title: "选单", width: 56, align: "center" as const, fixed: "left" as const },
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
  const project = options.value?.projects.find((item) => item.id === projectFilter.value);
  if (project) filters.push({ label: "项目", value: project.name });
  if (dateFrom.value) filters.push({ label: "开始日期", value: dateFrom.value });
  if (dateTo.value) filters.push({ label: "结束日期", value: dateTo.value });
  if (statusFilter.value !== "all") {
    filters.push({
      label: "状态",
      value: statusOptions.find((item) => item.value === statusFilter.value)?.label ?? statusFilter.value
    });
  }
  if (keyword.value.trim()) filters.push({ label: "关键词", value: keyword.value.trim() });
  return filters;
});

const mobileRows = computed(() =>
  rows.value.map((row) => ({
    id: row.id,
    title: row.reason || row.categoryLabel,
    code: row.code,
    meta: `${row.projectName} · ${row.companyName ?? "待确定"}`,
    status: row.statusLabel,
    tone: row.status === "archived"
      ? ("success" as const)
      : row.status === "abandoned"
        ? ("default" as const)
        : row.status === "returned"
          ? ("danger" as const)
          : ("warning" as const),
    amount: estimatedAmountText(row),
    facts: [
      ...(row.returnReason && row.returnReason !== "—"
        ? [{ label: "退回原因", value: row.returnReason }]
        : []),
      ...(row.currentNodeName && row.currentNodeName !== "—"
        ? [{ label: "当前节点", value: row.currentNodeName }]
        : []),
      ...(row.pendingApproverNames && row.pendingApproverNames !== "—"
        ? [{ label: "当前处理人", value: row.pendingApproverNames }]
        : []),
      { label: "申请人", value: row.applicantName },
      { label: "供应商", value: row.supplierName ?? "待确定" }
    ],
    nextAction: "查看申请",
    to: `/综合采购申请/${encodeURIComponent(row.id)}`
  }))
);

function formatYuanDecimalWithCommas(value: string) {
  const trimmed = value.trim();
  const match = /^(-?)(\d+)(\.\d+)?$/u.exec(trimmed);
  if (!match) return trimmed;
  const [, sign, intPart, fracPart = ""] = match;
  return `${sign}${intPart.replace(/\B(?=(\d{3})+(?!\d))/gu, ",")}${fracPart}`;
}

function estimatedAmountText(row: ProcurementListItem) {
  if (row.requestProtocolVersion === 2) {
    return row.estimatedAmount == null ? "预计金额待明确" : `${formatYuanDecimalWithCommas(row.estimatedAmount)} 元`;
  }
  return row.requestedAmountCents == null
    ? "预计金额待明确"
    : `${centsTextToYuanText(row.requestedAmountCents)} 元`;
}

function actualAmountText(row: ProcurementListItem) {
  if (row.mergedReimbursement && (row.mergedReimbursement.isMergedReimbursement || row.mergedReimbursement.linkedProcurementCount > 1)) {
    return `合并整单 ¥${centsTextToYuanText(row.mergedReimbursement.totalAmountCents)}（${row.mergedReimbursement.linkedProcurementCount}张）`;
  }
  return row.actualAmountCents == null
    ? "待确定"
    : `${centsTextToYuanText(row.actualAmountCents)} 元`;
}

function queryParams(page = 1) {
  const activeSort = tableSort.value;
  const sortField = activeSort
    ? baseColumns.find((column) => column.key === activeSort.key)?.sortKey ?? activeSort.key
    : null;
  return {
    page,
    pageSize,
    status: statusFilter.value,
    scope: scopeFilter.value !== "all" ? scopeFilter.value : undefined,
    projectId: projectFilter.value || undefined,
    dateFrom: dateFrom.value || undefined,
    dateTo: dateTo.value || undefined,
    keyword: keyword.value.trim() || undefined,
    sort: activeSort && sortField
      ? `${sortField}:${activeSort.direction}`
      : undefined
  };
}

async function load(page = 1) {
  const generation = ++loadGeneration;
  loading.value = true;
  error.value = "";
  try {
    const [list, optionList] = await Promise.all([
      fetchProcurementList(queryParams(page)),
      options.value ? Promise.resolve(options.value) : fetchProcurementOptions()
    ]);
    if (generation !== loadGeneration) return;
    rows.value = list.items;
    total.value = list.total;
    currentPage.value = list.page;
    options.value = optionList;
    canCreate.value = optionList.canCreate;
  } catch (cause) {
    if (generation === loadGeneration) {
      error.value = formatUnknownApiError(cause, "采购申请读取失败");
    }
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
}

function resetFilters() {
  statusFilter.value = "all";
  scopeFilter.value = "all";
  projectFilter.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  keyword.value = "";
  tableSort.value = null;
  clearSelection();
  void load(1);
}

function searchByKeyword() {
  clearSelection();
  void load(1);
}

function onSortChange(context: { sortBy?: string; descending?: boolean }) {
  if (!context.sortBy) {
    tableSort.value = null;
  } else {
    tableSort.value = {
      key: context.sortBy,
      direction: context.descending ? "desc" : "asc"
    };
  }
  savePreferences();
  void load(1);
}

function open(id: string) {
  openRouteInNewTab(router, `/综合采购申请/${encodeURIComponent(id)}`);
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
  const saved = readPersonalTablePreferences(
    storage,
    preferenceKey.value,
    allColumnKeys
  );
  preferences.value = {
    visibleColumnKeys: mergeAddedDefaultColumns(
      storage,
      preferenceKey.value,
      saved.visibleColumnKeys,
      allColumnKeys,
      NEWLY_ADDED_GP_COLUMNS
    ),
    columnOrder: normalizeColumnOrder(saved.columnOrder, allColumnKeys),
    columnWidths: normalizeColumnWidths(saved.columnWidths, allColumnKeys)
  };
  tableSort.value = saved.sort;
  if (saved.query && !keyword.value) keyword.value = saved.query;
}

function getStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function openExport() {
  exportError.value = "";
  showExport.value = true;
}

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize));
    if (currentPage.value !== lastPage) {
      // 导出使用服务端全部筛选结果，不需要逐页加载；保持当前页即可。
    }
    await downloadProcurementLedger({
      ...queryParams(currentPage.value),
      columns: preferences.value.visibleColumnKeys.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出综合采购台账失败");
  } finally {
    exporting.value = false;
  }
}

watch(preferenceKey, loadPreferences, { immediate: true });
watch([statusFilter, scopeFilter, projectFilter, dateFrom, dateTo], () => {
  clearSelection();
  if (!syncingExternalQuery) void load(1);
});
onMounted(() => void load(currentPage.value));
</script>

<template>
  <JgWorkbenchShell
    class="jg-responsive-ledger general-procurement-ledger"
    title="综合采购台账"
  >
    <template #actions>
      <t-button
        variant="outline"
        size="small"
        @click="openExport"
      >
        导出当前筛选
      </t-button>
      <t-button
        v-if="canCreate"
        theme="primary"
        size="small"
        @click="openCreateDialog"
      >
        新建综合采购申请
      </t-button>
    </template>

    <t-alert
      v-if="!loading && !canCreate"
      theme="info"
      message="当前账号暂不能发起采购申请，请联系综合部核对账号状态。"
    />

    <section class="jg-ledger-card gp-ledger-card">
      <div class="jg-ledger-card__tabs gp-ledger-card__head">
        <div
          class="gp-ledger-card__views"
          role="group"
          aria-label="综合采购台账视图"
        >
          <t-button
            v-for="tab in quickViewTabs"
            :key="tab.value"
            variant="text"
            size="small"
            :class="['gp-view-tab', { 'gp-view-tab--active': statusFilter === tab.value }]"
            :aria-pressed="statusFilter === tab.value"
            :disabled="loading"
            @click="statusFilter = tab.value"
          >
            {{ tab.label }}
          </t-button>
        </div>
        <span class="gp-ledger-card__count">共 {{ total }} 条 · 第 {{ currentPage }} 页</span>
      </div>

      <div class="jg-ledger-card__toolbar gp-ledger-toolbar">
        <div class="procurement-filters">
          <label class="procurement-filters__project">
            <span class="sr-only">项目</span>
            <t-select
              v-model="projectFilter"
              :options="[{ label: '全部项目', value: '' }, ...(options?.projects ?? []).map((project) => ({ label: project.name, value: project.id }))]"
              placeholder="全部项目"
            />
          </label>
          <label class="procurement-filters__keyword">
            <span class="sr-only">关键词</span>
            <t-input
              v-model="keyword"
              placeholder="编号、项目、用途、申请人或供应商"
              clearable
              @enter="searchByKeyword"
            />
          </label>
          <div class="procurement-filters__actions">
            <t-button
              variant="outline"
              size="small"
              :loading="loading"
              @click="searchByKeyword"
            >
              查询
            </t-button>
            <t-button
              class="procurement-filters__toggle"
              variant="outline"
              size="small"
              :aria-expanded="advancedFiltersOpen"
              aria-controls="general-procurement-advanced-filters"
              @click="advancedFiltersOpen = !advancedFiltersOpen"
            >
              {{ advancedFiltersOpen ? "收起筛选" : "更多筛选" }}
            </t-button>
            <t-button
              variant="text"
              size="small"
              @click="showColumnSettings = !showColumnSettings"
            >
              {{ showColumnSettings ? "收起列设置" : "列设置" }}
            </t-button>
            <t-button
              v-if="advancedFiltersOpen || scopeFilter !== 'all' || projectFilter || keyword || statusFilter !== 'all' || dateFrom || dateTo"
              variant="text"
              size="small"
              @click="resetFilters"
            >
              重置筛选
            </t-button>
          </div>
          <div
            id="general-procurement-advanced-filters"
            class="procurement-filters__advanced"
            :class="{ 'procurement-filters__advanced--collapsed': !advancedFiltersOpen }"
          >
            <label>
              <span>范围</span>
              <t-select
                v-model="scopeFilter"
                :options="scopeOptions"
                aria-label="采购范围"
              />
            </label>
            <label>
              <span>状态</span>
              <t-select
                v-model="statusFilter"
                :options="statusOptions"
                aria-label="申请状态"
              />
            </label>
            <label>
              <span>开始日期</span>
              <t-date-picker
                v-model="dateFrom"
                value-type="YYYY-MM-DD"
                clearable
              />
            </label>
            <label>
              <span>结束日期</span>
              <t-date-picker
                v-model="dateTo"
                value-type="YYYY-MM-DD"
                clearable
              />
            </label>
          </div>
        </div>
      </div>

      <div
        v-if="showColumnSettings"
        class="gp-column-panel"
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

      <BatchSelectionActionBar
        :selected-count="selectedCount"
        :summary-text="selectionSummaryText"
        primary-label="合并发起报销"
        @clear="clearSelection"
        @primary="startMergedReimbursement"
      />

      <JgResultState
        :loading="loading"
        :error="error"
        :has-results="rows.length > 0"
        empty-title="当前条件下暂无综合采购"
        empty-description="可调整筛选条件，或新建申请；未定内容可留空后保存草稿。"
        @retry="load(currentPage)"
      >
        <div
          v-if="isCompact"
          class="gp-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="open"
          >
            <template #selection="{ item }">
              <t-checkbox
                v-if="rows.find((r) => r.id === item.id)"
                :checked="selectedMap.has(item.id)"
                :disabled="Boolean(rowSelectionDisabledReason(rows.find((r) => r.id === item.id)!))"
                :title="rowSelectionDisabledReason(rows.find((r) => r.id === item.id)!) || '选择合并报销'"
                @change="(checked: boolean) => toggleRowSelection(rows.find((r) => r.id === item.id)!, checked)"
              />
            </template>
          </BusinessMobileCards>
        </div>
        <div
          v-else
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="visibleTableColumns"
            :data="rows"
            :foot-data="gpPageFootData"
            :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
            :loading="loading"
            :sort="tableSort ? { sortBy: tableSort.key, descending: tableSort.direction === 'desc' } : undefined"
            horizontal-scroll-affixed-bottom
            @sort-change="onSortChange"
          >
            <template #selection="{ row }">
              <t-checkbox
                :checked="selectedMap.has(row.id)"
                :disabled="Boolean(rowSelectionDisabledReason(row))"
                :title="rowSelectionDisabledReason(row) || '选择加入合并报销'"
                @change="(checked: boolean) => toggleRowSelection(row, checked)"
              />
            </template>
            <template #code="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                business-type="general_procurement"
                :record-id="row.id"
                :label="row.code"
                mono
              />
            </template>
            <template #estimatedAmount="{ row }">
              <span class="gp-amount">{{ estimatedAmountText(row) }}</span>
            </template>
            <template #actualAmount="{ row }">
              <span class="gp-amount gp-amount--strong">{{ actualAmountText(row) }}</span>
            </template>
            <template #statusLabel="{ row }">
              <t-tag
                size="small"
                :theme="row.status === 'archived' ? 'success' : row.status === 'abandoned' ? 'default' : row.status === 'returned' ? 'danger' : 'warning'"
                variant="light"
              >
                {{ row.statusLabel }}
              </t-tag>
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt, { emptyText: "—" }) }}</span>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ formatBeijingDateTime(row.updatedAt, { emptyText: "" }) }}</span>
            </template>
            <template #operation="{ row }">
              <t-space size="small">
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="general_procurement"
                  :record-id="row.id"
                  label="查看详情"
                />
              </t-space>
            </template>
          </t-table>
        </div>
      </JgResultState>

      <footer class="jg-ledger-card__footer gp-ledger-footer">
        <span>共 {{ total }} 条 · 第 {{ currentPage }} 页</span>
        <t-space
          v-if="total > pageSize"
          size="small"
        >
          <t-button
            size="small"
            variant="outline"
            :disabled="loading || currentPage <= 1"
            @click="load(currentPage - 1)"
          >
            上一页
          </t-button>
          <t-button
            size="small"
            variant="outline"
            :disabled="loading || currentPage * pageSize >= total"
            @click="load(currentPage + 1)"
          >
            下一页
          </t-button>
        </t-space>
      </footer>
    </section>

    <p
      v-if="exportError"
      class="procurement-error"
      role="alert"
    >
      {{ exportError }}
    </p>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出综合采购台账"
      :row-count="total"
      :filters="exportFilters"
      :columns="visibleColumnOptions"
      :visible-column-keys="preferences.visibleColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />

    <ProcurementDraftDrawer
      v-model:visible="createVisible"
      @saved="open"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
.general-procurement-ledger {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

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

.gp-ledger-card__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-height: 44px;
}

.gp-ledger-card__views {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.gp-view-tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.gp-view-tab--active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.gp-view-tab--active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}

.gp-ledger-card__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.gp-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.gp-ledger-card :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.gp-amount {
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-secondary);
}

.gp-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.gp-column-panel {
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.procurement-filters,
.procurement-filters__advanced {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  align-items: center;
  width: 100%;
  min-width: 0;
}

.procurement-filters__advanced {
  flex-basis: 100%;
  align-items: flex-end;
  padding-top: var(--jg-space-xs);
}

.procurement-filters__advanced--collapsed {
  display: none;
}

.procurement-filters label {
  display: grid;
  gap: var(--jg-space-xs);
  flex: 1 1 160px;
  min-width: 0;
}

.procurement-filters .procurement-filters__project {
  flex: 0 1 200px;
}

.procurement-filters .procurement-filters__keyword {
  flex: 1 1 280px;
}

.procurement-filters__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  margin-left: auto;
}

.procurement-filters label > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.gp-mobile-wrap {
  display: none;
}

.gp-ledger-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.procurement-error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .procurement-filters .procurement-filters__project,
  .procurement-filters .procurement-filters__keyword,
  .procurement-filters label {
    flex-basis: 100%;
  }
  .procurement-filters__actions {
    margin-left: 0;
  }
  .gp-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }
}
</style>
