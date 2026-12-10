<script setup lang="ts">
import { computed, watch } from "vue";
import {
  resolveOperationalPaymentOpeningPolicy,
  type OperationalPaymentOpeningTreatment
} from "../lib/operational-payment-opening";

const props = withDefaults(
  defineProps<{
    asOfDate: string | null | undefined;
    balanceYuan: string | null | undefined;
    paidAt: string | null | undefined;
    hasEligibleSources: boolean;
    openingTreatment: OperationalPaymentOpeningTreatment;
    openingReason: string;
    openingEvidence?: string;
    actionLabel?: string;
    disabled?: boolean;
  }>(),
  {
    openingEvidence: "",
    actionLabel: "付款",
    disabled: false
  }
);

const emit = defineEmits<{
  "update:openingTreatment": [value: OperationalPaymentOpeningTreatment];
  "update:openingReason": [value: string];
  "update:openingEvidence": [value: string];
}>();

const policy = computed(() =>
  resolveOperationalPaymentOpeningPolicy({
    asOfDate: props.asOfDate,
    balanceYuan: props.balanceYuan,
    paidAt: props.paidAt,
    hasEligibleSources: props.hasEligibleSources,
    actionLabel: props.actionLabel
  })
);

watch(
  () => [policy.value.forcedTreatment, policy.value.dateZone] as const,
  ([forced]) => {
    if (forced && props.openingTreatment !== forced) {
      emit("update:openingTreatment", forced);
    }
  },
  { immediate: true }
);

function handleTreatmentChange(value: unknown) {
  const next = value === "included_in_opening" ? "included_in_opening" : "not_included";
  if (next === "included_in_opening" && policy.value.includedInOpeningDisabled) return;
  if (next === "not_included" && policy.value.notIncludedDisabled) return;
  emit("update:openingTreatment", next);
}

function handleReasonInput(value: unknown) {
  emit("update:openingReason", String(value ?? ""));
}

function handleEvidenceInput(value: unknown) {
  emit("update:openingEvidence", String(value ?? ""));
}

const activePolicyWarning = computed(() => {
  if (props.openingTreatment === "not_included" && policy.value.notIncludedDisabledReason) {
    return policy.value.notIncludedDisabledReason;
  }
  if (props.openingTreatment === "included_in_opening" && policy.value.includedInOpeningDisabledReason) {
    return policy.value.includedInOpeningDisabledReason;
  }
  return null;
});
</script>

<template>
  <div class="jg-opening-treatment">
    <t-form-item
      :label="`核对口径（账户核对日：${policy.anchorAsOfDate || '未核对'}）`"
      required-mark
    >
      <t-radio-group
        :model-value="openingTreatment"
        :disabled="disabled"
        @update:model-value="handleTreatmentChange"
      >
        <t-radio
          value="included_in_opening"
          :disabled="disabled || policy.includedInOpeningDisabled"
        >
          已含在当前核对余额内（仅核销本单并归档实付凭证，不扣减当前余额）
        </t-radio>
        <t-radio
          value="not_included"
          :disabled="disabled || policy.notIncludedDisabled"
        >
          核对后实付（扣减当前账户余额与资金来源池）
        </t-radio>
      </t-radio-group>
    </t-form-item>

    <t-alert
      v-if="policy.dateZone === 'before'"
      theme="info"
      :message="`实际${actionLabel}日期（${policy.paidDay}）早于核对日（${policy.anchorAsOfDate}），已自动锁定为「已含在当前核对余额内」：本单核销并归档凭证后，当前账户余额与项目资金流 0 变动，项目成本不重复计算。`"
    />
    <t-alert
      v-else-if="policy.sameDayReminder"
      theme="warning"
      :message="policy.sameDayReminder"
    />
    <t-alert
      v-if="activePolicyWarning"
      theme="warning"
      :message="activePolicyWarning"
    />

    <div
      v-if="openingTreatment === 'included_in_opening'"
      class="jg-form-grid--2 jg-opening-treatment__fields"
    >
      <t-form-item
        label="历史已付核对说明"
        required-mark
      >
        <t-input
          :model-value="openingReason"
          :disabled="disabled"
          placeholder="例如：12月7日盘点前已由公共现金线下付讫"
          @update:model-value="handleReasonInput"
        />
      </t-form-item>
      <t-form-item label="核对依据（选填）">
        <t-input
          :model-value="openingEvidence"
          :disabled="disabled"
          placeholder="例如：银行流水号 / 现金日记账页码"
          @update:model-value="handleEvidenceInput"
        />
      </t-form-item>
    </div>
  </div>
</template>

<style scoped>
.jg-opening-treatment {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.jg-opening-treatment__fields {
  margin-top: var(--jg-space-xs);
}
</style>
