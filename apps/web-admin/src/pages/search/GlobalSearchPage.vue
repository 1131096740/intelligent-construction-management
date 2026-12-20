<template>
  <JgWorkbenchShell
    class="global-search-page jg-responsive-ledger"
    title="全局搜索"
  >
    <section ref="ledgerCardRef" class="jg-ledger-card search-ledger-card">
      <div class="jg-ledger-card__tabs search-tabs-bar">
        <t-tabs v-model="activeType">
          <t-tab-panel value="all" :label="`全部 ${allItems.length}`" />
          <t-tab-panel value="合同" :label="`合同 ${typeCount('合同')}`" />
          <t-tab-panel value="结算" :label="`结算 ${typeCount('结算')}`" />
          <t-tab-panel value="付款" :label="`付款 ${typeCount('付款')}`" />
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
            placeholder="输入项目、编号、相对方、状态、文件名，可用空格组合"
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

      <JgResultState
        :loading="loading"
        :has-results="filteredItems.length > 0"
        :error="loadError"
        :empty-title="hasSearched ? '未找到匹配业务' : '输入关键词开始全局搜索'"
        :empty-description="hasSearched ? '请调整关键词或切换上方业务分类后重试。' : '支持按项目、编号、相对方、状态或文件名检索，输入关键词后自动查询。'"
        @retry="() => loadSearchIndex(true)"
      >
        <div
          v-if="message"
          class="list-message"
          role="status"
        >
          {{ message }}
        </div>

        <div v-if="isCompact" class="search-result-cards">
          <BusinessRecordCard
            v-for="row in sortedItems"
            :key="row.id"
            :title="visibleColumnKeys.includes('title') ? row.title : undefined"
            :context="searchResultContext(row)"
          >
            <template
              v-if="visibleColumnKeys.includes('status')"
              #status
            >
              <t-tag size="small" variant="light" :theme="typeTheme(row.type)">
                {{ sanitizeLedgerDisplayText(row.status, "—") }}
              </t-tag>
            </template>
            <template
              v-if="visibleColumnKeys.includes('updatedAt')"
              #details
            >
              <dl><dt>更新时间</dt><dd>{{ formatGlobalSearchDateTime(row.updatedAt) }}</dd></dl>
            </template>
            <template #actions>
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                appearance="mobile-primary"
                label="查看详情"
              />
            </template>
          </BusinessRecordCard>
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
            <template #toolbar-left>
              <span class="search-table-count">当前匹配 {{ sortedItems.length }} 条</span>
            </template>
            <template #type="{ row }">
              <t-tag
                size="small"
                :theme="typeTheme(row.type)"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.type, "—") }}
              </t-tag>
            </template>
            <template #status="{ row }">
              {{ sanitizeLedgerDisplayText(row.status, "—") }}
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
              <JgLedgerSummaryCell :text="row.subtitle" />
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
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { hasAnyRole } from "../../routes/route-records";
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
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  formatGlobalSearchDateTime,
  GLOBAL_SEARCH_COLUMN_DEFINITIONS,
  GLOBAL_SEARCH_DEFAULT_SORT,
  resolveNextGlobalSearchSort,
  sortGlobalSearchItems,
  type GlobalSearchArchiveRow,
  type GlobalSearchItem,
  type GlobalSearchType
} from "./global-search.config";

const auth = useAuthStore();
const canReadArchives = computed(() =>
  hasAnyRole(
    [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])],
    ARCHIVE_READ_ROLE_KEYS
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
const message = ref("");
const loadError = ref("");
const partialWarning = ref("");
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
  archives: GlobalSearchArchiveRow[];
  relationshipContracts: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
  relationshipSettlements: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
  relationshipPayments: Awaited<ReturnType<typeof fetchContractRelationshipLedger>>["rows"];
} = {
  contracts: [],
  settlements: [],
  payments: [],
  archives: [],
  relationshipContracts: [],
  relationshipSettlements: [],
  relationshipPayments: []
};

const filteredItems = computed(() => {
  const byQuery = filterGlobalSearchItems(allItems.value, query.value);
  return activeType.value === "all" ? byQuery : byQuery.filter((item) => item.type === activeType.value);
});
const sortedItems = computed(() =>
  sortGlobalSearchItems(
    filteredItems.value,
    searchTablePrefs.sort.value ?? GLOBAL_SEARCH_DEFAULT_SORT
  )
);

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
    message.value = "";
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = undefined;
    void loadSearchIndex(false);
  }, 320);
});

watch(canReadArchives, (allowed) => {
  if (!allowed) {
    sectionCache.archives = [];
    loadedSections.value.delete("资料");
    if (activeType.value === "资料") {
      activeType.value = "all";
    }
    rebuildAllItems();
  }
});

watch(activeType, () => {
  if (query.value.trim() || hasSearched.value) {
    void loadSearchIndex(false);
  }
});

function requiredSectionsForTab(tab: "all" | GlobalSearchType): GlobalSearchType[] {
  if (tab === "资料") {
    return canReadArchives.value ? ["资料"] : [];
  }
  if (tab === "all") {
    return canReadArchives.value
      ? ["合同", "结算", "付款", "资料"]
      : ["合同", "结算", "付款"];
  }
  return [tab];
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
    if (needed.includes("合同")) {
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
    if (needed.includes("结算")) {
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
    if (needed.includes("付款")) {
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
    message.value = "";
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
  if (!loadError.value) {
    message.value = `已筛选出 ${filteredItems.value.length} 条结果。`;
  }
}

function resetSearch() {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = undefined;
  }
  query.value = "";
  searchTablePrefs.setQuery("");
  activeType.value = "all";
  message.value = "";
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
  return allItems.value.filter((item) => item.type === type).length;
}

function searchResultContext(row: GlobalSearchItem) {
  const fields = ["type", "project", "subtitle"] as const;
  return fields.filter(key => visibleColumnKeys.value.includes(key)).map(key => row[key]).filter(Boolean).join(" · ");
}

function typeTheme(type: GlobalSearchType) {
  const themes = {
    合同: "primary",
    结算: "success",
    付款: "warning",
    资料: "default"
  } as const;
  return themes[type];
}
</script>

<style scoped>
.search-ledger-card { overflow: hidden; }
.search-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-inline-end: 16px;
}
.search-tabs-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.search-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.search-input {
  flex: 1 1 360px;
  min-width: min(100%, 240px);
  max-width: 560px;
}
.search-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.search-table-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.partial-warning {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.partial-warning :deep(.t-alert) {
  flex: 1 1 280px;
  min-width: 0;
}
.list-message {
  padding: 8px 16px;
  border-bottom: 1px solid var(--jg-color-border);
  color: var(--jg-color-text-secondary);
  font-size: 12px;
  background: var(--jg-color-bg-subtle);
}
.result-panel { min-width: 0; }
.search-result-cards { display: grid; gap: 10px; padding: 12px; }
@container jg-workbench-shell (max-width: 840px) {
  .search-tabs-count { display: none; }
}
</style>
