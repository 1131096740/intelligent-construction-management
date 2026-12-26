<script setup lang="ts">
import { isPasswordFieldErrorCode } from "@jiangkong/shared-domain";
import { computed, ref, watch } from "vue";
import {
  sensitiveActionValidationErrors,
  type SensitiveActionFact
} from "./sensitive-action-dialog.config";

const props = withDefaults(defineProps<{
  modelValue: boolean;
  title: string;
  description: string;
  facts?: SensitiveActionFact[];
  confirmText?: string;
  confirmTheme?: "primary" | "danger";
  placement?: "top" | "center";
  requireReason?: boolean;
  requirePassword?: boolean;
  reasonLabel?: string;
  loading?: boolean;
  error?: string;
  errorCode?: string | null;
  errorField?: "password" | "reason" | null;
}>(), {
  facts: () => [],
  confirmText: "确认",
  confirmTheme: "danger",
  requireReason: false,
  requirePassword: false,
  reasonLabel: "操作原因",
  loading: false,
  error: "",
  errorCode: null,
  errorField: null
});

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  confirm: [values: { reason: string; password: string }];
  cancel: [];
}>();

const reason = ref("");
const password = ref("");
const localError = ref("");
const reasonError = ref("");
const passwordError = ref("");
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});
const visibleFacts = computed(() =>
  (props.facts ?? []).filter((fact) => fact.label.trim() && fact.value.trim())
);
const reasonStatus = computed(() =>
  reasonError.value || (props.requireReason && props.errorField === "reason")
    ? "error"
    : "default"
);
const passwordStatus = computed(() =>
  passwordError.value ||
  (props.requirePassword &&
    (props.errorField === "password" || isPasswordFieldErrorCode(props.errorCode)))
    ? "error"
    : "default"
);

watch(
  () => props.modelValue,
  (isVisible) => {
    if (!isVisible) return;
    reason.value = "";
    password.value = "";
    localError.value = "";
    reasonError.value = "";
    passwordError.value = "";
  }
);

watch(reason, () => {
  if (!reasonError.value) return;
  if (reason.value.trim()) {
    reasonError.value = "";
    if (!passwordError.value) localError.value = "";
  }
});

watch(password, () => {
  if (!passwordError.value) return;
  if (password.value.trim()) {
    passwordError.value = "";
    if (!reasonError.value) localError.value = "";
  }
});

function close() {
  if (props.loading) return;
  visible.value = false;
  emit("cancel");
}

function confirm() {
  if (props.loading) return;
  const validation = sensitiveActionValidationErrors({
    requireReason: props.requireReason,
    reason: reason.value,
    requirePassword: props.requirePassword,
    password: password.value
  });
  reasonError.value = validation.reason;
  passwordError.value = validation.password;
  localError.value = validation.summary;
  if (localError.value) return;
  emit("confirm", { reason: reason.value.trim(), password: password.value });
}
</script>

<template>
  <t-dialog
    v-model:visible="visible"
    attach="body"
    :header="title"
    :placement="placement"
    :close-btn="!loading"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="!loading"
    width="520px"
    @close="close"
  >
    <div class="sensitive-action-dialog">
      <slot name="summary" />
      <dl
        v-if="visibleFacts.length"
        class="sensitive-action-dialog__facts"
      >
        <div
          v-for="fact in visibleFacts"
          :key="`${fact.label}:${fact.value}`"
          class="sensitive-action-dialog__fact-row"
        >
          <dt>{{ fact.label }}</dt>
          <dd :class="{ 'is-emphasis': fact.emphasis }">
            {{ fact.value }}
          </dd>
        </div>
      </dl>
      <t-alert
        theme="warning"
        title="请确认业务影响"
        :message="description"
      />
      <slot />
      <label v-if="requireReason">
        <span>{{ reasonLabel }} <b aria-hidden="true">*</b></span>
        <t-textarea
          v-model="reason"
          :disabled="loading"
          :status="reasonStatus"
          :autosize="{ minRows: 3, maxRows: 5 }"
          placeholder="说明本次操作原因"
        />
        <span
          v-if="reasonError"
          class="sensitive-action-dialog__field-error"
          role="alert"
        >{{ reasonError }}</span>
      </label>
      <label v-if="requirePassword">
        <span>当前登录密码 <b aria-hidden="true">*</b></span>
        <t-input
          v-model="password"
          type="password"
          autocomplete="current-password"
          :disabled="loading"
          :status="passwordStatus"
          placeholder="用于确认当前操作者身份"
          @enter="confirm"
        />
        <span
          v-if="passwordError"
          class="sensitive-action-dialog__field-error"
          role="alert"
        >{{ passwordError }}</span>
      </label>
      <t-alert
        v-if="error || localError"
        theme="error"
        title="暂时无法提交"
        :message="error || localError"
      />
    </div>
    <template #footer>
      <t-button
        :disabled="loading"
        variant="outline"
        @click="close"
      >
        取消
      </t-button>
      <t-button
        :theme="confirmTheme"
        :loading="loading"
        :disabled="loading"
        @click="confirm"
      >
        {{ confirmText }}
      </t-button>
    </template>
  </t-dialog>
</template>

<style scoped>
.sensitive-action-dialog,
.sensitive-action-dialog label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.sensitive-action-dialog {
  gap: var(--jg-space-lg);
}

.sensitive-action-dialog__facts {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.sensitive-action-dialog__fact-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.sensitive-action-dialog__fact-row dt {
  margin: 0;
  color: var(--jg-color-text-secondary);
  flex-shrink: 0;
}

.sensitive-action-dialog__fact-row dd {
  min-width: 0;
  margin: 0;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.sensitive-action-dialog__fact-row dd.is-emphasis {
  font-weight: var(--jg-font-weight-semibold, 600);
  color: var(--jg-color-danger);
}

.sensitive-action-dialog label > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.sensitive-action-dialog b {
  color: var(--jg-color-danger);
}

.sensitive-action-dialog__field-error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .sensitive-action-dialog__fact-row {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--jg-space-xs);
  }

  .sensitive-action-dialog__fact-row dd {
    text-align: left;
  }
}
</style>
