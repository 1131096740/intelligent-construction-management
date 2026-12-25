<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatUnknownApiError } from "../api/error-message";
import { fetchDutySms, retryDutySms, type DutySmsDomain, type DutySmsStatus } from "../api/duty-sms.api";
import { canRetryDutySms, formatDutySmsStatusText, isDutySmsDigestScheduled } from "../lib/duty-sms-status";

const props = defineProps<{
  domain: DutySmsDomain;
  businessId: string;
  expectedApprovalInstanceId?: string;
  dutyKey?: string;
  label?: string;
  onlyOnError?: boolean;
}>();
const notice = ref<DutySmsStatus | null>(null);
const revealed = ref(false);
const busy = ref(false);
const message = ref("");
let generation = 0;
function isAbnormal(item: DutySmsStatus) {
  if (isDutySmsDigestScheduled(item)) return false;
  const { status } = item;
  return status === "failed" || status === "unknown";
}

const visible = computed(() => {
  if (!notice.value) return false;
  if (!props.onlyOnError) return true;
  return revealed.value || isAbnormal(notice.value);
});

watch(notice, (next, previous) => {
  if (!next) revealed.value = false;
  else if (isAbnormal(next) || (previous && isAbnormal(previous))) revealed.value = true;
});

async function refresh(isManual = false) {
  const request = ++generation;
  if (isManual) message.value = "";
  try {
    const next = await fetchDutySms(
      props.domain,
      props.businessId,
      props.dutyKey,
      props.expectedApprovalInstanceId
    );
    if (request === generation) {
      notice.value = next;
      if (isManual) message.value = "";
    }
  } catch (error) {
    if (request !== generation) return;
    if (isManual || notice.value) {
      message.value = formatUnknownApiError(error, "短信状态刷新失败，请稍后重试");
    }
  }
}

async function retry() {
  if (!notice.value?.canRetry || !canRetryDutySms(notice.value) || busy.value) return;
  const request = generation;
  busy.value = true;
  message.value = "";
  try {
    const next = await retryDutySms(props.domain, props.businessId, notice.value.attemptId, props.expectedApprovalInstanceId, props.dutyKey);
    if (request === generation) notice.value = next;
  } catch (error) {
    if (request === generation) message.value = formatUnknownApiError(error, "重试申请未能确认，请刷新状态");
  } finally {
    busy.value = false;
  }
}

watch(() => [props.domain, props.businessId, props.expectedApprovalInstanceId, props.dutyKey], () => {
  notice.value = null;
  message.value = "";
  void refresh();
}, { immediate: true });
</script>

<template>
  <section
    v-if="visible && notice"
    class="duty-sms-status"
    :aria-label="label ?? '待办短信'"
  >
    <strong>{{ label ?? "待办短信" }}</strong>
    <span aria-live="polite">{{ formatDutySmsStatusText(notice) }}</span>
    <t-button
      v-if="notice.canRetry && canRetryDutySms(notice)"
      variant="outline"
      size="small"
      :loading="busy"
      @click="retry"
    >
      重新发送
    </t-button>
    <t-button
      variant="text"
      size="small"
      :disabled="busy"
      @click="refresh(true)"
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
.duty-sms-status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.duty-sms-status p { flex-basis: 100%; margin: 0; color: var(--jg-color-text-secondary); }
</style>
