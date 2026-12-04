<template>
  <section class="template-reading-page jg-responsive-ledger">
    <BusinessPageHeader
      title="合同业务场景"
      description="查看业务场景及其已发布模板映射。"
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
          @click="loadGovernance"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>
    <t-alert
      theme="info"
      title="上线准备期间暂为只读"
      message="场景与映射只读；新增、编辑、启停和映射调整入口暂不开放，合同仅使用已发布模板。"
    />
    <t-alert
      v-if="message"
      theme="error"
      :message="message"
    />
    <TemplateReadingResults
      :loading="loading"
      :has-results="scenarios.length > 0"
      :empty-text="message ? '' : '暂无业务场景'"
    >
      <template #table>
        <div class="jg-table-region jg-table-region--standard">
          <t-table
            row-key="id"
            :columns="columns"
            :data="scenarios"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无业务场景"
          >
            <template #active="{ row }">
              <t-tag
                :theme="row.active ? 'success' : 'default'"
                variant="light"
              >
                {{ row.active ? "启用" : "停用" }}
              </t-tag>
            </template>
            <template #mappings="{ row }">
              <div
                v-for="mapping in row.mappings"
                :key="mapping.id"
                class="mapping-line"
              >
                {{ mappingLabel(mapping) }}
              </div>
              <span v-if="!row.mappings.length">暂无映射</span>
            </template>
          </t-table>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="scenario in scenarios"
          :key="scenario.id"
          :title="scenario.name"
          bordered
        >
          <template #actions>
            <t-tag
              :theme="scenario.active ? 'success' : 'default'"
              variant="light"
            >
              {{ scenario.active ? "启用" : "停用" }}
            </t-tag>
          </template>
          <dl>
            <dt>场景编码</dt>
            <dd>{{ scenario.code }}</dd>
            <template v-if="scenario.description">
              <dt>说明</dt>
              <dd>{{ scenario.description }}</dd>
            </template>
            <dt>模板映射</dt>
            <dd>
              <div
                v-for="mapping in scenario.mappings"
                :key="mapping.id"
                class="mapping-line"
              >
                {{ mappingLabel(mapping) }}
              </div>
              <span v-if="!scenario.mappings.length">暂无映射</span>
            </dd>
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
import { useRouter } from "vue-router";
import { onMounted, ref } from "vue";
import { listContractScenarioGovernance } from "../../api/contract-scenario.api";
import {
  listPublishedContractTemplates,
  type PublishedContractTemplateReadModel
} from "../../api/contract-workbench.api";
import { contractTypeLabel } from "../contracts/contract-labels";
import {
  normalizeContractScenarioGovernance,
  type ContractScenarioGovernanceRow
} from "../contracts/contract-scenario.state";
import { normalizePublishedContractTemplates } from "./contract-template.config";

const router = useRouter();
const scenarios = ref<ContractScenarioGovernanceRow[]>([]);
const templates = ref<PublishedContractTemplateReadModel[]>([]);
const loading = ref(false);
const message = ref("");
const columns = [
  { colKey: "code", title: "场景编码", width: 170 },
  { colKey: "name", title: "场景名称", minWidth: 180 },
  { colKey: "description", title: "说明", minWidth: 220 },
  { colKey: "active", title: "状态", width: 100 },
  { colKey: "mappings", title: "已发布模板映射", minWidth: 360 }
];

function templateLabel(versionId: string) {
  const template = templates.value.find((item) => item.versionId === versionId);
  return template ? `${template.name} V${template.versionNo}` : "非当前发布版本";
}

function mappingLabel(mapping: ContractScenarioGovernanceRow["mappings"][number]) {
  return `${templateLabel(mapping.businessTemplateVersionId)} · ${contractTypeLabel(mapping.contractTypeKey)} · ${mapping.active ? "启用" : "停用"}`;
}

async function loadGovernance() {
  loading.value = true;
  message.value = "";
  try {
    const [governance, published] = await Promise.all([
      listContractScenarioGovernance(),
      listPublishedContractTemplates()
    ]);
    scenarios.value = normalizeContractScenarioGovernance(governance);
    templates.value = normalizePublishedContractTemplates(published);
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合同业务场景失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadGovernance());
</script>

<style scoped>
.template-reading-page {
  display: grid;
  gap: var(--jg-space-lg);
}

.mapping-line + .mapping-line {
  margin-top: var(--jg-space-xs);
}
</style>
