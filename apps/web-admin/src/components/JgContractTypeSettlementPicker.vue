<script setup lang="ts">
import { computed, ref, watch } from "vue";
import JgStatusTag from "./JgStatusTag.vue";
import {
  OTHER_CONTRACT_SETTLEMENT_CHOICES,
  getContractPrimaryCategoryOptions,
  resolvePickerEmissionOnCategoryChange,
  resolvePickerStateFromModel,
  type ContractPickerRelationship,
  type ContractPrimaryCategoryKey,
  type OtherContractSettlementChoiceValue
} from "./contract-type-picker.config";

const props = withDefaults(defineProps<{
  modelValue: string;
  relationship?: ContractPickerRelationship;
  disabled?: boolean;
  allowChangeSupplement?: boolean;
  shortLabels?: boolean;
  placeholder?: string;
  selectAriaLabel?: string;
  testIdPrefix?: string;
  resetKey?: string | number;
}>(), {
  relationship: "inside",
  disabled: false,
  allowChangeSupplement: false,
  shortLabels: false,
  placeholder: "请选择合同类型",
  selectAriaLabel: "合同类型",
  testIdPrefix: "contract-type-picker",
  resetKey: 0
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  change: [value: string];
}>();

const initial = resolvePickerStateFromModel(props.modelValue, props.relationship);
const primaryCategory = ref<ContractPrimaryCategoryKey | "">(initial.primaryCategory);
const otherSettlementMode = ref<OtherContractSettlementChoiceValue | "">(initial.otherMode);
const ignoringNextEmptyEcho = ref(false);

const categoryOptions = computed(() =>
  getContractPrimaryCategoryOptions({
    allowChangeSupplement: props.allowChangeSupplement && primaryCategory.value === "change_supplement",
    shortLabels: props.shortLabels
  })
);

const isUpward = computed(() => props.relationship === "upward");
const showOtherSettlementChoices = computed(
  () => primaryCategory.value === "other" && !isUpward.value
);
const showOtherPendingWarning = computed(
  () => showOtherSettlementChoices.value && !otherSettlementMode.value
);

const standardCategoryHint = computed(() => {
  if (!primaryCategory.value || primaryCategory.value === "change_supplement") return "";
  if (primaryCategory.value === "other") {
    return isUpward.value ? "对上合同统一办理结算，不支持免结算直接付款" : "";
  }
  if (isUpward.value) {
    return "对上合同统一办理结算，不进入下游付款链路";
  }
  return "需先结算后付款 · 合同主管 1 岗复核已签结算后自动计入项目成本，支持合同预付款";
});

function reset() {
  primaryCategory.value = "";
  otherSettlementMode.value = "";
  ignoringNextEmptyEcho.value = false;
}

watch(
  () => props.resetKey,
  () => {
    const clean = typeof props.modelValue === "string" ? props.modelValue.trim() : "";
    if (!clean) {
      reset();
      return;
    }
    const resolved = resolvePickerStateFromModel(clean, props.relationship);
    primaryCategory.value = resolved.primaryCategory;
    otherSettlementMode.value = resolved.otherMode;
    ignoringNextEmptyEcho.value = false;
  }
);

watch(
  () => props.modelValue,
  (nextValue) => {
    const clean = typeof nextValue === "string" ? nextValue.trim() : "";
    if (!clean) {
      if (ignoringNextEmptyEcho.value) {
        ignoringNextEmptyEcho.value = false;
        return;
      }
      primaryCategory.value = "";
      otherSettlementMode.value = "";
      return;
    }
    const resolved = resolvePickerStateFromModel(clean, props.relationship);
    primaryCategory.value = resolved.primaryCategory;
    otherSettlementMode.value = resolved.otherMode;
    ignoringNextEmptyEcho.value = false;
  }
);

watch(
  () => props.relationship,
  (nextRel) => {
    if (nextRel === "upward" && primaryCategory.value === "other") {
      ignoringNextEmptyEcho.value = false;
      otherSettlementMode.value = "other";
      if (props.modelValue !== "other") {
        emit("update:modelValue", "other");
        emit("change", "other");
      }
    }
  }
);

function onPrimaryCategoryChange(rawValue: unknown) {
  if (props.disabled) return;
  const nextCategory = (typeof rawValue === "string" ? rawValue.trim() : "") as
    | ContractPrimaryCategoryKey
    | "";
  const next = resolvePickerEmissionOnCategoryChange(nextCategory, props.relationship);
  primaryCategory.value = next.primaryCategory;
  otherSettlementMode.value = next.otherMode;
  const willEmitValue = props.modelValue !== next.emittedValue;
  ignoringNextEmptyEcho.value =
    next.primaryCategory === "other" &&
    !isUpward.value &&
    next.emittedValue === "" &&
    willEmitValue;
  if (willEmitValue) {
    emit("update:modelValue", next.emittedValue);
    emit("change", next.emittedValue);
  }
}

function onOtherSettlementChange(rawValue: unknown) {
  if (props.disabled || isUpward.value) return;
  const choice = typeof rawValue === "string" ? rawValue.trim() : "";
  if (choice !== "other" && choice !== "general_direct_payment") return;
  otherSettlementMode.value = choice;
  ignoringNextEmptyEcho.value = false;
  if (props.modelValue !== choice) {
    emit("update:modelValue", choice);
    emit("change", choice);
  }
}

defineExpose({
  primaryCategory,
  otherSettlementMode,
  showOtherSettlementChoices,
  showOtherPendingWarning,
  reset,
  onPrimaryCategoryChange,
  onOtherSettlementChange
});
</script>

<template>
  <div
    class="jg-contract-type-picker"
    :data-testid="testIdPrefix"
  >
    <t-select
      :model-value="primaryCategory"
      :options="categoryOptions"
      :disabled="disabled"
      :placeholder="placeholder"
      :aria-label="selectAriaLabel"
      :data-testid="`${testIdPrefix}-category`"
      @change="onPrimaryCategoryChange"
    />

    <p
      v-if="standardCategoryHint"
      class="jg-contract-type-picker__hint"
    >
      {{ standardCategoryHint }}
    </p>

    <div
      v-if="showOtherSettlementChoices"
      class="jg-contract-type-picker__other-panel"
      :class="{ 'jg-contract-type-picker__other-panel--pending': showOtherPendingWarning }"
      :data-testid="`${testIdPrefix}-other-mode`"
    >
      <div class="jg-contract-type-picker__other-header">
        <span class="jg-contract-type-picker__other-title">
          本合同如何办理结算与付款<span
            class="jg-contract-type-picker__required"
            aria-hidden="true"
          >*</span>
        </span>
        <JgStatusTag
          v-if="showOtherPendingWarning"
          label="请二选一后继续"
          tone="warning"
        />
      </div>

      <t-radio-group
        :model-value="otherSettlementMode"
        :disabled="disabled"
        class="jg-contract-type-picker__radios"
        @change="onOtherSettlementChange"
      >
        <div
          v-for="choice in OTHER_CONTRACT_SETTLEMENT_CHOICES"
          :key="choice.value"
          class="jg-contract-type-picker__option"
          :class="{
            'jg-contract-type-picker__option--selected': otherSettlementMode === choice.value
          }"
          :data-testid="`${testIdPrefix}-option-${choice.value}`"
        >
          <t-radio :value="choice.value">
            <span class="jg-contract-type-picker__option-head">
              <span class="jg-contract-type-picker__option-label">{{ choice.label }}</span>
              <JgStatusTag
                :label="choice.badge"
                :tone="choice.badgeTone"
              />
            </span>
          </t-radio>
          <p class="jg-contract-type-picker__option-desc">
            {{ choice.description }}
          </p>
        </div>
      </t-radio-group>
    </div>
  </div>
</template>

<style scoped>
.jg-contract-type-picker {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-contract-type-picker__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  color: var(--jg-color-text-secondary);
}

.jg-contract-type-picker__other-panel {
  display: grid;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-contract-type-picker__other-panel--pending {
  border-color: var(--jg-color-warning);
  background: var(--jg-color-bg-warning-soft);
}

.jg-contract-type-picker__other-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.jg-contract-type-picker__other-title {
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.jg-contract-type-picker__required {
  margin-left: var(--jg-space-xs);
  color: var(--jg-color-danger);
}

.jg-contract-type-picker__radios {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  width: 100%;
}

.jg-contract-type-picker__option {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  background: var(--jg-color-bg-surface);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  transition:
    border-color var(--jg-duration-fast) var(--jg-ease-standard),
    background-color var(--jg-duration-fast) var(--jg-ease-standard);
}

.jg-contract-type-picker__option--selected {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.jg-contract-type-picker__option :deep(.t-radio) {
  align-items: flex-start;
  margin-right: 0;
  white-space: normal;
}

.jg-contract-type-picker__option-head {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.jg-contract-type-picker__option-label {
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.jg-contract-type-picker__option-desc {
  margin: 0;
  padding-left: var(--jg-space-xl);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .jg-contract-type-picker__radios {
    grid-template-columns: 1fr;
  }
}
</style>
