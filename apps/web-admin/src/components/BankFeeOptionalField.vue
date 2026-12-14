<script setup lang="ts">
import { computed } from "vue";
import { vInputMode } from "../lib/input-mode";
import { formatMoneyInputRmbHint } from "../lib/rmb-uppercase";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    visible?: boolean;
    disabled?: boolean;
    label?: string;
    placeholder?: string;
    hint?: string;
  }>(),
  {
    visible: true,
    disabled: false,
    label: "银行手续费（元，默认 0）",
    placeholder: "选填，例如 5.00（留空或 0 表示无手续费）",
    hint: "仅从我方转出公司对公户余额额外扣减并归入「公司日常 / 财务费用」，绝不计入收款方、合同、结算、借款人或转入账户金额。"
  }
);

const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
}>();

const innerValue = computed({
  get: () => props.modelValue,
  set: (value: string) => emit("update:modelValue", String(value ?? ""))
});

const rmbHint = computed(() => {
  const trimmed = props.modelValue?.trim() ?? "";
  if (!trimmed || trimmed === "0" || trimmed === "0.0" || trimmed === "0.00") {
    return "";
  }
  return formatMoneyInputRmbHint(trimmed);
});
</script>

<template>
  <div
    v-if="visible"
    class="jg-bank-fee-field"
  >
    <label class="jg-bank-fee-field__label">{{ label }}</label>
    <t-input
      v-model="innerValue"
      v-input-mode="'decimal'"
      :placeholder="placeholder"
      :disabled="disabled"
    />
    <span
      v-if="rmbHint"
      class="jg-bank-fee-field__rmb"
    >{{ rmbHint }}</span>
    <span class="jg-bank-fee-field__hint">{{ hint }}</span>
  </div>
</template>

<style scoped>
.jg-bank-fee-field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.jg-bank-fee-field__label {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.jg-bank-fee-field__rmb {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-brand);
}

.jg-bank-fee-field__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}
</style>
