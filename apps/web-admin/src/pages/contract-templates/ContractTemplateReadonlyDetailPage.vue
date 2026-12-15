<template>
  <section class="template-reading-page jg-responsive-ledger">
    <JgPageHeader
      :title="detail?.template.name ?? '合同模板版本'"
      :description="detail ? `${detail.template.code} · ${contractTypeLabel(detail.template.contractTypeKey)}` : '查看已发布模板版本。'"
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

    <TemplateReadingResults
      :loading="loading"
      :has-results="publishedVersions.length > 0"
      :empty-text="message ? '' : '暂无已发布版本'"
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
            empty="暂无已发布版本"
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
            <template #schema="{ row }">
              字段 {{ row.schema.fields.length }} · 清单 {{ row.schema.bills.length }} · 条款 {{ row.schema.clauses.length }} · 附件 {{ row.schema.attachments.length }}
            </template>
            <template #changeSummary="{ row }">
              <JgLedgerSummaryCell :text="row.changeSummary" />
            </template>
            <template #publishedAt="{ row }">
              {{ formatDateTime(row.publishedAt) }}
            </template>
          </JgLedgerTable>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="version in publishedVersions"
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
            <dt>字段</dt>
            <dd>{{ version.schema.fields.length }} 项</dd>
            <dt>清单</dt>
            <dd>{{ version.schema.bills.length }} 项</dd>
            <dt>条款</dt>
            <dd>{{ version.schema.clauses.length }} 项</dd>
            <dt>附件</dt>
            <dd>{{ version.schema.attachments.length }} 项</dd>
            <dt>发布说明</dt>
            <dd>{{ version.changeSummary || "—" }}</dd>
            <dt>发布时间</dt>
            <dd>{{ formatDateTime(version.publishedAt) }}</dd>
          </dl>
        </t-card>
      </template>
    </TemplateReadingResults>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import TemplateReadingResults from "./TemplateReadingResults.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { TableSort } from "tdesign-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  getContractTemplate,
  type ContractTemplateDetailReadModel,
  type ContractTemplateVersionReadModel
} from "../../api/contract-workbench.api";
import { contractTypeLabel } from "../contracts/contract-labels";
import { formatBeijingDateTime } from "../../lib/date-display";
import {
  CONTRACT_TEMPLATE_DETAIL_READONLY_COLUMNS,
  DEFAULT_TEMPLATE_VERSION_SORT,
  parseReadonlyTemplateSortContext,
  resolveNextTemplateVersionSort,
  sortContractTemplateDetailVersions
} from "./contract-template-readonly-ledger.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const detail = ref<ContractTemplateDetailReadModel | null>(null);
const loading = ref(false);
const message = ref("");
const publishedVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published")
);
const tablePrefs = useTablePreferences<ContractTemplateVersionReadModel>({
  pageId: "contract-template-readonly-detail",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: CONTRACT_TEMPLATE_DETAIL_READONLY_COLUMNS,
  defaultSort: DEFAULT_TEMPLATE_VERSION_SORT
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_TEMPLATE_VERSION_SORT };
const sortedVersions = computed(() =>
  sortContractTemplateDetailVersions(publishedVersions.value, tablePrefs.sort.value)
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

function formatDateTime(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatBeijingDateTime(date, { seconds: true });
}

async function loadDetail() {
  const templateId = String(route.params.templateId ?? "");
  if (!templateId || templateId === "new") {
    message.value = "首次上线期间不开放新建合同模板。";
    return;
  }
  loading.value = true;
  message.value = "";
  try {
    detail.value = await getContractTemplate(templateId, true);
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合同模板失败。");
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
</style>
