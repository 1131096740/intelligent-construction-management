<template>
  <section class="template-reading-page jg-responsive-ledger">
    <JgPageHeader
      :title="detail?.template.name ?? '合同版式模板'"
      :description="detail ? contractTypeLabel(detail.template.contractTypeKey) : '查看已发布版式版本。'"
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
          @click="router.push('/合同模板库')"
        >
          返回模板库
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="message"
      theme="error"
      :message="message"
    />

    <t-checkbox v-model="showHistory">
      显示历史已发布版本
    </t-checkbox>

    <TemplateReadingResults
      :loading="loading"
      :has-results="visibleVersions.length > 0"
      :empty-text="message ? '' : '暂无已发布版式'"
    >
      <template #table>
        <div class="jg-table-region jg-table-region--standard">
          <JgLedgerTable
            row-key="id"
            size="small"
            :preferences="tablePrefs"
            :data="sortedVersions"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无已发布版式"
            @sort-change="onSortChange"
            @reset-preferences="onResetPreferences"
          >
            <template #versionNo="{ row }">
              V{{ row.versionNo }}
            </template>
            <template #status="{ row }">
              <t-tag
                :theme="row.status === 'published' ? 'success' : 'default'"
                variant="light"
              >
                {{ templateStatusLabel(row.status) }}
              </t-tag>
            </template>
            <template #inspection="{ row }">
              {{ row.inspectionReport ? "已留存检查结果" : "未留存检查结果" }}
            </template>
            <template #preview="{ row }">
              <PrivatePdfActions
                v-if="row.previewPdfFileId"
                :file-id="row.previewPdfFileId"
              />
              <span v-else>无样张</span>
            </template>
            <template #updatedAt="{ row }">
              {{ formatDateTime(row.updatedAt) }}
            </template>
          </JgLedgerTable>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="version in visibleVersions"
          :key="version.id"
          :title="`V${version.versionNo}`"
          bordered
        >
          <template #actions>
            <t-tag
              :theme="version.status === 'published' ? 'success' : 'default'"
              variant="light"
            >
              {{ templateStatusLabel(version.status) }}
            </t-tag>
          </template>
          <dl>
            <dt>文档检查</dt>
            <dd>{{ version.inspectionReport ? "已留存检查结果" : "未留存检查结果" }}</dd>
            <dt>更新时间</dt>
            <dd>{{ formatDateTime(version.updatedAt) }}</dd>
          </dl>
          <div class="sample-actions">
            <PrivatePdfActions
              v-if="version.previewPdfFileId"
              :file-id="version.previewPdfFileId"
            />
            <span v-else>无样张</span>
          </div>
        </t-card>
      </template>
    </TemplateReadingResults>
  </section>
</template>

<script setup lang="ts">
import TemplateReadingResults from "./TemplateReadingResults.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { TableSort } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  getLayoutTemplate,
  type LayoutTemplateDetailReadModel,
  type LayoutTemplateVersionReadModel
} from "../../api/contract-workbench.api";
import PrivatePdfActions from "../../components/files/PrivatePdfActions.vue";
import { contractTypeLabel, templateStatusLabel } from "../contracts/contract-labels";
import {
  DEFAULT_TEMPLATE_VERSION_SORT,
  LAYOUT_TEMPLATE_READONLY_COLUMNS,
  parseReadonlyTemplateSortContext,
  resolveNextTemplateVersionSort,
  sortLayoutTemplateVersions
} from "./contract-template-readonly-ledger.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const detail = ref<LayoutTemplateDetailReadModel | null>(null);
const loading = ref(false);
const message = ref("");
const showHistory = ref(false);
const visibleVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published" ||
    (showHistory.value && ["stopped", "revoked"].includes(version.status)))
);
const tablePrefs = useTablePreferences<LayoutTemplateVersionReadModel>({
  pageId: "layout-template-readonly",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: LAYOUT_TEMPLATE_READONLY_COLUMNS,
  defaultSort: DEFAULT_TEMPLATE_VERSION_SORT
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_TEMPLATE_VERSION_SORT };
const sortedVersions = computed(() =>
  sortLayoutTemplateVersions(visibleVersions.value, tablePrefs.sort.value)
);

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextTemplateVersionSort(
    parseReadonlyTemplateSortContext(context),
    lastEffectiveSort
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_TEMPLATE_VERSION_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_TEMPLATE_VERSION_SORT };
}

function formatDateTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatBeijingDateTime(date, { seconds: true });
}

async function loadDetail() {
  const templateId = String(route.params.layoutTemplateId ?? "");
  if (!templateId || templateId === "new") {
    message.value = "首次上线期间不开放新建合同版式。";
    return;
  }
  loading.value = true;
  message.value = "";
  try {
    detail.value = await getLayoutTemplate(templateId, true);
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合同版式失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadDetail());
</script>

<style scoped>
.template-reading-page {
  display: grid;
  gap: var(--jg-space-lg);
}

.sample-actions {
  margin-top: var(--jg-space-md);
}
</style>
