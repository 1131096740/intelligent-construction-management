<template>
  <section class="party-list-page jg-responsive-ledger">
    <JgPageHeader title="合作单位档案">
      <template #actions>
        <JgBusinessRecordLink
          v-if="canCreate"
          to="/合作单位档案/新建"
          appearance="button-primary"
          size="medium"
          label="新建合作单位"
        />
      </template>
    </JgPageHeader>

    <BusinessFeedback
      v-if="message"
      :state="tone === 'warning' ? 'info' : 'error'"
      :title="tone === 'warning' ? '无法创建合作单位' : '无法读取合作单位'"
      :description="message"
    />

    <section class="jg-ledger-card party-ledger-card">
      <div class="jg-ledger-card__tabs party-tabs-bar">
        <t-tabs v-model="statusFilter">
          <t-tab-panel value="all" :label="`全部单位 ${parties.length}`" />
          <t-tab-panel value="active" :label="`启用中 ${activeCount}`" />
          <t-tab-panel value="inactive" :label="`已停用 ${parties.length - activeCount}`" />
        </t-tabs>
      </div>

      <div class="jg-ledger-card__toolbar party-toolbar">
        <t-input
          v-model="query"
          class="party-search-input"
          size="small"
          aria-label="名称或统一社会信用代码"
          placeholder="搜索合作单位名称或统一社会信用代码"
          clearable
          @enter="loadParties"
          @clear="loadParties"
        />
        <t-select
          v-model="categoryFilter"
          class="party-category-select"
          size="small"
          clearable
          placeholder="按合作分类筛选"
          aria-label="合作单位分类筛选"
          :options="categoryOptions"
          @change="loadParties"
        />
        <t-button theme="primary" size="small" :loading="loading" @click="loadParties">
          查询
        </t-button>
      </div>

      <div v-if="!compactRecords" class="jg-table-region jg-table-region--standard">
        <JgLedgerTable
          row-key="id"
          size="small"
          scroll-mode="viewport"
          :table-content-width="tableContentWidth"
          :preferences="tablePrefs"
          :data="sortedParties"
          :loading="loading"
          empty="暂无合作单位"
          @sort-change="onSortChange"
          @reset-preferences="onResetPreferences"
        >
          <template #toolbar-left>
            <span class="party-tabs-count">当前显示 {{ sortedParties.length }} 家</span>
          </template>
          <template #name="{ row }">
            <JgBusinessRecordLink
              class="party-link"
              :to="businessPartyDetailPath(row.id)"
              :label="row.name || '未命名单位'"
              :new-tab="false"
            />
          </template>
          <template #unifiedSocialCreditCode="{ row }">
            <JgCopyText
              :text="row.unifiedSocialCreditCode"
              label="统一社会信用代码"
              empty-text="待补充"
            />
          </template>
          <template #categories="{ row }">
            <div class="party-category-tags">
              <t-tag
                v-for="cat in (row.categories ?? [])"
                :key="cat"
                size="small"
                variant="light"
                theme="primary"
              >
                {{ categoryLabel(cat) }}
              </t-tag>
              <t-tag
                v-if="row.autoCreatedSource"
                size="small"
                variant="outline"
                theme="default"
              >
                自动建档
              </t-tag>
              <span v-if="!(row.categories?.length) && !row.autoCreatedSource" class="party-empty-tag">未分类</span>
            </div>
          </template>
          <template #status="{ row }">
            <t-tag :theme="row.status === 'active' ? 'success' : 'default'" size="small" variant="light">
              {{ row.status === "active" ? "启用" : "停用" }}
            </t-tag>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code party-time-cell">{{ formatPartyTime(row.updatedAt) }}</span>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code party-time-cell">{{ formatPartyTime(row.createdAt) }}</span>
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              class="party-link"
              :to="businessPartyDetailPath(row.id)"
              label="查看详情"
              :new-tab="false"
            />
          </template>
        </JgLedgerTable>
      </div>

      <div v-else class="party-mobile-wrap">
        <t-loading v-if="loading && !sortedParties.length" :delay="200" text="正在读取合作单位" />
        <JgResultState
          v-else-if="!sortedParties.length"
          empty-title="暂无合作单位"
          empty-description="可以调整名称或统一社会信用代码后重新查询。"
        />
        <ul v-else class="party-records" role="list" aria-label="合作单位" :aria-busy="loading">
          <li v-for="party in sortedParties" :key="party.id" class="party-record">
            <div class="party-record__heading">
              <JgBusinessRecordLink
                class="party-link"
                :to="businessPartyDetailPath(party.id)"
                :label="party.name || '未命名单位'"
                :new-tab="false"
              />
              <t-tag :theme="party.status === 'active' ? 'success' : 'default'" size="small" variant="light">
                {{ party.status === "active" ? "启用" : "停用" }}
              </t-tag>
            </div>
            <dl>
              <div>
                <dt>合作分类</dt>
                <dd class="party-category-tags">
                  <t-tag
                    v-for="cat in (party.categories ?? [])"
                    :key="cat"
                    size="small"
                    variant="light"
                    theme="primary"
                  >
                    {{ categoryLabel(cat) }}
                  </t-tag>
                  <t-tag
                    v-if="party.autoCreatedSource"
                    size="small"
                    variant="outline"
                    theme="default"
                  >
                    自动建档
                  </t-tag>
                  <span v-if="!(party.categories?.length) && !party.autoCreatedSource">未分类</span>
                </dd>
              </div>
              <div>
                <dt>统一社会信用代码</dt><dd class="jg-mono-code">{{ party.unifiedSocialCreditCode || "待补充" }}</dd>
              </div>
              <div>
                <dt>更新时间</dt><dd>{{ formatPartyTime(party.updatedAt) }}</dd>
              </div>
              <div>
                <dt>创建时间</dt><dd>{{ formatPartyTime(party.createdAt) }}</dd>
              </div>
            </dl>
            <div class="party-record__actions">
              <JgBusinessRecordLink
                class="party-link"
                :to="businessPartyDetailPath(party.id)"
                appearance="button-outline"
                size="small"
                label="查看详情"
                :new-tab="false"
              />
            </div>
          </li>
        </ul>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  BUSINESS_PARTY_CATEGORY_OPTIONS,
  businessPartyCategoryLabel
} from "@jiangkong/shared-domain";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { businessPartyDetailPath } from "./business-party-create.state";
import {
  BUSINESS_PARTY_LEDGER_COLUMNS,
  DEFAULT_BUSINESS_PARTY_SORT,
  parseTableSortContext,
  resolveNextDefaultDescSort,
  sortBusinessPartyRows,
  type BusinessPartyListRow
} from "./business-party-ledger.config";
import { formatUnknownApiError } from "../../api/error-message";
import JgCopyText from "../../components/JgCopyText.vue";
import {
  getBusinessPartyCreateCapability,
  listBusinessParties
} from "../../api/contract-workbench.api";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const categoryOptions = [...BUSINESS_PARTY_CATEGORY_OPTIONS];
const categoryLabel = businessPartyCategoryLabel;
const tablePrefs = useTablePreferences<BusinessPartyListRow>({
  pageId: "business-party-ledger",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: BUSINESS_PARTY_LEDGER_COLUMNS,
  defaultSort: DEFAULT_BUSINESS_PARTY_SORT
});
const tableContentWidth = computed(() => {
  const total = tablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_BUSINESS_PARTY_SORT };

const query = ref("");
useUrlQuerySync({
  route,
  router,
  fields: {
    q: { type: "string", state: query }
  },
  onExternalSync: () => {
    void loadParties();
  }
});
const categoryFilter = ref("");
const statusFilter = ref<"all" | "active" | "inactive">("all");
const parties = ref<BusinessPartyListRow[]>([]);
const activeCount = computed(() => parties.value.filter((item) => item.status === "active").length);
const visibleParties = computed(() => {
  if (statusFilter.value === "active") return parties.value.filter((item) => item.status === "active");
  if (statusFilter.value === "inactive") return parties.value.filter((item) => item.status !== "active");
  return parties.value;
});
const sortedParties = computed(() => sortBusinessPartyRows(visibleParties.value, tablePrefs.sort.value));

function formatPartyTime(value?: string | null) {
  return formatBeijingDateTime(value, { seconds: false, emptyText: "未记录" });
}

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_BUSINESS_PARTY_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_BUSINESS_PARTY_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_BUSINESS_PARTY_SORT };
}
const loading = ref(false);
const message = ref("");
const tone = ref<"danger" | "warning">("danger");
const createActions = ref<string[]>([]);
const serverCanCreate = ref<boolean | null>(null);
const canCreate = computed(() =>
  serverCanCreate.value !== null
    ? serverCanCreate.value
    : createActions.value.includes("business_party.create")
);

const compactRecords = useCompactViewport();

async function loadParties() {
  loading.value = true;
  try {
    parties.value = (await listBusinessParties(
      query.value.trim() || undefined,
      categoryFilter.value || undefined
    )) as BusinessPartyListRow[];
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合作单位失败");
    tone.value = "danger";
  } finally {
    loading.value = false;
  }
}

async function loadCreateCapability() {
  try {
    const capability = (await getBusinessPartyCreateCapability()) as {
      canCreate?: boolean;
      availableActions?: string[];
    };
    createActions.value = Array.isArray(capability.availableActions)
      ? capability.availableActions
      : [];
    serverCanCreate.value =
      typeof capability.canCreate === "boolean"
        ? capability.canCreate
        : createActions.value.includes("business_party.create");
  } catch {
    createActions.value = [];
    serverCanCreate.value = false;
  }
}

onMounted(() => {
  if (route.query.notice === "create-forbidden") {
    message.value = "当前账号暂无创建合作单位权限。";
    tone.value = "warning";
    void router.replace({ path: "/合作单位档案" });
  }
  void loadParties();
  void loadCreateCapability();
});
</script>

<style scoped>
.party-list-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.party-ledger-card { overflow: hidden; }

.party-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-inline-end: 16px;
}

.party-tabs-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.party-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.party-search-input {
  flex: 1 1 300px;
  max-width: 440px;
}

.party-category-select {
  width: 200px;
}

.party-category-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.party-empty-tag {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.party-time-cell {
  white-space: nowrap;
}

.party-link {
  color: var(--jg-color-brand);
  font-weight: 500;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.party-link:hover { text-decoration: underline; }

.party-mobile-wrap { padding: 12px; }

.party-records {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 10px;
}

.party-record {
  padding: 12px 14px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
}

.party-record__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.party-record dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.party-record dl > :first-child { grid-column: 1 / -1; }
.party-record dt { color: var(--jg-color-text-secondary); }
.party-record dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; }

.party-record__actions {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--jg-space-sm-plus);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) dashed var(--jg-color-border);
}

@container jg-page (max-width: 720px) {
  .party-tabs-count { display: none; }
  .party-category-select {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
}
@media (max-width: 767px) {
  .party-tabs-count { display: none; }
  .party-category-select {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
}
</style>
