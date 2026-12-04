<template>
  <section class="template-versions-page jg-responsive-ledger">
    <BusinessPageHeader
      :title="isLegacyCreateLink ? '结算版本参考' : detail?.template.name ?? '结算模板版本'"
      :description="isLegacyCreateLink ? undefined : detail?.template.code ?? '查看已发布结算模板'"
    >
      <template #actions>
        <t-button
          variant="outline"
          @click="router.push('/结算模板库')"
        >
          返回模板库
        </t-button>
        <t-button
          v-if="!isLegacyCreateLink"
          variant="outline"
          :loading="loading"
          @click="loadDetail"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>
    <t-alert
      v-if="isLegacyCreateLink"
      theme="info"
      title="首次上线期间不开放新建结算模板。"
      message="可从结算模板库查看已发布版本。"
    />
    <template v-else>
      <t-alert
        theme="info"
        title="上线准备期间暂为只读"
        message="本页提供已发布版本的兼容范围、检查结果和样张留存状态。"
      />
      <t-alert
        v-if="message"
        theme="error"
        :message="message"
      />
      <div class="versions-table jg-table-region jg-table-region--standard">
        <t-table
          row-key="id"
          :columns="columns"
          :data="publishedVersions"
          :loading="loading"
          :horizontal-scroll-affixed-bottom="true"
          empty="暂无已发布结算模板版本"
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
            {{ compatibilitySummary(row) }}
          </template>
          <template #inspection="{ row }">
            {{ inspectionSummary(row) }}
          </template>
          <template #preview="{ row }">
            {{ previewSummary(row) }}
          </template>
          <template #publishedAt="{ row }">
            {{ formatDateTime(row.publishedAt) }}
          </template>
        </t-table>
      </div>
      <div
        class="versions-cards"
        :aria-busy="loading"
      >
        <t-loading
          v-if="loading"
          text="正在读取版本…"
        />
        <t-empty
          v-else-if="!publishedVersions.length && !message"
          description="暂无已发布结算模板版本"
        />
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
            <dt>兼容范围</dt>
            <dd>{{ compatibilitySummary(version) }}</dd>
            <dt>检查事实</dt>
            <dd>{{ inspectionSummary(version) }}</dd>
            <dt>样张事实</dt>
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
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import {
  getSettlementTemplate,
  type SettlementTemplateDetailReadModel,
  type SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";

const route = useRoute();
const router = useRouter();
const isLegacyCreateLink = computed(() => !route.params.templateId || route.params.templateId === "new");
const detail = ref<SettlementTemplateDetailReadModel | null>(null);
const loading = ref(false);
const message = ref("");
const publishedVersions = computed(() =>
  (detail.value?.versions ?? []).filter((version) => version.status === "published")
);
const columns = [
  { colKey: "versionNo", title: "版本", width: 90 },
  { colKey: "status", title: "状态", width: 100 },
  { colKey: "compatibility", title: "兼容范围", minWidth: 280 },
  { colKey: "inspection", title: "检查事实", minWidth: 160 },
  { colKey: "preview", title: "样张事实", minWidth: 180 },
  { colKey: "publishedAt", title: "发布时间", width: 180 }
];

function compatibilitySummary(version: SettlementTemplateVersionReadModel) {
  const types = version.compatibleContractTypeKeys.length || "全部";
  const roles = version.compatibleAmountRoles.length || "全部";
  const pricing = version.compatiblePricingModes.length || "全部";
  return `合同类型 ${types} · 金额角色 ${roles} · 计价模式 ${pricing}`;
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
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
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
    color: var(--jg-text-muted);
  }

  .versions-cards dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
}
</style>
