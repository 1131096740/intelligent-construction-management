<script setup lang="ts">
import { computed, getCurrentInstance } from "vue";
import type { BusinessEntryFieldDefinition } from "@jiangkong/shared-domain";
import JgBusinessHelp from "./JgBusinessHelp.vue";
import JgMoneyInput from "./JgMoneyInput.vue";

const props = withDefaults(defineProps<{
  field: BusinessEntryFieldDefinition;
  modelValue: unknown;
  disabled?: boolean;
  error?: string;
  options?: Array<{ label: string; value: string }>;
}>(), {
  disabled: false,
  error: "",
  options: undefined
});

const emit = defineEmits<{ "update:modelValue": [value: unknown] }>();
const instanceUid = getCurrentInstance()?.uid ?? 0;
const labelId = `jg-entry-field-label-${instanceUid}-${props.field.key}`;
const hintId = `jg-entry-field-hint-${instanceUid}-${props.field.key}`;
const selectOptions = computed(() => props.options ?? props.field.options ?? []);
const controlStatus = computed(() => (props.error ? "error" : "default"));
const showUnitInLabel = computed(
  () => Boolean(props.field.unit) && props.field.type !== "money"
);
const booleanOptions = [
  { label: "是", value: true },
  { label: "否", value: false }
];
const usesSearchSelect = computed(() => props.options !== undefined || [
  "company",
  "counterparty",
  "contract",
  "settlement",
  "invoice"
].includes(props.field.type));
const isSelectionControl = computed(() =>
  props.field.type === "single_select" ||
  props.field.type === "multi_select" ||
  props.field.type === "date" ||
  props.field.type === "boolean" ||
  usesSearchSelect.value
);
const COMBINED_HINT_PREFIX = "请选择或填写";
const GENERIC_EXAMPLES = new Set([
  "示例",
  "按资料填写",
  "按真实资料填写",
  "从业务选项中选择",
  "-",
  "—"
]);
const normalizedFormHint = computed(() => {
  const rawHint = (props.field.display.formHint ?? "").trim();
  if (!rawHint) return "";
  if (rawHint.startsWith(COMBINED_HINT_PREFIX)) {
    const suffix = rawHint.slice(COMBINED_HINT_PREFIX.length) || props.field.label;
    return isSelectionControl.value ? `请选择${suffix}` : `请输入${suffix}`;
  }
  return rawHint;
});
const isGenericPromptHint = computed(() => {
  const hint = normalizedFormHint.value;
  if (!hint) return true;
  const label = props.field.label.trim();
  return (
    hint === "请填写" ||
    hint === "请输入" ||
    hint === "请选择" ||
    hint === `请填写${label}` ||
    hint === `请输入${label}` ||
    hint === `请选择${label}`
  );
});
const shortExample = computed(() => {
  const raw = (props.field.example ?? "").trim();
  if (!raw || raw.length > 24) return "";
  if (GENERIC_EXAMPLES.has(raw) || raw === `${props.field.label}示例`) return "";
  return raw;
});
const persistentHint = computed(() =>
  isGenericPromptHint.value ? "" : normalizedFormHint.value
);
const showBusinessHelp = computed(() => {
  const description = (props.field.description ?? "").trim();
  return Boolean(
    description &&
    description !== props.field.label.trim() &&
    description !== persistentHint.value
  );
});
const resolvedPlaceholder = computed(() => {
  if (props.field.type === "money") {
    return shortExample.value || "0.00";
  }
  if (shortExample.value && !isSelectionControl.value) {
    return `例如 ${shortExample.value}`;
  }
  if (isGenericPromptHint.value && normalizedFormHint.value) {
    return normalizedFormHint.value;
  }
  return isSelectionControl.value
    ? `请选择${props.field.label}`
    : `请输入${props.field.label}`;
});
</script>

<template>
  <div class="business-entry-field">
    <span
      :id="labelId"
      class="business-entry-field__label"
    >
      {{ field.label }}<span
        v-if="field.required"
        class="business-entry-field__required"
        aria-hidden="true"
      >*</span>
      <small v-if="showUnitInLabel">（{{ field.unit }}）</small>
      <JgBusinessHelp
        v-if="showBusinessHelp"
        :label="field.label"
        :text="field.description"
      />
    </span>
    <t-textarea
      v-if="field.type === 'long_text'"
      :model-value="String(modelValue ?? '')"
      :disabled="disabled || field.readOnly"
      :placeholder="resolvedPlaceholder"
      :status="controlStatus"
      :data-field="field.key"
      :aria-labelledby="labelId"
      :aria-invalid="Boolean(error)"
      @update:model-value="emit('update:modelValue', String($event))"
    />
    <t-select
      v-else-if="field.type === 'single_select' || field.type === 'multi_select' || usesSearchSelect"
      :model-value="modelValue"
      :options="selectOptions"
      :multiple="field.type === 'multi_select'"
      :filterable="usesSearchSelect"
      :disabled="disabled || field.readOnly"
      :placeholder="resolvedPlaceholder"
      :status="controlStatus"
      :data-field="field.key"
      :aria-labelledby="labelId"
      :aria-invalid="Boolean(error)"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <t-select
      v-else-if="field.type === 'boolean'"
      :model-value="modelValue"
      :options="booleanOptions"
      :disabled="disabled || field.readOnly"
      placeholder="请选择是或否"
      :status="controlStatus"
      :data-field="field.key"
      :aria-labelledby="labelId"
      :aria-invalid="Boolean(error)"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <t-date-picker
      v-else-if="field.type === 'date'"
      :model-value="String(modelValue ?? '')"
      :disabled="disabled || field.readOnly"
      format="YYYY-MM-DD"
      value-type="YYYY-MM-DD"
      :placeholder="resolvedPlaceholder"
      :status="controlStatus"
      :data-field="field.key"
      :aria-labelledby="labelId"
      :aria-invalid="Boolean(error)"
      @update:model-value="emit('update:modelValue', String($event ?? ''))"
    />
    <JgMoneyInput
      v-else-if="field.type === 'money'"
      unit="yuan"
      :model-value="String(modelValue ?? '')"
      :max-decimals="field.precision === 4 ? 4 : 2"
      :signed="field.exactDecimalString?.sign === 'signed'"
      :disabled="disabled || field.readOnly"
      :required="Boolean(field.required)"
      :error="error"
      :placeholder="resolvedPlaceholder || '0.00'"
      :data-field="field.key"
      :aria-labelledby="labelId"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <t-input
      v-else
      :model-value="String(modelValue ?? '')"
      :disabled="disabled || field.readOnly"
      :placeholder="resolvedPlaceholder"
      :status="controlStatus"
      :data-field="field.key"
      :aria-labelledby="labelId"
      :aria-invalid="Boolean(error)"
      @update:model-value="emit('update:modelValue', String($event))"
    />
    <small
      v-if="persistentHint"
      :id="hintId"
      class="business-entry-field__hint"
    >{{ persistentHint }}</small>
    <small
      v-if="error && field.type !== 'money'"
      class="business-entry-field__error"
      role="alert"
    >{{ error }}</small>
  </div>
</template>

<style scoped>
.business-entry-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.business-entry-field__label {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.business-entry-field__required {
  margin-left: var(--jg-space-xs);
  color: var(--jg-color-danger);
  font-weight: var(--jg-font-weight-semibold);
}

.business-entry-field__label small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.business-entry-field__hint {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.business-entry-field__error {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}
</style>
