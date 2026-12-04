<template>
  <section class="template-reading-page jg-responsive-ledger">
    <BusinessPageHeader
      :title="detail?.template.name ?? '合同模板版本'"
      :description="detail ? `${detail.template.code} · ${contractTypeLabel(detail.template.contractTypeKey)}` : '查看已发布模板版本。'"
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
          @click="loadDetail"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>

    <t-alert
      theme="info"
      title="上线准备期间暂为只读"
      message="仅展示已发布版本；编辑、克隆、提交、发布、停用和草稿处置入口暂不开放。"
    />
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
          <t-table
            row-key="id"
            :columns="columns"
            :data="publishedVersions"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无已发布版本"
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
            <template #publishedAt="{ row }">
              {{ formatDateTime(row.publishedAt) }}
            </template>
          </t-table>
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
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  getContractTemplate,
  type ContractTemplateDetailReadModel
} from "../../api/contract-workbench.api";
import { contractTypeLabel } from "../contracts/contract-labels";

const router = useRouter();
const route = useRoute();
const detail = ref<ContractTemplateDetailReadModel | null>(null);
const loading = ref(false);
const message = ref("");
const publishedVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published")
);
const columns = [
  { colKey: "versionNo", title: "版本", width: 90 },
  { colKey: "status", title: "状态", width: 100 },
  { colKey: "schema", title: "内容摘要", minWidth: 280 },
  { colKey: "changeSummary", title: "发布说明", minWidth: 220 },
  { colKey: "publishedAt", title: "发布时间", width: 180 }
];

function formatDateTime(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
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
