<template>
  <section class="template-versions-page jg-responsive-ledger">
    <JgPageHeader
      :title="isLegacyCreateLink ? '结算版本参考' : detail?.template.name ?? '结算模板版本'"
      :description="isLegacyCreateLink ? undefined : detail?.template.code ?? '查看已发布结算模板'"
    >
      <template #actions>
        <t-tag
          size="small"
          variant="light"
        >
          只读查阅
        </t-tag>
        <t-button
          variant="outline"
          size="small"
          @click="router.push('/结算模板库')"
        >
          返回模板库
        </t-button>
      </template>
    </JgPageHeader>
    <t-alert
      v-if="isLegacyCreateLink"
      theme="info"
      title="请前往结算模板工作台新建"
      message="可从结算模板库查看已发布版本，或前往结算模板工作台创建草稿。"
    />
    <template v-else>
      <t-alert
        v-if="message"
        theme="error"
        :message="message"
      />
      <div class="versions-search-bar">
        <t-input
          v-model="keyword"
          class="versions-search-input"
          size="small"
          clearable
          aria-label="搜索结算模板版本"
          placeholder="搜索版本号、兼容范围、检查或样张状态"
        />
      </div>
      <div class="versions-table jg-table-region jg-table-region--standard">
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="tablePrefs"
          :data="sortedVersions"
          :loading="loading"
          :empty="keyword.trim() ? '未找到匹配的结算模板版本' : '暂无已发布结算模板版本'"
          @sort-change="onSortChange"
          @reset-preferences="onResetPreferences"
        >
          <template #versionNo="{ row }">
            V{{ row.versionNo }}
          </template>
          <template #status>
            <t-tag
              theme="success"
              variant="light"
            >
              已发布
            </t-tag>
          </template>
          <template #compatibility="{ row }">
            <JgLedgerSummaryCell :text="compatibilitySummary(row)" />
          </template>
          <template #inspection="{ row }">
            {{ inspectionSummary(row) }}
          </template>
          <template #preview="{ row }">
            {{ previewSummary(row) }}
          </template>
          <template #publishedAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.publishedAt) }}</span>
          </template>
        </JgLedgerTable>
      </div>
      <div
        class="versions-cards"
        :aria-busy="loading"
      >
        <t-loading
          v-if="loading"
          :delay="200"
          text="正在读取版本…"
        />
        <t-empty
          v-else-if="!sortedVersions.length && !message"
          :description="keyword.trim() ? '未找到匹配的结算模板版本' : '暂无已发布结算模板版本'"
        />
        <t-card
          v-for="version in sortedVersions"
          :key="version.id"
          :title="`V${version.versionNo}`"
          bordered
        >
          <template #actions>
            <t-tag
              theme="success"
              variant="light"
            >
              已发布
            </t-tag>
          </template>
          <dl>
            <dt>兼容范围</dt>
            <dd>{{ compatibilitySummary(version) }}</dd>
            <dt>检查结果</dt>
            <dd>{{ inspectionSummary(version) }}</dd>
            <dt>样张预览</dt>
            <dd>{{ previewSummary(version) }}</dd>
            <dt>发布时间</dt>
            <dd>{{ formatDateTime(version.publishedAt) }}</dd>
          </dl>
        </t-card>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { formatBeijingDateTime } from "../../lib/date-display";
import {
  getSettlementTemplate,
  type SettlementTemplateDetailReadModel,
  type SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";
import {
  DEFAULT_SETTLEMENT_VERSION_SORT,
  SETTLEMENT_TEMPLATE_READONLY_COLUMNS,
  filterSettlementTemplateVersions,
  parseSettlementTemplateSortContext,
  resolveNextSettlementTemplateSort,
  settlementTemplateCompatibilitySummary,
  sortSettlementTemplateVersions
} from "./settlement-template-ledger.config";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isLegacyCreateLink = computed(() => !route.params.templateId || route.params.templateId === "new");
const detail = ref<SettlementTemplateDetailReadModel | null>(null);
const keyword = ref("");
const loading = ref(false);
const message = ref("");
const publishedVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published")
);
const tablePrefs = useTablePreferences<SettlementTemplateVersionReadModel>({
  pageId: "settlement-template-readonly-versions",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: SETTLEMENT_TEMPLATE_READONLY_COLUMNS,
  defaultSort: DEFAULT_SETTLEMENT_VERSION_SORT
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_SETTLEMENT_VERSION_SORT };
const filteredVersions = computed(() =>
  filterSettlementTemplateVersions(publishedVersions.value, keyword.value)
);
const sortedVersions = computed(() =>
  sortSettlementTemplateVersions(filteredVersions.value, tablePrefs.sort.value)
);

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSettlementTemplateSort(
    parseSettlementTemplateSortContext(context),
    lastEffectiveSort,
    DEFAULT_SETTLEMENT_VERSION_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_SETTLEMENT_VERSION_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_SETTLEMENT_VERSION_SORT };
}

function compatibilitySummary(version: SettlementTemplateVersionReadModel) {
  return settlementTemplateCompatibilitySummary(version);
}

function inspectionSummary(version: SettlementTemplateVersionReadModel) {
  return version.inspectionReport ? "已留存检查结果" : "未留存检查结果";
}

function previewSummary(version: SettlementTemplateVersionReadModel) {
  return version.hasPreviewXlsx && version.hasPreviewPdf ? "XLSX/PDF 均已留存" : "样张不完整";
}

function formatDateTime(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatBeijingDateTime(date, { seconds: true });
}

async function loadDetail() {
  if (isLegacyCreateLink.value) return;
  const templateId = String(route.params.templateId ?? "");
  loading.value = true;
  message.value = "";
  try {
    detail.value = await getSettlementTemplate(templateId, true);
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载结算模板失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadDetail());
</script>

<style scoped>
.template-versions-page {
  display: grid;
  gap: var(--jg-space-lg);
}

.versions-search-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.versions-search-input {
  flex: 1 1 280px;
  max-width: 420px;
}

.versions-cards {
  display: none;
}

@container jg-page (max-width: 640px) {
  .versions-table {
    display: none;
  }

  .versions-cards {
    display: grid;
    gap: var(--jg-space-md);
    min-width: 0;
  }

  .versions-cards dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--jg-space-sm) var(--jg-space-md);
    margin: 0;
  }

  .versions-cards dt {
    color: var(--jg-color-text-muted);
  }

  .versions-cards dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
}

@media (max-width: 767px) {
  .versions-table {
    display: none;
  }

  .versions-cards {
    display: grid;
    gap: var(--jg-space-md);
    min-width: 0;
  }

  .versions-cards dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--jg-space-sm) var(--jg-space-md);
    margin: 0;
  }

  .versions-cards dt {
    color: var(--jg-color-text-muted);
  }

  .versions-cards dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
}
</style>
