<template>
  <section class="template-reading-page jg-responsive-ledger">
    <JgPageHeader
      title="合同业务场景"
      description="查看业务场景及其已发布模板映射。"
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
      :has-results="scenarios.length > 0"
      :empty-text="message ? '' : '暂无业务场景'"
    >
      <template #table>
        <div class="jg-table-region jg-table-region--standard">
          <JgLedgerTable
            row-key="id"
            size="small"
            :preferences="tablePrefs"
            :data="sortedScenarios"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无业务场景"
          >
            <template #description="{ row }">
              <JgLedgerSummaryCell :text="row.description" />
            </template>
            <template #active="{ row }">
              <t-tag
                :theme="row.active ? 'success' : 'default'"
                variant="light"
              >
                {{ row.active ? "启用" : "停用" }}
              </t-tag>
            </template>
            <template #mappings="{ row }">
              <JgLedgerSummaryCell
                :text="mappingsSummaryText(row)"
                empty-text="暂无映射"
              />
            </template>
          </JgLedgerTable>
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
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useRouter } from "vue-router";
import { computed, onMounted, ref } from "vue";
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
import {
  buildContractScenarioReadonlyColumns,
  sortContractScenarioRows
} from "./contract-template-readonly-ledger.config";

const router = useRouter();
const auth = useAuthStore();
const scenarios = ref<ContractScenarioGovernanceRow[]>([]);
const templates = ref<PublishedContractTemplateReadModel[]>([]);
const loading = ref(false);
const message = ref("");
const tablePrefs = useTablePreferences<ContractScenarioGovernanceRow>({
  pageId: "contract-scenario-readonly",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: buildContractScenarioReadonlyColumns<ContractScenarioGovernanceRow>()
});
const sortedScenarios = computed(() =>
  sortContractScenarioRows(scenarios.value, tablePrefs.sort.value)
);

function templateLabel(versionId: string) {
  const template = templates.value.find((item) => item.versionId === versionId);
  return template ? `${template.name} V${template.versionNo}` : "非当前发布版本";
}

function mappingLabel(mapping: ContractScenarioGovernanceRow["mappings"][number]) {
  return `${templateLabel(mapping.businessTemplateVersionId)} · ${contractTypeLabel(mapping.contractTypeKey)} · ${mapping.active ? "启用" : "停用"}`;
}

function mappingsSummaryText(scenario: ContractScenarioGovernanceRow) {
  return scenario.mappings.map((mapping) => mappingLabel(mapping)).join("\n");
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
