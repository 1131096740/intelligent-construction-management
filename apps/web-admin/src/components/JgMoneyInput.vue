<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { vInputMode } from "../lib/input-mode";
import { formatMoneyInputRmbHint } from "../lib/rmb-uppercase";
import {
  groupYuanWithCommas,
  modelValueToDisplayYuanText,
  modelValueToEditableYuanText,
  parseJgMoneyInput,
  stripMoneyFormatting,
  type JgMoneyInputMaxDecimals,
  type JgMoneyInputUnit
} from "./jg-money-input.config";

export interface JgMoneyInputProps {
  modelValue: string;
  /** Required explicit unit to eliminate yuan/cents ambiguity */
  unit: JgMoneyInputUnit;
  maxDecimals?: JgMoneyInputMaxDecimals;
  signed?: boolean;
  required?: boolean;
  showRmbHint?: boolean;
  showCurrencyPrefix?: boolean;
  currencyPrefix?: string;
  formatThousandsOnBlur?: boolean;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  error?: string;
  clearable?: boolean;
  size?: "small" | "medium" | "large";
  align?: "left" | "right";
  ariaLabel?: string;
  ariaLabelledby?: string;
  dataField?: string;
}

const props = withDefaults(defineProps<JgMoneyInputProps>(), {
  maxDecimals: 2,
  signed: false,
  required: false,
  showRmbHint: true,
  showCurrencyPrefix: true,
  currencyPrefix: "¥",
  formatThousandsOnBlur: true,
  placeholder: "0.00",
  disabled: false,
  readonly: false,
  error: "",
  clearable: false,
  size: "medium",
  align: "left",
  ariaLabel: undefined,
  ariaLabelledby: undefined,
  dataField: undefined
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  blur: [value: string];
  focus: [value: string];
}>();

const focused = ref(false);
const touched = ref(false);
const internalError = ref("");
let lastEmitted: string | undefined;

const effectiveMaxDecimals = computed<JgMoneyInputMaxDecimals>(() =>
  props.unit === "cents" ? 2 : props.maxDecimals
);

const displayText = ref(
  modelValueToDisplayYuanText(props.modelValue, props.unit, props.formatThousandsOnBlur)
);

watch(
  () => [props.modelValue, props.unit, props.formatThousandsOnBlur] as const,
  ([nextValue, nextUnit, formatThousands]) => {
    if (nextValue === lastEmitted && focused.value) {
      return;
    }
    lastEmitted = undefined;
    internalError.value = "";
    displayText.value = focused.value
      ? modelValueToEditableYuanText(nextValue, nextUnit)
      : modelValueToDisplayYuanText(nextValue, nextUnit, formatThousands);
  }
);

const visibleError = computed(() => {
  if (props.error) return props.error;
  if (internalError.value) return internalError.value;
  if (touched.value && props.required && !stripMoneyFormatting(displayText.value)) {
    return "请输入金额";
  }
  return "";
});

const rmbHint = computed(() => {
  if (!props.showRmbHint || visibleError.value) return "";
  const cleaned = stripMoneyFormatting(displayText.value);
  if (!cleaned) return "";
  return formatMoneyInputRmbHint(cleaned, { unit: "yuan" });
});

function handleInput(raw: unknown) {
  const nextRaw = typeof raw === "string" ? raw : String(raw ?? "");
  displayText.value = nextRaw;
  const parsed = parseJgMoneyInput(nextRaw, {
    unit: props.unit,
    maxDecimals: effectiveMaxDecimals.value,
    signed: props.signed,
    required: props.required
  });
  internalError.value = parsed.valid ? "" : parsed.error;
  lastEmitted = parsed.emittedValue;
  emit("update:modelValue", parsed.emittedValue);
}

function handleFocus() {
  focused.value = true;
  if (props.formatThousandsOnBlur && displayText.value) {
    displayText.value = stripMoneyFormatting(displayText.value);
  }
  emit("focus", displayText.value);
}

function handleBlur() {
  focused.value = false;
  touched.value = true;
  const parsed = parseJgMoneyInput(displayText.value, {
    unit: props.unit,
    maxDecimals: effectiveMaxDecimals.value,
    signed: props.signed,
    required: props.required
  });
  internalError.value = parsed.valid ? "" : parsed.error;
  if (parsed.valid && parsed.editableYuanText) {
    displayText.value = props.formatThousandsOnBlur
      ? groupYuanWithCommas(parsed.editableYuanText)
      : parsed.editableYuanText;
  }
  emit("blur", parsed.emittedValue);
}
</script>

<template>
  <div class="jg-money-input">
    <t-input
      v-input-mode="'decimal'"
      :class="['jg-money-input__control', 'jg-money', { 'jg-money-input__control--right': align === 'right' }]"
      :model-value="displayText"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :clearable="clearable"
      :size="size"
      :status="visibleError ? 'error' : 'default'"
      :aria-invalid="Boolean(visibleError)"
      :aria-label="ariaLabel"
      :aria-labelledby="ariaLabelledby"
      :data-field="dataField"
      autocomplete="off"
      @update:model-value="handleInput"
      @focus="handleFocus"
      @blur="handleBlur"
    >
      <template
        v-if="showCurrencyPrefix && currencyPrefix"
        #prefix-icon
      >
        <span
          class="jg-money-input__prefix"
          aria-hidden="true"
        >{{ currencyPrefix }}</span>
      </template>
      <template #suffix>
        <span class="jg-money-input__suffix">元</span>
      </template>
    </t-input>
    <small
      v-if="visibleError"
      class="jg-money-input__error"
      role="alert"
    >
      {{ visibleError }}
    </small>
    <small
      v-else-if="rmbHint"
      class="jg-money-input__rmb-hint"
    >
      {{ rmbHint }}
    </small>
  </div>
</template>

<style scoped>
.jg-money-input {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
  width: 100%;
}

.jg-money-input__control :deep(input) {
  font-variant-numeric: tabular-nums;
}

.jg-money-input__control--right :deep(input) {
  text-align: right;
}

.jg-money-input__prefix,
.jg-money-input__suffix {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  user-select: none;
}

.jg-money-input__error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-money-input__rmb-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  line-height: var(--jg-line-height-body);
  word-break: break-word;
}
</style>
