<template>
  <section class="template-reading-page jg-responsive-ledger">
    <BusinessPageHeader
      title="标准条款库"
      description="查看合同可使用的已发布标准条款。"
    >
      <template #actions>
        <t-button
          variant="outline"
          @click="router.push('/合同模板库')"
        >
          返回模板库
        </t-button>
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadClauses"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>
    <t-alert
      theme="info"
      title="上线准备期间暂为只读"
      message="仅展示已发布条款；创建、编辑、提交、发布和草稿处置入口暂不开放。"
    />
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
          <t-table
            row-key="standardClauseVersionId"
            :columns="columns"
            :data="clauses"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无已发布标准条款"
          >
            <template #versionNo="{ row }">
              V{{ row.versionNo }}
            </template>
            <template #content="{ row }">
              <div class="clause-content">
                {{ contentText(row.content) }}
              </div>
            </template>
          </t-table>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="clause in clauses"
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
            <dd>{{ clause.category }}</dd>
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
import TemplateReadingResults from "./TemplateReadingResults.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { useRouter } from "vue-router";
import { onMounted, ref } from "vue";
import {
  listPublishedStandardClauses,
  type PublishedStandardClause
} from "../../api/contract-workbench.api";

const router = useRouter();
const clauses = ref<PublishedStandardClause[]>([]);
const loading = ref(false);
const message = ref("");
const columns = [
  { colKey: "code", title: "条款编码", width: 150 },
  { colKey: "name", title: "条款名称", minWidth: 180 },
  { colKey: "category", title: "分类", width: 130 },
  { colKey: "versionNo", title: "发布版本", width: 110 },
  { colKey: "title", title: "条款标题", minWidth: 180 },
  { colKey: "content", title: "条款内容", minWidth: 280 }
];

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
