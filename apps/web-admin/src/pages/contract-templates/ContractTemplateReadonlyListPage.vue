<template>
  <section class="template-library jg-responsive-ledger">
    <BusinessPageHeader title="合同模板库">
      <template #actions>
        <t-button
          v-if="canMaintainTemplates"
          theme="primary"
          size="small"
          @click="router.push('/合同模板库/主管维护')"
        >
          维护合同模板
        </t-button>
      </template>
    </BusinessPageHeader>

    <section
      class="jg-ledger-card template-ledger"
      aria-label="已发布合同模板"
    >
      <div class="jg-ledger-card__tabs template-ledger__head">
        <h2>已发布模板</h2>
        <span class="template-ledger__count">共 {{ filteredTemplates.length }} 套</span>
      </div>
      <div class="jg-ledger-card__toolbar template-ledger__toolbar">
        <t-input
          v-model="keyword"
          class="template-ledger__search"
          clearable
          placeholder="搜索模板名称、合同类型或编码"
        />
        <t-select
          v-model="selectedType"
          class="template-ledger__type"
          clearable
          placeholder="全部合同类型"
          :options="contractTypeFilterOptions"
        />
        <t-button
          v-if="keyword.trim() || selectedType"
          variant="text"
          size="small"
          @click="keyword = ''; selectedType = ''"
        >
          重置
        </t-button>
      </div>

      <div class="template-ledger__body">
        <JgResultState
          :has-results="filteredTemplates.length > 0"
          :loading="loading"
          :error="message"
          :empty-title="keyword.trim() || selectedType ? '没有匹配的合同模板' : '暂无已发布业务模板'"
          empty-description=""
          @retry="loadTemplates"
        >
          <ul class="template-rows">
            <li
              v-for="template in filteredTemplates"
              :key="template.id"
              class="template-row"
            >
              <div class="template-row__main">
                <div class="template-row__title">
                  <strong>{{ template.name }}</strong>
                  <t-tag
                    size="small"
                    theme="success"
                    variant="light"
                  >
                    V{{ template.versionNo }} · 已发布
                  </t-tag>
                </div>
                <div class="template-row__meta">
                  <span>{{ contractTypeLabel(template.contractTypeKey) }}</span>
                  <span
                    v-if="template.businessCode"
                    class="jg-mono-code"
                  >{{ template.businessCode }}</span>
                </div>
              </div>
              <div class="template-card-actions">
                <t-button
                  variant="text"
                  size="small"
                  @click="openPreview(template)"
                >
                  查看模板内容
                </t-button>
                <t-button
                  theme="primary"
                  variant="text"
                  size="small"
                  @click="useTemplate(template)"
                >
                  前往新建合同
                </t-button>
              </div>
            </li>
          </ul>
        </JgResultState>
      </div>

      <div
        v-if="filteredTemplates.length"
        class="jg-ledger-card__footer"
      >
        <span>共 {{ filteredTemplates.length }} 套已发布模板</span>
      </div>
    </section>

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
import { contractTypeLabel } from "../contracts/contract-labels";
import { normalizePublishedContractTemplates } from "./contract-template.config";

import { useAuthStore } from "../../auth/auth.store";
import { canMaintainContractTemplates } from "./template-permissions";
const router = useRouter();
const auth = useAuthStore();
const canMaintainTemplates = computed(() => canMaintainContractTemplates(auth.user?.roleKeys));
const templates = ref<PublishedContractTemplateReadModel[]>([]);
const loading = ref(false);
const message = ref("");
const keyword = ref("");
const selectedType = ref("");
const previewVisible = ref(false);
const selectedPreview = ref<PublishedContractTemplateReadModel | null>(null);

const contractTypeFilterOptions = computed(() => {
  const keys = Array.from(new Set(templates.value.map(item => item.contractTypeKey)));
  return keys.map(key => ({ label: contractTypeLabel(key), value: key }));
});

const filteredTemplates = computed(() => {
  const query = keyword.value.trim().toLowerCase();
  return templates.value.filter(item => {
    if (selectedType.value && item.contractTypeKey !== selectedType.value) return false;
    if (!query) return true;
    return [item.name, contractTypeLabel(item.contractTypeKey), item.businessCode]
      .some(value => value?.toLowerCase().includes(query));
  });
});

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
  gap: var(--jg-space-md);
}

.template-ledger {
  min-width: 0;
}

.template-ledger__head {
  min-height: 44px;
}

.template-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.template-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.template-ledger__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.template-ledger__search {
  flex: 1;
  min-width: 220px;
  max-width: 340px;
}

.template-ledger__type {
  width: 200px;
}

.template-rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.template-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.template-row:last-child {
  border-bottom: 0;
}

.template-row:hover {
  background: var(--jg-color-bg-muted);
}

.template-row__main {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.template-row__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.template-row__title strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.template-row__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.template-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-shrink: 0;
}

@container jg-page (max-width: 680px) {
  .template-ledger__toolbar {
    display: grid;
    grid-template-columns: 1fr;
  }

  .template-ledger__search,
  .template-ledger__type {
    width: 100%;
    max-width: none;
    min-width: 0;
  }

  .template-row {
    flex-direction: column;
    align-items: flex-start;
  }

  .template-card-actions {
    width: 100%;
    justify-content: flex-end;
    padding-top: var(--jg-space-xs);
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  }
}
</style>
