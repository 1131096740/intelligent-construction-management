<template>
  <JgWorkbenchShell
    class="global-search-page jg-responsive-ledger"
    title="全局搜索"
  >
    <template #filters>
      <div class="search-bar">
        <label class="search-field">
          <span>搜索关键词</span>
          <t-input
            v-model="query"
            clearable
            placeholder="输入项目、编号、相对方、状态、文件名，可用空格组合"
            @enter="applySearch"
          />
        </label>
        <div class="search-actions">
          <t-button
            theme="primary"
            @click="applySearch"
          >
            搜索
          </t-button>
          <t-button @click="resetSearch">
            重置
          </t-button>
          <t-button
            variant="outline"
            :loading="loading"
            @click="loadSearchIndex"
          >
            刷新索引
          </t-button>
        </div>
      </div>

      <details class="column-settings">
        <summary>显示设置</summary>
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
    </template>

    <template #summary>
      <div class="summary-strip">
        <span>全部 {{ allItems.length }} 条</span>
        <span>合同 {{ typeCount("合同") }} 条</span>
        <span>结算 {{ typeCount("结算") }} 条</span>
        <span>付款 {{ typeCount("付款") }} 条</span>
        <span>资料 {{ typeCount("资料") }} 条</span>
        <strong>当前结果 {{ filteredItems.length }} 条</strong>
      </div>
    </template>

    <h2 class="search-result-title">
      搜索结果
    </h2>
    <JgResultState
      :loading="loading"
      :has-results="filteredItems.length > 0"
      :error="loadError"
      empty-title="未找到匹配业务"
      empty-description="请调整关键词或先刷新索引后重试。"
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
            <strong>{{ row.status }}</strong>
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
              @click="openResult(row.targetPath)"
            >
              打开
            </t-button>
          </template>
        </BusinessRecordCard>
      </div>

      <t-card
        class="result-panel jg-table-region jg-table-region--wide"
        :bordered="true"
      >
        <t-table
          row-key="id"
          size="small"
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
      </t-card>
    </JgResultState>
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
const loading = ref(false);
const message = ref("");
const loadError = ref("");
const allItems = ref<GlobalSearchItem[]>([]);
const configurableColumnKeys = globalSearchColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const visibleColumnKeys = ref<string[]>([...configurableColumnKeys]);

const filteredItems = computed(() => filterGlobalSearchItems(allItems.value, query.value));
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
.search-bar { display: grid; gap: var(--jg-space-md); }
.search-field { display: grid; min-width: 0; gap: var(--jg-space-xs); }
.search-field span { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }

.search-actions,
.summary-strip,
.column-strip { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }

.column-settings {
  margin-top: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.column-settings summary { width: fit-content; cursor: pointer; }
.column-strip { margin-top: var(--jg-space-xs); padding: var(--jg-space-sm); }

.summary-strip,
.list-message {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.summary-strip strong { margin-inline-start: auto; }
.list-message { margin-bottom: var(--jg-space-sm); }

.search-result-title { margin: 0 0 var(--jg-space-sm); font-size: var(--jg-font-size-section-title); }
.result-panel :deep(.t-card__body) { padding: 0; }
.search-result-cards { display: none; }
@container jg-workbench-shell (max-width: 840px) {
  .result-panel { display: none; }
  .search-result-cards { display: grid; gap: var(--jg-space-sm); }
}
</style>
