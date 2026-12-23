<template>
  <t-dialog
    :visible="visible"
    attach="body"
    :header="title"
    width="min(520px, 94vw)"
    placement="center"
    :close-btn="!loading"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="!loading"
    @close="handleCancel"
  >
    <div class="jg-approval-withdraw-dialog">
      <dl
        v-if="facts && facts.length"
        class="jg-approval-withdraw-dialog__facts"
      >
        <div
          v-for="fact in facts"
          :key="`${fact.label}:${fact.value}`"
          class="jg-approval-withdraw-dialog__fact-row"
        >
          <dt>{{ fact.label }}</dt>
          <dd :class="{ 'is-emphasis': fact.emphasis }">
            {{ fact.value }}
          </dd>
        </div>
      </dl>

      <t-alert
        theme="warning"
        title="请确认撤回影响"
        :message="alertMessage"
      />

      <t-form label-align="top">
        <t-form-item label="撤回原因（选填）">
          <t-textarea
            v-model="reasonText"
            :maxlength="maxLength"
            :disabled="loading"
            :autosize="{ minRows: 3, maxRows: 5 }"
            :placeholder="`选填：可说明本次撤回原因（非强制，最多 ${maxLength} 字）`"
          />
        </t-form-item>
      </t-form>

      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      />
    </div>

    <template #footer>
      <t-button
        variant="outline"
        :disabled="loading"
        @click="handleCancel"
      >
        {{ cancelText }}
      </t-button>
      <t-button
        theme="warning"
        :loading="loading"
        :disabled="loading"
        @click="handleConfirm"
      >
        {{ confirmText }}
      </t-button>
    </template>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";

export interface ApprovalWithdrawFact {
  label: string;
  value: string;
  emphasis?: boolean;
}

const DEFAULT_WITHDRAW_NOTICE =
  "仅第一位审批人同意前可撤回，撤回后单据将回到草稿状态，可修改后重新提交或放弃。";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title?: string;
    facts?: ReadonlyArray<ApprovalWithdrawFact>;
    extraHint?: string | null;
    loading?: boolean;
    error?: string | null;
    confirmText?: string;
    cancelText?: string;
    maxLength?: number;
  }>(),
  {
    title: "确认撤回审批",
    facts: () => [],
    extraHint: null,
    loading: false,
    error: null,
    confirmText: "确认撤回",
    cancelText: "继续审批",
    maxLength: 500
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  confirm: [reason: string];
  cancel: [];
}>();

const reasonText = ref("");

const alertMessage = computed(() => {
  const extra = typeof props.extraHint === "string" ? props.extraHint.trim() : "";
  return extra ? `${DEFAULT_WITHDRAW_NOTICE}${extra}` : DEFAULT_WITHDRAW_NOTICE;
});

watch(
  () => props.visible,
  (nextVisible) => {
    if (nextVisible) {
      reasonText.value = "";
    }
  }
);

function handleCancel() {
  if (props.loading) return;
  emit("update:visible", false);
  emit("cancel");
}

function handleConfirm() {
  if (props.loading) return;
  emit("confirm", reasonText.value.trim());
}
</script>

<style scoped>
.jg-approval-withdraw-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.jg-approval-withdraw-dialog__facts {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.jg-approval-withdraw-dialog__fact-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.jg-approval-withdraw-dialog__fact-row dt {
  margin: 0;
  color: var(--jg-color-text-secondary);
  flex-shrink: 0;
}

.jg-approval-withdraw-dialog__fact-row dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.jg-approval-withdraw-dialog__fact-row dd.is-emphasis {
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-brand);
}
</style>
