<template>
  <div
    v-if="required"
    class="approval-self-review-fields"
    data-testid="self-review-fields"
  >
    <t-alert
      theme="warning"
      title="本人单据审批确认"
      :message="resolvedMessage"
      data-testid="self-review-alert"
    />
    <div
      ref="reasonFieldRef"
      class="approval-self-review-fields__field"
      data-testid="self-review-reason-field"
    >
      <label
        :for="reasonInputId"
        class="approval-self-review-fields__label"
      >
        自审原因<span
          class="approval-self-review-fields__required"
          aria-hidden="true"
        >*</span>
      </label>
      <t-textarea
        :id="reasonInputId"
        ref="reasonInputRef"
        v-model="reasonModel"
        :disabled="disabled"
        :status="normalizedReasonError ? 'error' : 'default'"
        :autosize="{ minRows: 2, maxRows: 4 }"
        placeholder="请填写独立的自审原因"
        data-testid="self-review-reason"
      />
      <p
        v-if="normalizedReasonError"
        class="approval-self-review-fields__error"
        role="alert"
        data-testid="self-review-reason-error"
      >
        {{ normalizedReasonError }}
      </p>
    </div>
    <div
      ref="passwordFieldRef"
      class="approval-self-review-fields__field"
      data-testid="self-review-password-field"
    >
      <label
        :for="passwordInputId"
        class="approval-self-review-fields__label"
      >
        当前登录密码<span
          class="approval-self-review-fields__required"
          aria-hidden="true"
        >*</span>
      </label>
      <t-input
        :id="passwordInputId"
        ref="passwordInputRef"
        v-model="passwordModel"
        type="password"
        autocomplete="current-password"
        :disabled="disabled"
        :status="normalizedPasswordError ? 'error' : 'default'"
        placeholder="请输入当前密码"
        data-testid="self-review-password"
      />
      <p
        v-if="normalizedPasswordError"
        class="approval-self-review-fields__error"
        role="alert"
        data-testid="self-review-password-error"
      >
        {{ normalizedPasswordError }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";

export type ApprovalSelfReviewFieldKey = "reason" | "password";

const DEFAULT_SELF_REVIEW_MESSAGE =
  "当前单据与您本人关联（您是报销人/申请人或发起人），且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";

let selfReviewFieldSeq = 0;

const props = withDefaults(
  defineProps<{
    required: boolean;
    selfReviewReason: string;
    confirmationPassword: string;
    disabled?: boolean;
    message?: string;
    reasonError?: string;
    passwordError?: string;
  }>(),
  {
    disabled: false,
    message: undefined,
    reasonError: "",
    passwordError: ""
  }
);

const emit = defineEmits<{
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
}>();

const instanceId = ++selfReviewFieldSeq;
const reasonInputId = `approval-self-review-reason-${instanceId}`;
const passwordInputId = `approval-self-review-password-${instanceId}`;

type FocusableControlRef = {
  focus?: (options?: { preventScroll?: boolean }) => void;
  $el?: HTMLElement;
};

const reasonFieldRef = ref<HTMLElement | null>(null);
const passwordFieldRef = ref<HTMLElement | null>(null);
const reasonInputRef = ref<FocusableControlRef | null>(null);
const passwordInputRef = ref<FocusableControlRef | null>(null);

const resolvedMessage = computed(() => props.message?.trim() || DEFAULT_SELF_REVIEW_MESSAGE);
const normalizedReasonError = computed(() => props.reasonError.trim());
const normalizedPasswordError = computed(() => props.passwordError.trim());

const reasonModel = computed({
  get: () => props.selfReviewReason,
  set: (value: string) => emit("update:selfReviewReason", value)
});
const passwordModel = computed({
  get: () => props.confirmationPassword,
  set: (value: string) => emit("update:confirmationPassword", value)
});

function scrollAndFocusControl(
  fieldEl: HTMLElement | null,
  inputRef: FocusableControlRef | null,
  selector: string
) {
  const scrollTarget = fieldEl ?? inputRef?.$el ?? null;
  if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
    scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  if (inputRef && typeof inputRef.focus === "function") {
    inputRef.focus({ preventScroll: true });
    return;
  }
  const hostEl = inputRef?.$el ?? fieldEl;
  if (hostEl && typeof hostEl.querySelector === "function") {
    const nativeInput = hostEl.querySelector<HTMLElement>(selector);
    if (nativeInput && typeof nativeInput.focus === "function") {
      nativeInput.focus({ preventScroll: true });
    }
  }
}

function focusField(field: ApprovalSelfReviewFieldKey) {
  if (field === "reason") {
    scrollAndFocusControl(reasonFieldRef.value, reasonInputRef.value, "textarea");
    return;
  }
  scrollAndFocusControl(passwordFieldRef.value, passwordInputRef.value, "input");
}

defineExpose({
  focusField
});
</script>

<style scoped>
.approval-self-review-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.approval-self-review-fields__field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
  scroll-margin-top: var(--jg-layout-header-height);
}

.approval-self-review-fields__label {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.approval-self-review-fields__required {
  color: var(--jg-color-danger);
  margin-left: var(--jg-space-xs);
}

.approval-self-review-fields__error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}
</style>
