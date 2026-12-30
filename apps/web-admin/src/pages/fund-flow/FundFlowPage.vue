<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import type { TableSort } from "tdesign-vue-next";
import {
  downloadFundFlowExport,
  fetchFundFlows,
  type FundFlowFilters,
  type FundFlowPage,
  type FundFlowRow,
  type FundFlowSort,
  type FundFlowType
} from "../../api/fund-flow.api";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { fetchProjectParticipatingCompanyOptions, type ProjectParticipatingCompanyOption } from "../../api/project-operating-profile.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordParties,
  type JgMobileRecordSecondaryAmount
} from "../../components/JgMobileRecordCard.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgResultState from "../../components/JgResultState.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { formatCentsDisplay } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { resolveFundFlowSourceLocation } from "./fund-flow-route";
import {
  formatCentsBigIntYuan,
  parseCentsString
} from "../../lib/ledger-totals";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useAuthStore } from "../../auth/auth.store";

function resolveOptionalAuthUserId(): string | null {
  if (!getActiveStoreRegistry()) return null;
  try {
    return useAuthStore().user?.id ?? null;
  } catch {
    return null;
  }
}

function resolveOptionalCanOpenFundsWorkbench(): boolean {
  if (!getActiveStoreRegistry()) return false;
  try {
    const user = useAuthStore().user;
    return hasNavigationEntryAccess("fund_handling_workbench", user?.roleKeys, user?.globalRoleKeys);
  } catch {
    return false;
  }
}

function parseTableSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const candidate = Array.isArray(context) ? context[0] : context;
  if (!candidate || typeof candidate !== "object" || !("sortBy" in candidate)) return null;
  if (typeof candidate.sortBy !== "string" || !candidate.sortBy) return null;
  return { key: candidate.sortBy, direction: candidate.descending ? "desc" : "asc" };
}

function resolveNextDefaultDescSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort
): PersonalTableSort {
  if (incomingSort) return { ...incomingSort };
  const prev = previousSort ?? defaultSort;
  if (prev.key === defaultSort.key && prev.direction === "desc") {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();
const canOpenFundsWorkbench = computed(() => resolveOptionalCanOpenFundsWorkbench());
const projects = ref<ProjectOptionReadModel[]>([]);
const companies = ref<ProjectParticipatingCompanyOption[]>([]);
const projectId = ref(
  typeof route.query.projectId === "string" && route.query.projectId.trim()
    ? route.query.projectId.trim()
    : typeof route.query.project === "string"
      ? route.query.project.trim()
      : ""
);
const companyEntityId = ref("");
const dateFrom = ref("");
const dateTo = ref("");
const type = ref<FundFlowType | "">("");
const keyword = ref("");
const page = ref(1);
const pageSize = ref(100);
const fundsWorkbenchRouteLocation = computed(() =>
  projectId.value
    ? { path: "/统一资金办理工作台", query: { projectId: projectId.value } }
    : "/统一资金办理工作台"
);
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

function clearLegacyProjectIdQuery() {
  if (route.query.projectId === undefined) return;
  const legacyValue = typeof route.query.projectId === "string" ? route.query.projectId.trim() : "";
  if (legacyValue && legacyValue === projectId.value) return;
  const nextQuery = { ...route.query };
  delete nextQuery.projectId;
  if (projectId.value) {
    nextQuery.project = projectId.value;
  } else {
    delete nextQuery.project;
  }
  void router.replace({ path: route.path, query: nextQuery, hash: route.hash });
}

watch(
  () => route.query.projectId,
  (nextProjectId) => {
    const normalized = typeof nextProjectId === "string" ? nextProjectId.trim() : "";
    if (normalized && normalized !== projectId.value) {
      projectId.value = normalized;
    }
  }
);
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
type FundFlowDisplayRow = FundFlowRow & {
  projectText: string;
  occurredText: string;
  createdAtText: string;
  amountText: string;
  balanceText: string;
  balanceIsRisk: boolean;
  descriptionText: string;
  counterpartyText: string;
  handlerText: string;
};

const DEFAULT_FUND_FLOW_SORT: PersonalTableSort = {
  key: "occurredText",
  direction: "desc"
};

const FUND_FLOW_COLUMNS: JgLedgerColumnDefinition<FundFlowDisplayRow>[] = [
  { key: "projectText", label: "项目", required: true, defaultWidth: 230, cellRole: "full-name" },
  { key: "occurredText", label: "发生时间", required: true, defaultWidth: 160, cellRole: "time", sortable: true },
  { key: "holderName", label: "资金主体", defaultWidth: 185, cellRole: "full-name" },
  { key: "counterpartyText", label: "收付款对手方", defaultWidth: 180, cellRole: "full-name" },
  { key: "directionLabel", label: "方向", defaultWidth: 86, cellRole: "short" },
  { key: "typeLabel", label: "类型", defaultWidth: 96, cellRole: "short" },
  { key: "amountText", label: "金额（元）", defaultWidth: 145, cellRole: "money", align: "right", sortable: true },
  { key: "balanceText", label: "余额（元）", defaultWidth: 145, cellRole: "money", align: "right" },
  { key: "sourceTypeLabel", label: "来源", defaultWidth: 150, cellRole: "short" },
  { key: "sourceBusinessCode", label: "业务编号", defaultWidth: 180, cellRole: "code" },
  { key: "descriptionText", label: "说明", defaultWidth: 250, cellRole: "summary" },
  { key: "handlerText", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "createdAtText", label: "提交时间", defaultVisible: false, defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "action", label: "原记录", required: true, fixed: "right", defaultWidth: 115, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundFlowDisplayRow>({
  pageId: "fund-flow-ledger",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: FUND_FLOW_COLUMNS,
  defaultSort: DEFAULT_FUND_FLOW_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_FUND_FLOW_SORT };

function resolveFundFlowSortParam(sortState: PersonalTableSort | null): FundFlowSort {
  const active = sortState ?? DEFAULT_FUND_FLOW_SORT;
  const dir = active.direction === "asc" ? "asc" : "desc";
  if (active.key === "createdAtText") return `createdAt:${dir}`;
  if (active.key === "amountText") return `amount:${dir}`;
  return `occurredAt:${dir}`;
}

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_FUND_FLOW_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUND_FLOW_SORT };
  page.value = 1;
  void load();
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUND_FLOW_SORT };
  page.value = 1;
  void load();
}

const displayRows = computed<FundFlowDisplayRow[]>(() =>
  (result.value?.rows ?? []).map((row) => {
    const balanceCents = parseCentsString(row.balanceAfterCents);
    return {
      ...row,
      projectText: `${row.projectCode} · ${row.projectName}`,
      occurredText: dateTime(row.occurredAt),
      createdAtText: dateTime(row.createdAt || row.occurredAt),
      amountText: amount(row.amountCents),
      balanceText: amount(row.balanceAfterCents),
      balanceIsRisk: balanceCents !== null && balanceCents < 0n,
      descriptionText: row.description?.trim() || "—",
      counterpartyText: row.counterpartyName?.trim() || "—",
      handlerText: row.handlerName?.trim() || "—"
    };
  })
);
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
      projectOptions.value.find((option) => option.value === projectId.value)?.label ?? "已选项目";
    chips.push({ key: "project", label: "项目", valueLabel: label });
  }
  if (companyEntityId.value) {
    const label =
      companyOptions.value.find((option) => option.value === companyEntityId.value)?.label ??
      "已选资金主体";
    chips.push({ key: "company", label: "资金主体", valueLabel: label });
  }
  if (type.value) {
    const label =
      typeOptions.find((option) => option.value === type.value)?.label ??
      sanitizeLedgerDisplayText(type.value, "已选类型");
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
  if (keywordDebounceTimer !== undefined) {
    clearTimeout(keywordDebounceTimer);
    keywordDebounceTimer = undefined;
  }
  projectId.value = "";
  companyEntityId.value = "";
  type.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  keyword.value = "";
  page.value = 1;
  void load();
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
    { label: "流入", value: formatSignedAmount(value.inflowCents, "+") },
    { label: "流出", value: formatSignedAmount(value.outflowCents, "-") },
    { label: "退款", value: formatSignedAmount(value.refundCents, "") },
    { label: "流水笔数", value: String(value.rowCount) }
  ] : [];
});
const mobileQuickTypeOptions: ReadonlyArray<{ label: string; value: FundFlowType | "" }> = [
  { label: "全部", value: "" },
  { label: "到账", value: "receipt" },
  { label: "付款", value: "payment" },
  { label: "转入", value: "transfer_in" },
  { label: "转出", value: "transfer_out" },
  { label: "退款", value: "refund" }
];

function mobileFundFlowTitle(row: FundFlowDisplayRow): string {
  const desc = row.description?.trim();
  if (desc && desc !== "-" && desc !== "—") return desc;
  return [row.sourceTypeLabel, row.typeLabel].filter(Boolean).join(" · ") || row.typeLabel;
}

function mobileFundFlowSubtitle(row: FundFlowDisplayRow): string {
  const title = mobileFundFlowTitle(row);
  const sourceLabel = row.sourceTypeLabel?.trim() || "";
  const includeSource = Boolean(
    sourceLabel &&
    sourceLabel !== "—" &&
    !title.includes(sourceLabel) &&
    !row.projectText.includes(sourceLabel)
  );
  return [
    row.projectText,
    includeSource ? sourceLabel : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileFundFlowParties(row: FundFlowDisplayRow): JgMobileRecordParties {
  const counterparty = row.counterpartyName?.trim() || "—";
  const holder = row.holderName?.trim() || "—";
  const singleSideOpt = counterparty === "—" ? { allowSingleSide: true } : {};
  if (row.directionLabel === "流入") {
    return {
      payerName: counterparty,
      payeeName: holder,
      payerLabel: "付款方",
      payeeLabel: "收款方",
      ...singleSideOpt
    };
  }
  return {
    payerName: holder,
    payeeName: counterparty,
    payerLabel: "付款方",
    payeeLabel: "收款方",
    ...singleSideOpt
  };
}

function mobileFundFlowSecondaryAmounts(row: FundFlowDisplayRow): JgMobileRecordSecondaryAmount[] {
  return [
    {
      label: "发生后余额",
      value: row.balanceText,
      tone: row.balanceIsRisk ? "risk" : "neutral"
    }
  ];
}

function mobileFundFlowAmountPrefix(row: FundFlowDisplayRow): string {
  const cents = parseCentsString(row.amountCents);
  if (cents === 0n) return "¥";
  return row.directionLabel === "流入" ? "+¥" : "¥";
}

function mobileFundFlowFooterMeta(row: FundFlowDisplayRow): string {
  const handler = row.handlerText && row.handlerText !== "—" ? `经办人：${row.handlerText}` : "";
  const occurred = row.occurredText && row.occurredText !== "—" ? row.occurredText : "";
  return [handler, occurred]
    .filter(Boolean)
    .join(" · ");
}

function filters(): FundFlowFilters {
  const trimmedKeyword = keyword.value.trim();
  return {
    ...(projectId.value ? { projectId: projectId.value } : {}),
    ...(companyEntityId.value ? { companyEntityId: companyEntityId.value } : {}),
    ...(dateFrom.value ? { dateFrom: dateFrom.value } : {}),
    ...(dateTo.value ? { dateTo: dateTo.value } : {}),
    ...(type.value ? { type: type.value } : {}),
    ...(trimmedKeyword ? { keyword: trimmedKeyword } : {}),
    sort: resolveFundFlowSortParam(tablePrefs.sort.value)
  };
}

let fundFlowRequestId = 0;
let companiesRequestId = 0;
let suppressCompanyFilterWatch = false;
let keywordDebounceTimer: ReturnType<typeof setTimeout> | undefined;

function handleKeywordSearch() {
  if (keywordDebounceTimer !== undefined) {
    clearTimeout(keywordDebounceTimer);
    keywordDebounceTimer = undefined;
  }
  page.value = 1;
  void load();
}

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
  const requestId = ++companiesRequestId;
  if (companyEntityId.value) {
    suppressCompanyFilterWatch = true;
    try {
      companyEntityId.value = "";
      await nextTick();
    } finally {
      suppressCompanyFilterWatch = false;
    }
  }
  companies.value = [];
  const targetProjectId = projectId.value;
  if (!targetProjectId) return;
  try {
    const nextCompanies = await fetchProjectParticipatingCompanyOptions(targetProjectId);
    if (requestId !== companiesRequestId) return;
    companies.value = nextCompanies;
  } catch {
    if (requestId !== companiesRequestId) return;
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
  return formatCentsDisplay(value);
}

function formatSignedAmount(value: string, sign: "+" | "-" | "") {
  const cents = parseCentsString(value);
  if (cents === null) return amount(value);
  if (cents === 0n) return "¥0.00";
  const absText = (cents < 0n ? -cents : cents).toString();
  if (sign === "-") {
    // 流出汇总：正值表示净流出（-¥...），负值表示冲销回冲净额（现金回增，+¥...）
    return `${cents > 0n ? "-" : "+"}${formatCentsDisplay(absText)}`;
  }
  if (sign === "+") {
    // 流入汇总：正值表示净流入（+¥...），负值表示流入冲销净额（-¥...）
    return `${cents > 0n ? "+" : "-"}${formatCentsDisplay(absText)}`;
  }
  // 退款汇总：正值维持无符号展示，负值保留真实负号防止符号翻转
  return `${cents < 0n ? "-" : ""}${formatCentsDisplay(absText)}`;
}

function dateTime(value: string) {
  return formatBeijingDateTime(value);
}

function sourceLocation(row: FundFlowRow) {
  return resolveFundFlowSourceLocation(row);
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
  clearLegacyProjectIdQuery();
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
watch(keyword, () => {
  if (syncingExternalFundFlowQuery) return;
  if (keywordDebounceTimer !== undefined) {
    clearTimeout(keywordDebounceTimer);
  }
  keywordDebounceTimer = setTimeout(() => {
    keywordDebounceTimer = undefined;
    page.value = 1;
    void load();
  }, 250);
});
watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUND_FLOW_SORT };
});
onBeforeUnmount(() => {
  if (keywordDebounceTimer !== undefined) {
    clearTimeout(keywordDebounceTimer);
    keywordDebounceTimer = undefined;
  }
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

    <div
      class="jg-scope-cross-bar"
      role="status"
      data-testid="fund-flow-scope-tip"
    >
      <span class="jg-scope-cross-bar__text">
        本页为全站已入账现金流分录（到账、实付、互转、退款与手续费），不含审批中与未付款申请单；处理已批待付单据与补传凭证 →
      </span>
      <JgBusinessRecordLink
        v-if="canOpenFundsWorkbench"
        :to="fundsWorkbenchRouteLocation"
        size="small"
        label="前往资金办理工作台"
        :new-tab="false"
        data-testid="fund-flow-to-workbench-link"
      />
    </div>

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
          mobile-drawer
          mobile-drawer-title="筛选资金流水"
          :mobile-result-count="result?.meta.total ?? null"
          keyword-placeholder="搜索业务编号 / 对手方 / 经办人 / 项目 / 说明"
          keyword-aria-label="搜索资金流水业务编号、对手方、经办人、项目或说明"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @search="handleKeywordSearch"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #mobile-quick>
            <t-button
              v-for="opt in mobileQuickTypeOptions"
              :key="opt.value || 'all'"
              size="small"
              :variant="type === opt.value ? 'base' : 'outline'"
              :theme="type === opt.value ? 'primary' : 'default'"
              @click="type = opt.value"
            >
              {{ opt.label }}
            </t-button>
          </template>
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
          <JgMobileRecordCard
            v-for="row in displayRows"
            :key="row.id"
            :title="mobileFundFlowTitle(row)"
            :code="row.sourceBusinessCode && row.sourceBusinessCode !== '—' ? row.sourceBusinessCode : undefined"
            :subtitle="mobileFundFlowSubtitle(row)"
            :status-label="`${row.directionLabel} · ${row.typeLabel}`"
            :status-tone="row.directionLabel === '流入' ? 'success' : 'default'"
            status-variant="dot"
            :risk="row.balanceIsRisk"
            :amount="formatSignedAmount(row.amountCents, row.directionLabel === '流入' ? '+' : '-')"
            :amount-prefix="mobileFundFlowAmountPrefix(row)"
            :amount-tone="row.directionLabel === '流入' ? 'inflow' : 'outflow'"
            :secondary-amounts="mobileFundFlowSecondaryAmounts(row)"
            :parties="mobileFundFlowParties(row)"
            :footer-meta="mobileFundFlowFooterMeta(row)"
            primary-action-label="查看原记录"
            :primary-action-to="sourceLocation(row)"
            :primary-action-new-tab="false"
          />
        </div>
        <div
          v-else
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="tablePrefs"
            :data="displayRows"
            :foot-data="fundFlowPageFootData"
            :loading="loading"
            :max-height="displayRows.length >= 60 ? 640 : undefined"
            :scroll="{ type: 'virtual', rowHeight: 44, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
            @sort-change="handleSortChange"
            @reset-preferences="handleResetPreferences"
          >
            <template #occurredText="{ row }">
              <span class="jg-mono-code">{{ row.occurredText }}</span>
            </template>
            <template #createdAtText="{ row }">
              <span class="jg-mono-code">{{ row.createdAtText }}</span>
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
              >{{ formatSignedAmount(row.amountCents, row.directionLabel === "流入" ? "+" : "-") }}</span>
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
            <template #descriptionText="{ row }">
              <JgLedgerSummaryCell :text="row.descriptionText" />
            </template>
            <template #action="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="sourceLocation(row)"
                label="查看原记录"
              />
            </template>
          </JgLedgerTable>
        </div>
      </JgResultState>

      <template
        v-if="result && result.meta.total > 0"
        #footer
      >
        <span class="flow-ledger__count">本页 {{ displayRows.length }} 笔 / 共 {{ result.meta.total }} 笔</span>
        <t-pagination
          :current="page"
          :page-size="pageSize"
          :total="result.meta.total"
          :total-content="false"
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

.flow-ledger :deep(.jg-ledger-card-v3__header) {
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.flow-ledger :deep(.jg-ledger-card-v3__header-extra) {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
}

.flow-summary-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
  max-width: 100%;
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

.flow-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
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
    display: grid; gap: var(--jg-space-sm);
    padding: var(--jg-space-sm);
  }
}
</style>
