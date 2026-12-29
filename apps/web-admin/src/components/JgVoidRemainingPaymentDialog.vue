<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatYuanDisplay } from "../lib/money";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    loading?: boolean;
    code: string;
    titleLabel?: string;
    approvedYuanText: string;
    paidYuanText: string;
    remainingYuanText: string;
    isZeroPaid: boolean;
    errorMessage?: string | null;
  }>(),
  {
    loading: false,
    titleLabel: "支付申请单",
    errorMessage: null
  }
);

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "confirm", payload: { reason: string; confirmationPassword: string }): void;
}>();

const reason = ref("");
const confirmationPassword = ref("");
const localError = ref<string | null>(null);

watch(
  () => props.visible,
  (open) => {
    if (open) {
      reason.value = "";
      confirmationPassword.value = "";
      localError.value = null;
    }
  }
);

function formatYuanSafe(raw: string): string {
  const cleaned = raw.replace(/,/g, "").trim();
  return formatYuanDisplay(cleaned || "0.00");
}

const approvedDisplay = computed(() => formatYuanSafe(props.approvedYuanText));
const paidDisplay = computed(() => formatYuanSafe(props.paidYuanText));
const remainingDisplay = computed(() => formatYuanSafe(props.remainingYuanText));

const dialogTitle = computed(() =>
  props.isZeroPaid ? `作废未付${props.titleLabel}` : `作废剩余未付金额`
);

const summaryHint = computed(() =>
  props.isZeroPaid
    ? `当前单据（${props.code}）尚无实际付款，确认后将整单作废，释放全部未付额度 ${remainingDisplay.value}，并从待办列表移除。`
    : `当前单据（${props.code}）批准金额 ${approvedDisplay.value}，已实付 ${paidDisplay.value}；确认后将按实结清，永久作废剩余未付金额 ${remainingDisplay.value}，后续不可再补付。`
);

function handleClose() {
  if (props.loading) return;
  emit("update:visible", false);
}

function handleConfirm() {
  if (props.loading) return;
  const trimmedReason = reason.value.trim();
  if (trimmedReason.length < 2 || trimmedReason.length > 500) {
    localError.value = "请填写作废原因（2-500字）";
    return;
  }
  if (!confirmationPassword.value.trim()) {
    localError.value = "请输入本人当前登录密码进行二次确认";
    return;
  }
  localError.value = null;
  emit("confirm", { reason: trimmedReason, confirmationPassword: confirmationPassword.value });
}
</script>

<template>
  <t-dialog
    attach="body"
    :visible="visible"
    :header="dialogTitle"
    :confirm-btn="{
      content: isZeroPaid ? '确认整单作废' : '确认作废剩余未付',
      theme: 'danger',
      loading: loading
    }"
    :cancel-btn="{ content: '取消', disabled: loading }"
    :close-on-overlay-click="!loading"
    @close="handleClose"
    @confirm="handleConfirm"
  >
    <div class="jg-void-dialog-body">
      <t-alert theme="warning" :message="summaryHint" />
      <div class="jg-void-dialog-summary">
        <div class="jg-void-dialog-metric">
          <span class="jg-void-dialog-metric-label">批准金额</span>
          <strong>{{ approvedDisplay }}</strong>
        </div>
        <div class="jg-void-dialog-metric">
          <span class="jg-void-dialog-metric-label">已实付</span>
          <strong>{{ paidDisplay }}</strong>
        </div>
        <div class="jg-void-dialog-metric">
          <span class="jg-void-dialog-metric-label">本次作废金额</span>
          <strong class="jg-void-dialog-danger">{{ remainingDisplay }}</strong>
        </div>
      </div>

      <div class="jg-void-dialog-field">
        <label class="jg-void-dialog-label">作废原因（必填，2-500字）</label>
        <t-textarea
          v-model="reason"
          :disabled="loading"
          :maxlength="500"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="例如：银行实际扣款少 ¥0.02 尾差无需补付 / 经办取消付款"
        />
      </div>

      <div class="jg-void-dialog-field">
        <label class="jg-void-dialog-label">本人当前登录密码（二次确认）</label>
        <t-input
          v-model="confirmationPassword"
          type="password"
          :disabled="loading"
          autocomplete="current-password"
          placeholder="请输入当前账号登录密码"
          @enter="handleConfirm"
        />
      </div>

      <t-alert
        v-if="localError || errorMessage"
        theme="error"
        :message="localError || errorMessage || ''"
      />
    </div>
  </t-dialog>
</template>

<style scoped>
.jg-void-dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.jg-void-dialog-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-panel);
  border: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.jg-void-dialog-metric {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.jg-void-dialog-metric-label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.jg-void-dialog-danger {
  color: var(--jg-color-danger);
}

.jg-void-dialog-field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.jg-void-dialog-label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}
</style>
