<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { MessagePlugin, type PrimaryTableCol } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  exportProjectsOverviewComparisonExcel,
  fetchProjectsOverviewComparison,
  type ProjectsOverviewComparisonResponse,
  type ProjectsOverviewComparisonRow,
  type ProjectsOverviewModeFilter
} from "../../../api/finance-reports.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import JgLedgerCard from "../../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgResultState from "../../../components/JgResultState.vue";
import {
  PROJECT_MODE_FILTER_OPTIONS,
  formatReportYuan,
  internalBankPositionTag,
  reportAmountToneClass
} from "../finance-reports.helpers";

const filters = reactive<{
  keyword: string;
  mode: ProjectsOverviewModeFilter;
}>({
  keyword: "",
  mode: "all"
});

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<ProjectsOverviewComparisonResponse | null>(null);

const hasActiveFilters = computed(
  () => Boolean(filters.keyword.trim()) || filters.mode !== "all"
);

const summaryCards = computed(() => {
  const s = report.value?.summary;
  if (!s) return [];
  return [
    { label: "对比项目数", value: `${s.projectCount} 个`, tone: "fr-amount--brand" },
    { label: "业主已结收入合计", value: formatReportYuan(s.totalOwnerIncomeYuan), tone: "fr-amount--neutral" },
    { label: "营业外收入合计", value: formatReportYuan(s.totalNonOperatingIncomeYuan), tone: "fr-amount--neutral" },
    { label: "已确认成本合计", value: formatReportYuan(s.totalConfirmedCostYuan), tone: "fr-amount--neutral" },
    {
      label: "经营毛利合计",
      value: formatReportYuan(s.totalOperatingProfitYuan, { signed: true }),
      tone: reportAmountToneClass(s.totalOperatingProfitYuan)
    },
    { label: "业主已收款合计", value: formatReportYuan(s.totalOwnerReceivedYuan), tone: "fr-amount--neutral" },
    { label: "施工企业留存合计", value: formatReportYuan(s.totalAffiliateRetainedYuan), tone: "fr-amount--neutral" },
    { label: "对外实付合计", value: formatReportYuan(s.totalExternalPaidYuan), tone: "fr-amount--neutral" },
    {
      label: "应付未付合计",
      value: formatReportYuan(s.totalUnpaidPayableYuan),
      tone: reportAmountToneClass(s.totalUnpaidPayableYuan, { invert: true })
    },
    {
      label: "内部银行净头寸合计",
      value: formatReportYuan(s.totalInternalBankNetPositionYuan, { signed: true }),
      tone: reportAmountToneClass(s.totalInternalBankNetPositionYuan)
    }
  ];
});

const columns: PrimaryTableCol<ProjectsOverviewComparisonRow>[] = [
  { colKey: "projectName", title: "项目名称与编号", minWidth: 230, fixed: "left" },
  { colKey: "executionModeLabel", title: "工程模式", width: 148 },
  { colKey: "ownerContractAmountYuan", title: "业主合同额", width: 164, align: "right" },
  { colKey: "ownerSettledIncomeYuan", title: "业主已结收入", width: 164, align: "right" },
  { colKey: "nonOperatingIncomeYuan", title: "营业外收入", width: 164, align: "right" },
  { colKey: "confirmedCostYuan", title: "已确认成本", width: 164, align: "right" },
  { colKey: "legacyDebtOffsetYuan", title: "旧欠抵扣", width: 164, align: "right" },
  { colKey: "operatingProfitYuan", title: "经营毛利", width: 164, align: "right" },
  { colKey: "grossMarginPercent", title: "毛利率", width: 112, align: "right" },
  { colKey: "ownerReceivedYuan", title: "业主已收款", width: 164, align: "right" },
  { colKey: "affiliateRetainedYuan", title: "施工企业留存", width: 164, align: "right" },
  { colKey: "externalPaidYuan", title: "对外实付", width: 164, align: "right" },
  { colKey: "unpaidPayableYuan", title: "应付未付", width: 164, align: "right" },
  { colKey: "internalBankNetPositionYuan", title: "内部银行净头寸", width: 236, align: "right", fixed: "right" }
];

async function loadReport() {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await fetchProjectsOverviewComparison({
      keyword: filters.keyword.trim() || undefined,
      mode: filters.mode
    });
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载多项目经营盈亏与现金流对比总表失败");
  } finally {
    loading.value = false;
  }
}

function handleResetFilters() {
  filters.keyword = "";
  filters.mode = "all";
  void loadReport();
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportProjectsOverviewComparisonExcel({
      keyword: filters.keyword.trim() || undefined,
      mode: filters.mode
    });
    MessagePlugin.success(`已导出多项目对比表：${result.fileName}`);
  } catch (error) {
    MessagePlugin.error(formatUnknownApiError(error, "导出多项目经营对比总表失败"));
  } finally {
    exporting.value = false;
  }
}

onMounted(() => {
  void loadReport();
});
</script>

<template>
  <div class="fr-tab-panel">
    <JgFilterBar
      v-model:keyword="filters.keyword"
      filter-mode="server"
      :embedded="false"
      keyword-placeholder="搜索项目编号或项目名称"
      :show-search-button="true"
      :has-active-filters="hasActiveFilters"
      :loading="loading"
      @search="loadReport"
      @reset="handleResetFilters"
    >
      <t-select
        v-model="filters.mode"
        class="fr-mode-select"
        :options="PROJECT_MODE_FILTER_OPTIONS"
        aria-label="按工程模式筛选"
        @change="loadReport"
      />
      <template #actions>
        <t-button
          theme="primary"
          :loading="exporting"
          @click="handleExportExcel"
        >
          一键导出 Excel
        </t-button>
      </template>
    </JgFilterBar>

    <section
      v-if="report && !loadError"
      class="fr-kpi-grid fr-kpi-grid--five"
      aria-label="多项目经营汇总指标"
    >
      <t-card
        v-for="item in summaryCards"
        :key="item.label"
        class="fr-kpi-card"
        :bordered="true"
      >
        <div class="fr-kpi-card__label">{{ item.label }}</div>
        <div
          class="fr-kpi-card__value fr-mono"
          :class="item.tone"
        >
          {{ item.value }}
        </div>
      </t-card>
    </section>

    <JgResultState
      v-if="loadError"
      type="error"
      title="多项目经营对比总表加载失败"
      :description="loadError"
      action-label="重新加载"
      @action="loadReport"
    />

    <JgLedgerCard
      v-else
      title="多项目经营盈亏与现金流横向对比"
      description="点击任意项目名称即可直达该项目经营总览；内部银行净头寸为正表示存池结余（绿标），为负表示占用资金池（红标）。"
    >
      <JgLedgerTable
        row-key="projectId"
        :data="report?.rows ?? []"
        :columns="columns"
        :loading="loading"
        scroll-mode="natural"
        empty="当前筛选条件下暂无可对比项目"
      >
        <template #projectName="{ row }">
          <div class="fr-project-cell">
            <JgBusinessRecordLink
              :to="{ path: '/项目经营', query: { projectId: row.projectId } }"
              :label="row.projectName"
            />
            <div class="fr-project-cell__meta">
              <span class="fr-mono">{{ row.projectCode || "—" }}</span>
              <t-tag
                v-if="row.dataIncomplete"
                size="small"
                variant="light"
                theme="warning"
              >
                数据待补充
              </t-tag>
            </div>
          </div>
        </template>
        <template #executionModeLabel="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="row.executionMode === 'self_operated_general_contractor' ? 'primary' : 'default'"
          >
            {{ row.executionModeLabel }}
          </t-tag>
        </template>
        <template #ownerContractAmountYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.ownerContractAmountYuan) }}</span>
        </template>
        <template #ownerSettledIncomeYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.ownerSettledIncomeYuan) }}</span>
        </template>
        <template #nonOperatingIncomeYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.nonOperatingIncomeYuan) }}</span>
        </template>
        <template #confirmedCostYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.confirmedCostYuan) }}</span>
        </template>
        <template #legacyDebtOffsetYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.legacyDebtOffsetYuan) }}</span>
        </template>
        <template #operatingProfitYuan="{ row }">
          <span
            class="fr-mono fr-amount-strong"
            :class="reportAmountToneClass(row.operatingProfitYuan)"
          >
            {{ formatReportYuan(row.operatingProfitYuan, { signed: true }) }}
          </span>
        </template>
        <template #grossMarginPercent="{ row }">
          <span class="fr-mono">{{ row.grossMarginPercent ?? "—" }}</span>
        </template>
        <template #ownerReceivedYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.ownerReceivedYuan) }}</span>
        </template>
        <template #affiliateRetainedYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.affiliateRetainedYuan) }}</span>
        </template>
        <template #externalPaidYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.externalPaidYuan) }}</span>
        </template>
        <template #unpaidPayableYuan="{ row }">
          <span
            class="fr-mono"
            :class="reportAmountToneClass(row.unpaidPayableYuan, { invert: true })"
          >
            {{ formatReportYuan(row.unpaidPayableYuan) }}
          </span>
        </template>
        <template #internalBankNetPositionYuan="{ row }">
          <div class="fr-position-cell">
            <span
              class="fr-mono fr-amount-strong"
              :class="reportAmountToneClass(row.internalBankNetPositionYuan)"
            >
              {{ formatReportYuan(row.internalBankNetPositionYuan, { signed: true }) }}
            </span>
            <t-tag
              size="small"
              variant="light"
              :theme="internalBankPositionTag(row.internalBankNetPositionYuan).theme"
            >
              {{ internalBankPositionTag(row.internalBankNetPositionYuan).label }}
            </t-tag>
          </div>
        </template>
      </JgLedgerTable>
    </JgLedgerCard>
  </div>
</template>

<style scoped>
.fr-tab-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.fr-mode-select {
  width: var(--jg-layout-filter-keyword-width);
}

.fr-kpi-grid {
  display: grid;
  gap: var(--jg-space-md);
}

.fr-kpi-grid--five {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.fr-kpi-card__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
  margin-bottom: var(--jg-space-xs);
}

.fr-kpi-card__value {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
  color: var(--jg-color-text-primary);
}

.fr-project-cell {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.fr-project-cell__meta {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fr-position-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
  white-space: nowrap;
}

.fr-mono {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

.fr-amount-strong {
  font-weight: var(--jg-font-weight-semibold);
}

.fr-amount--brand {
  color: var(--jg-color-brand);
}

.fr-amount--positive {
  color: var(--jg-color-success);
}

.fr-amount--negative {
  color: var(--jg-color-danger);
}

.fr-amount--neutral {
  color: var(--jg-color-text-primary);
}

@media (max-width: 1280px) {
  .fr-kpi-grid--five {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1023px) {
  .fr-kpi-grid--five {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .fr-kpi-grid--five {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
