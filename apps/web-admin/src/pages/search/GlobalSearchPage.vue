<template>
  <JgWorkbenchShell
    class="global-search-page jg-responsive-ledger"
    title="全局搜索"
  >
    <section class="jg-ledger-card search-ledger-card">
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
              size="small"
              @click="applySearch"
            >
              搜索
            </t-button>
            <t-button
              variant="outline"
              size="small"
              @click="resetSearch"
            >
              重置
            </t-button>
            <details class="column-settings">
              <summary>显示列</summary>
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
        empty-title="未找到匹配业务"
        empty-description="请调整关键词或切换上方业务分类后重试。"
        @retry="loadSearchIndex"
      >
        <div
          v-if="message"
          class="list-message"
          role="status"
        >
          {{ message }}
        </div>

        <div class="search-result-cards">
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
              <t-button
                theme="primary"
                variant="text"
                size="small"
                @click="openResult(row.targetPath)"
              >
                打开
              </t-button>
            </template>
          </BusinessRecordCard>
        </div>

        <div class="result-panel jg-table-region jg-table-region--wide">
          <t-table
            row-key="id"
            size="small"
            hover
            :columns="visibleGlobalSearchColumns"
            :data="filteredItems"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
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
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="openResult(row.targetPath)"
              >
                打开
              </t-link>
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
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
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
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  globalSearchColumns,
  type GlobalSearchItem,
  type GlobalSearchType
} from "./global-search.config";

const router = useRouter();
const auth = useAuthStore();
const query = ref("");
const activeType = ref<"all" | GlobalSearchType>("all");
const loading = ref(false);
const message = ref("");
const loadError = ref("");
const allItems = ref<GlobalSearchItem[]>([]);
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
  void loadSearchIndex();
});

watch(
  preferenceStorageKey,
  () => {
    loadPersonalPreferences();
  },
  { immediate: true }
);

watch(
  [query, visibleColumnKeys],
  () => {
    savePersonalPreferences();
  },
  { deep: true }
);

async function loadSearchIndex() {
  loading.value = true;
  loadError.value = "";
  try {
    const [contracts, settlements, payments, archives, relationships] = await Promise.all([
      fetchContractLedger(),
      fetchSettlementLedger(),
      fetchPaymentLedger(),
      fetchArchives(),
      Promise.all((["contracts","settlements","payments"] as const).map(section=>fetchContractRelationshipLedger({section})))
    ]);
    allItems.value = buildGlobalSearchItems({
      relationships:relationships.flatMap(r=>r.rows),
      contracts: contracts.rows,
      settlements: settlements.rows,
      payments: payments.rows,
      archives: archives.rows
    });
    message.value = "";
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "读取全局搜索数据失败");
  } finally {
    loading.value = false;
  }
}

function applySearch() {
  message.value = `已筛选出 ${filteredItems.value.length} 条结果。`;
}

function resetSearch() {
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

function openResult(path: string) {
  void router.push(path);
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
  const storageKey = preferenceStorageKey.value;
  if (!storageKey) {
    query.value = "";
    visibleColumnKeys.value = [...configurableColumnKeys];
    return;
  }
  const preferences = readPersonalTablePreferences(getPreferenceStorage(), storageKey, configurableColumnKeys);
  query.value = preferences.query;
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
  color: var(--jg-brand);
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
  border: 1px solid var(--jg-border);
  border-radius: 4px;
  background: var(--jg-bg-panel);
}
.list-message {
  padding: 8px 16px;
  border-bottom: 1px solid var(--jg-border);
  color: var(--jg-color-text-secondary);
  font-size: 12px;
  background: var(--jg-color-bg-subtle);
}
.result-panel { min-width: 0; }
.search-result-cards { display: none; padding: 12px; }
@container jg-workbench-shell (max-width: 840px) {
  .result-panel { display: none; }
  .search-result-cards { display: grid; gap: 10px; }
  .search-tabs-count { display: none; }
  .column-strip { left: 0; right: auto; }
}
</style>
