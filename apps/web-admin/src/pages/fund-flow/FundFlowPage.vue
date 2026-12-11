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
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";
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
const isCompact = useCompactViewport(720);
const projects = ref<ProjectOptionReadModel[]>([]);
const companies = ref<ProjectParticipatingCompanyOption[]>([]);
const projectId = ref(typeof route.query.project === "string" ? route.query.project : "");
const companyEntityId = ref("");
const dateFrom = ref("");
const dateTo = ref("");
const type = ref<FundFlowType | "">("");
const page = ref(1);
const pageSize = 100;
let syncingExternalFundFlowQuery = false;
useUrlQuerySync({
  route,
  router,
  fields: {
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
  { colKey: "action", title: "原记录", width: 100 }
];
const displayRows = computed(() =>
  (result.value?.rows ?? []).map((row) => ({
    ...row,
    projectText: `${row.projectCode} · ${row.projectName}`,
    occurredText: dateTime(row.occurredAt),
    amountText: amount(row.amountCents),
    balanceText: amount(row.balanceAfterCents),
    descriptionText: row.description ?? "—"
  }))
);
const summary = computed(() => {
  const value = result.value?.summary;
  return value ? [
    { label: "流入", value: amount(value.inflowCents) },
    { label: "流出", value: amount(value.outflowCents) },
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
      pageSize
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
  return value.replace("T", " ").slice(0, 16);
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

function previousPage() {
  if (page.value > 1) {
    page.value -= 1;
    void load();
  }
}
function nextPage() {
  if (result.value && page.value < result.value.meta.totalPages) {
    page.value += 1;
    void load();
  }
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
    <BusinessPageHeader title="资金流水">
      <template #actions>
        <t-button
          theme="primary"
          size="small"
          :loading="exporting"
          @click="exportRows"
        >
          导出当前筛选流水
        </t-button>
      </template>
    </BusinessPageHeader>

    <section class="jg-ledger-card flow-ledger">
      <div class="jg-ledger-card__tabs flow-ledger__head">
        <h2>资金流水明细</h2>
        <div
          v-if="summary.length && !loading && !errorMessage"
          class="flow-summary-inline"
          aria-label="资金流水汇总"
        >
          <span
            v-for="item in summary"
            :key="item.label"
            class="flow-summary-chip"
          >
            <span>{{ item.label }}</span>
            <strong>{{ item.value }}</strong>
          </span>
        </div>
      </div>

      <div
        class="jg-ledger-card__toolbar filter-bar"
        aria-label="资金流水筛选"
        role="group"
      >
        <label>
          <span>项目</span>
          <t-select v-model="projectId" :options="projectOptions" placeholder="选择项目" />
        </label>
        <label>
          <span>资金主体</span>
          <t-select v-model="companyEntityId" :options="companyOptions" placeholder="选择资金主体" :disabled="!projectId" />
        </label>
        <label>
          <span>资金类型</span>
          <t-select v-model="type" :options="typeOptions" placeholder="选择资金类型" />
        </label>
        <label class="filter-bar__date">
          <span>开始日期</span>
          <t-date-picker v-model="dateFrom" placeholder="选择开始日期" clearable />
        </label>
        <label class="filter-bar__date">
          <span>结束日期</span>
          <t-date-picker v-model="dateTo" placeholder="选择结束日期" clearable />
        </label>
      </div>

      <JgResultState
        :loading="loading"
        :has-results="displayRows.length > 0"
        :error="errorMessage"
        empty-title="当前筛选暂无可查看的资金流水"
        @retry="load"
      >
        <div v-if="isCompact" class="flow-mobile-wrap">
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMobileSource"
          />
        </div>
        <div v-else class="jg-table-region jg-table-region--wide jg-desktop-record-list">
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
              <span class="flow-amount">{{ row.balanceText }}</span>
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

      <div
        v-if="displayRows.length"
        class="jg-ledger-summary-bar"
        aria-label="本页资金流水汇总"
      >
        <span>本页共 {{ displayRows.length }} 笔 <JgBusinessHelp term="经营净现金流" /></span>
        <div class="jg-ledger-summary-bar__metrics">
          <span class="jg-ledger-summary-bar__item">
            流入 <strong class="jg-money--inflow">+{{ formatCentsBigIntYuan(fundFlowPageTotals.inflowCents) }}</strong>
          </span>
          <span class="jg-ledger-summary-bar__item">
            流出 <strong class="jg-money--outflow">-{{ formatCentsBigIntYuan(fundFlowPageTotals.outflowCents) }}</strong>
          </span>
          <span class="jg-ledger-summary-bar__item">
            净变动
            <strong
              :class="fundFlowPageTotals.netCents < 0n ? 'jg-money--risk' : 'jg-money--inflow'"
            >{{ fundFlowPageTotals.netCents > 0n ? "+" : "" }}{{ formatCentsBigIntYuan(fundFlowPageTotals.netCents) }}</strong>
          </span>
        </div>
      </div>

      <footer class="jg-ledger-card__footer pager">
        <span>第 {{ result?.meta.page ?? 1 }} / {{ result?.meta.totalPages || 1 }} 页</span>
        <t-space size="small">
          <t-button size="small" variant="outline" :disabled="page <= 1" @click="previousPage">上一页</t-button>
          <t-button size="small" variant="outline" :disabled="!result || page >= result.meta.totalPages" @click="nextPage">下一页</t-button>
        </t-space>
      </footer>
    </section>
  </section>
</template>

<style scoped>
.page-shell {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.flow-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  min-height: 44px;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.flow-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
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
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.filter-bar {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: var(--jg-space-sm);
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
  color: var(--jg-color-text-secondary);
}

.flow-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.flow-mobile-wrap {
  display: none;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 720px) {
  .flow-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }
}
</style>
