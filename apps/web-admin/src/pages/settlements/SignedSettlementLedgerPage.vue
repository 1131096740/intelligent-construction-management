<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { MessagePlugin } from "tdesign-vue-next";
import {
  downloadSignedSettlementLedgerExport,
  fetchProjects,
  fetchSignedSettlementLedger,
  type SignedSettlementLedgerPage,
  type SignedSettlementLedgerRow
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  mergeAddedDefaultColumns,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences
} from "../../app/personal-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";

const auth = useAuthStore();
const canOpenOriginal = computed(() =>
  auth.user?.roleKeys.some((role) => role === "contract_staff" || role === "contract_director")
);
const preferenceKey = computed(() => auth.user?.id
  ? `jiangkong:web-admin:signed-settlement-ledger:${auth.user.id}`
  : "");

const filters = reactive({ projectId: "", dateFrom: "", dateTo: "", keyword: "", sort: "" });
const applied = ref({ ...filters });
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const result = ref<SignedSettlementLedgerPage | null>(null);
const loading = ref(false);
const error = ref("");
const projectError = ref("");
const exporting = ref(false);
const showExport = ref(false);
const showColumns = ref(false);
const showFilters = ref(false);
const visibleKeys = ref<string[]>([]);
const columnOrder = ref<string[]>([]);
const widths = ref<Record<string, number>>({});
let requestId = 0;

const sortOptions = [
  { label: "最近复核优先", value: "" },
  { label: "复核日期从早到晚", value: "confirmedAt:asc" },
  { label: "项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amountYuan:desc" },
  { label: "金额从低到高", value: "amountYuan:asc" }
];
const columnOptions = computed(() => (result.value?.columns ?? []).map((column) => ({
  key: column.key, label: column.header, required: column.required
})));
const exportFilters = computed(() => {
  const query = applied.value;
  const project = projectOptions.value.find((option) => option.value === query.projectId);
  return [
    { label: "项目", value: project?.label ?? "" },
    { label: "开始日期", value: query.dateFrom },
    { label: "结束日期", value: query.dateTo },
    { label: "关键词", value: query.keyword }
  ].filter((entry) => entry.value);
});
const compactColumns = [
  { colKey: "settlementNo", title: "结算编号" },
  { colKey: "amountYuan", title: "结算金额（元）", align: "right" as const, width: "57%" }
];
const mainColumnKeys = ["settlementNo", "contractName", "amountYuan", "statusLabel"];
const defaultWidths: Record<string, number> = {
  settlementNo: 164, contractName: 210, amountYuan: 196, statusLabel: 110
};
const columns = computed(() => {
  const byKey = new Map(columnOptions.value.map((column) => [column.key, column]));
  const displayed = columnOrder.value.flatMap((key) => {
    const column = byKey.get(key);
    if (!column || (!column.required && !visibleKeys.value.includes(key))) return [];
    return [{
      colKey: key, title: column.label, width: widths.value[key] ?? defaultWidths[key] ?? 156, ellipsis: key !== "amountYuan"
    }];
  });
  return canOpenOriginal.value
    ? [...displayed, { colKey: "operation", title: "原单", width: 96, fixed: "right" as const }]
    : displayed;
});
const detailColumns = computed(() => columns.value.filter((column) =>
  !mainColumnKeys.includes(column.colKey) && column.colKey !== "operation"
));
const showContract = computed(() => columns.value.some((column) => column.colKey === "contractName"));
const showStatus = computed(() => columns.value.some((column) => column.colKey === "statusLabel"));
const exportColumnKeys = computed(() =>
  columnOrder.value.filter((key) => columns.value.some((column) => column.colKey === key))
);

const NEWLY_ADDED_SIGNED_SETTLEMENT_COLUMNS = ["ownerName"] as const;

function readPreferences() {
  const keys = normalizeColumnOrder(mainColumnKeys, columnOptions.value.map((column) => column.key));
  const saved = preferenceKey.value
    ? readPersonalTablePreferences(window.localStorage, preferenceKey.value, keys)
    : null;
  visibleKeys.value = saved && preferenceKey.value
    ? mergeAddedDefaultColumns(
        window.localStorage,
        preferenceKey.value,
        saved.visibleColumnKeys,
        keys,
        NEWLY_ADDED_SIGNED_SETTLEMENT_COLUMNS
      )
    : keys;
  columnOrder.value = saved?.columnOrder ?? keys;
  widths.value = saved?.columnWidths ?? {};
}

function updatePreferences(
  keys: string[] = visibleKeys.value,
  order: string[] = columnOrder.value,
  columnWidths: Record<string, number> = widths.value
) {
  const allKeys = columnOptions.value.map((column) => column.key);
  visibleKeys.value = normalizeVisibleColumnKeys(keys, allKeys);
  columnOrder.value = normalizeColumnOrder(order, allKeys);
  widths.value = normalizeColumnWidths(columnWidths, allKeys);
  if (preferenceKey.value) {
    writePersonalTablePreferences(window.localStorage, preferenceKey.value, {
      query: "",
      visibleColumnKeys: visibleKeys.value,
      columnOrder: columnOrder.value,
      columnWidths: widths.value,
      knownColumnKeys: allKeys
    });
  }
}

async function load(page = 1, query = applied.value) {
  const id = ++requestId;
  loading.value = true;
  error.value = "";
  try {
    const next = await fetchSignedSettlementLedger({ ...query, page, pageSize: 20 });
    if (id !== requestId) return;
    result.value = next;
    applied.value = query;
  } catch (failure) {
    if (id === requestId) error.value = formatUnknownApiError(failure, "读取已复核结算失败");
  } finally {
    if (id === requestId) loading.value = false;
  }
}

function search() {
  showFilters.value = false;
  void load(1, { ...filters, keyword: filters.keyword.trim() });
}

function originalRoute(row: SignedSettlementLedgerRow) {
  return {
    path: "/结算工作台/已签登记",
    query: { projectId: row.projectId, settlementId: row.settlementId }
  };
}

async function exportLedger() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    await downloadSignedSettlementLedgerExport({ ...applied.value, columns: exportColumnKeys.value });
    showExport.value = false;
  } catch (failure) {
    MessagePlugin.error(formatUnknownApiError(failure, "导出已复核结算失败"));
  } finally {
    exporting.value = false;
  }
}

watch([preferenceKey, () => result.value?.columns.map((column) => column.key).join(",")], readPreferences);
onMounted(async () => {
  void load();
  try {
    projectOptions.value = (await fetchProjects()).map((project) => ({ label: project.name, value: project.id }));
  } catch (failure) {
    projectError.value = formatUnknownApiError(failure, "读取授权项目失败");
  }
});
</script>

<template>
  <JgWorkbenchShell title="结算台账">
    <template #actions>
      <t-button variant="outline" size="small" :disabled="loading || !result || Boolean(error)" @click="showExport = true">
        导出当前筛选
      </t-button>
    </template>

    <section class="jg-ledger-card signed-settlement-ledger-card">
      <div class="jg-ledger-card__tabs signed-ledger-head">
        <span class="signed-ledger-head__title">已复核结算记录</span>
        <span class="signed-ledger-head__count">共 {{ result?.meta.total ?? 0 }} 条</span>
      </div>

      <div class="jg-ledger-card__toolbar">
        <form aria-label="结算查询" class="ledger-search" @submit.prevent="search">
          <div class="ledger-search__bar">
            <t-input
              v-model="filters.keyword"
              size="small"
              aria-label="关键词"
              placeholder="结算编号、合同或业务双方"
              clearable
            />
            <t-button type="submit" theme="primary" size="small" :loading="loading">查询</t-button>
            <t-button
              variant="outline"
              size="small"
              aria-controls="signed-ledger-filters"
              :aria-expanded="showFilters"
              @click="showFilters = !showFilters"
            >
              {{ showFilters ? "收起筛选" : "筛选" }}
            </t-button>
            <t-button variant="text" size="small" :disabled="!result" @click="showColumns = !showColumns">
              {{ showColumns ? "收起列设置" : "列设置" }}
            </t-button>
          </div>
          <div v-show="showFilters" id="signed-ledger-filters" class="ledger-filters">
            <label>
              <span>项目</span>
              <t-select v-model="filters.projectId" size="small" :options="[{ label: '全部授权项目', value: '' }, ...projectOptions]" />
            </label>
            <label>
              <span>开始日期</span>
              <t-date-picker v-model="filters.dateFrom" size="small" value-type="YYYY-MM-DD" clearable />
            </label>
            <label>
              <span>结束日期</span>
              <t-date-picker v-model="filters.dateTo" size="small" value-type="YYYY-MM-DD" clearable />
            </label>
            <label>
              <span>排序</span>
              <t-select v-model="filters.sort" size="small" :options="sortOptions" />
            </label>
          </div>
        </form>
        <div v-if="exportFilters.length" class="ledger-search__bar applied-filters" aria-label="当前筛选">
          <t-tag v-for="filter in exportFilters" :key="filter.label" size="small" variant="outline">
            {{ filter.label }} · {{ filter.value }}
          </t-tag>
        </div>
        <BusinessFeedback v-if="projectError" state="info" title="项目筛选暂不可用" :description="projectError" />
        <LedgerColumnSettings
          v-if="showColumns"
          :columns="columnOptions"
          :visible-column-keys="visibleKeys"
          :column-order="columnOrder"
          :column-widths="widths"
          @update:visible-column-keys="updatePreferences($event)"
          @update:column-order="updatePreferences(visibleKeys, $event)"
          @update:column-widths="updatePreferences(visibleKeys, columnOrder, $event)"
        />
      </div>

      <BusinessFeedback v-if="error" state="error" title="结算台账读取失败" :description="error" action-label="重试" @action="search" />
      <template v-else>
        <div class="jg-table-region jg-table-region--wide jg-desktop-record-list">
          <t-table row-key="id" size="small" hover table-layout="fixed" :columns="columns" :data="result?.rows ?? []" :loading="loading" horizontal-scroll-affixed-bottom>
            <template #settlementNo="{ row }">
              <JgBusinessRecordLink
                :to="canOpenOriginal ? originalRoute(row) : null"
                :label="row.settlementNo"
                mono
              />
            </template>
            <template #amountYuan="{ row }"><span class="ledger-amount">{{ row.amount }}</span></template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :to="originalRoute(row)"
                class="ledger-original-link"
                label="查看原单"
              />
            </template>
            <template #empty>当前条件下暂无已复核结算</template>
          </t-table>
        </div>
        <div class="jg-mobile-record-list signed-mobile-list" :aria-busy="loading">
          <BusinessFeedback v-if="loading" state="loading" title="正在读取结算台账" description="" />
          <EmptyBusinessState
            v-else-if="!result?.rows.length"
            title="当前条件下暂无已复核结算"
            description="可以调整筛选条件后重新查询。"
          />
          <t-table
            v-else
            class="ledger-compact"
            aria-label="已复核结算"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="compactColumns"
            :data="result.rows"
          >
            <template #settlementNo="{ row }">
              <strong class="jg-mono-code">{{ row.settlementNo }}</strong>
              <span v-if="showContract && row.contractName" class="ledger-compact__contract">{{ row.contractName }}</span>
              <details v-if="detailColumns.length" class="ledger-compact__details">
                <summary>台账字段</summary>
                <dl>
                  <div v-for="column in detailColumns" :key="column.colKey">
                    <dt>{{ column.title }}</dt>
                    <dd>{{ row[column.colKey as keyof SignedSettlementLedgerRow] ?? "—" }}</dd>
                  </div>
                </dl>
              </details>
            </template>
            <template #amountYuan="{ row }">
              <span class="ledger-amount">{{ row.amount }}</span>
              <span v-if="showStatus" class="ledger-compact__status">{{ row.statusLabel }}</span>
              <JgBusinessRecordLink
                v-if="canOpenOriginal"
                :to="originalRoute(row)"
                class="ledger-original-link"
                label="查看原单"
              />
            </template>
          </t-table>
        </div>
        <div v-if="result && result.meta.totalPages > 1" class="signed-ledger-pagination">
          <t-pagination
            :current="result.meta.page"
            :total="result.meta.total"
            :page-size="result.meta.pageSize"
            :show-page-size="false"
            @current-change="load($event)"
          />
        </div>
      </template>
    </section>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出已复核结算"
      :row-count="result?.meta.total ?? 0"
      :filters="exportFilters"
      :columns="columnOptions"
      :visible-column-keys="exportColumnKeys"
      :busy="exporting"
      @confirm="exportLedger"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
.signed-settlement-ledger-card { overflow: hidden; }
.signed-ledger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}
.signed-ledger-head__title { font-size: 14px; font-weight: 600; color: var(--jg-text-strong); }
.signed-ledger-head__count { font-size: 12px; color: var(--jg-color-text-secondary); font-variant-numeric: tabular-nums; }
.signed-mobile-list { padding: 12px; }
.signed-ledger-pagination {
  padding: 12px 16px;
  border-top: 1px solid var(--jg-border);
  display: flex;
  justify-content: flex-end;
}

.ledger-search {
  display: grid;
  gap: var(--jg-space-sm);
}

.ledger-search__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ledger-search__bar :deep(.t-input__wrap) {
  flex: 0 1 320px;
  min-width: min(100%, 180px);
}

.applied-filters {
  margin-top: 8px;
}

.ledger-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  align-items: end;
  gap: 10px 12px;
}

.ledger-filters label {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.ledger-filters label > span {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.ledger-compact :deep(table) {
  border-collapse: separate;
  border-spacing: 0 var(--jg-space-xs);
}

.ledger-compact :deep(td) {
  border-block: var(--jg-border-width-base) solid var(--jg-color-border);
}

.ledger-compact :deep(td:first-child) {
  border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel) 0 0 var(--jg-radius-panel);
}

.ledger-compact :deep(td:last-child) {
  border-inline-end: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: 0 var(--jg-radius-panel) var(--jg-radius-panel) 0;
}

.ledger-compact :deep(td) {
  overflow-wrap: anywhere;
}

.ledger-compact :deep(th) {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.ledger-compact__contract,
.ledger-compact__status {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.ledger-amount {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.ledger-compact__details {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
}

.ledger-compact__details summary {
  width: fit-content;
  min-height: 44px;
  align-content: center;
  cursor: pointer;
}

.ledger-compact__details dl {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
}

.ledger-compact__details dd {
  margin: 0;
}

.ledger-original-link {
  display: inline-flex;
  align-items: center;
  color: var(--jg-color-brand);
}

@media (max-width: 720px) {
  .ledger-original-link {
    min-height: 44px;
  }
}
</style>
