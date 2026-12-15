<template>
  <section class="template-reading-page jg-responsive-ledger">
    <JgPageHeader
      title="合同编号规则"
      description="查看启用中的编号规则。"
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
      :has-results="activeRules.length > 0"
      :empty-text="message ? '' : '暂无启用中的编号规则'"
    >
      <template #table>
        <div class="jg-table-region jg-table-region--standard">
          <JgLedgerTable
            row-key="id"
            size="small"
            :preferences="tablePrefs"
            :data="sortedRules"
            :loading="loading"
            :horizontal-scroll-affixed-bottom="true"
            empty="暂无启用中的编号规则"
          >
            <template #pattern="{ row }">
              {{ displayContractNumberPattern(row.pattern) }}
            </template>
            <template #scope="{ row }">
              {{ scopeLabel(row) }}
            </template>
            <template #contractTypeKey="{ row }">
              {{ typeLabel(row) }}
            </template>
          </JgLedgerTable>
        </div>
      </template>
      <template #cards>
        <t-card
          v-for="rule in activeRules"
          :key="rule.id"
          :title="rule.name"
          bordered
        >
          <dl>
            <dt>编号格式</dt>
            <dd>{{ displayContractNumberPattern(rule.pattern) }}</dd>
            <dt>适用范围</dt>
            <dd>{{ scopeLabel(rule) }}</dd>
            <dt>合同类型</dt>
            <dd>{{ rule.contractTypeKey ? contractTypeLabel(rule.contractTypeKey) : "全部类型" }}</dd>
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
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useRouter } from "vue-router";
import { computed, onMounted, ref } from "vue";
import { listContractNumberRules } from "../../api/contract-workbench.api";
import { contractTypeLabel } from "../contracts/contract-labels";
import { displayContractNumberPattern } from "./contract-template.config";
import {
  CONTRACT_NUMBER_RULE_READONLY_COLUMNS,
  sortContractNumberRuleRows,
  type ContractNumberRuleRow
} from "./contract-template-readonly-ledger.config";

const router = useRouter();
const auth = useAuthStore();
const rules = ref<ContractNumberRuleRow[]>([]);
const activeRules = computed(() => rules.value.filter((rule) => rule.isActive !== false));
const loading = ref(false);
const message = ref("");
const tablePrefs = useTablePreferences<ContractNumberRuleRow>({
  pageId: "contract-number-rule-readonly",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: CONTRACT_NUMBER_RULE_READONLY_COLUMNS
});

function scopeLabel(row: ContractNumberRuleRow) {
  const scopes = [row.companyEntityId ? "指定公司" : "", row.projectId ? "指定项目" : ""].filter(Boolean);
  return scopes.length ? scopes.join(" · ") : "全局";
}

function typeLabel(row: ContractNumberRuleRow) {
  return row.contractTypeKey ? contractTypeLabel(row.contractTypeKey) : "全部类型";
}

const sortedRules = computed(() =>
  sortContractNumberRuleRows(activeRules.value, tablePrefs.sort.value, scopeLabel, typeLabel)
);

async function loadRules() {
  loading.value = true;
  message.value = "";
  try {
    rules.value = (await listContractNumberRules()) as ContractNumberRuleRow[];
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合同编号规则失败。");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadRules());
</script>

<style scoped>
.template-reading-page {
  display: grid;
  gap: var(--jg-space-lg);
}
</style>
