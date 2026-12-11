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
          <t-tab-panel value="资料" :label="`资料 ${typeCount('资料')}`" />
        </t-tabs>
        <span class="search-tabs-count">当前匹配 {{ filteredItems.length }} 条</span>
      </div>

      <div class="jg-ledger-card__toolbar search-toolbar">
        <div class="search-bar">
          <t-input
            v-model="query"
            class="search-input"
            size="small"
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
            <details class="column-settings">
              <summary>列设置</summary>
              <div class="column-strip">
                <t-checkbox
                  v-for="option in columnOptions"
                  :key="option.key"
                  :checked="visibleColumnKeys.includes(option.key)"
                  @change="toggleColumn(option.key)"
                >
                  {{ option.title }}
                </t-checkbox>
              </div>
            </details>
          </div>
        </div>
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
            v-for="row in filteredItems"
            :key="row.id"
            :title="visibleColumnKeys.includes('title') ? row.title : undefined"
            :context="searchResultContext(row)"
          >
            <template
              v-if="visibleColumnKeys.includes('status')"
              #status
            >
              <t-tag size="small" variant="light" :theme="typeTheme(row.type)">
                {{ row.status }}
              </t-tag>
            </template>
            <template
              v-if="visibleColumnKeys.includes('updatedAt')"
              #details
            >
              <dl><dt>更新时间</dt><dd>{{ row.updatedAt }}</dd></dl>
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
          <t-table
            row-key="id"
            size="small"
            hover
            :columns="visibleGlobalSearchColumns"
            :data="filteredItems"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            :max-height="filteredItems.length >= 60 ? 640 : undefined"
            :scroll="{ type: 'virtual', rowHeight: 44, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
          >
            <template #type="{ row }">
              <t-tag
                size="small"
                :theme="typeTheme(row.type)"
                variant="light"
              >
                {{ row.type }}
              </t-tag>
            </template>
            <template #title="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                :label="row.title"
              />
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                size="small"
                label="查看详情"
              />
            </template>
          </t-table>
        </div>
      </JgResultState>
    </section>
  </JgWorkbenchShell>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { fetchContractRelationshipLedger } from "../../api/contract-relationship-ledger.api";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactContainer } from "../../composables/useCompactViewport";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import {
  fetchArchives,
  fetchContractLedger,
  fetchPaymentLedger,
  fetchSettlementLedger
} from "../../api/core-flow-read.api";
import {
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences
} from "../../app/personal-table-preferences";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  globalSearchColumns,
  type GlobalSearchItem,
  type GlobalSearchType
} from "./global-search.config";

const auth = useAuthStore();
const route = useRoute();
const ledgerCardRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(ledgerCardRef, 840);
const query = ref(readSingleRouteQuery(route.query, "q"));
const activeType = ref<"all" | GlobalSearchType>("all");
const loading = ref(false);
const message = ref("");
const loadError = ref("");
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
  archives: Awaited<ReturnType<typeof fetchArchives>>["rows"];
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
const configurableColumnKeys = globalSearchColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const visibleColumnKeys = ref<string[]>([...configurableColumnKeys]);

const filteredItems = computed(() => {
  const byQuery = filterGlobalSearchItems(allItems.value, query.value);
  return activeType.value === "all" ? byQuery : byQuery.filter((item) => item.type === activeType.value);
});
const preferenceStorageKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:global-search:${auth.user.id}` : ""
);
const columnOptions = computed(() =>
  globalSearchColumns
    .filter((column) => column.colKey !== "operation")
    .map((column) => ({ key: String(column.colKey), title: String(column.title) }))
);
const visibleGlobalSearchColumns = computed(() => {
  const visible = new Set(visibleColumnKeys.value);
  return globalSearchColumns.filter((column) => column.colKey === "operation" || visible.has(String(column.colKey)));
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

onBeforeUnmount(() => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
  searchAbortController?.abort();
});

watch(
  preferenceStorageKey,
  () => {
    loadPersonalPreferences();
  },
  { immediate: true }
);

watch(query, (nextQuery) => {
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
  preferenceSaveTimer = setTimeout(() => {
    preferenceSaveTimer = undefined;
    savePersonalPreferences();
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

watch(visibleColumnKeys, () => {
  savePersonalPreferences();
});

watch(activeType, () => {
  if (query.value.trim() || hasSearched.value) {
    void loadSearchIndex(false);
  }
});

function requiredSectionsForTab(tab: "all" | GlobalSearchType): GlobalSearchType[] {
  return tab === "all" ? ["合同", "结算", "付款", "资料"] : [tab];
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
  try {
    const tasks: Array<Promise<void>> = [];
    if (needed.includes("合同")) {
      tasks.push(
        Promise.all([
          fetchContractLedger(),
          fetchContractRelationshipLedger({ section: "contracts" })
        ]).then(([contracts, rel]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return;
          sectionCache.contracts = contracts.rows;
          sectionCache.relationshipContracts = rel.rows;
          loadedSections.value.add("合同");
        })
      );
    }
    if (needed.includes("结算")) {
      tasks.push(
        Promise.all([
          fetchSettlementLedger(),
          fetchContractRelationshipLedger({ section: "settlements" })
        ]).then(([settlements, rel]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return;
          sectionCache.settlements = settlements.rows;
          sectionCache.relationshipSettlements = rel.rows;
          loadedSections.value.add("结算");
        })
      );
    }
    if (needed.includes("付款")) {
      tasks.push(
        Promise.all([
          fetchPaymentLedger(),
          fetchContractRelationshipLedger({ section: "payments" })
        ]).then(([payments, rel]) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return;
          sectionCache.payments = payments.rows;
          sectionCache.relationshipPayments = rel.rows;
          loadedSections.value.add("付款");
        })
      );
    }
    if (needed.includes("资料")) {
      tasks.push(
        fetchArchives().then((archives) => {
          if (controller.signal.aborted || requestId !== searchRequestId) return;
          sectionCache.archives = archives.rows;
          loadedSections.value.add("资料");
        })
      );
    }
    await Promise.all(tasks);
    if (controller.signal.aborted || requestId !== searchRequestId) return;
    rebuildAllItems();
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
  activeType.value = "all";
  message.value = "";
}

function toggleColumn(key: string) {
  const next = visibleColumnKeys.value.includes(key)
    ? visibleColumnKeys.value.filter((item) => item !== key)
    : [...visibleColumnKeys.value, key];
  visibleColumnKeys.value = normalizeVisibleColumnKeys(next, configurableColumnKeys);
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

function loadPersonalPreferences() {
  const routeQuery = readSingleRouteQuery(route.query, "q");
  const storageKey = preferenceStorageKey.value;
  if (!storageKey) {
    query.value = routeQuery;
    visibleColumnKeys.value = [...configurableColumnKeys];
    return;
  }
  const preferences = readPersonalTablePreferences(getPreferenceStorage(), storageKey, configurableColumnKeys);
  query.value = routeQuery || preferences.query;
  visibleColumnKeys.value = preferences.visibleColumnKeys;
}

function savePersonalPreferences() {
  const storageKey = preferenceStorageKey.value;
  if (!storageKey) {
    return;
  }
  writePersonalTablePreferences(getPreferenceStorage(), storageKey, {
    query: query.value,
    visibleColumnKeys: visibleColumnKeys.value
  });
}

function getPreferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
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
.column-settings {
  position: relative;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}
.column-settings summary {
  cursor: pointer;
  color: var(--jg-color-brand);
  list-style: none;
  padding: 4px 8px;
}
.column-strip {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 20;
  min-width: 240px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  padding: 12px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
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
  .column-strip { left: 0; right: auto; }
}
</style>
