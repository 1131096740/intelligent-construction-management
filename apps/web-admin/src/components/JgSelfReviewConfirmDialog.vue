<script lang="ts">
export type SelfReviewConfirmIntent = "approve" | "return" | "reject";

export function formatSelfReviewConfirmButtonLabel(
  intent: SelfReviewConfirmIntent,
  actionLabel: string
): string {
  const trimmed = actionLabel.trim();
  if (intent === "approve") {
    return `验证密码并${trimmed || "同意通过"}`;
  }
  if (trimmed.includes("退回上一")) {
    return "验证密码并退回上一节点";
  }
  if (intent === "return") {
    return "验证密码并退回修改";
  }
  return "验证密码并驳回";
}
</script>

<script setup lang="ts">
import { isPasswordFieldErrorCode } from "@jiangkong/shared-domain";
import { computed, nextTick, ref, watch } from "vue";
import ApprovalSelfReviewFields, {
  DEFAULT_SELF_REVIEW_QUICK_REASONS,
  type ApprovalSelfReviewFieldKey
} from "./ApprovalSelfReviewFields.vue";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    intent: SelfReviewConfirmIntent;
    actionLabel?: string;
    actionSummary?: string;
    title?: string;
    subtitle?: string;
    message?: string;
    quickReasons?: readonly string[];
    selfReviewReason: string;
    confirmationPassword: string;
    passwordInputKey?: number;
    busy?: boolean;
    error?: string;
    errorCode?: string | null;
    reasonError?: string;
    passwordError?: string;
  }>(),
  {
    actionLabel: "同意通过",
    actionSummary: "",
    title: "本人单据自审确认",
    subtitle: "",
    message: undefined,
    quickReasons: () => DEFAULT_SELF_REVIEW_QUICK_REASONS,
    passwordInputKey: 0,
    busy: false,
    error: "",
    errorCode: null,
    reasonError: "",
    passwordError: ""
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
  confirm: [];
  cancel: [];
}>();

const selfReviewFieldsRef = ref<{ focusField?: (field: ApprovalSelfReviewFieldKey) => void } | null>(
  null
);

const resolvedTitle = computed(() => props.title.trim() || "本人单据自审确认");
const normalizedSubtitle = computed(() => props.subtitle.trim());
const normalizedActionSummary = computed(() => props.actionSummary.trim());
const normalizedError = computed(() => props.error.trim());

const isServerPasswordError = computed(() =>
  Boolean(
    normalizedError.value &&
      (isPasswordFieldErrorCode(props.errorCode) || normalizedError.value.includes("密码"))
  )
);

const effectivePasswordError = computed(() => {
  if (props.passwordError.trim()) return props.passwordError.trim();
  if (isServerPasswordError.value) return normalizedError.value;
  return "";
});

const confirmButtonLabel = computed(() =>
  formatSelfReviewConfirmButtonLabel(props.intent, props.actionLabel)
);

const confirmButtonTheme = computed<"primary" | "danger">(() =>
  props.intent === "reject" ? "danger" : "primary"
);

const selfReviewReasonModel = computed<string>({
  get: () => props.selfReviewReason,
  set: (value: string) => emit("update:selfReviewReason", value)
});

const confirmationPasswordModel = computed<string>({
  get: () => props.confirmationPassword,
  set: (value: string) => emit("update:confirmationPassword", value)
});

function isDesktopViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return !window.matchMedia("(max-width: 767px)").matches;
}

function focusField(field: ApprovalSelfReviewFieldKey) {
  selfReviewFieldsRef.value?.focusField?.(field);
}

watch(
  () => props.visible,
  async (nextVisible, prevVisible) => {
    if (!nextVisible || prevVisible) return;
    if (!isDesktopViewport()) return;
    await nextTick();
    if (!props.visible) return;
    if (props.selfReviewReason.trim()) {
      focusField("password");
    } else {
      focusField("reason");
    }
  }
);

watch(
  [() => props.visible, isServerPasswordError, normalizedError, () => props.busy],
  async ([visible, pwdErr, , busy], [, prevPwdErr, prevErr, prevBusy]) => {
    if (!visible || busy || !pwdErr) return;
    const errorArrived = !prevPwdErr || normalizedError.value !== prevErr || prevBusy;
    if (!errorArrived) return;
    await nextTick();
    if (props.visible && !props.busy) {
      focusField("password");
    }
  }
);

function handleQuickReasonSelected() {
  if (!isDesktopViewport()) return;
  void nextTick(() => {
    if (props.visible && !props.busy) {
      focusField("password");
    }
  });
}

function handleVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  emit("update:visible", nextVisible);
  if (!nextVisible) {
    emit("cancel");
  }
}

function handleCancel() {
  if (props.busy) return;
  emit("update:visible", false);
  emit("cancel");
}

function handleConfirm() {
  if (props.busy) return;
  emit("confirm");
}

defineExpose({
  focusField
});
</script>

<template>
  <t-dialog
    :visible="visible"
    attach="body"
    placement="center"
    width="min(440px, 94vw)"
    class="jg-self-review-dialog-ctx"
    dialog-class-name="jg-self-review-dialog"
    :destroy-on-close="true"
    :close-btn="!busy"
    :close-on-overlay-click="!busy"
    :close-on-esc-keydown="!busy"
    :z-index="2555"
    :aria-label="resolvedTitle"
    data-testid="jg-self-review-confirm-dialog"
    @update:visible="handleVisibleChange"
  >
    <template #header>
      <div class="jg-self-review-dialog__header">
        <h2 class="jg-self-review-dialog__title">
          {{ resolvedTitle }}
        </h2>
        <p
          v-if="normalizedSubtitle"
          class="jg-self-review-dialog__subtitle"
        >
          {{ normalizedSubtitle }}
        </p>
      </div>
    </template>

    <div
      class="jg-self-review-dialog__body"
      data-testid="jg-self-review-confirm-body"
    >
      <t-alert
        v-if="normalizedError && !isServerPasswordError"
        theme="error"
        :message="normalizedError"
        data-testid="self-review-dialog-error"
      />

      <ApprovalSelfReviewFields
        ref="selfReviewFieldsRef"
        :required="true"
        :compact="true"
        :disabled="busy"
        :message="message"
        :quick-reasons="quickReasons"
        :password-input-key="passwordInputKey"
        :reason-error="reasonError"
        :password-error="effectivePasswordError"
        :self-review-reason="selfReviewReasonModel"
        :confirmation-password="confirmationPasswordModel"
        @update:self-review-reason="(value: string) => { selfReviewReasonModel = value; }"
        @update:confirmation-password="(value: string) => { confirmationPasswordModel = value; }"
        @quick-reason-selected="handleQuickReasonSelected"
        @enter-submit="handleConfirm"
      >
        <template #after-notice>
          <p
            v-if="normalizedActionSummary"
            class="jg-self-review-dialog__summary"
            data-testid="self-review-action-summary"
          >
            <span class="jg-self-review-dialog__summary-label">本次操作：</span>
            <span class="jg-self-review-dialog__summary-value">{{ normalizedActionSummary }}</span>
          </p>
        </template>
      </ApprovalSelfReviewFields>
    </div>

    <template #footer>
      <div
        class="jg-self-review-dialog__footer"
        data-testid="self-review-dialog-footer"
      >
        <t-button
          theme="default"
          variant="outline"
          class="jg-self-review-dialog__cancel-btn"
          :disabled="busy"
          data-testid="self-review-dialog-cancel"
          @click="handleCancel"
        >
          取消
        </t-button>
        <t-button
          :theme="confirmButtonTheme"
          class="jg-self-review-dialog__confirm-btn"
          :loading="busy"
          :disabled="busy"
          data-testid="self-review-dialog-confirm"
          @click="handleConfirm"
        >
          {{ confirmButtonLabel }}
        </t-button>
      </div>
    </template>
  </t-dialog>
</template>

<style scoped>
.jg-self-review-dialog__header {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding-right: var(--jg-space-xl);
}

.jg-self-review-dialog__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-card-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  overflow-wrap: break-word;
}

.jg-self-review-dialog__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-self-review-dialog__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-self-review-dialog__summary {
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: break-word;
}

.jg-self-review-dialog__summary-label {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-medium);
}

.jg-self-review-dialog__summary-value {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.jg-self-review-dialog__footer {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: var(--jg-space-sm);
  width: 100%;
}

.jg-self-review-dialog__cancel-btn,
.jg-self-review-dialog__confirm-btn {
  width: 100%;
  min-height: 44px;
  margin: 0;
}

:global(.t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__body) {
  min-height: 0;
  overflow-y: auto;
}

@media (max-width: 767px) {
  .jg-self-review-dialog__header {
    padding-right: var(--jg-space-lg);
  }

  :global(.t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog__position) {
    align-items: flex-end;
    padding: 0;
  }

  :global(.t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog) {
    display: flex;
    flex-direction: column;
    width: 100% !important;
    max-width: 100%;
    max-height: var(--jg-visible-height, 100dvh);
    margin: 0;
    padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom));
    border-radius: var(--jg-radius-overlay) var(--jg-radius-overlay) 0 0;
  }

  :global(.t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__body) {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  :global(.t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__footer) {
    flex-shrink: 0;
    padding-top: var(--jg-space-sm);
    padding-bottom: 0;
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog) {
    max-height: var(--jg-visible-height, 100dvh);
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__header) {
    padding-bottom: var(--jg-space-xs);
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__body) {
    padding-top: var(--jg-space-xs);
    padding-bottom: var(--jg-space-xs);
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-self-review-dialog-ctx .t-dialog.jg-self-review-dialog .t-dialog__footer) {
    padding-top: var(--jg-space-xs);
    padding-bottom: 0;
  }

  html[data-keyboard="open"] .jg-self-review-dialog__subtitle {
    display: none;
  }
}
</style>
