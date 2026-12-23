<script setup lang="ts">
import { computed, onMounted, reactive, ref, toRef } from "vue";
import { getActivePinia } from "pinia";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { type PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  exportCounterpartyGlobalLedgerExcel,
  fetchCounterpartyGlobalDetail,
  fetchCounterpartyGlobalLedger,
  type CounterpartyDetailContractItem,
  type CounterpartyDetailLegacyDebtOffsetItem,
  type CounterpartyDetailLoanItem,
  type CounterpartyDetailSpotBalanceItem,
  type CounterpartyGlobalDetailResponse,
  type CounterpartyGlobalLedgerResponse,
  type CounterpartyGlobalLedgerRow
} from "../../../api/finance-reports.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import JgLedgerCard from "../../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgResultState from "../../../components/JgResultState.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { useUrlTableQuery } from "../../../lib/use-url-table-query";
import {
  buildReportDrilldownQuery,
  formatReportYuan,
  isNonZeroYuan,
  reportAmountToneClass,
  resolveCounterpartyPayableAndRetention,
  resolveReportDrilldownTarget,
  sumReportYuanStrings
} from "../finance-reports.helpers";

const compactRecords = useCompactViewport();
const auth = getActivePinia() ? useAuthStore() : null;

function mobileCounterpartyFacts(row: CounterpartyGlobalLedgerRow): JgMobileRecordFact[] {
  const { payableYuan, retentionWithheldYuan } = resolveCounterpartyPayableAndRetention(row);
  return [
    { key: "scopeCounts", label: "项目 / 合同", value: `${row.projectCount} 项目 / ${row.contractCount} 份` },
    { key: "contractAmount", label: "总签约额", amount: row.contractAmountYuan },
    { key: "settled", label: "累计结算", amount: row.settledYuan },
    { key: "retentionWithheld", label: "质保金扣留", amount: retentionWithheldYuan },
    { key: "payable", label: "应付款总额", amount: payableYuan },
    { key: "paidCash", label: "实付现金", amount: row.paidCashYuan },
    { key: "paidLoanOffset", label: "借款抵扣", amount: row.paidLoanOffsetYuan },
    {
      key: "uninvoiced",
      label: "欠票金额",
      amount: row.uninvoicedYuan,
      amountTone: isNonZeroYuan(row.uninvoicedYuan) ? "risk" : "neutral"
    },
    ...(isNonZeroYuan(row.legacyDebtOffsetYuan)
      ? [{ key: "legacyDebtOffset", label: "旧欠抵扣", amount: row.legacyDebtOffsetYuan }]
      : []),
    ...(isNonZeroYuan(row.spotSupplierBalanceYuan)
      ? [{ key: "spotBalance", label: "零星余额", amount: row.spotSupplierBalanceYuan }]
      : []),
    ...(isNonZeroYuan(row.outboundLoanReceivableYuan)
      ? [{ key: "outboundLoan", label: "对外出借待收", amount: row.outboundLoanReceivableYuan }]
      : []),
    ...(isNonZeroYuan(row.inboundAdvancePayableYuan)
      ? [{ key: "inboundAdvance", label: "外部借入待还", amount: row.inboundAdvancePayableYuan }]
      : [])
  ];
}

const route = useRoute();
const router = useRouter();

const filters = reactive({
  keyword: "",
  onlyWithBalance: true
});
const projectIdFilter = ref("");
const balanceMode = computed<"with_balance" | "all">({
  get: () => (filters.onlyWithBalance ? "with_balance" : "all"),
  set: (value) => {
    filters.onlyWithBalance = value !== "all";
  }
});

const tableQuery = useUrlTableQuery({
  route,
  router,
  keyword: toRef(filters, "keyword"),
  projectId: projectIdFilter,
  fields: {
    scope: {
      type: "enum",
      state: balanceMode,
      allowed: ["with_balance", "all"],
      defaultValue: "with_balance",
      debounceMs: 0
    }
  },
  onExternalSync: () => {
    void loadReport();
  }
});

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<CounterpartyGlobalLedgerResponse | null>(null);

const detailVisible = ref(false);
const detailLoading = ref(false);
const detailError = ref("");
const activeRow = ref<CounterpartyGlobalLedgerRow | null>(null);
const detail = ref<CounterpartyGlobalDetailResponse | null>(null);

const hasActiveFilters = computed(
  () => Boolean(filters.keyword.trim()) || !filters.onlyWithBalance || Boolean(projectIdFilter.value.trim())
);

interface ReportKpiCard {
  label: string;
  value: string;
  tone: string;
  hint: string;
  to: RouteLocationRaw | null;
}

function mobileDetailContractFacts(row: CounterpartyDetailContractItem): JgMobileRecordFact[] {
  const { payableYuan, retentionWithheldYuan } = resolveCounterpartyPayableAndRetention(row);
  return [
    { key: "project", label: "所属项目", value: row.projectName || "—", fullWidth: true },
    { key: "company", label: "签约公司", value: row.companyName || "—" },
    { key: "category", label: "合同类型", value: row.categoryLabel || "—" },
    { key: "contractAmount", label: "签约额", amount: row.contractAmountYuan },
    { key: "settled", label: "累计结算", amount: row.settledYuan },
    { key: "retentionWithheld", label: "质保金扣留", amount: retentionWithheldYuan },
    { key: "payable", label: "应付款总额", amount: payableYuan },
    { key: "paidCash", label: "实付现金", amount: row.paidCashYuan },
    { key: "paidLoanOffset", label: "借款抵扣", amount: row.paidLoanOffsetYuan },
    { key: "legacyDebtOffset", label: "旧欠抵扣", amount: row.legacyDebtOffsetYuan }
  ];
}

function mobileDetailLegacyOffsetFacts(row: CounterpartyDetailLegacyDebtOffsetItem): JgMobileRecordFact[] {
  return [
    { key: "project", label: "抵扣项目", value: row.projectName || "—", fullWidth: true },
    { key: "legacyProject", label: "老项目", value: row.legacyProjectName || "—", fullWidth: true },
    { key: "occurredOn", label: "核销日期", value: row.occurredOn || "—" }
  ];
}

function mobileDetailSpotFacts(row: CounterpartyDetailSpotBalanceItem): JgMobileRecordFact[] {
  return [
    { key: "occurredOn", label: "记录日期", value: row.occurredOn || "—" },
    { key: "note", label: "说明", value: row.note || "—", fullWidth: true }
  ];
}

function mobileDetailLoanFacts(row: CounterpartyDetailLoanItem): JgMobileRecordFact[] {
  return [
    { key: "project", label: "关联项目", value: row.projectName || "—", fullWidth: true }
  ];
}

const summaryCards = computed<ReportKpiCard[]>(() => {
  const s = report.value?.summary as
    | (CounterpartyGlobalLedgerResponse["summary"] & {
        totalPayableYuan?: string;
        totalRetentionWithheldYuan?: string;
      })
    | undefined;
  if (!s) return [];
  const rows = (report.value?.rows ?? []) as Array<
    CounterpartyGlobalLedgerRow & {
      payableYuan?: string;
      retentionWithheldYuan?: string;
    }
  >;
  const totalPayableYuan =
    s.totalPayableYuan ?? sumReportYuanStrings(rows.map((item) => item.payableYuan));
  const totalRetentionWithheldYuan =
    s.totalRetentionWithheldYuan ??
    sumReportYuanStrings(rows.map((item) => item.retentionWithheldYuan));
  const baseQuery = buildReportDrilldownQuery({
    projectId: projectIdFilter.value,
    q: filters.keyword
  });
  const rawCards: Array<{
    label: string;
    value: string;
    tone: string;
    hint: string;
    to: RouteLocationRaw;
    fallbackTo?: RouteLocationRaw | null;
    fallbackHint?: string;
    readonlyHint?: string;
  }> = [
    {
      label: "往来单位总数",
      value: `${s.counterpartyCount} 家`,
      tone: "fr-amount--brand",
      hint: "查看合作单位",
      to: { path: "/合作单位档案", query: buildReportDrilldownQuery({ q: filters.keyword }) }
    },
    {
      label: "总签约额",
      value: formatReportYuan(s.totalContractAmountYuan),
      tone: "fr-amount--neutral",
      hint: "钻取合同台账",
      to: { path: "/合同台账", query: baseQuery }
    },
    {
      label: "累计结算",
      value: formatReportYuan(s.totalSettledYuan),
      tone: "fr-amount--neutral",
      hint: "钻取结算台账",
      to: { path: "/结算台账", query: baseQuery }
    },
    {
      label: "应付款总额",
      value: formatReportYuan(totalPayableYuan),
      tone: "fr-amount--neutral",
      hint: "钻取结算台账",
      to: { path: "/结算台账", query: baseQuery }
    },
    {
      label: "质保金扣留",
      value: formatReportYuan(totalRetentionWithheldYuan),
      tone: "fr-amount--neutral",
      hint: "钻取结算台账",
      to: { path: "/结算台账", query: baseQuery }
    },
    {
      label: "累计已付合计",
      value: formatReportYuan(s.totalPaidYuan),
      tone: "fr-amount--neutral",
      hint: "查看已付单据",
      to: { path: "/付款管理", query: { ...baseQuery, status: "paid" } }
    },
    {
      label: "应付未付合计",
      value: formatReportYuan(s.totalUnpaidPayableYuan),
      tone: reportAmountToneClass(s.totalUnpaidPayableYuan, { invert: true }),
      hint: "钻取待付台账",
      to: { path: "/付款管理", query: baseQuery }
    },
    {
      label: "老项目旧欠抵扣",
      value: formatReportYuan(s.totalLegacyDebtOffsetYuan),
      tone: "fr-amount--neutral",
      hint: "查看抵扣台账",
      to: { path: "/合同管理/老项目旧欠抵扣", query: baseQuery }
    },
    {
      label: "零星采购余额",
      value: formatReportYuan(s.totalSpotBalanceYuan),
      tone: "fr-amount--neutral",
      hint: "查看零星采购",
      to: { path: "/零星采购工作台", query: baseQuery }
    },
    {
      label: "对外出借待收",
      value: formatReportYuan(s.totalOutboundLoanReceivableYuan),
      tone: "fr-amount--neutral",
      hint: "查看借款总账",
      to: { path: "/借款总台账", query: baseQuery }
    },
    {
      label: "外部借入待还",
      value: formatReportYuan(s.totalInboundAdvancePayableYuan),
      tone: "fr-amount--neutral",
      hint: "查看资金账户",
      to: { path: "/资金账户", query: buildReportDrilldownQuery({ projectId: projectIdFilter.value }) },
      fallbackTo: {
        path: "/资金账户/内部银行总表",
        query: buildReportDrilldownQuery({ projectId: projectIdFilter.value })
      },
      fallbackHint: "查看内部银行"
    },
    {
      label: "欠票合计",
      value: formatReportYuan(s.totalUninvoicedYuan),
      tone: "fr-amount--warning",
      hint: "核查发票记录",
      to: { path: "/全局发票与清分分配", query: baseQuery },
      fallbackTo: null,
      readonlyHint: "点击下方单位行核对欠票明细"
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
      tone: card.tone,
      hint: resolved.hint,
      to: resolved.to
    };
  });
});

const ledgerColumns: PrimaryTableCol<CounterpartyGlobalLedgerRow>[] = [
  { colKey: "counterpartyName", title: "供应商 / 往来单位", minWidth: 196, fixed: "left" },
  { colKey: "scopeCounts", title: "项目 / 合同", width: 124, align: "center" },
  { colKey: "contractAmountYuan", title: "总签约额", width: 164, align: "right" },
  { colKey: "settledYuan", title: "累计结算", width: 156, align: "right" },
  { colKey: "retentionWithheldYuan", title: "质保金扣留", width: 156, align: "right" },
  { colKey: "payableYuan", title: "应付款总额", width: 164, align: "right" },
  { colKey: "paidCashYuan", title: "实付现金", width: 156, align: "right" },
  { colKey: "paidLoanOffsetYuan", title: "借款抵扣", width: 152, align: "right" },
  { colKey: "unpaidPayableYuan", title: "应付未付", width: 160, align: "right" },
  { colKey: "legacyDebtOffsetYuan", title: "老项目旧欠抵扣", width: 156, align: "right" },
  { colKey: "spotSupplierBalanceYuan", title: "零星余额", width: 148, align: "right" },
  { colKey: "outboundLoanReceivableYuan", title: "对外出借待收", width: 156, align: "right" },
  { colKey: "inboundAdvancePayableYuan", title: "外部借入待还", width: 156, align: "right" },
  { colKey: "uninvoicedYuan", title: "欠票金额", width: 152, align: "right" },
  { colKey: "actions", title: "下钻明细", width: 100, align: "center", fixed: "right" }
];

const detailContractColumns: PrimaryTableCol<CounterpartyDetailContractItem>[] = [
  { colKey: "projectName", title: "所属项目", minWidth: 160 },
  { colKey: "contractName", title: "合同编号与名称", minWidth: 210 },
  { colKey: "companyName", title: "签约公司", width: 150 },
  { colKey: "categoryLabel", title: "合同类型", width: 112 },
  { colKey: "contractAmountYuan", title: "签约额", width: 164, align: "right" },
  { colKey: "settledYuan", title: "累计结算", width: 164, align: "right" },
  { colKey: "retentionWithheldYuan", title: "质保金扣留", width: 164, align: "right" },
  { colKey: "payableYuan", title: "应付款总额", width: 164, align: "right" },
  { colKey: "paidCashYuan", title: "实付现金", width: 164, align: "right" },
  { colKey: "paidLoanOffsetYuan", title: "借款抵扣", width: 164, align: "right" },
  { colKey: "unpaidPayableYuan", title: "应付未付", width: 164, align: "right" },
  { colKey: "legacyDebtOffsetYuan", title: "旧欠抵扣", width: 164, align: "right" }
];

const detailLegacyOffsetColumns: PrimaryTableCol<CounterpartyDetailLegacyDebtOffsetItem>[] = [
  { colKey: "code", title: "核销单号", width: 156 },
  { colKey: "projectName", title: "抵扣项目", minWidth: 160 },
  { colKey: "legacyProjectName", title: "系统外老项目名称", minWidth: 180 },
  { colKey: "occurredOn", title: "核销日期", width: 124, align: "center" },
  { colKey: "amountYuan", title: "抵扣金额", width: 164, align: "right" }
];

const detailSpotColumns: PrimaryTableCol<CounterpartyDetailSpotBalanceItem>[] = [
  { colKey: "projectName", title: "所属项目", minWidth: 170 },
  { colKey: "occurredOn", title: "记录日期", width: 124, align: "center" },
  { colKey: "note", title: "余额说明", minWidth: 220 },
  { colKey: "amountYuan", title: "余额", width: 164, align: "right" }
];

const detailLoanColumns: PrimaryTableCol<CounterpartyDetailLoanItem>[] = [
  { colKey: "code", title: "单据编号", width: 164 },
  { colKey: "projectName", title: "关联项目", minWidth: 180 },
  { colKey: "remainingPrincipalYuan", title: "剩余本金", width: 164, align: "right" }
];

async function loadReport() {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await fetchCounterpartyGlobalLedger({
      keyword: filters.keyword.trim() || undefined,
      onlyWithBalance: filters.onlyWithBalance
    });
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载供应商全局对账总账失败");
  } finally {
    loading.value = false;
  }
}

function applyBalancePreset(onlyWithBalance: boolean) {
  tableQuery.applyPreset(
    () => {
      filters.onlyWithBalance = onlyWithBalance;
    },
    { afterApply: () => void loadReport() }
  );
}

function handleSearchReport() {
  tableQuery.flush();
  void loadReport();
}

function handleResetFilters() {
  tableQuery.resetFilters(
    () => {
      filters.keyword = "";
      filters.onlyWithBalance = true;
      projectIdFilter.value = "";
    },
    { preserveKeys: ["tab"], afterReset: () => void loadReport() }
  );
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportCounterpartyGlobalLedgerExcel({
      keyword: filters.keyword.trim() || undefined,
      onlyWithBalance: filters.onlyWithBalance
    });
    toastSuccess(`已导出对账表：${result.fileName}`);
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出供应商全局对账总账失败"));
  } finally {
    exporting.value = false;
  }
}

async function openDetail(row: CounterpartyGlobalLedgerRow) {
  activeRow.value = row;
  detailVisible.value = true;
  detailLoading.value = true;
  detailError.value = "";
  detail.value = null;
  try {
    detail.value = await fetchCounterpartyGlobalDetail(row.counterpartyKey);
  } catch (error) {
    detailError.value = formatUnknownApiError(error, "加载供应商分项目对账明细失败");
  } finally {
    detailLoading.value = false;
  }
}

function handleRowClick(context: unknown) {
  const row = (context as { row?: CounterpartyGlobalLedgerRow } | null)?.row;
  if (row?.counterpartyKey) {
    void openDetail(row);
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
      keyword-placeholder="搜索供应商或往来单位名称"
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
        aria-label="常用筛选预设"
      >
        <t-button
          size="small"
          :variant="filters.onlyWithBalance ? 'base' : 'outline'"
          :theme="filters.onlyWithBalance ? 'primary' : 'default'"
          @click="applyBalancePreset(true)"
        >
          有余额
        </t-button>
        <t-button
          size="small"
          :variant="!filters.onlyWithBalance ? 'base' : 'outline'"
          :theme="!filters.onlyWithBalance ? 'primary' : 'default'"
          @click="applyBalancePreset(false)"
        >
          全部往来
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

    <section
      v-if="report && !loadError"
      class="fr-kpi-grid fr-kpi-grid--four"
      aria-label="供应商全局对账汇总指标"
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
            <div class="fr-kpi-card__hint">{{ item.hint }}</div>
          </t-card>
        </div>
      </template>
    </section>

    <JgResultState
      v-if="loadError"
      type="error"
      title="供应商全局对账总账加载失败"
      :description="loadError"
      action-label="重新加载"
      @action="loadReport"
    />

    <JgLedgerCard
      v-else
      title="供应商 / 往来单位全局对账明细"
      description="点击任意往来单位行或「查看明细」，可一键下钻该单位全部跨项目合同、老项目旧欠抵扣、零星采购余额及借贷往来。"
    >
      <div
        v-if="compactRecords"
        class="fr-mobile-card-list"
      >
        <t-loading
          v-if="loading && !(report?.rows.length)"
          text="正在读取对账总账"
        />
        <template v-else-if="report?.rows.length">
          <JgMobileRecordCard
            v-for="row in report.rows"
            :key="row.counterpartyKey"
            :title="row.counterpartyName"
            :amount="row.unpaidPayableYuan"
            amount-label="应付未付"
            :amount-tone="isNonZeroYuan(row.unpaidPayableYuan) ? 'risk' : 'neutral'"
            :facts="mobileCounterpartyFacts(row)"
          >
            <template
              v-if="row.hasBilateralActivity"
              #tags
            >
              <t-tag
                size="small"
                variant="light"
                theme="warning"
              >
                双向往来
              </t-tag>
            </template>
            <template #actions>
              <t-button
                theme="primary"
                variant="outline"
                @click="openDetail(row)"
              >
                查看明细
              </t-button>
            </template>
          </JgMobileRecordCard>
        </template>
        <JgResultState
          v-else
          empty-title="当前筛选条件下暂无往来单位对账记录"
        />
      </div>
      <div
        v-else
        class="jg-table-region jg-table-region--wide"
      >
        <JgLedgerTable
          row-key="counterpartyKey"
          :data="report?.rows ?? []"
          :columns="ledgerColumns"
          :loading="loading"
          scroll-mode="natural"
          empty="当前筛选条件下暂无往来单位对账记录"
          @row-click="handleRowClick"
        >
        <template #counterpartyName="{ row }">
          <div class="fr-name-cell">
            <span class="fr-name-cell__main">{{ row.counterpartyName }}</span>
            <t-tag
              v-if="row.hasBilateralActivity"
              size="small"
              variant="light"
              theme="warning"
            >
              双向往来
            </t-tag>
          </div>
        </template>
        <template #scopeCounts="{ row }">
          <span class="fr-mono">{{ row.projectCount }} 项目 / {{ row.contractCount }} 份</span>
        </template>
        <template #contractAmountYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.contractAmountYuan) }}</span>
        </template>
        <template #settledYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.settledYuan) }}</span>
        </template>
        <template #retentionWithheldYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(row).retentionWithheldYuan) }}</span>
        </template>
        <template #payableYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(row).payableYuan) }}</span>
        </template>
        <template #paidCashYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.paidCashYuan) }}</span>
        </template>
        <template #paidLoanOffsetYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.paidLoanOffsetYuan) }}</span>
        </template>
        <template #unpaidPayableYuan="{ row }">
          <span
            class="fr-mono fr-amount-strong"
            :class="reportAmountToneClass(row.unpaidPayableYuan, { invert: true })"
          >
            {{ formatReportYuan(row.unpaidPayableYuan) }}
          </span>
        </template>
        <template #legacyDebtOffsetYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.legacyDebtOffsetYuan) }}</span>
        </template>
        <template #spotSupplierBalanceYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.spotSupplierBalanceYuan) }}</span>
        </template>
        <template #outboundLoanReceivableYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.outboundLoanReceivableYuan) }}</span>
        </template>
        <template #inboundAdvancePayableYuan="{ row }">
          <span class="fr-mono">{{ formatReportYuan(row.inboundAdvancePayableYuan) }}</span>
        </template>
        <template #uninvoicedYuan="{ row }">
          <span
            class="fr-mono"
            :class="reportAmountToneClass(row.uninvoicedYuan, { invert: true })"
          >
            {{ formatReportYuan(row.uninvoicedYuan) }}
          </span>
        </template>
        <template #actions="{ row }">
          <t-button
            theme="primary"
            variant="text"
            size="small"
            @click.stop="openDetail(row)"
          >
            查看明细
          </t-button>
        </template>
        </JgLedgerTable>
      </div>
    </JgLedgerCard>

    <t-dialog
      v-model:visible="detailVisible"
      :header="activeRow ? `${activeRow.counterpartyName} · 全局跨项目对账下钻明细` : '供应商对账下钻明细'"
      width="min(1160px, 94vw)"
      placement="center"
      :footer="false"
      destroy-on-close
    >
      <div class="fr-detail-body">
        <section
          v-if="activeRow"
          class="fr-detail-strip"
        >
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">总签约额</span>
            <strong class="fr-mono">{{ formatReportYuan(activeRow.contractAmountYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">累计结算</span>
            <strong class="fr-mono">{{ formatReportYuan(activeRow.settledYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">质保金扣留</span>
            <strong class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(activeRow).retentionWithheldYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">应付款总额</span>
            <strong class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(activeRow).payableYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">累计已付（实付 + 抵扣）</span>
            <strong class="fr-mono">{{ formatReportYuan(activeRow.paidTotalYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">应付未付</span>
            <strong
              class="fr-mono"
              :class="reportAmountToneClass(activeRow.unpaidPayableYuan, { invert: true })"
            >
              {{ formatReportYuan(activeRow.unpaidPayableYuan) }}
            </strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">老项目旧欠抵扣</span>
            <strong class="fr-mono">{{ formatReportYuan(activeRow.legacyDebtOffsetYuan) }}</strong>
          </div>
          <div class="fr-detail-strip__item">
            <span class="fr-detail-strip__label">欠票金额</span>
            <strong class="fr-mono">{{ formatReportYuan(activeRow.uninvoicedYuan) }}</strong>
          </div>
        </section>

        <JgResultState
          v-if="detailError"
          type="error"
          title="加载往来单位明细失败"
          :description="detailError"
          action-label="重新加载"
          @action="activeRow && openDetail(activeRow)"
        />

        <template v-else>
          <section class="fr-detail-section">
            <h3 class="fr-detail-section__title">
              一、分项目合同对账明细（{{ detail?.contracts.length ?? 0 }} 份）
            </h3>
            <div
              v-if="compactRecords"
              class="fr-mobile-card-list"
            >
              <t-loading
                v-if="detailLoading"
                text="正在加载合同明细"
              />
              <template v-else-if="detail?.contracts.length">
                <JgMobileRecordCard
                  v-for="row in detail.contracts"
                  :key="row.contractId"
                  :title="`${row.contractCode} · ${row.contractName}`"
                  :amount="row.unpaidPayableYuan"
                  amount-label="应付未付"
                  :amount-tone="isNonZeroYuan(row.unpaidPayableYuan) ? 'risk' : 'neutral'"
                  :facts="mobileDetailContractFacts(row)"
                  primary-action-label="查看合同"
                  :primary-action-to="`/合同管理/${encodeURIComponent(row.contractId)}`"
                  :primary-action-new-tab="false"
                />
              </template>
              <JgResultState
                v-else
                empty-title="该单位暂无已归档或有效合同明细"
              />
            </div>
            <JgLedgerTable
              v-else
              row-key="contractId"
              :data="detail?.contracts ?? []"
              :columns="detailContractColumns"
              :loading="detailLoading"
              :show-toolbar="false"
              scroll-mode="natural"
              empty="该单位暂无已归档或有效合同明细"
            >
              <template #projectName="{ row }">
                <JgBusinessRecordLink
                  :to="{ path: '/项目经营', query: { projectId: row.projectId } }"
                  :label="row.projectName"
                  :new-tab="true"
                />
              </template>
              <template #contractName="{ row }">
                <JgBusinessRecordLink
                  :to="`/合同管理/${encodeURIComponent(row.contractId)}`"
                  :label="`${row.contractCode} · ${row.contractName}`"
                  :new-tab="true"
                />
              </template>
              <template #contractAmountYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.contractAmountYuan) }}</span>
              </template>
              <template #settledYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.settledYuan) }}</span>
              </template>
              <template #retentionWithheldYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(row).retentionWithheldYuan) }}</span>
              </template>
              <template #payableYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(resolveCounterpartyPayableAndRetention(row).payableYuan) }}</span>
              </template>
              <template #paidCashYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.paidCashYuan) }}</span>
              </template>
              <template #paidLoanOffsetYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.paidLoanOffsetYuan) }}</span>
              </template>
              <template #unpaidPayableYuan="{ row }">
                <span
                  class="fr-mono fr-amount-strong"
                  :class="reportAmountToneClass(row.unpaidPayableYuan, { invert: true })"
                >
                  {{ formatReportYuan(row.unpaidPayableYuan) }}
                </span>
              </template>
              <template #legacyDebtOffsetYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.legacyDebtOffsetYuan) }}</span>
              </template>
            </JgLedgerTable>
          </section>

          <section
            v-if="(detail?.legacyDebtOffsets.length ?? 0) > 0"
            class="fr-detail-section"
          >
            <h3 class="fr-detail-section__title">
              二、老项目旧欠抵扣核销记录（{{ detail?.legacyDebtOffsets.length ?? 0 }} 笔）
            </h3>
            <div
              v-if="compactRecords"
              class="fr-mobile-card-list"
            >
              <JgMobileRecordCard
                v-for="row in detail?.legacyDebtOffsets ?? []"
                :key="row.id"
                :title="row.code"
                :amount="row.amountYuan"
                amount-label="抵扣金额"
                :facts="mobileDetailLegacyOffsetFacts(row)"
                primary-action-label="查看核销单"
                :primary-action-to="`/合同管理/老项目旧欠抵扣/${encodeURIComponent(row.id)}`"
                :primary-action-new-tab="false"
              />
            </div>
            <JgLedgerTable
              v-else
              row-key="id"
              :data="detail?.legacyDebtOffsets ?? []"
              :columns="detailLegacyOffsetColumns"
              :loading="detailLoading"
              :show-toolbar="false"
              scroll-mode="natural"
              empty="暂无老项目旧欠抵扣记录"
            >
              <template #code="{ row }">
                <JgBusinessRecordLink
                  :to="`/合同管理/老项目旧欠抵扣/${encodeURIComponent(row.id)}`"
                  :label="row.code"
                  mono
                  :new-tab="true"
                />
              </template>
              <template #amountYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.amountYuan) }}</span>
              </template>
            </JgLedgerTable>
          </section>

          <section
            v-if="(detail?.spotBalances.length ?? 0) > 0"
            class="fr-detail-section"
          >
            <h3 class="fr-detail-section__title">
              三、零星采购往来余额记录（{{ detail?.spotBalances.length ?? 0 }} 笔）
            </h3>
            <div
              v-if="compactRecords"
              class="fr-mobile-card-list"
            >
              <JgMobileRecordCard
                v-for="row in detail?.spotBalances ?? []"
                :key="row.id"
                :title="row.projectName"
                :amount="row.amountYuan"
                amount-label="余额"
                :facts="mobileDetailSpotFacts(row)"
              />
            </div>
            <JgLedgerTable
              v-else
              row-key="id"
              :data="detail?.spotBalances ?? []"
              :columns="detailSpotColumns"
              :loading="detailLoading"
              :show-toolbar="false"
              scroll-mode="natural"
              empty="暂无零星采购余额记录"
            >
              <template #amountYuan="{ row }">
                <span class="fr-mono">{{ formatReportYuan(row.amountYuan) }}</span>
              </template>
            </JgLedgerTable>
          </section>

          <section
            v-if="(detail?.outboundLoans.length ?? 0) > 0 || (detail?.inboundAdvances.length ?? 0) > 0"
            class="fr-detail-loan-grid"
          >
            <div class="fr-detail-section">
              <h3 class="fr-detail-section__title">
                对外出借待收本金（{{ detail?.outboundLoans.length ?? 0 }} 笔）
              </h3>
              <div
                v-if="compactRecords"
                class="fr-mobile-card-list"
              >
                <template v-if="detail?.outboundLoans.length">
                  <JgMobileRecordCard
                    v-for="row in detail.outboundLoans"
                    :key="row.id"
                    :title="row.code"
                    :amount="row.remainingPrincipalYuan"
                    amount-label="剩余本金"
                    :facts="mobileDetailLoanFacts(row)"
                    primary-action-label="查看出借"
                    :primary-action-to="`/借款总台账/对外出借/${encodeURIComponent(row.id)}`"
                    :primary-action-new-tab="false"
                  />
                </template>
                <JgResultState
                  v-else
                  empty-title="无未结清对外出借"
                />
              </div>
              <JgLedgerTable
                v-else
                row-key="id"
                :data="detail?.outboundLoans ?? []"
                :columns="detailLoanColumns"
                :loading="detailLoading"
                :show-toolbar="false"
                scroll-mode="natural"
                empty="无未结清对外出借"
              >
                <template #code="{ row }">
                  <JgBusinessRecordLink
                    :to="`/借款总台账/对外出借/${encodeURIComponent(row.id)}`"
                    :label="row.code"
                    mono
                    :new-tab="true"
                  />
                </template>
                <template #remainingPrincipalYuan="{ row }">
                  <span class="fr-mono">{{ formatReportYuan(row.remainingPrincipalYuan) }}</span>
                </template>
              </JgLedgerTable>
            </div>

            <div class="fr-detail-section">
              <h3 class="fr-detail-section__title">
                外部垫资借入待还本金（{{ detail?.inboundAdvances.length ?? 0 }} 笔）
              </h3>
              <div
                v-if="compactRecords"
                class="fr-mobile-card-list"
              >
                <template v-if="detail?.inboundAdvances.length">
                  <JgMobileRecordCard
                    v-for="row in detail.inboundAdvances"
                    :key="row.id"
                    :title="row.code"
                    :amount="row.remainingPrincipalYuan"
                    amount-label="剩余本金"
                    :facts="mobileDetailLoanFacts(row)"
                    primary-action-label="查看借入"
                    :primary-action-to="`/资金账户/垫资借款/${encodeURIComponent(row.id)}`"
                    :primary-action-new-tab="false"
                  />
                </template>
                <JgResultState
                  v-else
                  empty-title="无未结清外部借入"
                />
              </div>
              <JgLedgerTable
                v-else
                row-key="id"
                :data="detail?.inboundAdvances ?? []"
                :columns="detailLoanColumns"
                :loading="detailLoading"
                :show-toolbar="false"
                scroll-mode="natural"
                empty="无未结清外部借入"
              >
                <template #code="{ row }">
                  <JgBusinessRecordLink
                    :to="`/资金账户/垫资借款/${encodeURIComponent(row.id)}`"
                    :label="row.code"
                    mono
                    :new-tab="true"
                  />
                </template>
                <template #remainingPrincipalYuan="{ row }">
                  <span class="fr-mono">{{ formatReportYuan(row.remainingPrincipalYuan) }}</span>
                </template>
              </JgLedgerTable>
            </div>
          </section>
        </template>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>
.fr-tab-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.fr-switch-field {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-height: var(--jg-layout-control-height);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  cursor: pointer;
}

.fr-switch-field__label {
  white-space: nowrap;
}

.fr-kpi-grid {
  display: grid;
  gap: var(--jg-space-md);
}

.fr-kpi-grid--four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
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
  color: var(--jg-color-text-primary);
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

.fr-name-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fr-name-cell__main {
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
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

.fr-amount--warning {
  color: var(--jg-color-warning);
}

.fr-amount--neutral {
  color: var(--jg-color-text-primary);
}

.fr-detail-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  max-height: 72vh;
  overflow-y: auto;
  padding-right: var(--jg-space-xs);
}

.fr-detail-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.fr-detail-strip__item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.fr-detail-strip__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fr-detail-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.fr-detail-section__title {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.fr-detail-loan-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-lg);
}

@media (max-width: 1280px) {
  .fr-kpi-grid--four {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1023px) {
  .fr-kpi-grid--four,
  .fr-detail-loan-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .fr-kpi-grid--four {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
  }

  .fr-kpi-grid--four :deep(.t-card__body) {
    padding: var(--jg-space-sm);
  }

  .fr-kpi-grid--four .fr-kpi-card__value {
    font-size: var(--jg-font-size-body);
  }

  .fr-detail-strip,
  .fr-detail-loan-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.fr-mobile-card-list {
  display: grid;
  gap: var(--jg-space-sm);
}
</style>
