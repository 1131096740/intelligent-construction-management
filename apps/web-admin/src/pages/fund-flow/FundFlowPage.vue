<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  downloadFundFlowExport,
  fetchFundFlows,
  type FundFlowFilters,
  type FundFlowPage,
  type FundFlowRow,
  type FundFlowType
} from "../../api/fund-flow.api";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { fetchProjectParticipatingCompanyOptions, type ProjectParticipatingCompanyOption } from "../../api/project-operating-profile.api";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgResultState from "../../components/JgResultState.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import {
  formatCentsBigIntYuan,
  parseCentsString,
  resolveStickyHeaderAffix
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useCompactViewport } from "../../composables/useCompactViewport";

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();
const projects = ref<ProjectOptionReadModel[]>([]);
const companies = ref<ProjectParticipatingCompanyOption[]>([]);
const projectId = ref(typeof route.query.project === "string" ? route.query.project : "");
const companyEntityId = ref("");
const dateFrom = ref("");
const dateTo = ref("");
const type = ref<FundFlowType | "">("");
const keyword = ref("");
const page = ref(1);
const pageSize = ref(100);
let syncingExternalFundFlowQuery = false;
useUrlQuerySync({
  route,
  router,
  fields: {
    project: { type: "string", state: projectId, debounceMs: 0 },
    dateFrom: { type: "string", state: dateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: dateTo, debounceMs: 0 },
    type: {
      type: "enum",
      state: type,
      allowed: ["", "receipt", "payment", "transfer_in", "transfer_out", "refund"],
      defaultValue: "",
      debounceMs: 0
    },
    page: { type: "page", state: page }
  },
  onExternalSync: () => {
    syncingExternalFundFlowQuery = true;
    void load();
    queueMicrotask(() => {
      syncingExternalFundFlowQuery = false;
    });
  }
});
const fundFlowPageTotals = computed(() => {
  let inflowCents = 0n;
  let outflowCents = 0n;
  for (const row of displayRows.value) {
    const cents = parseCentsString(row.amountCents);
    if (cents === null) continue;
    const abs = cents < 0n ? -cents : cents;
    if (row.directionLabel === "流入") inflowCents += abs;
    else outflowCents += abs;
  }
  return {
    inflowCents,
    outflowCents,
    netCents: inflowCents - outflowCents
  };
});
const fundFlowPageFootData = computed(() => {
  if (!displayRows.value.length) return [];
  const { netCents } = fundFlowPageTotals.value;
  return [
    {
      occurredText: `本页净变动（${displayRows.value.length} 笔）`,
      amountText: `${netCents > 0n ? "+" : ""}${formatCentsBigIntYuan(netCents)}`
    }
  ];
});
const result = ref<FundFlowPage | null>(null);
const loading = ref(false);
const exporting = ref(false);
const errorMessage = ref("");

const typeOptions = [
  { label: "全部类型", value: "" },
  { label: "到账", value: "receipt" },
  { label: "付款", value: "payment" },
  { label: "转入", value: "transfer_in" },
  { label: "转出", value: "transfer_out" },
  { label: "退款", value: "refund" }
];
const projectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
]);
const companyOptions = computed(() => [
  { label: "全部资金主体", value: "" },
  ...companies.value.map((company) => ({
    label: company.name,
    value: company.id
  }))
]);
const columns = [
  { colKey: "projectText", title: "项目", width: 220 },
  { colKey: "occurredText", title: "发生时间", width: 150 },
  { colKey: "holderName", title: "资金主体", width: 180 },
  { colKey: "directionLabel", title: "方向", width: 80 },
  { colKey: "typeLabel", title: "类型", width: 90 },
  { colKey: "amountText", title: "金额（元）", width: 140, align: "right" as const },
  { colKey: "balanceText", title: "余额（元）", width: 140, align: "right" as const },
  { colKey: "sourceTypeLabel", title: "来源", width: 150 },
  { colKey: "sourceBusinessCode", title: "业务编号", width: 180 },
  { colKey: "descriptionText", title: "说明", width: 220 },
  { colKey: "action", title: "原记录", width: 110, fixed: "right" as const }
];
const rawDisplayRows = computed(() =>
  (result.value?.rows ?? []).map((row) => {
    const balanceCents = parseCentsString(row.balanceAfterCents);
    return {
      ...row,
      projectText: `${row.projectCode} · ${row.projectName}`,
      occurredText: dateTime(row.occurredAt),
      amountText: amount(row.amountCents),
      balanceText: amount(row.balanceAfterCents),
      balanceIsRisk: balanceCents !== null && balanceCents < 0n,
      descriptionText: row.description ?? "—"
    };
  })
);
const displayRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return rawDisplayRows.value;
  return rawDisplayRows.value.filter((row) =>
    [
      row.sourceBusinessCode,
      row.holderName,
      row.projectText,
      row.sourceTypeLabel,
      row.typeLabel,
      row.descriptionText
    ]
      .join(" ")
      .toLowerCase()
      .includes(kw)
  );
});
const hasActiveFilters = computed(
  () =>
    Boolean(projectId.value) ||
    Boolean(companyEntityId.value) ||
    Boolean(type.value) ||
    Boolean(dateFrom.value) ||
    Boolean(dateTo.value) ||
    Boolean(keyword.value.trim())
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (projectId.value) {
    const label =
      projectOptions.value.find((option) => option.value === projectId.value)?.label ?? projectId.value;
    chips.push({ key: "project", label: "项目", valueLabel: label });
  }
  if (companyEntityId.value) {
    const label =
      companyOptions.value.find((option) => option.value === companyEntityId.value)?.label ??
      companyEntityId.value;
    chips.push({ key: "company", label: "资金主体", valueLabel: label });
  }
  if (type.value) {
    const label = typeOptions.find((option) => option.value === type.value)?.label ?? type.value;
    chips.push({ key: "type", label: "类型", valueLabel: label });
  }
  if (dateFrom.value) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: dateFrom.value });
  }
  if (dateTo.value) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: dateTo.value });
  }
  return chips;
});
function resetFilters() {
  projectId.value = "";
  companyEntityId.value = "";
  type.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  keyword.value = "";
  page.value = 1;
}
function removeFilterChip(key: string) {
  if (key === "project") projectId.value = "";
  if (key === "company") companyEntityId.value = "";
  if (key === "type") type.value = "";
  if (key === "dateFrom") dateFrom.value = "";
  if (key === "dateTo") dateTo.value = "";
}
function handlePageChange(pageInfo: { current: number; pageSize: number }) {
  page.value = pageInfo.current;
  pageSize.value = pageInfo.pageSize;
  void load();
}
const summary = computed(() => {
  const value = result.value?.summary;
  return value ? [
    { label: "流入", value: `+${amount(value.inflowCents)}` },
    { label: "流出", value: `-${amount(value.outflowCents)}` },
    { label: "退款", value: amount(value.refundCents) },
    { label: "流水笔数", value: String(value.rowCount) }
  ] : [];
});
const mobileRows = computed(() => displayRows.value.map((row) => ({
  id: row.id,
  title: `${row.typeLabel} · ${row.occurredText}`,
  meta: `${row.projectText} · ${row.holderName}`,
  amount: `${row.directionLabel} ${row.amountText}`,
  facts: [
    { label: "发生后余额", value: row.balanceText },
    { label: "来源", value: row.sourceTypeLabel },
    { label: "业务编号", value: row.sourceBusinessCode },
    ...(row.description ? [{ label: "说明", value: row.description }] : [])
  ],
  nextAction: "查看原记录",
  to: sourceLocation(row)
})));
function openMobileSource(id: string) {
  const row = displayRows.value.find((item) => item.id === id);
  if (row) openSource(row);
}

function filters(): FundFlowFilters {
  return {
    ...(projectId.value ? { projectId: projectId.value } : {}),
    ...(companyEntityId.value ? { companyEntityId: companyEntityId.value } : {}),
    ...(dateFrom.value ? { dateFrom: dateFrom.value } : {}),
    ...(dateTo.value ? { dateTo: dateTo.value } : {}),
    ...(type.value ? { type: type.value } : {})
  };
}

let fundFlowRequestId = 0;
let suppressCompanyFilterWatch = false;

async function load() {
  const requestId = ++fundFlowRequestId;
  loading.value = true;
  errorMessage.value = "";
  try {
    const next = await fetchFundFlows({
      ...filters(),
      page: page.value,
      pageSize: pageSize.value
    });
    if (requestId === fundFlowRequestId) {
      result.value = next;
    }
  } catch (error) {
    if (requestId === fundFlowRequestId) {
      errorMessage.value = formatUnknownApiError(error, "读取资金流水失败");
    }
  } finally {
    if (requestId === fundFlowRequestId) {
      loading.value = false;
    }
  }
}

async function loadCompanies() {
  if (companyEntityId.value) {
    suppressCompanyFilterWatch = true;
    companyEntityId.value = "";
  }
  companies.value = [];
  if (!projectId.value) return;
  try {
    companies.value = await fetchProjectParticipatingCompanyOptions(projectId.value);
  } catch {
    companies.value = [];
  }
}

async function exportRows() {
  exporting.value = true;
  try {
    await downloadFundFlowExport(filters());
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "导出资金流水失败");
  } finally {
    exporting.value = false;
  }
}

function amount(value: string) {
  return `¥${centsTextToYuanText(value)}`;
}

function dateTime(value: string) {
  return formatBeijingDateTime(value);
}

function sourceLocation(row: FundFlowRow) {
  return row.sourceType.includes("settlement")
    ? { path: "/结算工作台", query: { project: row.projectId } }
    : row.sourceType === "payment_execution"
      ? { path: `/付款管理/${encodeURIComponent(row.factId)}` }
      : row.sourceType === "company_transfer_event"
        ? { path: "/公司互转台账", query: { projectId: row.projectId } }
        : row.sourceType === "fund_movement"
          ? { path: "/资金移动工作台", query: { project: row.projectId } }
          : { path: "/项目经营", query: { project: row.projectId } };
}

function openSource(row: FundFlowRow) {
  openRouteInNewTab(router, sourceLocation(row));
}

onMounted(async () => {
  await Promise.all([
    fetchProjects()
      .then((items) => {
        projects.value = items;
      })
      .catch(() => {
        projects.value = [];
      }),
    loadCompanies(),
    load()
  ]);
});
watch([projectId], async () => {
  page.value = 1;
  await Promise.all([loadCompanies(), load()]);
});
watch([companyEntityId, dateFrom, dateTo, type], () => {
  if (syncingExternalFundFlowQuery) return;
  if (suppressCompanyFilterWatch) {
    suppressCompanyFilterWatch = false;
    return;
  }
  page.value = 1;
  void load();
});
</script>

<template>
  <section class="page-shell jg-responsive-ledger">
    <JgPageHeader title="资金流水">
      <template #actions>
        <t-button
          theme="primary"
          size="medium"
          :loading="exporting"
          @click="exportRows"
        >
          导出当前筛选
        </t-button>
      </template>
    </JgPageHeader>

    <JgLedgerCard
      class="flow-ledger"
      title="资金流水明细"
      table-width-mode="wide"
      aria-label="资金流水明细台账"
    >
      <template
        v-if="summary.length && !loading && !errorMessage"
        #tabs-extra
      >
        <div
          class="flow-summary-inline"
          aria-label="资金流水汇总"
        >
          <span
            v-for="item in summary"
            :key="item.label"
            class="flow-summary-chip"
          >
            <span>{{ item.label }}</span>
            <strong
              :class="
                item.label === '流入'
                  ? 'jg-money--inflow'
                  : item.label === '流出'
                    ? 'jg-money--outflow'
                    : 'jg-money'
              "
            >{{ item.value }}</strong>
          </span>
          <JgBusinessHelp term="经营净现金流" />
        </div>
      </template>

      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="server"
          embedded
          keyword-placeholder="搜索业务编号 / 资金主体 / 项目 / 说明"
          keyword-aria-label="搜索资金流水业务编号、资金主体、项目或说明"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <div
            class="filter-bar"
            aria-label="资金流水筛选"
            role="group"
          >
            <label>
              <span>项目</span>
              <t-select
                v-model="projectId"
                :options="projectOptions"
                size="medium"
                filterable
                clearable
                placeholder="选择项目"
              />
            </label>
            <label>
              <span>资金主体</span>
              <t-select
                v-model="companyEntityId"
                :options="companyOptions"
                size="medium"
                clearable
                :placeholder="projectId ? '选择资金主体' : '请先选择项目'"
                :disabled="!projectId"
              />
            </label>
            <label>
              <span>资金类型</span>
              <t-select
                v-model="type"
                :options="typeOptions"
                size="medium"
                placeholder="选择资金类型"
              />
            </label>
            <label class="filter-bar__date">
              <span>开始日期</span>
              <t-date-picker
                v-model="dateFrom"
                size="medium"
                placeholder="选择开始日期"
                clearable
              />
            </label>
            <label class="filter-bar__date">
              <span>结束日期</span>
              <t-date-picker
                v-model="dateTo"
                size="medium"
                placeholder="选择结束日期"
                clearable
              />
            </label>
          </div>
        </JgFilterBar>
      </template>

      <JgResultState
        :loading="loading"
        :has-results="displayRows.length > 0"
        :error="errorMessage"
        empty-title="当前筛选暂无可查看的资金流水"
        @retry="load"
      >
        <div
          v-if="isCompact"
          class="flow-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMobileSource"
          />
        </div>
        <div
          v-else
          class="jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            table-content-width="1650px"
            :columns="columns"
            :data="displayRows"
            :foot-data="fundFlowPageFootData"
            :header-affixed-top="resolveStickyHeaderAffix(displayRows.length, true)"
            :loading="loading"
            :max-height="displayRows.length >= 60 ? 640 : undefined"
            :scroll="{ type: 'virtual', rowHeight: 44, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
            horizontal-scroll-affixed-bottom
          >
            <template #occurredText="{ row }">
              <span class="jg-mono-code">{{ row.occurredText }}</span>
            </template>
            <template #directionLabel="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="row.directionLabel === '流入' ? 'success' : 'default'"
              >
                {{ row.directionLabel }}
              </t-tag>
            </template>
            <template #amountText="{ row }">
              <span
                class="flow-amount flow-amount--strong"
                :class="row.directionLabel === '流入' ? 'jg-money--inflow' : 'jg-money--outflow'"
              >{{ row.directionLabel === "流入" ? `+${row.amountText}` : `-${row.amountText}` }}</span>
            </template>
            <template #balanceText="{ row }">
              <span
                class="flow-amount"
                :class="row.balanceIsRisk ? 'jg-money--risk' : 'jg-money'"
              >{{ row.balanceText }}</span>
            </template>
            <template #sourceBusinessCode="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="sourceLocation(row)"
                :label="row.sourceBusinessCode"
                mono
              />
            </template>
            <template #action="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="sourceLocation(row)"
                label="查看原记录"
              />
            </template>
          </t-table>
        </div>
      </JgResultState>

      <template
        v-if="result && result.meta.total > 0"
        #footer
      >
        <t-pagination
          :current="page"
          :page-size="pageSize"
          :total="result.meta.total"
          :page-size-options="[20, 50, 100]"
          size="small"
          show-jumper
          @change="handlePageChange"
        />
      </template>
    </JgLedgerCard>
  </section>
</template>

<style scoped>
.page-shell {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.flow-summary-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}

.flow-summary-chip {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

.flow-summary-chip strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.filter-bar {
  display: grid;
  flex: 1 1 100%;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: var(--jg-space-sm);
  min-width: 0;
}

.filter-bar :deep(.t-select__wrap),
.filter-bar :deep(.t-date-picker) {
  width: 100%;
  min-width: 0;
}

.filter-bar label {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.flow-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.flow-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.flow-amount {
  font-variant-numeric: tabular-nums;
}

.flow-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
}

.flow-mobile-wrap {
  display: none;
}

@media (max-width: 767px) {
  .flow-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }
}
</style>
