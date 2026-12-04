<template>
  <section class="template-reading-page jg-responsive-ledger">
    <BusinessPageHeader
      title="合同编号规则"
      description="查看启用中的编号规则。"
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
          @click="loadRules"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>
    <t-alert
      theme="info"
      title="上线准备期间暂为只读"
      message="仅展示启用中的规则；创建、编辑和停用入口暂不开放。"
    />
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
          <t-table
            row-key="id"
            :columns="columns"
            :data="activeRules"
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
              {{ row.contractTypeKey ? contractTypeLabel(row.contractTypeKey) : "全部类型" }}
            </template>
          </t-table>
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
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { useRouter } from "vue-router";
import { computed, onMounted, ref } from "vue";
import { listContractNumberRules } from "../../api/contract-workbench.api";
import { contractTypeLabel } from "../contracts/contract-labels";
import { displayContractNumberPattern } from "./contract-template.config";

interface RuleRow {
  id: string;
  name: string;
  pattern: string;
  companyEntityId?: string | null;
  projectId?: string | null;
  contractTypeKey?: string | null;
  isActive?: boolean;
}

const router = useRouter();
const rules = ref<RuleRow[]>([]);
const activeRules = computed(() => rules.value.filter((rule) => rule.isActive !== false));
const loading = ref(false);
const message = ref("");
const columns = [
  { colKey: "name", title: "规则名称", minWidth: 180 },
  { colKey: "pattern", title: "编号格式", minWidth: 260 },
  { colKey: "scope", title: "适用范围", minWidth: 180 },
  { colKey: "contractTypeKey", title: "合同类型", width: 150 }
];

function scopeLabel(row: RuleRow) {
  const scopes = [row.companyEntityId ? "指定公司" : "", row.projectId ? "指定项目" : ""].filter(Boolean);
  return scopes.length ? scopes.join(" · ") : "全局";
}

async function loadRules() {
  loading.value = true;
  message.value = "";
  try {
    rules.value = (await listContractNumberRules()) as RuleRow[];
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
