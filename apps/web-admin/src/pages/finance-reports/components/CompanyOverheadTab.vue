<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { type PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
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
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgResultState from "../../../components/JgResultState.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { isSafeInternalHref } from "../../../lib/new-tab-navigation";
import { useUrlTableQuery } from "../../../lib/use-url-table-query";
import {
  OVERHEAD_MONTH_OPTIONS,
  buildOverheadPeriodDateRange,
  buildOverheadYearOptions,
  buildReportDrilldownQuery,
  formatReportYuan,
  formatReportYuanTitle,
  isNegativeYuan,
  isNonZeroYuan,
  normalizeFinanceReportTab,
  reportExpenseToneClass,
  resolveReportDrilldownTarget
} from "../finance-reports.helpers";

const compactRecords = useCompactViewport();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;

function mobileMonthlyFacts(row: CompanyOverheadMonthlyRow): JgMobileRecordFact[] {
  return [
    { key: "reimbursement", label: "日常报销", amount: row.reimbursementExpenseYuan },
    { key: "generalProcurement", label: "综合采购", amount: row.generalProcurementYuan },
    { key: "bankFee", label: "银行手续费", amount: row.bankFeeYuan },
    { key: "cashReturnFee", label: "回流手续费", amount: row.cashReturnFeeYuan },
    {
      key: "badDebtLoss",
      label: "坏账损失",
      amount: row.badDebtLossYuan,
      amountTone: isNonZeroYuan(row.badDebtLossYuan) ? "risk" : "neutral"
    },
    { key: "totalOverhead", label: "费用小计", amount: row.totalOverheadExpenseYuan },
    {
      key: "nonOperatingIncome",
      label: "营业外收入",
      amount: row.nonOperatingIncomeYuan,
      amountTone: isNonZeroYuan(row.nonOperatingIncomeYuan) ? "inflow" : "neutral"
    }
  ];
}

function mobileRecentOverheadFacts(row: CompanyOverheadRecentItem): JgMobileRecordFact[] {
  return [
    { key: "occurredOn", label: "发生日期", value: row.occurredOn, mono: true },
    { key: "categoryLabel", label: "分类", value: row.categoryLabel },
    { key: "companyOrAccountName", label: "公司 / 账户", value: row.companyOrAccountName, fullWidth: true }
  ];
}

const route = useRoute();
const router = useRouter();
const now = new Date();
const currentYear = now.getFullYear();
const currentMonth = now.getMonth() + 1;
const prevMonthYear = currentMonth === 1 ? currentYear - 1 : currentYear;
const prevMonthValue = currentMonth === 1 ? 12 : currentMonth - 1;
const yearOptions = buildOverheadYearOptions(currentYear);
const allowedYearStrings = yearOptions.map((item) => String(item.value));
const allowedMonthStrings = ["", ...Array.from({ length: 12 }, (_, idx) => String(idx + 1))];

const filters = reactive<{
  year: number;
  month: number | "";
}>({
  year: currentYear,
  month: ""
});

const yearQuery = computed<string>({
  get: () => String(filters.year),
  set: (value) => {
    const parsed = Number.parseInt(value, 10);
    if (Number.isInteger(parsed)) filters.year = parsed;
  }
});
const monthQuery = computed<string>({
  get: () => (filters.month === "" ? "" : String(filters.month)),
  set: (value) => {
    if (!value) {
      filters.month = "";
      return;
    }
    const parsed = Number.parseInt(value, 10);
    filters.month = Number.isInteger(parsed) && parsed >= 1 && parsed <= 12 ? parsed : "";
  }
});

const tableQuery = useUrlTableQuery({
  route,
  router,
  fields: {
    year: {
      type: "enum",
      state: yearQuery,
      allowed: allowedYearStrings,
      defaultValue: String(currentYear),
      debounceMs: 0
    },
    month: {
      type: "enum",
      state: monthQuery,
      allowed: allowedMonthStrings,
      defaultValue: "",
      debounceMs: 0
    }
  },
  onExternalSync: () => {
    if (normalizeFinanceReportTab(route.query.tab) !== "overhead") return;
    void loadReport();
  }
});

const hasActivePeriodFilter = computed(
  () => filters.year !== currentYear || filters.month !== ""
);

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<CompanyOverheadReportResponse | null>(null);

interface OverheadKpiCard {
  label: string;
  value: string;
  meta: string;
  tone: string;
  hint: string;
  to: RouteLocationRaw | null;
}

const summaryCards = computed<OverheadKpiCard[]>(() => {
  const s = report.value?.summary;
  if (!s) return [];
  const periodRange = buildOverheadPeriodDateRange(filters.year, filters.month);
  const periodQuery = buildReportDrilldownQuery({
    dateFrom: periodRange.dateFrom,
    dateTo: periodRange.dateTo
  });
  const hasHistoryOrBackfill = isNonZeroYuan(s.companyHistoryAndBackfillYuan);
  const reimbursementMeta = hasHistoryOrBackfill
    ? `员工报销 ${formatReportYuan(s.employeeReimbursementOnlyYuan ?? "0.00")} + 历史费用/线下补录 ${formatReportYuan(s.companyHistoryAndBackfillYuan)}`
    : "含无项目员工报销、公司历史费用与零采线下补录";
  const rawCards: Array<{
    label: string;
    value: string;
    meta: string;
    tone: string;
    hint: string;
    to: RouteLocationRaw;
  }> = [
    {
      label: "日常报销与历史/补录费用",
      value: formatReportYuan(s.reimbursementExpenseYuan),
      meta: reimbursementMeta,
      tone: "fr-amount--neutral",
      hint: "查看报销台账",
      to: { path: "/费用与报销工作台", query: periodQuery }
    },
    {
      label: "无项目综合采购",
      value: formatReportYuan(s.generalProcurementYuan),
      meta: "办公与公司通用采购费用",
      tone: "fr-amount--neutral",
      hint: "查看综合采购",
      to: { path: "/综合采购申请", query: { ...periodQuery, scope: "company_daily" } }
    },
    {
      label: "公司银行手续费",
      value: formatReportYuan(s.bankFeeYuan),
      meta: "含随单扣费与独立登记银行扣费",
      tone: "fr-amount--neutral",
      hint: "查看资金流水",
      to: { path: "/资金流水", query: periodQuery }
    },
    {
      label: "混池回流手续费",
      value: formatReportYuan(s.cashReturnFeeYuan),
      meta: "公司统筹池口径现金回流费用",
      tone: "fr-amount--neutral",
      hint: "查看内部银行",
      to: { path: "/资金账户/内部银行总表" }
    },
    {
      label: "坏账核销损失",
      value: formatReportYuan(s.badDebtLossYuan),
      meta: "无项目对外出借坏账核销",
      tone: isNonZeroYuan(s.badDebtLossYuan) ? "fr-amount--negative" : "fr-amount--muted",
      hint: "查看借款总账",
      to: { path: "/借款总台账" }
    },
    {
      label: "公司净费用（扣营业外）",
      value: formatReportYuan(s.netCompanyOverheadYuan),
      meta: `总费用 ${formatReportYuan(s.totalOverheadExpenseYuan)} − 营业外收入 ${formatReportYuan(s.nonOperatingIncomeYuan)}`,
      tone: reportExpenseToneClass(s.netCompanyOverheadYuan),
      hint: "核查收支流水",
      to: { path: "/资金流水", query: periodQuery }
    }
  ];
  return rawCards.map((card) => {
    const resolved = resolveReportDrilldownTarget({
      router,
      userRoles: auth?.user,
      to: card.to,
      hint: card.hint
    });
    return {
      label: card.label,
      value: card.value,
      meta: card.meta,
      tone: card.tone,
      hint: resolved.hint,
      to: resolved.to
    };
  });
});

const monthlyColumns: PrimaryTableCol<CompanyOverheadMonthlyRow>[] = [
  { colKey: "month", title: "月份", width: 112, align: "center" },
  { colKey: "reimbursementExpenseYuan", title: "报销及历史/补录", width: 168, align: "right" },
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

const recentItemsDescription = computed(() => {
  const totalCount = report.value?.totalItemCount ?? report.value?.recentItems.length ?? 0;
  if (report.value?.recentItemsTruncated) {
    return `页面仅展示最近 200 条（共 ${totalCount} 条），一键导出 Excel 的明细页包含全量记录且与月度汇总严格一致。点击「查看原单」可直达原单据。`;
  }
  return `当前共 ${totalCount} 条记录（页面最多展示最近 200 条，一键导出 Excel 含全量明细且与月度汇总严格一致）；点击「查看原单」可直达对应单据。`;
});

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

function applyPeriodPreset(year: number, month: number | "") {
  tableQuery.applyPreset(
    () => {
      filters.year = year;
      filters.month = month;
    },
    { afterApply: () => void loadReport() }
  );
}

function handlePeriodChange() {
  tableQuery.flush();
  void loadReport();
}

function handleResetFilters() {
  tableQuery.resetFilters(
    () => {
      filters.year = currentYear;
      filters.month = "";
    },
    { preserveKeys: ["tab"], afterReset: () => void loadReport() }
  );
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportCompanyOverheadExcel({
      year: filters.year,
      month: filters.month === "" ? null : filters.month
    });
    toastSuccess(`已导出公司费用总表：${result.fileName}`);
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出公司日常费用与财务费用总表失败"));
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
          @change="handlePeriodChange"
        />
        <t-select
          v-model="filters.month"
          class="fr-period-select"
          :options="OVERHEAD_MONTH_OPTIONS"
          aria-label="选择月份"
          @change="handlePeriodChange"
        />
        <t-space
          size="small"
          break-line
          class="fr-quick-chips"
          role="group"
          aria-label="期间快捷筛选"
        >
          <t-button
            size="small"
            :variant="filters.year === currentYear && filters.month === currentMonth ? 'base' : 'outline'"
            :theme="filters.year === currentYear && filters.month === currentMonth ? 'primary' : 'default'"
            @click="applyPeriodPreset(currentYear, currentMonth)"
          >
            本月
          </t-button>
          <t-button
            size="small"
            :variant="filters.year === prevMonthYear && filters.month === prevMonthValue ? 'base' : 'outline'"
            :theme="filters.year === prevMonthYear && filters.month === prevMonthValue ? 'primary' : 'default'"
            @click="applyPeriodPreset(prevMonthYear, prevMonthValue)"
          >
            上月
          </t-button>
          <t-button
            size="small"
            :variant="filters.year === currentYear && filters.month === '' ? 'base' : 'outline'"
            :theme="filters.year === currentYear && filters.month === '' ? 'primary' : 'default'"
            @click="applyPeriodPreset(currentYear, '')"
          >
            本年合计
          </t-button>
          <t-button
            v-if="hasActivePeriodFilter"
            size="small"
            variant="text"
            @click="handleResetFilters"
          >
            重置筛选
          </t-button>
        </t-space>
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
      <template
        v-for="item in summaryCards"
        :key="item.label"
      >
        <RouterLink
          v-if="item.to"
          :to="item.to"
          class="fr-kpi-link"
          :aria-label="`${item.label} ${item.value}，${item.hint}`"
        >
          <t-card
            class="fr-kpi-card fr-kpi-card--interactive"
            :bordered="true"
          >
            <div class="fr-kpi-card__head">
              <span class="fr-kpi-card__label">{{ item.label }}</span>
              <span
                class="fr-kpi-card__arrow"
                aria-hidden="true"
              >→</span>
            </div>
            <div
              class="fr-kpi-card__value fr-mono"
              :class="item.tone"
            >
              {{ item.value }}
            </div>
            <div class="fr-kpi-card__meta">
              {{ item.meta }} · <span class="fr-kpi-card__hint">{{ item.hint }}</span>
            </div>
          </t-card>
        </RouterLink>
        <div
          v-else
          class="fr-kpi-link fr-kpi-link--readonly"
          :aria-label="`${item.label} ${item.value}，${item.hint}`"
        >
          <t-card
            class="fr-kpi-card"
            :bordered="true"
          >
            <div class="fr-kpi-card__head">
              <span class="fr-kpi-card__label">{{ item.label }}</span>
            </div>
            <div
              class="fr-kpi-card__value fr-mono"
              :class="item.tone"
            >
              {{ item.value }}
            </div>
            <div class="fr-kpi-card__meta">
              {{ item.meta }} · <span class="fr-kpi-card__hint">{{ item.hint }}</span>
            </div>
          </t-card>
        </div>
      </template>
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
        <div
          v-if="compactRecords"
          class="fr-mobile-card-list"
        >
          <template v-if="report?.monthlyRows.length">
            <JgMobileRecordCard
              v-for="row in report.monthlyRows"
              :key="row.month"
              :title="row.month"
              :amount="row.netCompanyOverheadYuan"
              amount-label="净公司费用"
              :amount-tone="isNegativeYuan(row.netCompanyOverheadYuan) ? 'inflow' : 'outflow'"
              :facts="mobileMonthlyFacts(row)"
            />
          </template>
          <JgResultState
            v-else
            empty-title="所选期间暂无公司级费用记录"
          />
        </div>
        <JgLedgerTable
          v-else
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
              :class="reportExpenseToneClass(row.netCompanyOverheadYuan)"
              :title="formatReportYuanTitle(row.netCompanyOverheadYuan)"
            >
              {{ formatReportYuan(row.netCompanyOverheadYuan) }}
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>

      <JgLedgerCard
        title="近期公司级费用与营业外收支明细"
        :description="recentItemsDescription"
      >
        <div
          v-if="compactRecords"
          class="fr-mobile-card-list"
        >
          <template v-if="report?.recentItems.length">
            <JgMobileRecordCard
              v-for="row in report.recentItems"
              :key="row.id"
              :title="row.summary"
              :status-label="row.direction === 'income' ? '营业外收入' : '公司支出'"
              :status-tone="row.direction === 'income' ? 'success' : 'warning'"
              :amount="row.amountYuan"
              amount-label="金额"
              :amount-tone="isNonZeroYuan(row.amountYuan) ? (row.direction === 'income' ? 'inflow' : row.category === 'bad_debt_loss' ? 'risk' : 'outflow') : 'neutral'"
              :facts="mobileRecentOverheadFacts(row)"
              :primary-action-label="safeDetailPath(row) ? '查看原单' : undefined"
              :primary-action-to="safeDetailPath(row)"
              :primary-action-new-tab="true"
            />
          </template>
          <JgResultState
            v-else
            empty-title="所选期间暂无公司级费用明细"
          />
        </div>
        <JgLedgerTable
          v-else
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
              :class="isNonZeroYuan(row.amountYuan) ? (row.direction === 'income' ? 'fr-amount--positive' : row.category === 'bad_debt_loss' ? 'fr-amount--negative' : 'jg-money--outflow') : 'fr-amount--muted'"
              :title="formatReportYuanTitle(row.amountYuan)"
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

.fr-quick-chips {
  flex-wrap: wrap;
}

.fr-kpi-link {
  display: block;
  min-width: 0;
  color: inherit;
  text-decoration: none;
  border-radius: var(--jg-radius-panel);
}

.fr-kpi-card--interactive {
  height: 100%;
  cursor: pointer;
  transition:
    border-color var(--jg-duration-fast) var(--jg-ease-standard),
    background-color var(--jg-duration-fast) var(--jg-ease-standard),
    transform var(--jg-duration-fast) var(--jg-ease-standard);
}

.fr-kpi-link:hover .fr-kpi-card--interactive,
.fr-kpi-link:focus-visible .fr-kpi-card--interactive {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-subtle);
  transform: translateY(-1px);
}

.fr-kpi-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-xs);
}

.fr-kpi-card__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.fr-kpi-card__arrow {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  transition:
    transform var(--jg-duration-fast) var(--jg-ease-standard),
    color var(--jg-duration-fast) var(--jg-ease-standard);
}

.fr-kpi-link:hover .fr-kpi-card__arrow,
.fr-kpi-link:focus-visible .fr-kpi-card__arrow {
  color: var(--jg-color-brand);
  transform: translateX(2px);
}

.fr-kpi-card__value {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--jg-color-text-primary);
}

.fr-kpi-card__meta {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fr-kpi-card__hint {
  color: var(--jg-color-text-secondary);
}

.fr-kpi-link:hover .fr-kpi-card__hint,
.fr-kpi-link:focus-visible .fr-kpi-card__hint {
  color: var(--jg-color-brand);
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
  color: var(--jg-status-success-ink);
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

  .fr-kpi-grid--three .fr-kpi-card__value {
    font-size: clamp(17px, 4.6vw, 20px);
  }
}

.fr-mobile-card-list {
  display: grid;
  gap: var(--jg-space-sm);
}
</style>
