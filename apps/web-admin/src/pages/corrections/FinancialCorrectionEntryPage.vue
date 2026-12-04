<script setup lang="ts">
import { ref, watch } from "vue";
import { useRouter } from "vue-router";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchFinancialCorrectionCapability,
  type FinancialCorrectionCapability,
  type FinancialCorrectionDocType
} from "../../api/payment-financial.api";

const router = useRouter();
const type = ref<FinancialCorrectionDocType>("payment_request");
const businessId = ref("");
const loading = ref(false);
const error = ref("");
const capability = ref<FinancialCorrectionCapability | null>(null);

const types = [
  { label: "付款申请", value: "payment_request" },
  { label: "已确认实付", value: "payment_execution" },
  { label: "已签结算", value: "settlement" },
  { label: "已签合同", value: "contract" }
];

let request = 0;
watch([type, businessId], () => {
  request += 1;
  capability.value = null;
  loading.value = false;
  error.value = "";
});

async function search() {
  if (loading.value) return;
  const queriedType = type.value;
  const queriedId = businessId.value.trim();
  if (!queriedId) {
    error.value = "请填写业务单号";
    return;
  }
  const current = ++request;
  loading.value = true;
  error.value = "";
  capability.value = null;
  try {
    const result = await fetchFinancialCorrectionCapability(queriedType, queriedId);
    if (current === request) capability.value = result;
  } catch (cause) {
    if (current === request) error.value = formatUnknownApiError(cause, "读取统一更正入口失败，请稍后重试");
  } finally {
    if (current === request) loading.value = false;
  }
}

function open(action: { path: string; enabled: boolean }) {
  if (!action.enabled) return;
  void router.push(action.path);
}
</script>

<template>
  <section class="correction-entry jg-responsive-flow">
    <BusinessPageHeader title="更正中心" description="按原单类型、状态和岗位找到对应的更正入口。" />

    <t-card class="correction-entry__panel">
      <t-form label-align="top" @submit="search">
        <div class="correction-entry__filters">
          <label>
            <span>单据类型</span>
            <t-select v-model="type" :options="types" />
          </label>
          <label>
            <span>业务单号</span>
            <t-input v-model="businessId" placeholder="输入原业务单号" />
          </label>
        </div>
        <t-button type="submit" theme="primary" :loading="loading">查询原单</t-button>
      </t-form>
      <t-alert v-if="error" class="correction-entry__feedback" theme="error" :message="error" />
    </t-card>

    <t-card class="correction-entry__panel">
      <template #title><h2>办理路径</h2></template>
      <template v-if="capability">
        <div class="correction-entry__title">
          <strong>{{ capability.title }}</strong>
          <t-tag variant="light">{{ capability.status }}</t-tag>
        </div>
        <p>{{ capability.guidance }}</p>
        <ul v-if="capability.actions.length" class="correction-entry__actions">
          <li v-for="action in capability.actions" :key="action.key">
            <t-button :disabled="!action.enabled" @click="open(action)">{{ action.label }}</t-button>
            <span v-if="action.reason">{{ action.reason }}</span>
          </li>
        </ul>
        <t-alert v-else theme="info" message="当前状态没有可执行的更正动作，请从原单据查看处理进度。" />
      </template>
      <t-alert
        v-else
        theme="info"
        message="查询后显示当前单据可办理的补偿或更正入口。正式更正保留原单和历史事实。"
      />
    </t-card>
  </section>
</template>

<style scoped>
.correction-entry {
  display: grid;
  gap: var(--jg-space-lg);
  max-width: var(--jg-layout-form-max-width);
}

.correction-entry__panel { min-width: 0; }
.correction-entry__panel h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.correction-entry__filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}
.correction-entry__filters label { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.correction-entry__feedback { margin-top: var(--jg-space-md); }
.correction-entry__title,
.correction-entry__actions li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.correction-entry__title strong { overflow-wrap: anywhere; }
.correction-entry__actions {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}
.correction-entry__actions span { color: var(--jg-color-text-secondary); }

@container jg-page (max-width: 620px) {
  .correction-entry__filters { grid-template-columns: minmax(0, 1fr); }
}
</style>
