<template>
  <section class="template-library jg-responsive-ledger">
    <BusinessPageHeader
      title="合同模板库"
      description="浏览已发布模板。新建合同时，先保存基础草稿，再选择模板。"
    >
      <template #actions>
        <t-button
          v-if="canMaintainTemplates"
          variant="outline"
          @click="router.push('/合同模板库/主管维护')"
        >
          维护合同模板
        </t-button>
        <t-button
          v-if="canManageRichTemplates"
          variant="outline"
          @click="studioVisible = true"
        >
          合同正文模板
        </t-button>
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadTemplates"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>

    <JgResultState
      :has-results="templates.length > 0"
      :loading="loading"
      :error="message"
      empty-title="暂无已发布业务模板"
      empty-description=""
      @retry="loadTemplates"
    >
      <div class="template-grid">
        <t-card
          v-for="template in templates"
          :key="template.id"
          :bordered="true"
          class="template-card"
        >
          <template #title>
            {{ template.name }}
          </template>
          <t-space
            size="small"
            break-line
          >
            <t-tag
              theme="success"
              variant="light"
            >
              V{{ template.versionNo }} · 已发布
            </t-tag>
            <t-tag variant="light">
              {{ contractTypeLabel(template.contractTypeKey) }}
            </t-tag>
            <t-tag
              v-if="template.businessCode"
              theme="primary"
              variant="light"
            >
              {{ template.businessCode }}
            </t-tag>
          </t-space>
          <div class="template-card-actions">
            <t-button
              variant="outline"
              @click="openPreview(template)"
            >
              查看模板内容
            </t-button>
            <t-button
              theme="primary"
              @click="useTemplate(template)"
            >
              前往新建合同
            </t-button>
          </div>
        </t-card>
      </div>
    </JgResultState>

    <ContractRichTemplateStudioPanel
      v-if="canManageRichTemplates"
      :visible="studioVisible"
      @close="studioVisible = false"
    />
    <ContractTemplateUsagePreviewDrawer
      :visible="previewVisible"
      :template="selectedPreview"
      :allow-use="true"
      @close="closePreview"
      @use="useTemplate"
    />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import {
  listPublishedContractTemplates,
  type PublishedContractTemplateReadModel
} from "../../api/contract-workbench.api";
import ContractTemplateUsagePreviewDrawer from "../../components/ContractTemplateUsagePreviewDrawer.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import ContractRichTemplateStudioPanel from "./ContractRichTemplateStudioPanel.vue";
import { contractTypeLabel } from "../contracts/contract-labels";
import { normalizePublishedContractTemplates } from "./contract-template.config";

import { useAuthStore } from "../../auth/auth.store";
import { canMaintainContractTemplates } from "./template-permissions";
const router = useRouter();
const auth = useAuthStore();
const canMaintainTemplates = computed(() => canMaintainContractTemplates(auth.user?.roleKeys));
const canManageRichTemplates = computed(() =>
  auth.user?.globalRoleKeys.some(role => role === "contract_director" || role === "super_admin") ?? false
);
const studioVisible = ref(false);
const templates = ref<PublishedContractTemplateReadModel[]>([]);
const loading = ref(false);
const message = ref("");
const previewVisible = ref(false);
const selectedPreview = ref<PublishedContractTemplateReadModel | null>(null);

function openPreview(template: PublishedContractTemplateReadModel) {
  selectedPreview.value = template;
  previewVisible.value = true;
}

function closePreview() {
  previewVisible.value = false;
  selectedPreview.value = null;
}

function useTemplate(template: PublishedContractTemplateReadModel) {
  closePreview();
  void router.push({
    path: "/合同工作台/新建",
    query: {
      contractType: template.contractTypeKey,
      templateVersionId: template.versionId
    }
  });
}

async function loadTemplates() {
  loading.value = true;
  message.value = "";
  try {
    templates.value = normalizePublishedContractTemplates(
      await listPublishedContractTemplates()
    );
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合同模板失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadTemplates());
</script>

<style scoped>
.template-library {
  display: grid;
  gap: var(--jg-space-lg);
}

.template-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--jg-layout-card-min-width)), 1fr));
  gap: var(--jg-space-md);
}

.template-card {
  min-width: 0;
  overflow-wrap: anywhere;
}

.template-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}
</style>
