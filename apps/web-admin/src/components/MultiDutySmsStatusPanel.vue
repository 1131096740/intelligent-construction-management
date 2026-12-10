<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { fetchMultiDutySms, retryMultiDutySms, type MultiDutySmsNotice, type MultiDutySmsDomain } from "../api/multi-duty-sms.api";
import { formatUnknownApiError } from "../api/error-message";
import { canRetryDutySms, formatDutySmsStatusText, isDutySmsAbnormal } from "../lib/duty-sms-status";

const props = defineProps<{ domain: MultiDutySmsDomain; businessId: string; showEmpty?: boolean; onlyOnError?: boolean }>();
const notices = ref<MultiDutySmsNotice[]>([]);
const revealed = ref(false);
const busy = ref(false);
const configured = ref<boolean>();
const message = ref("");
const titles = {
  contracts: "合同待办短信",
  "company-transfers": "公司互转待办短信",
  "general-procurements": "综合采购待办短信",
  "spot-procurements": "零星采购申请待办短信"
};

const visibleNotices = computed(() => {
  if (!props.onlyOnError || revealed.value) return notices.value;
  return notices.value.filter(isDutySmsAbnormal);
});

const visible = computed(() => {
  if (props.onlyOnError) {
    return Boolean(message.value) || revealed.value || notices.value.some(isDutySmsAbnormal);
  }
  return Boolean(notices.value.length || props.showEmpty);
});

watch(notices, (next, previous) => {
  if (!next.length) revealed.value = false;
  else if (next.some(isDutySmsAbnormal) || previous.some(isDutySmsAbnormal)) revealed.value = true;
});

async function refresh() {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    const status = await fetchMultiDutySms(props.domain, props.businessId);
    notices.value = status.notices;
    configured.value = status.configured;
  } catch (error) {
    message.value = formatUnknownApiError(error, "未能刷新短信状态");
  } finally {
    busy.value = false;
  }
}

async function retry(attemptId: string) {
  const notice = notices.value.find(row => row.attemptId === attemptId);
  if (!notice?.canRetry || !canRetryDutySms(notice) || busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    const next = await retryMultiDutySms(props.domain, props.businessId, notice.attemptId);
    notices.value = notices.value.map(row => row.attemptId === notice.attemptId ? next : row);
  } catch (error) {
    message.value = formatUnknownApiError(error, "重试申请未能确认，请刷新状态");
  } finally {
    busy.value = false;
  }
}

onMounted(() => { void refresh(); });
</script>

<template>
  <section v-if="visible" class="duty-sms-status" :aria-label="titles[props.domain]">
    <strong>{{ showEmpty ? "审批短信提醒状态" : "待办短信" }}</strong>
    <p v-if="configured === false">短信服务未配置</p>
    <p v-else-if="showEmpty && configured && !notices.length">当前账号暂无待办短信</p>
    <ul v-if="visibleNotices.length">
      <li v-for="notice in visibleNotices" :key="notice.attemptId">
        <span>{{ notice.dutyName }}</span>
        <span aria-live="polite">{{ formatDutySmsStatusText(notice) }}</span>
        <t-button
          v-if="notice.canRetry && canRetryDutySms(notice)"
          variant="outline"
          size="small"
          :loading="busy"
          @click="retry(notice.attemptId)"
        >
          {{ showEmpty ? "重新发送提醒短信" : "重新发送" }}
        </t-button>
      </li>
    </ul>
    <t-button
      variant="text"
      size="small"
      :disabled="busy"
      @click="refresh"
    >
      刷新短信状态
    </t-button>
    <p
      v-if="message"
      role="alert"
    >
      {{ message }}
    </p>
  </section>
</template>

<style scoped>
.duty-sms-status ul { display: grid; gap: var(--jg-space-xs); padding: 0; list-style: none; }
.duty-sms-status li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.duty-sms-status p { color: var(--jg-color-text-secondary); }
</style>
