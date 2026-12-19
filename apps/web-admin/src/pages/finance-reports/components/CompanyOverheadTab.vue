<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { MessagePlugin, type PrimaryTableCol } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  exportCompanyOverheadExcel,
  fetchCompanyOverheadReport,
  type CompanyOverheadMonthlyRow,
  type CompanyOverheadRecentItem,
  type CompanyOverheadReportResponse
} from "../../../api/finance-reports.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerCard from "../../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgResultState from "../../../components/JgResultState.vue";
import { isSafeInternalHref } from "../../../lib/new-tab-navigation";
import {
  OVERHEAD_MONTH_OPTIONS,
  buildOverheadYearOptions,
  formatReportYuan,
  isNonZeroYuan,
  reportAmountToneClass
} from "../finance-reports.helpers";

const currentYear = new Date().getFullYear();
const yearOptions = buildOverheadYearOptions(currentYear);

const filters = reactive<{
  year: number;
  month: number | "";
}>({
  year: currentYear,
  month: ""
});

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<CompanyOverheadReportResponse | null>(null);

const summaryCards = computed(() => {
  const s = report.value?.summary;
  if (!s) return [];
  return [
    {
      label: "公司日常员工报销",
      value: formatReportYuan(s.reimbursementExpenseYuan),
      meta: "无项目员工报销已确认 / 已实付",
      tone: "fr-amount--neutral"
    },
    {
      label: "无项目综合采购",
      value: formatReportYuan(s.generalProcurementYuan),
      meta: "办公与公司通用采购费用",
      tone: "fr-amount--neutral"
    },
    {
      label: "公司银行手续费",
      value: formatReportYuan(s.bankFeeYuan),
      meta: "含随单扣费与独立登记银行扣费",
      tone: "fr-amount--neutral"
    },
    {
      label: "混池回流手续费",
      value: formatReportYuan(s.cashReturnFeeYuan),
      meta: "公司统筹池口径现金回流费用",
      tone: "fr-amount--neutral"
    },
    {
      label: "坏账核销损失",
      value: formatReportYuan(s.badDebtLossYuan),
      meta: "无项目对外出借坏账核销",
      tone: isNonZeroYuan(s.badDebtLossYuan) ? "fr-amount--negative" : "fr-amount--muted"
    },
    {
      label: "公司净费用（扣营业外）",
      value: formatReportYuan(s.netCompanyOverheadYuan),
      meta: `总费用 ${formatReportYuan(s.totalOverheadExpenseYuan)} − 营业外收入 ${formatReportYuan(s.nonOperatingIncomeYuan)}`,
      tone: reportAmountToneClass(s.netCompanyOverheadYuan, { invert: true })
    }
  ];
});

const monthlyColumns: PrimaryTableCol<CompanyOverheadMonthlyRow>[] = [
  { colKey: "month", title: "月份", width: 112, align: "center" },
  { colKey: "reimbursementExpenseYuan", title: "日常报销", width: 164, align: "right" },
  { colKey: "generalProcurementYuan", title: "综合采购", width: 164, align: "right" },
  { colKey: "bankFeeYuan", title: "银行手续费", width: 164, align: "right" },
  { colKey: "cashReturnFeeYuan", title: "回流手续费", width: 164, align: "right" },
  { colKey: "badDebtLossYuan", title: "坏账损失", width: 164, align: "right" },
  { colKey: "totalOverheadExpenseYuan", title: "费用小计", width: 164, align: "right" },
  { colKey: "nonOperatingIncomeYuan", title: "营业外收入", width: 164, align: "right" },
  { colKey: "netCompanyOverheadYuan", title: "净公司费用", width: 164, align: "right" }
];

const recentItemColumns: PrimaryTableCol<CompanyOverheadRecentItem>[] = [
  { colKey: "occurredOn", title: "发生日期", width: 124, align: "center" },
  { colKey: "categoryLabel", title: "费用 / 收入分类", width: 156 },
  { colKey: "companyOrAccountName", title: "公司 / 账户", width: 176 },
  { colKey: "summary", title: "摘要说明", minWidth: 240 },
  { colKey: "direction", title: "方向", width: 108, align: "center" },
  { colKey: "amountYuan", title: "金额", width: 164, align: "right" },
  { colKey: "detailPath", title: "原单直达", width: 108, align: "center" }
];

function safeDetailPath(item: CompanyOverheadRecentItem): string | null {
  if (!item.detailPath?.trim()) return null;
  return isSafeInternalHref(item.detailPath) ? item.detailPath : null;
}

async function loadReport() {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await fetchCompanyOverheadReport({
      year: filters.year,
      month: filters.month === "" ? null : filters.month
    });
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载公司日常费用与财务费用总表失败");
  } finally {
    loading.value = false;
  }
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportCompanyOverheadExcel({
      year: filters.year,
      month: filters.month === "" ? null : filters.month
    });
    MessagePlugin.success(`已导出公司费用总表：${result.fileName}`);
  } catch (error) {
    MessagePlugin.error(formatUnknownApiError(error, "导出公司日常费用与财务费用总表失败"));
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
    <div class="fr-overhead-toolbar">
      <div class="fr-overhead-toolbar__filters">
        <t-select
          v-model="filters.year"
          class="fr-period-select"
          :options="yearOptions"
          aria-label="选择年份"
          @change="loadReport"
        />
        <t-select
          v-model="filters.month"
          class="fr-period-select"
          :options="OVERHEAD_MONTH_OPTIONS"
          aria-label="选择月份"
          @change="loadReport"
        />
      </div>
      <t-button
        theme="primary"
        :loading="exporting"
        @click="handleExportExcel"
      >
        一键导出 Excel
      </t-button>
    </div>

    <section
      v-if="report && !loadError"
      class="fr-kpi-grid fr-kpi-grid--three"
      aria-label="公司日常费用汇总指标"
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
        <div class="fr-kpi-card__meta">{{ item.meta }}</div>
      </t-card>
    </section>

    <JgResultState
      v-if="loadError"
      type="error"
      title="公司日常费用与财务费用总表加载失败"
      :description="loadError"
      action-label="重新加载"
      @action="loadReport"
    />

    <template v-else>
      <JgLedgerCard
        title="月度趋势汇总"
        description="按月份统计非项目公司级各项费用、营业外收入及净公司费用，已自动排除作废、冲销与期初防重记录。"
      >
        <JgLedgerTable
          row-key="month"
          :data="report?.monthlyRows ?? []"
          :columns="monthlyColumns"
          :loading="loading"
          :show-toolbar="false"
          scroll-mode="natural"
          empty="所选期间暂无公司级费用记录"
        >
          <template #month="{ row }">
            <span class="fr-mono">{{ row.month }}</span>
          </template>
          <template #reimbursementExpenseYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.reimbursementExpenseYuan) }}</span>
          </template>
          <template #generalProcurementYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.generalProcurementYuan) }}</span>
          </template>
          <template #bankFeeYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.bankFeeYuan) }}</span>
          </template>
          <template #cashReturnFeeYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.cashReturnFeeYuan) }}</span>
          </template>
          <template #badDebtLossYuan="{ row }">
            <span
              class="fr-mono"
              :class="isNonZeroYuan(row.badDebtLossYuan) ? 'fr-amount--negative' : 'fr-amount--muted'"
            >
              {{ formatReportYuan(row.badDebtLossYuan) }}
            </span>
          </template>
          <template #totalOverheadExpenseYuan="{ row }">
            <span class="fr-mono fr-amount-strong">
              {{ formatReportYuan(row.totalOverheadExpenseYuan) }}
            </span>
          </template>
          <template #nonOperatingIncomeYuan="{ row }">
            <span
              class="fr-mono"
              :class="isNonZeroYuan(row.nonOperatingIncomeYuan) ? 'fr-amount--positive' : 'fr-amount--muted'"
            >
              {{ formatReportYuan(row.nonOperatingIncomeYuan) }}
            </span>
          </template>
          <template #netCompanyOverheadYuan="{ row }">
            <span
              class="fr-mono fr-amount-strong"
              :class="reportAmountToneClass(row.netCompanyOverheadYuan, { invert: true })"
            >
              {{ formatReportYuan(row.netCompanyOverheadYuan) }}
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>

      <JgLedgerCard
        title="近期公司级费用与营业外收支明细"
        description="点击「查看原单」可直达对应报销单、综合采购单、银行扣费或营业外收入单据核查依据。"
      >
        <JgLedgerTable
          row-key="id"
          :data="report?.recentItems ?? []"
          :columns="recentItemColumns"
          :loading="loading"
          :show-toolbar="false"
          scroll-mode="natural"
          empty="所选期间暂无公司级费用明细"
        >
          <template #occurredOn="{ row }">
            <span class="fr-mono">{{ row.occurredOn }}</span>
          </template>
          <template #direction="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="row.direction === 'income' ? 'success' : 'warning'"
            >
              {{ row.direction === "income" ? "营业外收入" : "公司支出" }}
            </t-tag>
          </template>
          <template #amountYuan="{ row }">
            <span
              class="fr-mono fr-amount-strong"
              :class="isNonZeroYuan(row.amountYuan) ? (row.direction === 'income' ? 'fr-amount--positive' : 'fr-amount--negative') : 'fr-amount--muted'"
            >
              {{ formatReportYuan(row.amountYuan) }}
            </span>
          </template>
          <template #detailPath="{ row }">
            <JgBusinessRecordLink
              v-if="safeDetailPath(row)"
              :to="safeDetailPath(row)!"
              label="查看原单"
              :new-tab="true"
            />
            <span
              v-else
              class="fr-muted"
            >
              —
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>
    </template>
  </div>
</template>

<style scoped>
.fr-tab-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.fr-overhead-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.fr-overhead-toolbar__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.fr-period-select {
  width: var(--jg-layout-form-field-min-width-compact);
}

.fr-kpi-grid {
  display: grid;
  gap: var(--jg-space-md);
}

.fr-kpi-grid--three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.fr-kpi-card__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
  margin-bottom: var(--jg-space-xs);
}

.fr-kpi-card__value {
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
  color: var(--jg-color-text-primary);
}

.fr-kpi-card__meta {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fr-mono {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

.fr-amount-strong {
  font-weight: var(--jg-font-weight-semibold);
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

.fr-amount--muted {
  color: var(--jg-color-text-tertiary);
}

.fr-muted {
  color: var(--jg-color-text-tertiary);
}

@media (max-width: 1023px) {
  .fr-kpi-grid--three {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .fr-kpi-grid--three {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
