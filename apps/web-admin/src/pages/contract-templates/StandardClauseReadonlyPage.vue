<template>
  <section class="template-reading-page jg-responsive-ledger">
    <JgPageHeader
      title="标准条款库"
      description="查看合同可使用的已发布标准条款。"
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
      :has-results="clauses.length > 0"
      :empty-text="message ? '' : '暂无已发布标准条款'"
    >
      <template #table>
        <div class="jg-table-region jg-table-region--standard">
          <JgLedgerTable
            row-key="standardClauseVersionId"
            size="small"
            scroll-mode="viewport"
            :preferences="tablePrefs"
            :data="sortedClauses"
            :loading="loading"
            empty="暂无已发布标准条款"
          >
            <template #category="{ row }">
              {{ sanitizeLedgerDisplayText(row.category, "—") }}
            </template>
            <template #versionNo="{ row }">
              V{{ row.versionNo }}
            </template>
            <template #content="{ row }">
              <JgLedgerSummaryCell
                :text="contentText(row.content)"
                empty-text="暂无内容"
              />
            </template>
          </JgLedgerTable>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="clause in sortedClauses"
          :key="clause.standardClauseVersionId"
          :title="clause.name"
          bordered
        >
          <template #actions>
            <t-tag variant="light">
              V{{ clause.versionNo }}
            </t-tag>
          </template>
          <dl>
            <dt>条款编码</dt>
            <dd>{{ clause.code }}</dd>
            <dt>分类</dt>
            <dd>{{ sanitizeLedgerDisplayText(clause.category, "—") }}</dd>
            <dt>条款标题</dt>
            <dd>{{ clause.title }}</dd>
          </dl>
          <p class="clause-content">
            {{ contentText(clause.content) }}
          </p>
        </t-card>
      </template>
    </TemplateReadingResults>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import TemplateReadingResults from "./TemplateReadingResults.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useRouter } from "vue-router";
import { computed, onMounted, ref } from "vue";
import {
  listPublishedStandardClauses,
  type PublishedStandardClause
} from "../../api/contract-workbench.api";
import {
  STANDARD_CLAUSE_READONLY_COLUMNS,
  sortStandardClauseRows
} from "./contract-template-readonly-ledger.config";

const router = useRouter();
const auth = useAuthStore();
const clauses = ref<PublishedStandardClause[]>([]);
const loading = ref(false);
const message = ref("");
const tablePrefs = useTablePreferences<PublishedStandardClause>({
  pageId: "standard-clause-readonly",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: STANDARD_CLAUSE_READONLY_COLUMNS
});
const sortedClauses = computed(() =>
  sortStandardClauseRows(clauses.value, tablePrefs.sort.value)
);

function contentText(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "text" in value) {
    const text = (value as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return "条款内容已结构化留存";
}

async function loadClauses() {
  loading.value = true;
  message.value = "";
  try {
    clauses.value = await listPublishedStandardClauses();
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载标准条款失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadClauses());
</script>

<style scoped>
.template-reading-page {
  display: grid;
  gap: var(--jg-space-lg);
}

.clause-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
