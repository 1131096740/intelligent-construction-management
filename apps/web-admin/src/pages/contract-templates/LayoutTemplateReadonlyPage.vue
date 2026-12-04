<template>
  <section class="template-reading-page jg-responsive-ledger">
    <BusinessPageHeader
      :title="detail?.template.name ?? '合同版式模板'"
      :description="detail ? contractTypeLabel(detail.template.contractTypeKey) : '查看已发布版式版本。'"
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
      message="仅展示已发布版式及其历史样张；源文件上传、编辑、检查、样张生成、提交、发布、克隆和停用入口暂不开放。"
    />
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
          <t-table
            row-key="id"
            :columns="columns"
            :data="visibleVersions"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无已发布版式"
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
          </t-table>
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
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  getLayoutTemplate,
  type LayoutTemplateDetailReadModel
} from "../../api/contract-workbench.api";
import PrivatePdfActions from "../../components/files/PrivatePdfActions.vue";
import { contractTypeLabel, templateStatusLabel } from "../contracts/contract-labels";

const router = useRouter();
const route = useRoute();
const detail = ref<LayoutTemplateDetailReadModel | null>(null);
const loading = ref(false);
const message = ref("");
const showHistory = ref(false);
const visibleVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published" ||
    (showHistory.value && ["stopped", "revoked"].includes(version.status)))
);
const columns = [
  { colKey: "versionNo", title: "版本", width: 90 },
  { colKey: "status", title: "状态", width: 100 },
  { colKey: "inspection", title: "文档检查", minWidth: 180 },
  { colKey: "preview", title: "样张事实", minWidth: 160 },
  { colKey: "updatedAt", title: "更新时间", width: 180 }
];

function formatDateTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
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
