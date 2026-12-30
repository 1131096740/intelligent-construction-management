<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { FUND_ACCOUNT_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { type PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import { clearRouteQueryKeys, readSingleRouteQuery } from "../../lib/new-tab-navigation";
import {
  exportInternalBankLedgerExcel,
  fetchInternalBankLedger,
  fetchInternalBankProjectFlows,
  type InternalBankLedgerResponse,
  type InternalBankPhysicalAccountItem,
  type InternalBankProjectFlowItem,
  type InternalBankProjectFlowsResponse,
  type InternalBankProjectPositionItem
} from "../../api/internal-bank.api";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  buildPoolComponentBreakdownRows,
  formatInternalBankAmount,
  formatInternalBankAmountTitle,
  formatInternalBankPhysicalBalanceText,
  formatInternalBankStatusLabel,
  internalBankAmountClass,
  internalBankStatusTagTheme,
  resolveInternalBankComprehensiveBadge,
  summarizeInternalBankPhysicalAccounts,
  summarizeInternalBankProjectPositions,
  type PoolComponentBreakdownRow
} from "./internal-bank-ledger.helpers";

const isCompact = useCompactViewport();
const route = useRoute() as ReturnType<typeof useRoute> | undefined;
const router = useRouter() as ReturnType<typeof useRouter> | undefined;
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const canAccessFundAccounts = computed(() => {
  const user = auth?.user;
  if (!user) return false;
  const roles = new Set([...(user.globalRoleKeys ?? []), ...(user.roleKeys ?? [])]);
  return FUND_ACCOUNT_READ_ROLE_KEYS.some((role) => roles.has(role));
});
const shellBackTo = computed(() =>
  canAccessFundAccounts.value ? "/资金账户" : "/财务报表中心"
);
const shellBackLabel = computed(() =>
  canAccessFundAccounts.value ? "返回资金账户" : "返回财务报表中心"
);
const datePickerPlaceholder = computed(() =>
  isCompact.value ? "截止日期（可选）" : "截止日期（默认实时最新）"
);

function physicalBalanceText(row: InternalBankPhysicalAccountItem): string {
  return formatInternalBankPhysicalBalanceText(row, ledger.value);
}

function mobilePhysicalAccountFacts(row: InternalBankPhysicalAccountItem): JgMobileRecordFact[] {
  return [
    { key: "asOfDate", label: "最近核对日期", value: row.asOfDate || "—" },
    { key: "heldTransfer", label: "在途转款冻结", amount: row.heldTransferAmountYuan },
    { key: "custodian", label: "保管口径", value: row.custodianLabel || "—", fullWidth: true }
  ];
}

function mobileProjectPositionFacts(row: InternalBankProjectPositionItem): JgMobileRecordFact[] {
  return [
    { key: "opening", label: "期初基准归属", amount: row.openingAttributedYuan },
    { key: "inflow", label: "期间实收进池", amount: row.inflowYuan, amountTone: "inflow" },
    { key: "outflow", label: "期间从池实付", amount: row.outflowYuan, amountTone: "outflow" },
    {
      key: "netPosition",
      label: "期间净头寸",
      amount: row.netPositionYuan,
      amountTone: "auto"
    },
    { key: "flowCount", label: "动余额笔数", value: `${row.flowCount} 笔` }
  ];
}

function mobileFlowFacts(row: InternalBankProjectFlowItem): JgMobileRecordFact[] {
  return [
    { key: "occurredDate", label: "业务日期", value: row.occurredDate || "—" },
    { key: "accountName", label: "出入账户", value: row.accountName || "—" },
    { key: "parties", label: "收付双方", value: `${row.payerName} → ${row.payeeName}`, fullWidth: true },
    { key: "originalAmount", label: "原单总额", amount: row.originalAmountYuan }
  ];
}

const initialRouteQuery = route?.query ?? {};
const filters = reactive({
  asOfDate: readSingleRouteQuery(initialRouteQuery, "asOfDate"),
  keyword: readSingleRouteQuery(initialRouteQuery, "q") || readSingleRouteQuery(initialRouteQuery, "keyword"),
  onlyWithPosition: false
});
const routeProjectId = ref(readSingleRouteQuery(initialRouteQuery, "projectId"));

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const ledger = ref<InternalBankLedgerResponse | null>(null);
const poolCollapseKeys = ref<string[]>([]);

// Project drill-down inline detail panel state
const flowPanelVisible = ref(false);
const activeProjectId = ref<string | null>(null);
const flowsLoading = ref(false);
const flowsError = ref("");
const projectFlows = ref<InternalBankProjectFlowsResponse | null>(null);

const isProjectFocused = computed(() => Boolean(routeProjectId.value.trim()));

const focusedProject = computed<InternalBankProjectPositionItem | null>(() => {
  const focusedId = routeProjectId.value.trim();
  if (!focusedId) return null;
  return (ledger.value?.projects ?? []).find((project) => project.projectId === focusedId) ?? null;
});

const displayedProjects = computed<InternalBankProjectPositionItem[]>(() => {
  const all = ledger.value?.projects ?? [];
  const focusedId = routeProjectId.value.trim();
  if (!focusedId) return all;
  return all.filter((project) => project.projectId === focusedId);
});

const focusedProjectBanner = computed<{ title: string; message: string } | null>(() => {
  if (!isProjectFocused.value) return null;
  const matched = focusedProject.value;
  if (matched) {
    const code = matched.projectCode?.trim();
    const label = code ? `${matched.projectName}（${code}）` : matched.projectName;
    return {
      title: `当前已按项目筛选：${label}`,
      message: "上方项目余缺指标、下方项目头寸表与 Excel 导出均已按该项目收窄（物理资金实盘总余额仍为集团全盘口径）；点击「查看全部项目」可一键清除项目筛选。"
    };
  }
  if (loading.value) {
    return {
      title: "当前已按指定项目筛选",
      message: "正在读取该项目内部银行头寸与资金流水，点击「查看全部项目」可立即切换回全部项目总表。"
    };
  }
  return {
    title: "当前已按指定项目筛选",
    message: "当前筛选条件下暂无匹配的项目头寸记录，点击「查看全部项目」可清除项目筛选。"
  };
});

const hasActiveFilters = computed(
  () =>
    Boolean(routeProjectId.value.trim()) ||
    Boolean(filters.asOfDate.trim()) ||
    Boolean(filters.keyword.trim()) ||
    filters.onlyWithPosition
);

const poolBreakdownRows = computed(() => buildPoolComponentBreakdownRows(ledger.value));

const physicalAccountSummary = computed(() =>
  summarizeInternalBankPhysicalAccounts(ledger.value)
);
const totalPhysicalAccountCount = computed(() => physicalAccountSummary.value.totalCount);
const verifiedPhysicalAccountCount = computed(() => physicalAccountSummary.value.verifiedCount);
const hasUnverifiedPhysicalAccounts = computed(
  () => physicalAccountSummary.value.hasUnverifiedAccounts
);
const physicalBalanceKpiValue = computed(() => physicalAccountSummary.value.kpiValue);
const physicalBalanceKpiMeta = computed(() => physicalAccountSummary.value.kpiMeta);
const reconciliationBannerTheme = computed<"success" | "warning">(
  () => physicalAccountSummary.value.bannerTheme
);
const reconciliationBannerTitle = computed(() => physicalAccountSummary.value.bannerTitle);
const cutoffExclusionNote = computed(() => physicalAccountSummary.value.cutoffExclusionNote);

function safeProjectCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) {
    return Number(value.trim());
  }
  return 0;
}

const focusedProjectPositionSummary = computed(() =>
  summarizeInternalBankProjectPositions(displayedProjects.value)
);

const surplusProjectCount = computed(() =>
  isProjectFocused.value
    ? focusedProjectPositionSummary.value.surplusProjectCount
    : safeProjectCount(ledger.value?.surplusProjectCount ?? 0)
);
const surplusTotalYuan = computed(() =>
  isProjectFocused.value
    ? focusedProjectPositionSummary.value.surplusTotalYuan
    : (ledger.value?.surplusTotalYuan ?? "0.00")
);
const deficitProjectCount = computed(() =>
  isProjectFocused.value
    ? focusedProjectPositionSummary.value.deficitProjectCount
    : safeProjectCount(ledger.value?.deficitProjectCount ?? 0)
);
const deficitTotalYuan = computed(() =>
  isProjectFocused.value
    ? focusedProjectPositionSummary.value.deficitTotalYuan
    : (ledger.value?.deficitTotalYuan ?? "0.00")
);

const physicalAccountColumns: PrimaryTableCol<InternalBankPhysicalAccountItem>[] = [
  { colKey: "accountName", title: "资金账户名称", minWidth: 200, ellipsis: true },
  { colKey: "accountKind", title: "账户类型", width: 140 },
  { colKey: "asOfDate", title: "最近核对日期", width: 130, align: "center" },
  { colKey: "confirmedBalanceYuan", title: "已确认可用余额", width: 180, align: "right" },
  { colKey: "heldTransferAmountYuan", title: "在途转款冻结", width: 150, align: "right" },
  { colKey: "custodianLabel", title: "保管口径", width: 140 }
];

const projectPositionColumns: PrimaryTableCol<InternalBankProjectPositionItem>[] = [
  { colKey: "projectCode", title: "项目编号", width: 130 },
  { colKey: "projectName", title: "项目名称", minWidth: 200, ellipsis: true },
  { colKey: "openingAttributedYuan", title: "期初基准归属", width: 150, align: "right" },
  { colKey: "inflowYuan", title: "期间实收进池", width: 150, align: "right" },
  { colKey: "outflowYuan", title: "期间从池实付", width: 150, align: "right" },
  { colKey: "netPositionYuan", title: "期间净头寸", width: 165, align: "right" },
  { colKey: "netPositionStatusLabel", title: "期间状态", width: 140, align: "center" },
  { colKey: "comprehensivePositionYuan", title: "综合净头寸（含期初）", width: 180, align: "right" },
  { colKey: "flowCount", title: "动余额笔数", width: 105, align: "right" },
  { colKey: "actions", title: "流水下钻", width: 110, align: "center" }
];

const poolBreakdownColumns: PrimaryTableCol<PoolComponentBreakdownRow>[] = [
  { colKey: "groupLabel", title: "资金池构成", width: 160 },
  { colKey: "itemName", title: "核算项目", minWidth: 220 },
  { colKey: "detailText", title: "组成明细说明", minWidth: 360 },
  { colKey: "amountYuan", title: "对资金池净额", width: 180, align: "right" }
];

const flowColumns: PrimaryTableCol<InternalBankProjectFlowItem>[] = [
  { colKey: "occurredDate", title: "业务日期", width: 115, align: "center" },
  { colKey: "businessKindLabel", title: "业务类型", width: 155 },
  { colKey: "accountName", title: "出入资金账户", width: 160, ellipsis: true },
  { colKey: "summary", title: "摘要与往来方", minWidth: 220, ellipsis: true },
  { colKey: "signedChangeYuan", title: "进出池现金变动", width: 155, align: "right" },
  { colKey: "originalAmountYuan", title: "原单总额", width: 135, align: "right" },
  { colKey: "detailLink", title: "原单跳转", width: 105, align: "center" }
];

let ledgerRequestSeq = 0;
let flowsRequestSeq = 0;
let lastRequestedFlowsKey: string | null = null;
let mobileKeywordTimer: ReturnType<typeof setTimeout> | null = null;

function clearMobileKeywordTimer() {
  if (mobileKeywordTimer !== null) {
    clearTimeout(mobileKeywordTimer);
    mobileKeywordTimer = null;
  }
}

function normalizeAsOfDate(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim() ?? "";
  return trimmed || undefined;
}

function syncExpandedProjectFlowsForCurrentDate(): Promise<void> | undefined {
  if (!flowPanelVisible.value || !activeProjectId.value) return undefined;
  const normalizedAsOfDate = normalizeAsOfDate(filters.asOfDate);
  const nextKey = `${activeProjectId.value}::${normalizedAsOfDate ?? ""}`;
  if (lastRequestedFlowsKey === nextKey) return undefined;
  return loadProjectFlowsById(activeProjectId.value, normalizedAsOfDate);
}

async function loadLedger() {
  clearMobileKeywordTimer();
  const requestSeq = ++ledgerRequestSeq;
  const normalizedAsOfDate = normalizeAsOfDate(filters.asOfDate);
  loading.value = true;
  loadError.value = "";
  const flowsSyncPromise = syncExpandedProjectFlowsForCurrentDate();
  try {
    const response = await fetchInternalBankLedger({
      asOfDate: normalizedAsOfDate,
      keyword: filters.keyword.trim() || undefined,
      onlyWithPosition: filters.onlyWithPosition
    });
    if (requestSeq !== ledgerRequestSeq) return;
    ledger.value = response;
    const focusedId = routeProjectId.value.trim();
    if (focusedId) {
      const matched = response.projects.find((item) => item.projectId === focusedId);
      if (matched && (!flowPanelVisible.value || activeProjectId.value !== matched.projectId)) {
        void openProjectFlows(matched);
      }
    }
  } catch (error) {
    if (requestSeq !== ledgerRequestSeq) return;
    loadError.value = formatUnknownApiError(error, "加载集团资金池与项目内部银行总表失败");
  } finally {
    if (requestSeq === ledgerRequestSeq) {
      loading.value = false;
    }
  }
  if (flowsSyncPromise) {
    await flowsSyncPromise;
  }
}

function clearRouteProjectFilter() {
  if (!routeProjectId.value) return;
  routeProjectId.value = "";
  closeProjectFlows();
  if (router && route && typeof router.replace === "function") {
    clearRouteQueryKeys(router, route, ["projectId"]);
  }
}

function handleResetFilters() {
  filters.asOfDate = "";
  filters.keyword = "";
  filters.onlyWithPosition = false;
  clearRouteProjectFilter();
  void loadLedger();
}

function resolveExportKeyword(): string | undefined {
  const manualKeyword = filters.keyword.trim();
  if (manualKeyword) return manualKeyword;
  if (!isProjectFocused.value) return undefined;
  const matched = focusedProject.value;
  return matched?.projectCode?.trim() || matched?.projectName?.trim() || undefined;
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportInternalBankLedgerExcel({
      asOfDate: normalizeAsOfDate(filters.asOfDate),
      keyword: resolveExportKeyword(),
      onlyWithPosition: filters.onlyWithPosition
    });
    toastSuccess(`已导出对账文件：${result.fileName}`);
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出 Excel 对账表失败"));
  } finally {
    exporting.value = false;
  }
}

async function loadProjectFlowsById(projectId: string, requestedAsOfDate?: string) {
  const normalizedAsOfDate = normalizeAsOfDate(
    requestedAsOfDate !== undefined ? requestedAsOfDate : filters.asOfDate
  );
  const requestSeq = ++flowsRequestSeq;
  lastRequestedFlowsKey = `${projectId}::${normalizedAsOfDate ?? ""}`;
  flowsLoading.value = true;
  flowsError.value = "";
  projectFlows.value = null;
  try {
    const response = await fetchInternalBankProjectFlows(projectId, normalizedAsOfDate);
    if (
      requestSeq !== flowsRequestSeq ||
      !flowPanelVisible.value ||
      activeProjectId.value !== projectId
    ) {
      return;
    }
    projectFlows.value = response;
  } catch (error) {
    if (
      requestSeq !== flowsRequestSeq ||
      !flowPanelVisible.value ||
      activeProjectId.value !== projectId
    ) {
      return;
    }
    flowsError.value = formatUnknownApiError(error, "加载该项目资金进出明细失败");
  } finally {
    if (requestSeq === flowsRequestSeq) {
      flowsLoading.value = false;
    }
  }
}

async function openProjectFlows(project: InternalBankProjectPositionItem) {
  activeProjectId.value = project.projectId;
  flowPanelVisible.value = true;
  await loadProjectFlowsById(project.projectId);
}

function retryProjectFlows() {
  if (!activeProjectId.value) return;
  void loadProjectFlowsById(activeProjectId.value);
}

function closeProjectFlows() {
  flowsRequestSeq += 1;
  lastRequestedFlowsKey = null;
  flowPanelVisible.value = false;
  activeProjectId.value = null;
  flowsLoading.value = false;
  projectFlows.value = null;
  flowsError.value = "";
}

watch(
  () => filters.asOfDate,
  () => {
    void syncExpandedProjectFlowsForCurrentDate();
  }
);

watch(
  () => filters.keyword,
  () => {
    if (!isCompact.value) return;
    clearMobileKeywordTimer();
    mobileKeywordTimer = setTimeout(() => {
      mobileKeywordTimer = null;
      void loadLedger();
    }, 300);
  }
);

onBeforeUnmount(() => {
  clearMobileKeywordTimer();
});

function handleProjectRowClick(context: unknown) {
  const row = (context as { row?: InternalBankProjectPositionItem } | null)?.row;
  if (row?.projectId) {
    void openProjectFlows(row);
  }
}

watch(
  () => [route?.query?.projectId, route?.query?.asOfDate, route?.query?.q, route?.query?.keyword] as const,
  ([nextProjectId, nextAsOfDate, nextQ, nextKeyword]) => {
    const pid = typeof nextProjectId === "string" ? nextProjectId.trim() : "";
    const date = typeof nextAsOfDate === "string" ? nextAsOfDate.trim() : "";
    const kw = (typeof nextQ === "string" ? nextQ.trim() : "") || (typeof nextKeyword === "string" ? nextKeyword.trim() : "");
    let needReload = false;
    if (pid !== routeProjectId.value) {
      routeProjectId.value = pid;
      if (pid) {
        const matched = ledger.value?.projects.find((item) => item.projectId === pid);
        if (matched) {
          void openProjectFlows(matched);
        } else {
          needReload = true;
        }
      } else {
        closeProjectFlows();
      }
    }
    if (date && date !== filters.asOfDate) {
      filters.asOfDate = date;
      needReload = true;
    }
    if (kw && kw !== filters.keyword) {
      filters.keyword = kw;
      needReload = true;
    }
    if (needReload) {
      void loadLedger();
    }
  }
);

onMounted(() => {
  void loadLedger();
});
</script>

<template>
  <JgWorkbenchShell
    title="集团资金池与项目内部银行总表"
    subtitle="实时核对各公司对公户及公共现金实盘余额，自动核算各项目存池结余与占用资金池净头寸，总分严丝合缝。"
    :back-to="shellBackTo"
    :back-label="shellBackLabel"
    skeleton="ledger"
  >
    <template #actions>
      <t-space size="small">
        <t-button
          theme="primary"
          :loading="exporting"
          @click="handleExportExcel"
        >
          一键导出 Excel
        </t-button>
      </t-space>
    </template>

    <template #filters>
      <JgFilterBar
        v-model:keyword="filters.keyword"
        filter-mode="server"
        :embedded="false"
        keyword-placeholder="搜索项目编号或项目名称"
        :show-search-button="!isCompact"
        :has-active-filters="hasActiveFilters"
        :loading="loading"
        @search="loadLedger"
        @reset="handleResetFilters"
      >
        <t-date-picker
          v-model="filters.asOfDate"
          class="ib-date-picker"
          clearable
          value-type="YYYY-MM-DD"
          aria-label="选择统计基准日期"
          :placeholder="datePickerPlaceholder"
          @change="loadLedger"
        />
        <label class="ib-switch-field">
          <t-switch
            v-model="filters.onlyWithPosition"
            @change="loadLedger"
          />
          <span class="ib-switch-field__label">仅看有余缺项目</span>
        </label>
      </JgFilterBar>
    </template>

    <template #summary>
      <section
        v-if="ledger"
        class="ib-overview-grid"
        aria-label="集团资金池核心指标"
      >
        <t-card
          class="ib-kpi-card"
          :bordered="true"
        >
          <div class="ib-kpi-card__label">物理资金实盘总余额</div>
          <div
            class="ib-kpi-card__value"
            :class="hasUnverifiedPhysicalAccounts ? 'ib-amount--warning' : 'ib-kpi-card__value--brand'"
          >
            {{ physicalBalanceKpiValue }}
          </div>
          <div class="ib-kpi-card__meta">
            {{ physicalBalanceKpiMeta }}
          </div>
        </t-card>

        <t-card
          class="ib-kpi-card"
          :bordered="true"
        >
          <div class="ib-kpi-card__label">
            {{ isProjectFocused ? "当前筛选项目存池结余（+）" : "项目存池结余合计（+）" }}
          </div>
          <div class="ib-kpi-card__value ib-amount--positive">
            {{ formatInternalBankAmount(surplusTotalYuan, { signed: true }) }}
          </div>
          <div class="ib-kpi-card__meta">
            <template v-if="isProjectFocused">
              当前筛选范围共 {{ surplusProjectCount }} 个项目在集团资金池有结余
            </template>
            <template v-else>
              共 {{ surplusProjectCount }} 个项目当前在集团资金池有结余
            </template>
          </div>
        </t-card>

        <t-card
          class="ib-kpi-card"
          :bordered="true"
        >
          <div class="ib-kpi-card__label">
            {{ isProjectFocused ? "当前筛选项目占用资金池（−）" : "项目占用资金池合计（−）" }}
          </div>
          <div class="ib-kpi-card__value ib-amount--negative">
            {{ formatInternalBankAmount(deficitTotalYuan) }}
          </div>
          <div class="ib-kpi-card__meta">
            <template v-if="isProjectFocused">
              当前筛选范围共 {{ deficitProjectCount }} 个项目占用资金池（后续回款自动冲抵）
            </template>
            <template v-else>
              共 {{ deficitProjectCount }} 个项目当前占用资金池（后续回款自动冲抵）
            </template>
          </div>
        </t-card>
      </section>
    </template>

    <JgResultState
      v-if="loadError"
      :error="loadError"
      retry-label="重新加载总表"
      @retry="loadLedger"
    />

    <div
      v-else
      class="ib-sections"
    >
      <t-alert
        v-if="focusedProjectBanner"
        data-testid="internal-bank-focused-project-alert"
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
            @click="clearRouteProjectFilter"
          >
            查看全部项目
          </t-button>
        </template>
      </t-alert>

      <!-- 账实勾稽强校验横幅 -->
      <t-alert
        v-if="ledger"
        :theme="reconciliationBannerTheme"
        :title="reconciliationBannerTitle"
      >
        <template #message>
          <div class="ib-recon-banner">
            <div
              v-if="hasUnverifiedPhysicalAccounts"
              class="ib-recon-banner__formula"
            >
              当前尚有 {{ physicalAccountSummary.unverifiedCount }} 个物理账户未完成期初余额登记与核验（已核 {{ verifiedPhysicalAccountCount }}/{{ physicalAccountSummary.applicableCount || totalPhysicalAccountCount }} 户），请先在「资金账户」完成全部账户期初核验后再核对总分平账。
            </div>
            <div
              v-if="cutoffExclusionNote"
              class="ib-recon-banner__formula"
            >
              {{ cutoffExclusionNote }}
            </div>
            <div class="ib-recon-banner__formula">
              物理资金实盘总余额
              <strong>{{ formatInternalBankAmount(ledger.reconciliation.physicalTotalBalanceYuan) }}</strong>
              − 内部头寸总和（①项目 + ②公司日常 + ③外部借贷 + ④统筹池）
              <strong>{{ formatInternalBankAmount(ledger.reconciliation.sumOfAllInternalPositionsYuan) }}</strong>
              = 校验差额
              <strong :class="internalBankAmountClass(ledger.reconciliation.reconciliationDiffYuan)">
                {{ formatInternalBankAmount(ledger.reconciliation.reconciliationDiffYuan, { signed: true }) }}
              </strong>
            </div>
            <ul
              v-if="ledger.reconciliation.diffReasons.length > 0"
              class="ib-recon-banner__reasons"
            >
              <li
                v-for="(reason, idx) in ledger.reconciliation.diffReasons"
                :key="idx"
              >
                {{ reason }}
              </li>
            </ul>
          </div>
        </template>
      </t-alert>

      <!-- 上半区：物理资金实盘 -->
      <JgLedgerCard
        title="上半区 · 物理资金实盘（公司对公户 + 公共现金）"
        description="全部启用中我方公司对公户及公共现金最新已确认可用余额，构成集团资金池真实实盘。"
      >
        <div
          v-if="isCompact"
          class="ib-mobile-card-list"
        >
          <template v-if="ledger?.physicalAccounts.length">
            <JgMobileRecordCard
              v-for="row in ledger.physicalAccounts"
              :key="row.scopeKey"
              :title="row.accountName"
              :status-label="row.accountKind === 'public_cash' ? '公共现金' : '公司对公户'"
              :status-tone="row.accountKind === 'public_cash' ? 'warning' : 'primary'"
              :amount="row.confirmedBalanceYuan"
              amount-label="已确认可用余额"
              :amount-empty-text="physicalBalanceText(row)"
              amount-tone="auto"
              :facts="mobilePhysicalAccountFacts(row)"
            />
          </template>
          <JgResultState
            v-else
            empty-title="暂无已登记的资金账户"
            :empty-description="canAccessFundAccounts ? '请先在「资金账户」登记账户期初余额后查看内部银行汇总。' : '当前岗位为只读查看视图，暂无已登记的资金账户。'"
            :empty-actions="canAccessFundAccounts ? [{ label: '登记账户余额', to: '/资金账户', primary: true }] : []"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="scopeKey"
          :data="ledger?.physicalAccounts ?? []"
          :columns="physicalAccountColumns"
          :loading="loading"
          :show-toolbar="false"
          scroll-mode="natural"
          empty="暂无已登记的资金账户"
        >
          <template #accountKind="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="row.accountKind === 'public_cash' ? 'warning' : 'primary'"
            >
              {{ row.accountKind === "public_cash" ? "公共现金" : "公司对公户" }}
            </t-tag>
          </template>
          <template #asOfDate="{ row }">
            <span class="ib-mono">{{ row.asOfDate || "—" }}</span>
          </template>
          <template #confirmedBalanceYuan="{ row }">
            <span
              class="ib-mono"
              :class="internalBankAmountClass(row.confirmedBalanceYuan)"
            >
              {{ physicalBalanceText(row) }}
            </span>
          </template>
          <template #heldTransferAmountYuan="{ row }">
            <span class="ib-mono">
              {{ formatInternalBankAmount(row.heldTransferAmountYuan) }}
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>

      <!-- 下半区：各项目内部银行净头寸主表 -->
      <JgLedgerCard
        title="下半区 · 各项目内部银行净头寸"
        description="点击任意项目行或「查看流水」，即可下钻该项目的全部进池/出池动余额逐笔明细并跳转原单。"
      >
        <div
          v-if="isCompact"
          class="ib-mobile-card-list"
        >
          <t-loading
            v-if="loading && !(ledger?.projects.length)"
            text="正在加载内部银行总表"
          />
          <template v-else-if="displayedProjects.length">
            <JgMobileRecordCard
              v-for="row in displayedProjects"
              :key="row.projectId"
              :title="row.projectName"
              :code="row.projectCode || undefined"
              :status-label="resolveInternalBankComprehensiveBadge(row).label"
              :status-tone="resolveInternalBankComprehensiveBadge(row).theme"
              :amount="row.comprehensivePositionYuan"
              amount-label="综合净头寸（含期初）"
              amount-tone="auto"
              :facts="mobileProjectPositionFacts(row)"
            >
              <template
                v-if="!row.isActive"
                #tags
              >
                <t-tag
                  size="small"
                  variant="light"
                  theme="default"
                >
                  已停用
                </t-tag>
              </template>
              <template #actions>
                <t-button
                  theme="primary"
                  variant="outline"
                  size="small"
                  @click="openProjectFlows(row)"
                >
                  查看流水
                </t-button>
              </template>
            </JgMobileRecordCard>
          </template>
          <JgResultState
            v-else
            empty-title="当前筛选条件下暂无匹配项目"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="projectId"
          :data="displayedProjects"
          :columns="projectPositionColumns"
          :loading="loading"
          scroll-mode="natural"
          empty="当前筛选条件下暂无匹配项目"
          @row-click="handleProjectRowClick"
        >
          <template #projectCode="{ row }">
            <span class="jg-mono-code">{{ row.projectCode || "—" }}</span>
          </template>
          <template #projectName="{ row }">
            <div class="ib-project-cell">
              <span class="ib-project-cell__name">{{ row.projectName }}</span>
              <t-tag
                v-if="!row.isActive"
                size="small"
                variant="light"
                theme="default"
              >
                已停用
              </t-tag>
            </div>
          </template>
          <template #openingAttributedYuan="{ row }">
            <span class="ib-mono">
              {{ formatInternalBankAmount(row.openingAttributedYuan) }}
            </span>
          </template>
          <template #inflowYuan="{ row }">
            <span class="ib-mono ib-amount--positive">
              {{ formatInternalBankAmount(row.inflowYuan) }}
            </span>
          </template>
          <template #outflowYuan="{ row }">
            <span
              class="ib-mono jg-money--outflow"
              :title="formatInternalBankAmountTitle(row.outflowYuan)"
            >
              {{ formatInternalBankAmount(row.outflowYuan) }}
            </span>
          </template>
          <template #netPositionYuan="{ row }">
            <span
              class="ib-mono ib-amount-strong"
              :class="internalBankAmountClass(row.netPositionYuan)"
              :title="formatInternalBankAmountTitle(row.netPositionYuan)"
            >
              {{ formatInternalBankAmount(row.netPositionYuan, { signed: true }) }}
            </span>
          </template>
          <template #netPositionStatusLabel="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="internalBankStatusTagTheme(row.netPositionStatus)"
            >
              {{ formatInternalBankStatusLabel(row.netPositionStatusLabel) }}
            </t-tag>
          </template>
          <template #comprehensivePositionYuan="{ row }">
            <span
              class="ib-mono ib-amount-strong"
              :class="internalBankAmountClass(row.comprehensivePositionYuan)"
            >
              {{ formatInternalBankAmount(row.comprehensivePositionYuan, { signed: true }) }}
            </span>
          </template>
          <template #actions="{ row }">
            <t-button
              theme="primary"
              variant="text"
              size="small"
              @click.stop="openProjectFlows(row)"
            >
              查看流水
            </t-button>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>

      <!-- 项目逐笔流水展开明细卡（替代右侧抽屉，全宽展示更清晰） -->
      <JgLedgerCard
        v-if="flowPanelVisible"
        :title="
          projectFlows
            ? `${projectFlows.project.projectName} · 内部银行资金流水明细（${projectFlows.asOfDate ? `截至 ${projectFlows.asOfDate} · ` : ''}共 ${projectFlows.totalCount} 笔）`
            : '项目内部银行资金流水明细'
        "
        description="按业务日期倒序列示该项目核对日后全部动余额进池/出池逐笔记录，点击原单跳转可核验原始单据。"
      >
        <template #actions>
          <t-button
            variant="outline"
            size="small"
            @click="closeProjectFlows"
          >
            收起流水明细
          </t-button>
        </template>

        <JgResultState
          v-if="flowsError"
          :error="flowsError"
          retry-label="重新加载流水明细"
          @retry="retryProjectFlows"
        />

        <div
          v-else
          class="ib-drawer-body"
        >
          <section
            v-if="projectFlows"
            class="ib-drawer-summary"
          >
            <div class="ib-drawer-summary__item">
              <span class="ib-drawer-summary__label">期初基准归属</span>
              <strong class="ib-mono">
                {{ formatInternalBankAmount(projectFlows.project.openingAttributedYuan) }}
              </strong>
            </div>
            <div class="ib-drawer-summary__item">
              <span class="ib-drawer-summary__label">期间实收进池</span>
              <strong class="ib-mono ib-amount--positive">
                {{ formatInternalBankAmount(projectFlows.project.inflowYuan) }}
              </strong>
            </div>
            <div class="ib-drawer-summary__item">
              <span class="ib-drawer-summary__label">期间从池实付</span>
              <strong
                class="ib-mono jg-money--outflow"
                :title="formatInternalBankAmountTitle(projectFlows.project.outflowYuan)"
              >
                {{ formatInternalBankAmount(projectFlows.project.outflowYuan) }}
              </strong>
            </div>
            <div class="ib-drawer-summary__item">
              <span class="ib-drawer-summary__label">期间净头寸</span>
              <strong
                class="ib-mono"
                :class="internalBankAmountClass(projectFlows.project.netPositionYuan)"
              >
                {{ formatInternalBankAmount(projectFlows.project.netPositionYuan, { signed: true }) }}
              </strong>
            </div>
            <div class="ib-drawer-summary__item">
              <span class="ib-drawer-summary__label">综合净头寸（含期初）</span>
              <strong
                class="ib-mono"
                :class="internalBankAmountClass(projectFlows.project.comprehensivePositionYuan)"
              >
                {{
                  formatInternalBankAmount(projectFlows.project.comprehensivePositionYuan, {
                    signed: true
                  })
                }}
              </strong>
            </div>
          </section>

          <div
            v-if="isCompact"
            class="ib-mobile-card-list"
          >
            <t-loading
              v-if="flowsLoading"
              text="正在加载资金流水"
            />
            <template v-else-if="projectFlows?.flows.length">
              <JgMobileRecordCard
                v-for="row in projectFlows.flows"
                :key="row.id"
                :title="row.summary"
                :code="row.businessCode || undefined"
                :status-label="row.businessKindLabel"
                :amount="row.signedChangeYuan"
                amount-label="进出池现金变动"
                :amount-tone="row.flowCategory === 'inflow' ? 'inflow' : 'outflow'"
                :facts="mobileFlowFacts(row)"
              >
                <template
                  v-if="row.detailPath"
                  #actions
                >
                  <JgBusinessRecordLink
                    :to="row.detailPath"
                    :label="row.detailActionLabel || '查看原单'"
                    :new-tab="true"
                  />
                </template>
              </JgMobileRecordCard>
            </template>
            <JgResultState
              v-else
              empty-title="该项目在核对日后暂无动余额资金流入或流出记录"
            />
          </div>
          <JgLedgerTable
            v-else
            row-key="id"
            :data="projectFlows?.flows ?? []"
            :columns="flowColumns"
            :loading="flowsLoading"
            :show-toolbar="false"
            scroll-mode="natural"
            empty="该项目在核对日后暂无动余额资金流入或流出记录"
          >
            <template #occurredDate="{ row }">
              <span class="ib-mono">{{ row.occurredDate || "—" }}</span>
            </template>
            <template #summary="{ row }">
              <div class="ib-flow-summary">
                <div class="ib-flow-summary__title">{{ row.summary }}</div>
                <div class="ib-flow-summary__meta">
                  {{ row.payerName }} → {{ row.payeeName }}
                  <span v-if="row.businessCode"> · {{ row.businessCode }}</span>
                </div>
              </div>
            </template>
            <template #signedChangeYuan="{ row }">
              <span
                class="ib-mono ib-amount-strong"
                :class="row.flowCategory === 'inflow' ? 'ib-amount--positive' : 'jg-money--outflow'"
                :title="formatInternalBankAmountTitle(row.signedChangeYuan)"
              >
                {{ formatInternalBankAmount(row.signedChangeYuan, { signed: true }) }}
              </span>
            </template>
            <template #originalAmountYuan="{ row }">
              <span class="ib-mono">
                {{ formatInternalBankAmount(row.originalAmountYuan) }}
              </span>
            </template>
            <template #detailLink="{ row }">
              <JgBusinessRecordLink
                v-if="row.detailPath"
                :to="row.detailPath"
                :label="row.detailActionLabel || '查看原单'"
                :new-tab="true"
              />
              <span
                v-else
                class="ib-muted"
              >
                —
              </span>
            </template>
          </JgLedgerTable>
        </div>
      </JgLedgerCard>

      <!-- 池子其余构成折叠卡 -->
      <t-collapse
        v-model="poolCollapseKeys"
        class="ib-pool-collapse"
      >
        <t-collapse-panel
          value="pool-components"
          header="查看集团资金池完整构成（①项目 + ②公司日常 + ③外部借贷 + ④公司统筹池）"
        >
          <div
            v-if="isCompact"
            class="ib-mobile-card-list"
          >
            <template v-if="poolBreakdownRows.length">
              <JgMobileRecordCard
                v-for="row in poolBreakdownRows"
                :key="row.id"
                :title="row.itemName"
                :subtitle="row.groupLabel"
                :amount="row.amountYuan"
                amount-label="对资金池净额"
                amount-tone="auto"
                :facts="[{ key: 'detail', label: '组成说明', value: row.detailText, fullWidth: true }]"
              />
            </template>
            <JgResultState
              v-else
              empty-title="暂无数据"
            />
          </div>
          <JgLedgerTable
            v-else
            row-key="id"
            :data="poolBreakdownRows"
            :columns="poolBreakdownColumns"
            :loading="loading"
            :show-toolbar="false"
            scroll-mode="natural"
            empty="暂无数据"
          >
            <template #detailText="{ row }">
              <span class="ib-pool-detail-text">{{ row.detailText }}</span>
            </template>
            <template #amountYuan="{ row }">
              <span
                class="ib-mono ib-amount-strong"
                :class="internalBankAmountClass(row.amountYuan)"
                :title="formatInternalBankAmountTitle(row.amountYuan)"
              >
                {{ formatInternalBankAmount(row.amountYuan, { signed: row.signed }) }}
              </span>
            </template>
          </JgLedgerTable>
          <p
            v-if="ledger"
            class="ib-caliber-note"
          >
            {{ ledger.caliberNote }}
          </p>
        </t-collapse-panel>
      </t-collapse>
    </div>
  </JgWorkbenchShell>
</template>

<style scoped>
.ib-date-picker {
  width: 220px;
}

.ib-switch-field {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-height: var(--jg-layout-control-height);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  cursor: pointer;
}

.ib-switch-field__label {
  white-space: nowrap;
}

.ib-overview-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.ib-kpi-card__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
  margin-bottom: var(--jg-space-xs);
}

.ib-kpi-card__value {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
  color: var(--jg-color-text-primary);
}

.ib-kpi-card__value--brand {
  color: var(--jg-color-brand);
}

.ib-kpi-card__meta {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.ib-sections {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.ib-recon-banner {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
}

.ib-recon-banner__formula {
  line-height: var(--jg-line-height-body);
}

.ib-recon-banner__reasons {
  margin: var(--jg-space-xs) 0 0;
  padding-left: var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
}

.ib-project-cell {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.ib-project-cell__name {
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}

.ib-mono {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

.ib-pool-detail-text {
  display: block;
  white-space: normal;
  overflow-wrap: break-word;
  line-height: var(--jg-line-height-body);
  font-variant-numeric: tabular-nums lining-nums;
}

.ib-amount-strong {
  font-weight: var(--jg-font-weight-semibold);
}

.ib-amount--positive {
  color: var(--jg-status-success-ink);
}

.ib-amount--negative {
  color: var(--jg-color-danger);
}

.ib-amount--warning {
  color: var(--jg-color-warning);
}

.ib-amount--neutral {
  color: var(--jg-color-text-secondary);
}

.ib-pool-collapse {
  background: var(--jg-color-bg-panel);
  border-radius: var(--jg-radius-panel);
}

.ib-caliber-note {
  margin: var(--jg-space-md) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  line-height: var(--jg-line-height-body);
}

.ib-drawer-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.ib-drawer-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.ib-drawer-summary__item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.ib-drawer-summary__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.ib-flow-summary__title {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.ib-flow-summary__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.ib-muted {
  color: var(--jg-color-text-tertiary);
}

.ib-mobile-card-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

@media (max-width: 1023px) {
  .ib-overview-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .ib-date-picker {
    width: 100%;
    max-width: 100%;
  }
}
</style>
