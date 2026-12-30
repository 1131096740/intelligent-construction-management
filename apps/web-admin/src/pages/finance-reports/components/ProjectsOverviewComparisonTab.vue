<script setup lang="ts">
import { computed, onMounted, reactive, ref, toRef, watch } from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { type PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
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
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordSecondaryAmount
} from "../../../components/JgMobileRecordCard.vue";
import JgResultState from "../../../components/JgResultState.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { useUrlTableQuery } from "../../../lib/use-url-table-query";
import {
  PROJECT_MODE_FILTER_OPTIONS,
  buildReportDrilldownQuery,
  formatReportYuan,
  formatReportYuanTitle,
  internalBankPositionTag,
  isNonZeroYuan,
  normalizeFinanceReportTab,
  reportAmountToneClass,
  reportPayableToneClass,
  resolveFocusedProjectBannerInfo,
  resolveReportDrilldownTarget
} from "../finance-reports.helpers";

const emit = defineEmits<{
  "keyword-change": [keyword: string];
}>();

const compactRecords = useCompactViewport();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;

function mobileProjectSecondaryAmounts(row: ProjectsOverviewComparisonRow): JgMobileRecordSecondaryAmount[] {
  const items: JgMobileRecordSecondaryAmount[] = [];
  if (row.operatingProfitYuan !== null) {
    items.push({
      label: "经营毛利",
      value: formatReportYuan(row.operatingProfitYuan, { signed: true }),
      tone: "auto"
    });
  }
  if (row.unpaidPayableYuan !== null) {
    items.push({
      label: "应付未付",
      value: formatReportYuan(row.unpaidPayableYuan),
      tone: isNonZeroYuan(row.unpaidPayableYuan) ? "risk" : "neutral"
    });
  }
  return items;
}

function mobileProjectFacts(row: ProjectsOverviewComparisonRow): JgMobileRecordFact[] {
  return [
    { key: "ownerContract", label: "业主合同额", amount: row.ownerContractAmountYuan },
    { key: "ownerSettled", label: "业主已结收入", amount: row.ownerSettledIncomeYuan },
    {
      key: "confirmedCost",
      label: "已确认成本",
      value: row.confirmedCostYuan !== null ? formatReportYuan(row.confirmedCostYuan) : "待核定"
    },
    {
      key: "operatingProfit",
      label: "经营毛利",
      value:
        row.operatingProfitYuan !== null
          ? formatReportYuan(row.operatingProfitYuan, { signed: true })
          : "待核定"
    },
    { key: "grossMargin", label: "工程毛利率", value: row.grossMarginPercent ?? "—" },
    { key: "ownerReceived", label: "业主已收款", amount: row.ownerReceivedYuan },
    { key: "externalPaid", label: "对外实付", amount: row.externalPaidYuan },
    {
      key: "unpaidPayable",
      label: "应付未付",
      value: row.unpaidPayableYuan !== null ? formatReportYuan(row.unpaidPayableYuan) : "待核定"
    },
    { key: "lockedFunds", label: "锁定/受限资金", amount: row.totalLockedFundsYuan ?? "0.00" }
  ];
}

const route = useRoute();
const router = useRouter();

const filters = reactive<{
  keyword: string;
  mode: ProjectsOverviewModeFilter;
}>({
  keyword: "",
  mode: "all"
});
const projectIdFilter = ref("");

const tableQuery = useUrlTableQuery({
  route,
  router,
  keyword: toRef(filters, "keyword"),
  projectId: projectIdFilter,
  fields: {
    mode: {
      type: "enum",
      state: toRef(filters, "mode"),
      allowed: ["all", "external_construction_enterprise", "self_operated_general_contractor"],
      defaultValue: "all",
      debounceMs: 0
    }
  },
  onExternalSync: () => {
    if (normalizeFinanceReportTab(route.query.tab) !== "projects") return;
    void loadReport();
  }
});

watch(
  () => filters.keyword,
  (nextKeyword) => {
    if (normalizeFinanceReportTab(route.query.tab) !== "projects") return;
    emit("keyword-change", nextKeyword);
  },
  { flush: "sync" }
);

let reportRequestSeq = 0;

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<ProjectsOverviewComparisonResponse | null>(null);

const hasActiveFilters = computed(
  () => Boolean(filters.keyword.trim()) || filters.mode !== "all" || Boolean(projectIdFilter.value.trim())
);

const focusedProjectBanner = computed(() =>
  resolveFocusedProjectBannerInfo(projectIdFilter.value, report.value?.rows ?? [], loading.value)
);

const drilldownProjectId = computed(() => {
  if (projectIdFilter.value.trim()) return projectIdFilter.value.trim();
  if (report.value?.rows.length === 1) return report.value.rows[0].projectId;
  return "";
});

interface ReportKpiCard {
  label: string;
  value: string;
  meta?: string;
  metaTone?: "warning";
  tone: string;
  hint: string;
  to: RouteLocationRaw | null;
}

function lockedFundsBreakdownItems(row: ProjectsOverviewComparisonRow): Array<{
  key: string;
  label: string;
  amount: string;
}> {
  const candidates = [
    { key: "reserve", label: "留存", raw: row.necessaryExpenseReserveYuan },
    { key: "dispute", label: "争议", raw: row.projectDisputedFundsYuan },
    { key: "frozen", label: "冻结", raw: row.constructionEnterpriseFrozenYuan }
  ];
  return candidates
    .filter((item) => isNonZeroYuan(item.raw))
    .map((item) => ({
      key: item.key,
      label: item.label,
      amount: formatReportYuan(item.raw ?? "0.00")
    }));
}

function lockedFundsTooltip(row: ProjectsOverviewComparisonRow): string {
  return [
    `必要留存 ${formatReportYuan(row.necessaryExpenseReserveYuan ?? "0.00")}`,
    `争议资金 ${formatReportYuan(row.projectDisputedFundsYuan ?? "0.00")}`,
    `施工企业冻结 ${formatReportYuan(row.constructionEnterpriseFrozenYuan ?? "0.00")}`
  ].join(" · ");
}

const summaryCards = computed<ReportKpiCard[]>(() => {
  const s = report.value?.summary;
  if (!s) return [];
  const pid = drilldownProjectId.value;
  const projectQuery = buildReportDrilldownQuery({ projectId: pid });
  const costIncomplete = s.costIncompleteCount ?? 0;
  const profitIncomplete = s.profitIncompleteCount ?? 0;
  const payableIncomplete = s.payableIncompleteCount ?? 0;
  const allCostIncomplete = s.projectCount > 0 && costIncomplete >= s.projectCount;
  const allProfitIncomplete = s.projectCount > 0 && profitIncomplete >= s.projectCount;
  const allPayableIncomplete = s.projectCount > 0 && payableIncomplete >= s.projectCount;
  const hasConfirmedPnlProjects =
    s.confirmedPnlProjectCount !== undefined
      ? s.confirmedPnlProjectCount > 0
      : s.projectCount > 0 && !allCostIncomplete && !allProfitIncomplete;
  const pendingPnlCount =
    s.confirmedPnlProjectCount !== undefined
      ? Math.max(0, s.projectCount - s.confirmedPnlProjectCount)
      : Math.max(costIncomplete, profitIncomplete);
  const partialConfirmedCostSubtotal =
    !allCostIncomplete &&
    s.totalConfirmedCostYuan === null &&
    hasConfirmedPnlProjects &&
    s.confirmedProjectsCostYuan !== undefined
      ? s.confirmedProjectsCostYuan
      : null;
  const partialConfirmedProfitSubtotal =
    !allProfitIncomplete &&
    s.totalOperatingProfitYuan === null &&
    hasConfirmedPnlProjects &&
    s.confirmedProjectsOperatingProfitYuan !== undefined
      ? s.confirmedProjectsOperatingProfitYuan
      : null;
  const effectiveConfirmedCostRaw = s.totalConfirmedCostYuan ?? partialConfirmedCostSubtotal;
  const effectiveOperatingProfitRaw =
    s.totalOperatingProfitYuan ?? partialConfirmedProfitSubtotal;
  const confirmedCostPendingDisplay = allCostIncomplete || effectiveConfirmedCostRaw === null;
  const operatingProfitPendingDisplay = allProfitIncomplete || effectiveOperatingProfitRaw === null;
  const costPendingCountForMeta = costIncomplete > 0 ? costIncomplete : pendingPnlCount;
  const profitPendingCountForMeta = profitIncomplete > 0 ? profitIncomplete : pendingPnlCount;
  const hasPartialConfirmedPnlSubtotal =
    partialConfirmedCostSubtotal !== null || partialConfirmedProfitSubtotal !== null;
  const confirmedPnlCountForMeta =
    s.confirmedPnlProjectCount !== undefined
      ? s.confirmedPnlProjectCount
      : Math.max(0, s.projectCount - pendingPnlCount);
  const ownerIncomeConfirmedMeta =
    hasPartialConfirmedPnlSubtotal && s.confirmedProjectsOwnerIncomeYuan !== undefined
      ? `已核定 ${confirmedPnlCountForMeta} 个项目同口径收入 ${formatReportYuan(s.confirmedProjectsOwnerIncomeYuan)}（全量含 ${pendingPnlCount} 个待核定项目）`
      : undefined;
  const nonOperatingConfirmedMeta =
    hasPartialConfirmedPnlSubtotal &&
    s.confirmedProjectsNonOperatingIncomeYuan !== undefined &&
    s.confirmedProjectsNonOperatingIncomeYuan !== s.totalNonOperatingIncomeYuan
      ? `已核定 ${confirmedPnlCountForMeta} 个项目同口径 ${formatReportYuan(s.confirmedProjectsNonOperatingIncomeYuan)}`
      : undefined;

  const rawCards: Array<{
    label: string;
    value: string;
    meta?: string;
    metaTone?: "warning";
    tone: string;
    hint: string;
    to: RouteLocationRaw;
    fallbackTo?: RouteLocationRaw | null;
    fallbackHint?: string;
    readonlyHint?: string;
  }> = [
    {
      label: "对比项目数",
      value: `${s.projectCount} 个`,
      meta: (s.incompleteProjectCount ?? 0) > 0 ? `含 ${s.incompleteProjectCount} 个待核定项目` : undefined,
      metaTone: (s.incompleteProjectCount ?? 0) > 0 ? "warning" : undefined,
      tone: "fr-amount--brand",
      hint: "进入项目经营",
      to: { path: "/项目经营", query: projectQuery }
    },
    {
      label: "业主已结收入合计",
      value: formatReportYuan(s.totalOwnerIncomeYuan),
      meta: ownerIncomeConfirmedMeta,
      metaTone: ownerIncomeConfirmedMeta ? "warning" : undefined,
      tone: "fr-amount--neutral",
      hint: "查看业主结算",
      to: { path: "/业主结算与收款", query: projectQuery }
    },
    {
      label: "营业外收入合计",
      value: formatReportYuan(s.totalNonOperatingIncomeYuan),
      meta: nonOperatingConfirmedMeta,
      metaTone: nonOperatingConfirmedMeta ? "warning" : undefined,
      tone: "fr-amount--neutral",
      hint: "查看营业外收入",
      to: { path: "/资金账户", query: { tab: "non-operating-income" } },
      fallbackTo: { path: "/项目经营", query: projectQuery },
      fallbackHint: "进入项目经营"
    },
    {
      label: "已确认成本合计",
      value: confirmedCostPendingDisplay ? "待核定" : formatReportYuan(effectiveConfirmedCostRaw),
      meta:
        partialConfirmedCostSubtotal !== null
          ? `已核定项目小计（另有 ${costPendingCountForMeta} 个项目待核定）`
          : costPendingCountForMeta > 0
            ? `含 ${costPendingCountForMeta} 个待核定项目（未计入汇总）`
            : undefined,
      metaTone:
        partialConfirmedCostSubtotal !== null || costPendingCountForMeta > 0
          ? "warning"
          : undefined,
      tone: confirmedCostPendingDisplay ? "fr-amount--muted" : "fr-amount--neutral",
      hint: "钻取结算台账",
      to: { path: "/结算台账", query: projectQuery }
    },
    {
      label: "经营毛利合计",
      value: operatingProfitPendingDisplay
        ? "待核定"
        : formatReportYuan(effectiveOperatingProfitRaw, { signed: true }),
      meta:
        partialConfirmedProfitSubtotal !== null
          ? `已核定项目小计（另有 ${profitPendingCountForMeta} 个项目待核定）`
          : profitPendingCountForMeta > 0
            ? `含 ${profitPendingCountForMeta} 个待核定项目（未计入汇总）`
            : undefined,
      metaTone:
        partialConfirmedProfitSubtotal !== null || profitPendingCountForMeta > 0
          ? "warning"
          : undefined,
      tone: operatingProfitPendingDisplay
        ? "fr-amount--muted"
        : reportAmountToneClass(effectiveOperatingProfitRaw),
      hint: "查看公司分账",
      to: { path: "/财务报表中心", query: { tab: "companies" } }
    },
    {
      label: "业主已收款合计",
      value: formatReportYuan(s.totalOwnerReceivedYuan),
      meta: "仅统计真实业主回款（不含退款与营业外）",
      tone: "fr-amount--neutral",
      hint: "核查收款明细",
      to: { path: "/业主结算与收款", query: projectQuery }
    },
    {
      label: "施工企业留存合计",
      value: formatReportYuan(s.totalAffiliateRetainedYuan),
      tone: "fr-amount--neutral",
      hint: "进入项目经营",
      to: { path: "/项目经营", query: projectQuery }
    },
    {
      label: "对外实付合计",
      value: formatReportYuan(s.totalExternalPaidYuan),
      tone: "fr-amount--neutral",
      hint: "查看已付单据",
      to: { path: "/付款管理", query: { ...projectQuery, status: "paid" } }
    },
    {
      label: "应付未付合计",
      value: allPayableIncomplete ? "待核定" : formatReportYuan(s.totalUnpaidPayableYuan),
      meta: payableIncomplete > 0 ? `含 ${payableIncomplete} 个待核定项目（未计入汇总）` : undefined,
      metaTone: payableIncomplete > 0 ? "warning" : undefined,
      tone: allPayableIncomplete
        ? "fr-amount--muted"
        : reportPayableToneClass(s.totalUnpaidPayableYuan),
      hint: "钻取付款台账",
      to: { path: "/付款管理", query: projectQuery }
    },
    {
      label: "内部银行净头寸合计",
      value: formatReportYuan(s.totalInternalBankNetPositionYuan, { signed: true }),
      meta:
        isNonZeroYuan(s.totalLockedFundsYuan)
          ? `另含锁定/受限资金 ${formatReportYuan(s.totalLockedFundsYuan)}`
          : "期初归属 + 实收进池 − 从池实付",
      tone: reportAmountToneClass(s.totalInternalBankNetPositionYuan),
      hint: "查看内部银行",
      to: { path: "/资金账户/内部银行总表", query: projectQuery }
    }
  ];
  return rawCards.map((card) => {
    const resolved = resolveReportDrilldownTarget({
      router,
      userRoles: auth?.user,
      to: card.to,
      hint: card.hint,
      fallbackTo: card.fallbackTo,
      fallbackHint: card.fallbackHint,
      readonlyHint: card.readonlyHint
    });
    return {
      label: card.label,
      value: card.value,
      meta: card.meta,
      metaTone: card.metaTone,
      tone: card.tone,
      hint: resolved.hint,
      to: resolved.to
    };
  });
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
  { colKey: "grossMarginPercent", title: "工程毛利率", width: 120, align: "right" },
  { colKey: "ownerReceivedYuan", title: "业主已收款", width: 164, align: "right" },
  { colKey: "affiliateRetainedYuan", title: "施工企业留存", width: 164, align: "right" },
  { colKey: "externalPaidYuan", title: "对外实付", width: 164, align: "right" },
  { colKey: "unpaidPayableYuan", title: "应付未付", width: 164, align: "right" },
  { colKey: "totalLockedFundsYuan", title: "锁定/受限资金", width: 200, align: "right" },
  { colKey: "internalBankOpeningAttributedYuan", title: "内部银行期初归属", width: 168, align: "right" },
  { colKey: "internalBankInflowYuan", title: "内部银行进池", width: 164, align: "right" },
  { colKey: "internalBankOutflowYuan", title: "内部银行实付", width: 164, align: "right" },
  { colKey: "internalBankNetPositionYuan", title: "内部银行净头寸", width: 236, align: "right" }
];

async function loadReport() {
  const requestSeq = ++reportRequestSeq;
  loading.value = true;
  loadError.value = "";
  try {
    const response = await fetchProjectsOverviewComparison({
      keyword: filters.keyword.trim() || undefined,
      mode: filters.mode,
      projectId: projectIdFilter.value.trim() || undefined
    });
    if (requestSeq !== reportRequestSeq) return;
    report.value = response;
  } catch (error) {
    if (requestSeq !== reportRequestSeq) return;
    loadError.value = formatUnknownApiError(error, "加载多项目经营盈亏与现金流对比总表失败");
  } finally {
    if (requestSeq === reportRequestSeq) {
      loading.value = false;
    }
  }
}

function handleSearchReport() {
  tableQuery.flush();
  void loadReport();
}

function applyModePreset(mode: ProjectsOverviewModeFilter) {
  tableQuery.applyPreset(
    () => {
      filters.mode = mode;
    },
    { afterApply: () => void loadReport() }
  );
}

function handleClearProjectFilter() {
  tableQuery.applyPreset(
    () => {
      projectIdFilter.value = "";
    },
    { afterApply: () => void loadReport() }
  );
}

function handleResetFilters() {
  tableQuery.resetFilters(
    () => {
      filters.keyword = "";
      filters.mode = "all";
      projectIdFilter.value = "";
    },
    { preserveKeys: ["tab"], afterReset: () => void loadReport() }
  );
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportProjectsOverviewComparisonExcel({
      keyword: filters.keyword.trim() || undefined,
      mode: filters.mode,
      projectId: projectIdFilter.value.trim() || undefined
    });
    toastSuccess(`已导出多项目对比表：${result.fileName}`);
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出多项目经营对比总表失败"));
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
      :show-reset="true"
      :has-active-filters="hasActiveFilters"
      :loading="loading"
      @search="handleSearchReport"
      @reset="handleResetFilters"
    >
      <t-space
        size="small"
        class="fr-quick-chips"
        role="group"
        aria-label="工程模式快捷筛选"
      >
        <t-button
          v-for="option in PROJECT_MODE_FILTER_OPTIONS"
          :key="option.value"
          size="small"
          :variant="filters.mode === option.value ? 'base' : 'outline'"
          :theme="filters.mode === option.value ? 'primary' : 'default'"
          @click="applyModePreset(option.value)"
        >
          {{ option.value === 'all' ? '全部' : option.value === 'external_construction_enterprise' ? '施工企业' : '我方自营' }}
        </t-button>
      </t-space>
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

    <t-alert
      v-if="focusedProjectBanner"
      theme="info"
      :close="false"
      :title="focusedProjectBanner.title"
      :message="focusedProjectBanner.message"
    >
      <template #operation>
        <t-button
          theme="primary"
          variant="outline"
          size="small"
          :disabled="loading"
          @click="handleClearProjectFilter"
        >
          查看全部项目
        </t-button>
      </template>
    </t-alert>

    <section
      v-if="report && !loadError"
      class="fr-kpi-grid fr-kpi-grid--five"
      aria-label="多项目经营汇总指标"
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
            <div
              v-if="item.meta"
              class="fr-kpi-card__meta"
              :class="{ 'fr-kpi-card__meta--warning': item.metaTone === 'warning' }"
            >
              {{ item.meta }}
            </div>
            <div class="fr-kpi-card__hint">{{ item.hint }}</div>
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
            <div
              v-if="item.meta"
              class="fr-kpi-card__meta"
              :class="{ 'fr-kpi-card__meta--warning': item.metaTone === 'warning' }"
            >
              {{ item.meta }}
            </div>
            <div class="fr-kpi-card__hint">{{ item.hint }}</div>
          </t-card>
        </div>
      </template>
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
      <div
        v-if="compactRecords"
        class="fr-mobile-card-list"
      >
        <t-loading
          v-if="loading && !(report?.rows.length)"
          text="正在读取项目对比表"
        />
        <template v-else-if="report?.rows.length">
          <JgMobileRecordCard
            v-for="row in report.rows"
            :key="row.projectId"
            :title="row.projectName"
            :code="row.projectCode || undefined"
            :status-label="internalBankPositionTag(row.internalBankNetPositionYuan).label"
            :status-tone="internalBankPositionTag(row.internalBankNetPositionYuan).theme"
            :amount="row.internalBankNetPositionYuan"
            amount-label="内部银行净头寸"
            amount-tone="auto"
            :secondary-amounts="mobileProjectSecondaryAmounts(row)"
            :facts="mobileProjectFacts(row)"
            primary-action-label="查看项目经营"
            :primary-action-to="{ path: '/项目经营', query: { projectId: row.projectId } }"
          >
            <template #tags>
              <JgStatusTag
                :label="row.executionModeLabel"
                :tone="row.executionMode === 'self_operated_general_contractor' ? 'primary' : 'default'"
                :dot="false"
              />
              <JgStatusTag
                v-if="row.isActive === false"
                label="已停用"
                tone="default"
                :dot="false"
              />
              <JgStatusTag
                v-if="row.dataIncomplete"
                label="数据待补充"
                tone="warning"
                :dot="false"
              />
            </template>
          </JgMobileRecordCard>
        </template>
        <JgResultState
          v-else
          empty-title="当前筛选条件下暂无可对比项目"
        />
      </div>
      <div
        v-else
        class="jg-table-region jg-table-region--wide"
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
              <JgStatusTag
                v-if="row.isActive === false"
                label="已停用"
                tone="default"
                :dot="false"
              />
              <JgStatusTag
                v-if="row.dataIncomplete"
                label="数据待补充"
                tone="warning"
                :dot="false"
              />
            </div>
          </div>
        </template>
        <template #executionModeLabel="{ row }">
          <JgStatusTag
            :label="row.executionModeLabel"
            :tone="row.executionMode === 'self_operated_general_contractor' ? 'primary' : 'default'"
            :dot="false"
          />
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
          <span
            class="fr-mono"
            :class="row.confirmedCostYuan === null ? 'fr-amount--muted' : ''"
          >
            {{ row.confirmedCostYuan !== null ? formatReportYuan(row.confirmedCostYuan) : "待核定" }}
          </span>
        </template>
        <template #legacyDebtOffsetYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.legacyDebtOffsetYuan) }}</span>
        </template>
        <template #operatingProfitYuan="{ row }">
          <span
            class="fr-mono fr-amount-strong"
            :class="
              row.operatingProfitYuan === null
                ? 'fr-amount--muted'
                : reportAmountToneClass(row.operatingProfitYuan)
            "
          >
            {{
              row.operatingProfitYuan !== null
                ? formatReportYuan(row.operatingProfitYuan, { signed: true })
                : "待核定"
            }}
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
            :class="
              row.unpaidPayableYuan === null
                ? 'fr-amount--muted'
                : reportPayableToneClass(row.unpaidPayableYuan)
            "
            :title="formatReportYuanTitle(row.unpaidPayableYuan)"
          >
            {{ row.unpaidPayableYuan !== null ? formatReportYuan(row.unpaidPayableYuan) : "待核定" }}
          </span>
        </template>
        <template #totalLockedFundsYuan="{ row }">
          <div class="fr-locked-cell">
            <span
              class="fr-mono"
              :title="formatReportYuanTitle(row.totalLockedFundsYuan)"
            >
              {{ formatReportYuan(row.totalLockedFundsYuan ?? "0.00") }}
            </span>
            <t-tooltip
              v-if="isNonZeroYuan(row.totalLockedFundsYuan)"
              :content="lockedFundsTooltip(row)"
              placement="top"
            >
              <div class="fr-locked-cell__sub">
                <span
                  v-for="item in lockedFundsBreakdownItems(row)"
                  :key="item.key"
                  class="fr-locked-cell__item"
                >
                  <span>{{ item.label }}</span>
                  <span class="fr-mono">{{ item.amount }}</span>
                </span>
              </div>
            </t-tooltip>
          </div>
        </template>
        <template #internalBankOpeningAttributedYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.internalBankOpeningAttributedYuan ?? "0.00") }}</span>
        </template>
        <template #internalBankInflowYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.internalBankInflowYuan) }}</span>
        </template>
        <template #internalBankOutflowYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.internalBankOutflowYuan) }}</span>
        </template>
        <template #internalBankNetPositionYuan="{ row }">
          <div class="fr-position-cell">
            <span
              class="fr-mono fr-amount-strong"
              :class="reportAmountToneClass(row.internalBankNetPositionYuan)"
            >
              {{ formatReportYuan(row.internalBankNetPositionYuan, { signed: true }) }}
            </span>
            <JgStatusTag
              :label="internalBankPositionTag(row.internalBankNetPositionYuan).label"
              :tone="internalBankPositionTag(row.internalBankNetPositionYuan).theme"
              :dot="false"
            />
          </div>
        </template>
        </JgLedgerTable>
      </div>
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
  flex-wrap: wrap;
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

.fr-kpi-card__meta--warning {
  color: var(--jg-color-warning);
}

.fr-kpi-card__hint {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-mini);
  color: var(--jg-color-text-tertiary);
}

.fr-kpi-link:hover .fr-kpi-card__hint,
.fr-kpi-link:focus-visible .fr-kpi-card__hint {
  color: var(--jg-color-brand);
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

.fr-locked-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--jg-space-xs);
}

.fr-locked-cell__sub {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  color: var(--jg-color-text-tertiary);
  cursor: help;
}

.fr-locked-cell__item {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  white-space: nowrap;
}

@media (max-width: 1280px) {
  .fr-kpi-grid--five {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }

  .fr-kpi-grid--five :deep(.t-card__body) {
    padding: var(--jg-space-sm) var(--jg-space-md);
  }
}

@media (max-width: 1023px) {
  .fr-kpi-grid--five {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }
}

@media (max-width: 767px) {
  .fr-mode-select {
    width: 100%;
  }

  .fr-kpi-grid--five {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
  }

  .fr-kpi-grid--five :deep(.t-card__body) {
    padding: var(--jg-space-sm);
  }

  .fr-kpi-grid--five .fr-kpi-card__value {
    font-size: clamp(17px, 4.6vw, 20px);
  }
}

.fr-mobile-card-list {
  display: grid;
  gap: var(--jg-space-sm);
}
</style>
