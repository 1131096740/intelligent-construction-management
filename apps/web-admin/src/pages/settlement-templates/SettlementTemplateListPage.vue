<template>
  <section class="template-list-page jg-responsive-ledger">
    <JgPageHeader :title="isWorkbench ? '结算模板工作台' : '结算模板库'">
      <template #actions>
        <JgBusinessRecordLink
          v-if="isWorkbench"
          to="/结算模板工作台/新建"
          appearance="button-primary"
          size="small"
          label="新建结算模板"
        />
        <t-button
          v-else
          size="small"
          theme="default"
          variant="outline"
          @click="router.push('/结算模板工作台')"
        >
          进入模板工作台
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="message"
      theme="error"
      :message="message"
    />

    <section class="jg-ledger-card template-ledger-card">
      <div class="jg-ledger-card__tabs template-ledger-head">
        <span class="template-ledger-head__title">模板与版本</span>
        <span class="template-ledger-head__count">当前显示 {{ sortedRows.length }} / {{ rows.length }} 份</span>
      </div>
      <div class="jg-ledger-card__toolbar template-toolbar">
        <t-input
          v-model="keyword"
          class="template-search-input"
          size="small"
          clearable
          aria-label="搜索结算模板"
          placeholder="搜索模板名称、编码、状态或兼容范围"
        />
      </div>
      <div
        v-if="!isMobile"
        class="templates-table jg-table-region jg-table-region--standard"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="tablePrefs"
          :data="sortedRows"
          :loading="loading"
          :horizontal-scroll-affixed-bottom="true"
          :empty="keyword.trim() ? '未找到匹配的结算模板' : '尚未创建结算模板'"
          @sort-change="onSortChange"
          @reset-preferences="onResetPreferences"
        >
          <template #templateName="{ row }">
            <div class="name-cell">
              <JgBusinessRecordLink
                class="template-link"
                :to="templatePath(row)"
                :label="row.name"
                :new-tab="true"
              />
              <span>{{ row.code }}</span>
            </div>
          </template>
          <template #latestVersion="{ row }">
            <span v-if="latestVersion(row)">V{{ latestVersion(row)?.versionNo }}</span>
            <span v-else>尚无版本</span>
          </template>
          <template #status="{ row }">
            <t-tag
              v-if="latestVersion(row)"
              :theme="latestVersion(row)?.status === 'published' ? 'success' : 'default'"
              variant="light"
            >
              {{ settlementTemplateStatusLabel(latestVersion(row)!.status) }}
            </t-tag>
            <span v-else>—</span>
          </template>
          <template #compatibility="{ row }">
            <JgLedgerSummaryCell :text="compatibilitySummary(row)" />
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.updatedAt) }}</span>
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              class="template-link"
              :to="templatePath(row)"
              :label="isWorkbench ? '治理版本' : '查看版本'"
              :new-tab="true"
            />
          </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="templates-cards"
        :aria-busy="loading"
      >
        <h2>模板与版本</h2>
        <t-loading
          v-if="loading"
          text="正在读取模板…"
        />
        <t-empty
          v-else-if="!sortedRows.length && !message"
          :description="keyword.trim() ? '未找到匹配的结算模板' : '尚未创建结算模板'"
        />
        <t-card
          v-for="row in sortedRows"
          :key="row.id"
          :title="row.name"
          bordered
        >
          <div class="name-cell">
            <span>
              {{ row.code }} · {{ latestVersion(row) ? `V${latestVersion(row)?.versionNo} · ${settlementTemplateStatusLabel(latestVersion(row)!.status)}` : "尚无版本" }}
            </span>
            <span>{{ compatibilitySummary(row) }}</span>
            <span>更新时间 {{ formatDateTime(row.updatedAt) }}</span>
            <JgBusinessRecordLink
              class="template-link"
              :to="templatePath(row)"
              :label="isWorkbench ? '治理版本' : '查看版本'"
              :new-tab="true"
            />
          </div>
        </t-card>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import type { TableSort } from "tdesign-vue-next";
import { computed, ref, watch } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useRoute, useRouter } from "vue-router";
import { listSettlementTemplates as listWorkbenchTemplates } from "../../api/settlement-template-workbench.api";
import {
  listSettlementTemplates,
  type SettlementTemplateReadModel,
  type SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";
import { settlementTemplateStatusLabel } from "./settlement-template.state";
import {
  DEFAULT_SETTLEMENT_TEMPLATE_SORT,
  SETTLEMENT_TEMPLATE_LIST_COLUMNS,
  filterSettlementTemplates,
  parseSettlementTemplateSortContext,
  resolveNextSettlementTemplateSort,
  settlementTemplateCompatibilitySummary,
  sortSettlementTemplates
} from "./settlement-template-ledger.config";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const isWorkbench = computed(() => route.path.startsWith("/结算模板工作台"));
const rows = ref<SettlementTemplateReadModel[]>([]);
const keyword = ref("");
const loading = ref(false);
const message = ref("");
const isMobile = useCompactViewport();
const tablePrefs = useTablePreferences<SettlementTemplateReadModel>({
  pageId: "settlement-template-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: SETTLEMENT_TEMPLATE_LIST_COLUMNS,
  defaultSort: DEFAULT_SETTLEMENT_TEMPLATE_SORT
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_SETTLEMENT_TEMPLATE_SORT };

const filteredRows = computed(() => filterSettlementTemplates(rows.value, keyword.value));
const sortedRows = computed(() => sortSettlementTemplates(filteredRows.value, tablePrefs.sort.value));

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSettlementTemplateSort(
    parseSettlementTemplateSortContext(context),
    lastEffectiveSort,
    DEFAULT_SETTLEMENT_TEMPLATE_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_SETTLEMENT_TEMPLATE_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_SETTLEMENT_TEMPLATE_SORT };
}

function latestVersion(template: SettlementTemplateReadModel): SettlementTemplateVersionReadModel | null {
  return template.versions[0] ?? null;
}

function compatibilitySummary(template: SettlementTemplateReadModel) {
  return settlementTemplateCompatibilitySummary(latestVersion(template));
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatBeijingDateTime(date, { seconds: true });
}

function templatePath(template: SettlementTemplateReadModel) {
  return `${isWorkbench.value ? "/结算模板工作台" : "/结算模板库"}/${encodeURIComponent(template.id)}`;
}

watch(isWorkbench, async (workbench, _previous, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  loading.value = true;
  message.value = "";
  rows.value = [];
  try {
    const templates = await (workbench ? listWorkbenchTemplates(true) : listSettlementTemplates());
    if (active) rows.value = templates;
  } catch (error) {
    if (active) message.value = formatUnknownApiError(error, "加载结算模板失败，请刷新后重试。");
  } finally {
    if (active) loading.value = false;
  }
}, { immediate: true });
</script>

<style scoped>
.template-list-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.template-ledger-card { overflow: hidden; }
.template-ledger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}
.template-ledger-head__title { font-size: 14px; font-weight: 600; color: var(--jg-color-text-primary); }
.template-ledger-head__count { font-size: 12px; color: var(--jg-color-text-secondary); font-variant-numeric: tabular-nums; }

.template-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.template-search-input {
  flex: 1 1 280px;
  max-width: 420px;
}

.name-cell span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.name-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.name-cell strong {
  overflow-wrap: anywhere;
}

.template-link {
  color: var(--jg-color-brand);
}

.templates-cards {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  padding: 12px 16px;
  overflow-wrap: anywhere;
}

.templates-cards h2 {
  margin: 0;
  font-size: var(--jg-font-size-body);
}

.templates-cards .template-link {
  justify-self: start;
  padding-block: var(--jg-space-xs);
}
</style>
