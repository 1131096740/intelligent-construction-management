<script setup lang="ts">
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";

export interface ExpenseClaimPaymentSubjectFormState {
  choice: string;
  costBearingToProject: boolean;
  reason: string;
}

const props = defineProps<{
  detail: ExpenseClaimDetailReadModel;
  isProjectBorneClaim: boolean;
  paymentSubjectAdjustOptions: Array<{ label: string; value: string }>;
  modelValue: ExpenseClaimPaymentSubjectFormState;
  actionError: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: ExpenseClaimPaymentSubjectFormState];
}>();

function updateField<K extends keyof ExpenseClaimPaymentSubjectFormState>(
  key: K,
  value: ExpenseClaimPaymentSubjectFormState[K]
) {
  emit("update:modelValue", {
    ...props.modelValue,
    [key]: value
  });
}
</script>

<template>
  <section class="expense-payment-subject-view jg-surface-panel">
    <t-alert
      v-if="!detail.paymentSubjectPermissions.canAdjust"
      theme="warning"
      message="当前费用申请不可调整实际付款主体或您暂无权限，请返回费用详情核对。"
    />
    <div
      v-else
      class="expense-payment-subject-view__body"
    >
      <t-alert
        v-if="actionError"
        theme="error"
        :message="actionError"
      />
      <t-alert
        theme="warning"
        message="仅在已批待付款且尚未实际出款前调整；支持改为主体公司、公共现金或待付款时确定，系统会冻结调整前后主体、原因、岗位与时间。"
      />
      <t-form label-align="top">
        <t-form-item
          label="拟付款主体"
          required-mark
        >
          <t-select
            :model-value="modelValue.choice"
            placeholder="请选择主体公司、公共现金或待付款时确定"
            :options="paymentSubjectAdjustOptions"
            @update:model-value="updateField('choice', String($event ?? ''))"
          />
        </t-form-item>
        <t-form-item
          v-if="detail.projectId && !isProjectBorneClaim"
          label="项目成本归属修正"
        >
          <t-checkbox
            :model-value="modelValue.costBearingToProject"
            @update:model-value="updateField('costBearingToProject', Boolean($event))"
          >
            同步将成本归属调整为「归属本项目」（不再挂在原单一公司账下）
          </t-checkbox>
        </t-form-item>
        <t-form-item
          label="调整原因"
          required-mark
        >
          <t-textarea
            :model-value="modelValue.reason"
            placeholder="请说明调整付款主体或成本归属的原因"
            @update:model-value="updateField('reason', String($event ?? ''))"
          />
        </t-form-item>
      </t-form>
    </div>
  </section>
</template>

<style scoped>
.expense-payment-subject-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
}

.expense-payment-subject-view__body {
  display: grid;
  gap: var(--jg-space-md);
}

@media (max-width: 767px) {
  .expense-payment-subject-view {
    padding: var(--jg-space-lg);
  }
}
</style>
