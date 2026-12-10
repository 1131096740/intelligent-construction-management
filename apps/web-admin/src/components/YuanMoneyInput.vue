<script setup lang="ts">
import { computed, reactive, watch } from "vue";
import { vInputMode } from "../lib/input-mode";
import { formatMoneyInputRmbHint } from "../lib/rmb-uppercase";
import { createYuanMoneyInput } from "../lib/yuan-money-input";

const props = withDefaults(defineProps<{
  modelValue?: string;
  disabled?: boolean;
  signed?: boolean;
  showRmbHint?: boolean;
}>(), { modelValue: "", disabled: false, signed: false, showRmbHint: true });
const emit = defineEmits<{ "update:modelValue": [cents: string] }>();
const field = reactive(createYuanMoneyInput(props.modelValue, props.signed));
watch(() => props.modelValue, (cents) => field.receive(cents));

const rmbHint = computed(() =>
  props.showRmbHint && !field.error ? formatMoneyInputRmbHint(field.text) : ""
);

function input(value: unknown) {
  emit("update:modelValue", field.input(typeof value === "string" ? value : ""));
}
</script>

<template>
  <div class="yuan-money-input">
    <t-input
      v-input-mode="'decimal'"
      :model-value="field.text"
      :disabled="disabled"
      suffix="元"
      :status="field.error ? 'error' : undefined"
      :tips="field.error"
      @update:model-value="input"
    />
    <small
      v-if="rmbHint"
      class="yuan-money-input__rmb-hint"
    >
      {{ rmbHint }}
    </small>
  </div>
</template>

<style scoped>
.yuan-money-input {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  width: 100%;
}

.yuan-money-input__rmb-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  line-height: var(--jg-line-height-body);
  word-break: break-word;
}
</style>
