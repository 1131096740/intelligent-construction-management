<template>
  <JgWorkbenchShell
    class="global-search-page jg-responsive-ledger"
    title="全局搜索"
  >
    <section ref="ledgerCardRef" class="jg-ledger-card search-ledger-card">
      <div class="jg-ledger-card__tabs search-tabs-bar">
        <t-tabs v-model="activeType">
          <t-tab-panel value="all" :label="`全部 ${queryMatchedItems.length}`" />
          <t-tab-panel
            v-if="canReadContracts"
            value="合同"
            :label="`合同 ${typeCount('合同')}`"
          />
          <t-tab-panel
            v-if="canReadSettlements"
            value="结算"
            :label="`结算 ${typeCount('结算')}`"
          />
          <t-tab-panel
            v-if="canReadPayments"
            value="付款"
            :label="`付款 ${typeCount('付款')}`"
          />
          <t-tab-panel
            v-if="canReadExpenseClaims"
            value="费用报销"
            :label="`费用报销 ${typeCount('费用报销')}`"
          />
          <t-tab-panel
            v-if="canReadSpotProcurements"
            value="零星采购"
            :label="`零星采购 ${typeCount('零星采购')}`"
          />
          <t-tab-panel
            v-if="canReadGeneralProcurements"
            value="综合采购"
            :label="`综合采购 ${typeCount('综合采购')}`"
          />
          <t-tab-panel
            v-if="canReadArchives"
            value="资料"
            :label="`资料 ${typeCount('资料')}`"
          />
        </t-tabs>
        <span class="search-tabs-count">当前匹配 {{ filteredItems.length }} 条</span>
      </div>

      <div class="jg-ledger-card__toolbar search-toolbar">
        <div class="search-bar">
          <t-input
            v-model="query"
            class="search-input"
            size="medium"
            clearable
            aria-label="搜索关键词"
            placeholder="输入项目、编号、相对方、事由或拼音（如 ht/js/fk/bx/cg），空格组合"
            @enter="applySearch"
          />
          <div class="search-actions">
            <t-button
              theme="primary"
              size="medium"
              :loading="loading"
              @click="applySearch"
            >
              查询
            </t-button>
            <t-button
              v-if="query.trim() || activeType !== 'all'"
              variant="text"
              size="medium"
              @click="resetSearch"
            >
              重置
            </t-button>
          </div>
        </div>
      </div>

      <div
        v-if="partialWarning"
        class="partial-warning"
        role="alert"
      >
        <t-alert
          theme="warning"
          :message="partialWarning"
        />
        <t-button
          size="small"
          variant="outline"
          :loading="loading"
          @click="() => loadSearchIndex(true)"
        >
          重试失败分类
        </t-button>
      </div>

      <div
        v-if="truncationWarning"
        class="partial-warning truncation-warning"
        role="status"
      >
        <t-alert
          theme="info"
          :message="truncationWarning"
        />
      </div>

      <JgResultState
        :loading="loading"
        :has-results="filteredItems.length > 0"
        :error="loadError"
        :empty-title="emptySearchTitle"
        :empty-description="emptySearchDescription"
        @retry="() => loadSearchIndex(true)"
      >

        <div v-if="isCompact" class="search-result-cards">
          <JgMobileRecordCard
            v-for="row in sortedItems"
            :key="row.id"
            :title="row.summary || row.title"
            :code="visibleColumnKeys.includes('title') ? row.title : undefined"
            :subtitle="visibleColumnKeys.includes('project') ? sanitizeLedgerDisplayText(row.project, '—') : undefined"
            :status-label="visibleColumnKeys.includes('status') ? sanitizeLedgerDisplayText(row.status, '—') : undefined"
            :status-tone="row.statusTone ?? 'default'"
            :amount="row.amountValue || undefined"
            :parties="searchResultParties(row)"
            :facts="searchResultFacts(row)"
          >
            <template
              v-if="visibleColumnKeys.includes('type')"
              #tags
            >
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.type, '—')"
                :tone="typeTheme(row.type)"
                :dot="false"
              />
            </template>
            <template #actions>
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                appearance="mobile-primary"
                label="查看详情"
              />
            </template>
          </JgMobileRecordCard>
        </div>

        <div v-else class="result-panel jg-table-region jg-table-region--wide">
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="searchTablePrefs"
            :data="sortedItems"
            :loading="loading"
            empty="未找到匹配业务"
            empty-cell-text="—"
            @sort-change="handleSearchSortChange"
            @reset-preferences="handleSearchResetPreferences"
          >
            <template #type="{ row }">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.type, '—')"
                :tone="typeTheme(row.type)"
                :dot="false"
              />
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.status, '—')"
                :tone="row.statusTone ?? 'default'"
                variant="dot"
              />
            </template>
            <template #title="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                :label="row.title"
                mono
              />
            </template>
            <template #subtitle="{ row }">
              <div class="search-summary-cell">
                <JgLedgerSummaryCell :text="row.summary || row.subtitle" />
                <div
                  v-if="row.payerName || row.payeeName || row.amountValue"
                  class="search-summary-cell__meta"
                >
                  <JgPartyPair
                    v-if="row.payerName || row.payeeName"
                    :payer-name="row.payerName"
                    :payee-name="row.payeeName"
                    :payer-label="row.payerLabel"
                    :payee-label="row.payeeLabel"
                    :allow-single-side="row.allowSingleSide"
                    layout="inline"
                  />
                  <JgAmount
                    v-if="row.amountValue"
                    :value="normalizeMobileCardAmount(row.amountValue)"
                    align="left"
                  />
                </div>
              </div>
            </template>
            <template #updatedAt="{ row }">
              {{ formatGlobalSearchDateTime(row.updatedAt) }}
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                size="small"
                label="查看详情"
              />
            </template>
          </JgLedgerTable>
        </div>
      </JgResultState>
    </section>
  </JgWorkbenchShell>
</template>

<script setup lang="ts">
import { ARCHIVE_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchContractRelationshipLedger } from "../../api/contract-relationship-ledger.api";
import { fetchExpenseClaimLedger } from "../../api/expense-claim.api";
import { fetchProcurementList } from "../../api/general-procurement.api";
import { fetchSpotProcurements } from "../../api/spot-procurement.api";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactContainer } from "../../composables/useCompactViewport";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import {
  fetchArchives,
  fetchContractLedger,
  fetchPaymentLedger,
  fetchSettlementLedger
} from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import JgAmount from "../../components/JgAmount.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgMobileRecordCard, {
  normalizeMobileCardAmount,
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  formatGlobalSearchDateTime,
  GLOBAL_SEARCH_COLUMN_DEFINITIONS,
  GLOBAL_SEARCH_DEFAULT_SORT,
  resolveAllowedGlobalSearchSections,
  resolveNextGlobalSearchSort,
  sortGlobalSearchItems,
  type GlobalSearchArchiveRow,
  type GlobalSearchItem,
  type GlobalSearchType
} from "./global-search.config";

const auth = useAuthStore();
const allowedSections = computed(() =>
  resolveAllowedGlobalSearchSections(auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canReadContracts = computed(() => allowedSections.value.includes("合同"));
const canReadSettlements = computed(() => allowedSections.value.includes("结算"));
const canReadPayments = computed(() => allowedSections.value.includes("付款"));
const canReadExpenseClaims = computed(() => allowedSections.value.includes("费用报销"));
const canReadSpotProcurements = computed(() => allowedSections.value.includes("零星采购"));
const canReadGeneralProcurements = computed(() => allowedSections.value.includes("综合采购"));
const canReadArchives = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    (ARCHIVE_READ_ROLE_KEYS as readonly string[]).includes(role)
  )
);
const route = useRoute();
const ledgerCardRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(ledgerCardRef, 840);
const searchTablePrefs = useTablePreferences<GlobalSearchItem>({
  pageId: "global-search-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: GLOBAL_SEARCH_COLUMN_DEFINITIONS,
  defaultSort: GLOBAL_SEARCH_DEFAULT_SORT
});
let lastAppliedSearchSort: PersonalTableSort | null = searchTablePrefs.sort.value
  ? { ...searchTablePrefs.sort.value }
  : { ...GLOBAL_SEARCH_DEFAULT_SORT };
const visibleColumnKeys = searchTablePrefs.visibleColumnKeys;
const query = ref(readSingleRouteQuery(route.query, "q") || searchTablePrefs.query.value);
const activeType = ref<"all" | GlobalSearchType>("all");
const loading = ref(false);
const loadError = ref("");
const partialWarning = ref("");
const truncatedSections = ref<Partial<Record<GlobalSearchType, { loaded: number; total: number }>>>({});
const allItems = ref<GlobalSearchItem[]>([]);
const hasSearched = ref(false);
const loadedSections = ref(new Set<GlobalSearchType>());
let searchRequestId = 0;
let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let preferenceSaveTimer: ReturnType<typeof setTimeout> | undefined;
let searchAbortController: AbortController | null = null;
const sectionCache: {
  contracts: Awaited<ReturnType<typeof fetchContractLedger>>["rows"];
  settlements: Awaited<ReturnType<typeof fetchSettlementLedger>>["rows"];
  payments: Awaited<ReturnType<typeof fetchPaymentLedger>>["rows"];
  expenseClaims: Awaited<ReturnType<typeof fetchExpenseClaimLedger>>["rows"];
  spotProcurements: Awaited<ReturnType<typeof fetchSpotProcurements>>["items"];
  generalProcurements: Awaited<ReturnType<typeof fetchProcurementList>>["items"];
  archives: GlobalSearchArchiveRow[];
  relationshipContracts: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
  relationshipSettlements: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
  relationshipPayments: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
} = {
  contracts: [],
  settlements: [],
  payments: [],
  expenseClaims: [],
  spotProcurements: [],
  generalProcurements: [],
  archives: [],
  relationshipContracts: [],
  relationshipSettlements: [],
  relationshipPayments: []
};

const queryMatchedItems = computed(() =>
  filterGlobalSearchItems(allItems.value, query.value)
);
const filteredItems = computed(() =>
  activeType.value === "all"
    ? queryMatchedItems.value
    : queryMatchedItems.value.filter((item) => item.type === activeType.value)
);
const sortedItems = computed(() =>
  sortGlobalSearchItems(
    filteredItems.value,
    searchTablePrefs.sort.value ?? GLOBAL_SEARCH_DEFAULT_SORT
  )
);
const truncationWarning = computed(() => {
  const entries = Object.entries(truncatedSections.value) as Array<
    [GlobalSearchType, { loaded: number; total: number }]
  >;
  const visible = entries.filter(
    ([section]) => activeType.value === "all" || activeType.value === section
  );
  if (!visible.length) return "";
  const summary = visible
    .map(([section, meta]) => `${section}（已检索 ${meta.loaded}/${meta.total} 条）`)
    .join("、");
  return `部分分类超过 100 条上限，仅检索了前 100 条：${summary}。如需查找更早记录，请前往对应工作台按条件筛选。`;
});

function setSectionTruncation(section: GlobalSearchType, loaded: number, total: number | undefined) {
  if (typeof total === "number" && Number.isFinite(total) && loaded < total) {
    truncatedSections.value = {
      ...truncatedSections.value,
      [section]: { loaded, total }
    };
    return;
  }
  if (section in truncatedSections.value) {
    const next = { ...truncatedSections.value };
    delete next[section];
    truncatedSections.value = next;
  }
}

const emptySearchTitle = computed(() => {
  if (!allowedSections.value.length) return "当前账号无可检索业务台账";
  return hasSearched.value ? "未找到匹配业务" : "输入关键词开始全局搜索";
});
const emptySearchDescription = computed(() => {
  if (!allowedSections.value.length) {
    return "当前账号仅具备系统运维权限，不展示业务单据台账。";
  }
  return hasSearched.value
    ? "请调整关键词、拼音简写或切换上方业务分类后重试。"
    : "支持按项目、编号、相对方、事由或拼音首字母/全拼（如 ht、js、fk、bx、cg）检索，输入后自动查询。";
});

onMounted(() => {
  const fromRoute = readSingleRouteQuery(route.query, "q");
  if (fromRoute) {
    query.value = fromRoute;
  }
  if (query.value.trim()) {
    void loadSearchIndex(false);
  }
});

watch(
  () => readSingleRouteQuery(route.query, "q"),
  (nextRouteQuery) => {
    if (nextRouteQuery && nextRouteQuery !== query.value) {
      query.value = nextRouteQuery;
    }
  }
);

watch(
  () => searchTablePrefs.storageKey.value,
  () => {
    const routeQuery = readSingleRouteQuery(route.query, "q");
    query.value = routeQuery || searchTablePrefs.query.value;
    lastAppliedSearchSort = searchTablePrefs.sort.value
      ? { ...searchTablePrefs.sort.value }
      : { ...GLOBAL_SEARCH_DEFAULT_SORT };
  }
);

onBeforeUnmount(() => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
  searchAbortController?.abort();
});

watch(query, (nextQuery) => {
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
  preferenceSaveTimer = setTimeout(() => {
    preferenceSaveTimer = undefined;
    searchTablePrefs.setQuery(nextQuery);
  }, 400);

  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (!nextQuery.trim()) {
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = undefined;
    void loadSearchIndex(false);
  }, 320);
});

watch(allowedSections, (sections) => {
  const allowedSet = new Set(sections);
  if (!allowedSet.has("合同")) {
    sectionCache.contracts = [];
    sectionCache.relationshipContracts = [];
    loadedSections.value.delete("合同");
  }
  if (!allowedSet.has("结算")) {
    sectionCache.settlements = [];
    sectionCache.relationshipSettlements = [];
    loadedSections.value.delete("结算");
  }
  if (!allowedSet.has("付款")) {
    sectionCache.payments = [];
    sectionCache.relationshipPayments = [];
    loadedSections.value.delete("付款");
  }
  if (!allowedSet.has("费用报销")) {
    sectionCache.expenseClaims = [];
    loadedSections.value.delete("费用报销");
    setSectionTruncation("费用报销", 0, 0);
  }
  if (!allowedSet.has("零星采购")) {
    sectionCache.spotProcurements = [];
    loadedSections.value.delete("零星采购");
    setSectionTruncation("零星采购", 0, 0);
  }
  if (!allowedSet.has("综合采购")) {
    sectionCache.generalProcurements = [];
    loadedSections.value.delete("综合采购");
    setSectionTruncation("综合采购", 0, 0);
  }
  if (!allowedSet.has("资料")) {
    sectionCache.archives = [];
    loadedSections.value.delete("资料");
  }
  if (activeType.value !== "all" && !allowedSet.has(activeType.value)) {
    activeType.value = "all";
  }
  rebuildAllItems();
});

watch(activeType, () => {
  if (query.value.trim() || hasSearched.value) {
    void loadSearchIndex(false);
  }
});

function requiredSectionsForTab(tab: "all" | GlobalSearchType): GlobalSearchType[] {
  if (tab === "all") {
    return [...allowedSections.value];
  }
  return allowedSections.value.includes(tab) ? [tab] : [];
}

function rebuildAllItems() {
  allItems.value = buildGlobalSearchItems({
    relationships: [
      ...sectionCache.relationshipContracts,
      ...sectionCache.relationshipSettlements,
      ...sectionCache.relationshipPayments
    ],
    contracts: sectionCache.contracts,
    settlements: sectionCache.settlements,
    payments: sectionCache.payments,
    expenseClaims: sectionCache.expenseClaims,
    spotProcurements: sectionCache.spotProcurements,
    generalProcurements: sectionCache.generalProcurements,
    archives: sectionCache.archives
  });
}

async function loadSearchIndex(force = false) {
  const needed = requiredSectionsForTab(activeType.value).filter(
    (section) => force || !loadedSections.value.has(section)
  );
  hasSearched.value = true;
  if (!needed.length) {
    loadError.value = "";
    rebuildAllItems();
    return;
  }

  searchAbortController?.abort();
  const controller = new AbortController();
  searchAbortController = controller;
  const requestId = ++searchRequestId;
  loading.value = true;
  loadError.value = "";
  partialWarning.value = "";
  try {
    const tasks: Array<{ section: GlobalSearchType; promise: Promise<{ partialFailed?: boolean }> }> = [];
    if (needed.includes("合同") && canReadContracts.value) {
      tasks.push({
        section: "合同",
        promise: Promise.allSettled([
          fetchContractLedger(),
          fetchContractRelationshipLedger({ section: "contracts" })
        ]).then(([contractsRes, relRes]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          if (contractsRes.status === "rejected" && relRes.status === "rejected") {
            throw contractsRes.reason;
          }
          if (contractsRes.status === "fulfilled") {
            sectionCache.contracts = contractsRes.value.rows;
          }
          if (relRes.status === "fulfilled") {
            sectionCache.relationshipContracts = relRes.value.rows;
          }
          const partialFailed = contractsRes.status === "rejected" || relRes.status === "rejected";
          if (!partialFailed) loadedSections.value.add("合同");
          return { partialFailed };
        })
      });
    }
    if (needed.includes("结算") && canReadSettlements.value) {
      tasks.push({
        section: "结算",
        promise: Promise.allSettled([
          fetchSettlementLedger(),
          fetchContractRelationshipLedger({ section: "settlements" })
        ]).then(([settlementsRes, relRes]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          if (settlementsRes.status === "rejected" && relRes.status === "rejected") {
            throw settlementsRes.reason;
          }
          if (settlementsRes.status === "fulfilled") {
            sectionCache.settlements = settlementsRes.value.rows;
          }
          if (relRes.status === "fulfilled") {
            sectionCache.relationshipSettlements = relRes.value.rows;
          }
          const partialFailed = settlementsRes.status === "rejected" || relRes.status === "rejected";
          if (!partialFailed) loadedSections.value.add("结算");
          return { partialFailed };
        })
      });
    }
    if (needed.includes("付款") && canReadPayments.value) {
      tasks.push({
        section: "付款",
        promise: Promise.allSettled([
          fetchPaymentLedger(),
          fetchContractRelationshipLedger({ section: "payments" })
        ]).then(([paymentsRes, relRes]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          if (paymentsRes.status === "rejected" && relRes.status === "rejected") {
            throw paymentsRes.reason;
          }
          if (paymentsRes.status === "fulfilled") {
            sectionCache.payments = paymentsRes.value.rows;
          }
          if (relRes.status === "fulfilled") {
            sectionCache.relationshipPayments = relRes.value.rows;
          }
          const partialFailed = paymentsRes.status === "rejected" || relRes.status === "rejected";
          if (!partialFailed) loadedSections.value.add("付款");
          return { partialFailed };
        })
      });
    }
    if (needed.includes("费用报销") && canReadExpenseClaims.value) {
      tasks.push({
        section: "费用报销",
        promise: fetchExpenseClaimLedger({ view: "all", page: 1, pageSize: 100 }).then((res) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          sectionCache.expenseClaims = res.rows;
          setSectionTruncation("费用报销", res.rows.length, res.pagination?.total);
          loadedSections.value.add("费用报销");
          return { partialFailed: false };
        })
      });
    }
    if (needed.includes("零星采购") && canReadSpotProcurements.value) {
      tasks.push({
        section: "零星采购",
        promise: fetchSpotProcurements({ page: 1, pageSize: 100 }).then((res) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          sectionCache.spotProcurements = res.items;
          setSectionTruncation("零星采购", res.items.length, res.pagination?.total);
          loadedSections.value.add("零星采购");
          return { partialFailed: false };
        })
      });
    }
    if (needed.includes("综合采购") && canReadGeneralProcurements.value) {
      tasks.push({
        section: "综合采购",
        promise: fetchProcurementList({ page: 1, pageSize: 100 }).then((res) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          sectionCache.generalProcurements = res.items;
          setSectionTruncation("综合采购", res.items.length, res.total);
          loadedSections.value.add("综合采购");
          return { partialFailed: false };
        })
      });
    }
    if (needed.includes("资料") && canReadArchives.value) {
      tasks.push({
        section: "资料",
        promise: fetchArchives().then((archives) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return {};
          sectionCache.archives = archives.rows;
          loadedSections.value.add("资料");
          return { partialFailed: false };
        })
      });
    }
    const outcomes = await Promise.allSettled(tasks.map((task) => task.promise));
    if (controller.signal.aborted || requestId !== searchRequestId) return;
    const failedSections: GlobalSearchType[] = [];
    let firstError: unknown = null;
    let fulfilledCount = 0;
    outcomes.forEach((outcome, index) => {
      const section = tasks[index]!.section;
      if (outcome.status === "rejected") {
        failedSections.push(section);
        if (firstError === null) firstError = outcome.reason;
      } else {
        fulfilledCount += 1;
        if (outcome.value.partialFailed) {
          failedSections.push(section);
        }
      }
    });
    rebuildAllItems();
    if (fulfilledCount === 0 && allItems.value.length === 0 && failedSections.length > 0) {
      loadError.value = formatUnknownApiError(firstError, "读取全局搜索数据失败");
    } else if (failedSections.length > 0) {
      partialWarning.value = `部分分类加载失败或数据不完整（${failedSections.join("、")}），以下仅展示已成功加载的结果。`;
    }
  } catch (error) {
    if (controller.signal.aborted || requestId !== searchRequestId) return;
    loadError.value = formatUnknownApiError(error, "读取全局搜索数据失败");
  } finally {
    if (requestId === searchRequestId) {
      loading.value = false;
    }
  }
}

async function applySearch() {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = undefined;
  }
  await loadSearchIndex(false);
}

function resetSearch() {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = undefined;
  }
  query.value = "";
  searchTablePrefs.setQuery("");
  activeType.value = "all";
}

function handleSearchSortChange() {
  const nextSort = resolveNextGlobalSearchSort(
    searchTablePrefs.sort.value,
    lastAppliedSearchSort,
    GLOBAL_SEARCH_DEFAULT_SORT
  );
  if (
    searchTablePrefs.sort.value?.key !== nextSort.key ||
    searchTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    searchTablePrefs.setSort(nextSort);
  }
  lastAppliedSearchSort = { ...nextSort };
}

function handleSearchResetPreferences() {
  lastAppliedSearchSort = { ...GLOBAL_SEARCH_DEFAULT_SORT };
}

function typeCount(type: GlobalSearchType) {
  return queryMatchedItems.value.filter((item) => item.type === type).length;
}

function searchResultParties(row: GlobalSearchItem): JgMobileRecordParties | null {
  if (!row.payerName && !row.payeeName) return null;
  return {
    payerName: row.payerName,
    payeeName: row.payeeName,
    payerLabel: row.payerLabel,
    payeeLabel: row.payeeLabel,
    allowSingleSide: row.allowSingleSide
  };
}

function searchResultFacts(row: GlobalSearchItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (visibleColumnKeys.value.includes("subtitle") && row.subtitle && row.subtitle !== (row.summary || row.title)) {
    facts.push({ key: "subtitle", label: "摘要说明", value: row.subtitle, fullWidth: true });
  }
  if (visibleColumnKeys.value.includes("updatedAt")) {
    facts.push({ key: "updatedAt", label: "更新时间", value: formatGlobalSearchDateTime(row.updatedAt), mono: true });
  }
  return facts;
}

function typeTheme(type: GlobalSearchType) {
  const themes = {
    合同: "primary",
    结算: "success",
    付款: "warning",
    费用报销: "primary",
    零星采购: "warning",
    综合采购: "success",
    资料: "default"
  } as const;
  return themes[type];
}
</script>

<style scoped>
.search-ledger-card { overflow: hidden; }
.search-tabs-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-md); padding-inline-end: var(--jg-space-lg); }
.search-tabs-count { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); white-space: nowrap; font-variant-numeric: tabular-nums; }
.search-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm) var(--jg-space-md); }
.search-input { flex: 1 1 360px; min-width: min(100%, 240px); max-width: 560px; }
.search-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.partial-warning { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); padding: var(--jg-space-sm) var(--jg-space-lg); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); }
.partial-warning :deep(.t-alert) { flex: 1 1 280px; min-width: 0; }
.search-summary-cell { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.search-summary-cell__meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--jg-space-xs) var(--jg-space-md); min-width: 0; }
.result-panel { min-width: 0; }
.search-result-cards { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-md); }
</style>
