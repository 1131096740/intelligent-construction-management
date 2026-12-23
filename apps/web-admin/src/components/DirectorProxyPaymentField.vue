<script setup lang="ts">
import { computed } from "vue";
import {
  DIRECTOR_PROXY_REASON_MAX_LENGTH,
  DIRECTOR_PROXY_REASON_MIN_LENGTH,
  DIRECTOR_PROXY_WARNING_MESSAGE
} from "../lib/payment-execution-role";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    visible: boolean;
    disabled?: boolean;
    warningMessage?: string;
    label?: string;
    placeholder?: string;
  }>(),
  {
    disabled: false,
    warningMessage: DIRECTOR_PROXY_WARNING_MESSAGE,
    label: "财务主管代办原因",
    placeholder: "请填写代出纳办理对公实付的具体原因（2-500字），将记入审计日志"
  }
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const trimmedLength = computed(() => props.modelValue.trim().length);
const isTooShort = computed(
  () => trimmedLength.value > 0 && trimmedLength.value < DIRECTOR_PROXY_REASON_MIN_LENGTH
);

function onUpdateValue(value: string | number) {
  emit("update:modelValue", String(value ?? ""));
}
</script>

<template>
  <section
    v-if="visible"
    class="director-proxy-payment-field"
    aria-label="财务主管代出纳办理说明"
  >
    <t-alert
      theme="warning"
      :message="warningMessage"
    />
    <t-form-item
      :label="label"
      required-mark
    >
      <div class="director-proxy-payment-field__input-wrap">
        <t-textarea
          :model-value="modelValue"
          :disabled="disabled"
          :maxlength="DIRECTOR_PROXY_REASON_MAX_LENGTH"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :placeholder="placeholder"
          aria-label="财务主管代办原因"
          @update:model-value="onUpdateValue"
        />
        <div class="director-proxy-payment-field__meta">
          <span
            v-if="isTooShort"
            class="director-proxy-payment-field__hint director-proxy-payment-field__hint--warning"
          >
            至少填写 {{ DIRECTOR_PROXY_REASON_MIN_LENGTH }} 个字
          </span>
          <span
            v-else
            class="director-proxy-payment-field__hint"
          >
            代办原因与登录密码将同步留痕至审计日志
          </span>
          <span class="director-proxy-payment-field__counter jg-mono-code">
            {{ trimmedLength }} / {{ DIRECTOR_PROXY_REASON_MAX_LENGTH }}
          </span>
        </div>
      </div>
    </t-form-item>
  </section>
</template>

<style scoped>
.director-proxy-payment-field {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
  min-width: 0;
}

.director-proxy-payment-field :deep(.t-form__item) {
  margin-bottom: 0;
}

.director-proxy-payment-field__input-wrap {
  display: grid;
  gap: var(--jg-space-xs);
  width: 100%;
  min-width: 0;
}

.director-proxy-payment-field__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.director-proxy-payment-field__hint {
  color: var(--jg-color-text-secondary);
}

.director-proxy-payment-field__hint--warning {
  color: var(--jg-color-warning);
  font-weight: var(--jg-font-weight-medium);
}

.director-proxy-payment-field__counter {
  color: var(--jg-color-text-tertiary);
  white-space: nowrap;
}
</style>
