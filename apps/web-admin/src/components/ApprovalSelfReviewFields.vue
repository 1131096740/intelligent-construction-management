<script lang="ts">
export type ApprovalSelfReviewFieldKey = "reason" | "password";

export const DEFAULT_SELF_REVIEW_MESSAGE =
  "当前单据由您本人发起或与您关联，且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";

export const DEFAULT_SELF_REVIEW_QUICK_REASONS = [
  "本人兼任经办与当前审批岗位，复核无误",
  "本人发起并按岗位权限核对，资料属实"
] as const;
</script>

<script setup lang="ts">
import { computed, ref } from "vue";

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
    compact?: boolean;
    quickReasons?: readonly string[];
    passwordInputKey?: number;
  }>(),
  {
    disabled: false,
    message: undefined,
    reasonError: "",
    passwordError: "",
    compact: false,
    quickReasons: () => [],
    passwordInputKey: 0
  }
);

const emit = defineEmits<{
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
  "quick-reason-selected": [value: string];
  "enter-submit": [];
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

const passwordComposing = ref(false);
let lastPasswordCompositionEndAt = 0;

const resolvedMessage = computed(() => props.message?.trim() || DEFAULT_SELF_REVIEW_MESSAGE);
const normalizedReasonError = computed(() => props.reasonError.trim());
const normalizedPasswordError = computed(() => props.passwordError.trim());

const normalizedQuickReasons = computed(() => {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of props.quickReasons ?? []) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    list.push(trimmed);
  }
  return list;
});

const reasonModel = computed({
  get: () => props.selfReviewReason,
  set: (value: string) => emit("update:selfReviewReason", value)
});

const passwordModel = computed({
  get: () => props.confirmationPassword,
  set: (value: string) => emit("update:confirmationPassword", value)
});

function isQuickReasonSelected(phrase: string): boolean {
  return reasonModel.value.trim() === phrase;
}

function selectQuickReason(phrase: string) {
  if (props.disabled) return;
  reasonModel.value = phrase;
  emit("quick-reason-selected", phrase);
}

function handlePasswordCompositionStart() {
  passwordComposing.value = true;
}

function handlePasswordCompositionEnd() {
  passwordComposing.value = false;
  lastPasswordCompositionEndAt = Date.now();
}

function isImeEnterEvent(event?: KeyboardEvent | null): boolean {
  if (passwordComposing.value) return true;
  if (Date.now() - lastPasswordCompositionEndAt < 50) return true;
  if (!event) return false;
  return Boolean(event.isComposing || event.keyCode === 229);
}

function handlePasswordEnter(_value: string | number, context?: { e?: KeyboardEvent }) {
  if (props.disabled) return;
  if (isImeEnterEvent(context?.e)) return;
  emit("enter-submit");
}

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

<template>
  <div
    v-if="required"
    :class="[
      'approval-self-review-fields',
      { 'approval-self-review-fields--compact': compact }
    ]"
    data-testid="self-review-fields"
  >
    <p
      v-if="compact"
      class="approval-self-review-fields__compact-notice"
      role="status"
      data-testid="self-review-compact-notice"
    >
      {{ resolvedMessage }}
    </p>
    <t-alert
      v-else
      theme="warning"
      title="本人单据审批确认"
      :message="resolvedMessage"
      data-testid="self-review-alert"
    />

    <slot name="after-notice" />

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
      <div
        v-if="normalizedQuickReasons.length > 0"
        class="approval-self-review-fields__quick-list"
        role="group"
        aria-label="常用自审原因"
        data-testid="self-review-quick-reasons"
      >
        <t-button
          v-for="phrase in normalizedQuickReasons"
          :key="phrase"
          size="small"
          variant="outline"
          :theme="isQuickReasonSelected(phrase) ? 'primary' : 'default'"
          :class="[
            'approval-self-review-fields__quick-chip',
            { 'is-selected': isQuickReasonSelected(phrase) }
          ]"
          :disabled="disabled"
          :aria-pressed="isQuickReasonSelected(phrase)"
          :data-quick-reason="phrase"
          @click="selectQuickReason(phrase)"
        >
          {{ phrase }}
        </t-button>
      </div>
      <t-textarea
        :id="reasonInputId"
        ref="reasonInputRef"
        v-model="reasonModel"
        :disabled="disabled"
        :status="normalizedReasonError ? 'error' : 'default'"
        :autosize="compact ? { minRows: 2, maxRows: 3 } : { minRows: 2, maxRows: 4 }"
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
      @compositionstart="handlePasswordCompositionStart"
      @compositionend="handlePasswordCompositionEnd"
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
      <div class="approval-self-review-fields__password-wrap">
        <t-input
          :id="passwordInputId"
          :key="passwordInputKey"
          ref="passwordInputRef"
          v-model="passwordModel"
          type="password"
          size="large"
          autocomplete="current-password"
          :clearable="false"
          :disabled="disabled"
          :status="normalizedPasswordError ? 'error' : 'default'"
          placeholder="请输入当前密码"
          data-testid="self-review-password"
          @enter="handlePasswordEnter"
        />
      </div>
      <p
        class="approval-self-review-fields__hint"
        data-testid="self-review-password-hint"
      >
        使用您登录建工智管的账号密码（忘记请联系管理员）
      </p>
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

<style scoped>
.approval-self-review-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.approval-self-review-fields--compact {
  gap: var(--jg-space-sm);
}

.approval-self-review-fields__compact-notice {
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-warning-soft);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-warning);
  border-radius: var(--jg-radius-control);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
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

.approval-self-review-fields__quick-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.approval-self-review-fields__quick-chip {
  flex: 0 1 auto;
  max-width: 100%;
  height: auto;
  min-height: var(--jg-layout-control-min-height);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  white-space: normal;
  text-align: left;
  line-height: var(--jg-line-height-compact);
}

.approval-self-review-fields__quick-chip.is-selected {
  background: var(--jg-color-bg-brand-soft);
  border-color: var(--jg-color-brand);
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-medium);
}

.approval-self-review-fields__password-wrap :deep(.t-input) {
  min-height: 44px;
}

.approval-self-review-fields__password-wrap :deep(.t-input__suffix-icon) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 40px;
  min-height: 40px;
  margin-right: calc(var(--jg-space-xs) * -1);
}

.approval-self-review-fields__hint {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.approval-self-review-fields__error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}
</style>
