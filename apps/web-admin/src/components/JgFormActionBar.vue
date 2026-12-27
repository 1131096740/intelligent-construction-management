<script lang="ts">
export interface JgFormActionBarMissingItem {
  label: string;
  selector?: string;
  fieldId?: string;
  onLocate?: () => void;
}

export function normalizeFormActionBarMissingItems(
  missingItems?: readonly (string | JgFormActionBarMissingItem)[],
  missingSummary?: string,
  missingCount = 0
): JgFormActionBarMissingItem[] {
  if (missingItems?.length) {
    return missingItems
      .map((entry) => (typeof entry === "string" ? { label: entry.trim() } : { ...entry, label: entry.label.trim() }))
      .filter((entry) => entry.label.length > 0);
  }
  const summary = (missingSummary ?? "").trim();
  if (summary) {
    return summary
      .split(/[、,，;；]+/u)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((label) => ({ label }));
  }
  if (missingCount > 0) {
    return [{ label: "请向上核对带红色星号（*）的必填项" }];
  }
  return [];
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import JgAmount from "./JgAmount.vue";

const LEADING_CURRENCY_AMOUNT_RE = /^(?:([+-])\s*[¥￥]|[¥￥]\s*([+-])?)\s*(\d[\d,]*(?:\.\d+)?)$/u;

const props = withDefaults(defineProps<{
  missingCount?: number;
  missingSummary?: string;
  missingItems?: readonly (string | JgFormActionBarMissingItem)[];
  amountText?: string;
  amountCents?: string | number | bigint | null;
  amountLabel?: string;
  draftHint?: string;
  cancelLabel?: string;
  draftLabel?: string;
  showDraft?: boolean;
  primaryLabel?: string;
  showPrimary?: boolean;
  busy?: boolean;
  draftLoading?: boolean;
  primaryLoading?: boolean;
  disabled?: boolean;
  draftDisabled?: boolean;
  primaryDisabled?: boolean;
}>(), {
  missingCount: undefined,
  missingSummary: "",
  missingItems: undefined,
  amountText: undefined,
  amountCents: undefined,
  amountLabel: "本单合计",
  draftHint: "",
  cancelLabel: "取消",
  draftLabel: "保存草稿",
  showDraft: true,
  primaryLabel: "保存并提交审批",
  showPrimary: true,
  busy: false,
  draftLoading: false,
  primaryLoading: false,
  disabled: false,
  draftDisabled: undefined,
  primaryDisabled: undefined
});

const emit = defineEmits<{
  cancel: [];
  "save-draft": [];
  submit: [];
  "missing-click": [];
  "locate-missing": [payload: { item: JgFormActionBarMissingItem; index: number }];
}>();

const hasCentsAmount = computed(
  () => props.amountCents !== undefined && props.amountCents !== null && String(props.amountCents).trim() !== ""
);

const normalizedAmountValue = computed(() => {
  if (typeof props.amountText !== "string") return undefined;
  const trimmed = props.amountText.trim().replace(/\u2212/gu, "-");
  if (!trimmed) return "";
  const currencyMatch = LEADING_CURRENCY_AMOUNT_RE.exec(trimmed);
  if (currencyMatch) {
    const sign = (currencyMatch[1] ?? currencyMatch[2] ?? "") === "-" ? "-" : "";
    return `${sign}${currencyMatch[3]}`;
  }
  return trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
});

const showAmount = computed(
  () => props.amountCents !== undefined || props.amountText !== undefined
);

const hasMissingStatus = computed(
  () => typeof props.missingCount === "number" && Number.isFinite(props.missingCount)
);

const normalizedMissingCount = computed(() =>
  hasMissingStatus.value ? Math.max(0, Math.trunc(props.missingCount!)) : 0
);

const trimmedMissingSummary = computed(() => props.missingSummary.trim());
const trimmedDraftHint = computed(() => props.draftHint.trim());
const normalizedMissingItems = computed(() =>
  normalizeFormActionBarMissingItems(
    props.missingItems,
    trimmedMissingSummary.value,
    normalizedMissingCount.value
  )
);
const isMissingInteractive = computed(() => hasMissingStatus.value && normalizedMissingCount.value > 0);
const missingDetailOpen = ref(false);

watch(normalizedMissingCount, (count) => {
  if (count <= 0) {
    missingDetailOpen.value = false;
  }
});

function focusAndScrollElement(el: HTMLElement): void {
  if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const focusable = el.matches("input, textarea, select, [tabindex]")
    ? el
    : el.querySelector<HTMLElement>("input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])");
  focusable?.focus({ preventScroll: true });
}

function tryAutoLocateMissingField(item: JgFormActionBarMissingItem): boolean {
  if (typeof document === "undefined") return false;
  if (item.fieldId) {
    const byId = document.getElementById(item.fieldId);
    if (byId) {
      focusAndScrollElement(byId);
      return true;
    }
  }
  if (item.selector) {
    const bySelector = document.querySelector<HTMLElement>(item.selector);
    if (bySelector) {
      focusAndScrollElement(bySelector);
      return true;
    }
  }
  const scope = document.querySelector<HTMLElement>("#main-content") ?? document.body;
  if (!scope) return false;
  const labelText = item.label.trim();
  if (labelText) {
    const labels = scope.querySelectorAll<HTMLElement>("label, .jg-field-label, .t-form__label");
    for (const label of labels) {
      if ((label.textContent ?? "").includes(labelText)) {
        const container =
          label.closest<HTMLElement>(".t-form__item, .jg-field, .field-item, section, fieldset") ??
          label;
        focusAndScrollElement(container);
        return true;
      }
    }
  }
  const firstInvalid = scope.querySelector<HTMLElement>(
    "[aria-invalid='true'], .t-is-error, .jg-field--error"
  );
  if (firstInvalid) {
    focusAndScrollElement(firstInvalid);
    return true;
  }
  return false;
}

function handleMissingBadgeClick() {
  if (!isMissingInteractive.value) return;
  emit("missing-click");
  missingDetailOpen.value = !missingDetailOpen.value;
}

function handleLocateMissingItem(item: JgFormActionBarMissingItem, index: number) {
  missingDetailOpen.value = false;
  item.onLocate?.();
  emit("locate-missing", { item, index });
  tryAutoLocateMissingField(item);
}

const isDraftDisabled = computed(
  () => (props.draftDisabled ?? props.disabled) || props.busy || props.primaryLoading
);
const isPrimaryDisabled = computed(
  () => (props.primaryDisabled ?? props.disabled) || props.busy || props.draftLoading
);
</script>

<template>
  <footer
    class="jg-form-action-bar jg-no-print"
    role="region"
    aria-label="表单底部操作栏"
  >
    <div
      v-if="showAmount || hasMissingStatus || trimmedDraftHint"
      class="jg-form-action-bar__meta"
    >
      <div
        v-if="showAmount || hasMissingStatus"
        class="jg-form-action-bar__summary"
      >
        <div
          v-if="showAmount"
          class="jg-form-action-bar__amount"
        >
          <span class="jg-form-action-bar__amount-label">{{ amountLabel }}</span>
          <JgAmount
            v-if="hasCentsAmount"
            :cents="amountCents"
            size="summary"
            align="left"
            empty-text="—"
          />
          <JgAmount
            v-else
            :value="normalizedAmountValue"
            size="summary"
            align="left"
            empty-text="—"
          />
        </div>

        <div
          v-if="hasMissingStatus"
          class="jg-form-action-bar__progress"
          :class="[
            normalizedMissingCount > 0 ? 'jg-form-action-bar__progress--pending' : 'jg-form-action-bar__progress--ready',
            { 'jg-form-action-bar__progress--interactive': isMissingInteractive }
          ]"
          :role="isMissingInteractive ? 'button' : 'status'"
          :tabindex="isMissingInteractive ? 0 : undefined"
          :aria-expanded="isMissingInteractive ? missingDetailOpen : undefined"
          :aria-haspopup="isMissingInteractive ? 'dialog' : undefined"
          :aria-label="isMissingInteractive ? `还差 ${normalizedMissingCount} 项必填未完善，点击查看并定位` : undefined"
          aria-live="polite"
          data-testid="jg-form-action-bar-missing-trigger"
          @click="handleMissingBadgeClick"
          @keydown.enter.prevent="handleMissingBadgeClick"
          @keydown.space.prevent="handleMissingBadgeClick"
        >
          <span
            class="jg-form-action-bar__progress-dot"
            aria-hidden="true"
          />
          <span
            v-if="normalizedMissingCount > 0"
            class="jg-form-action-bar__progress-text"
          >
            <span class="jg-form-action-bar__progress-full">
              还差 {{ normalizedMissingCount }} 项必填未完善<span
                v-if="trimmedMissingSummary"
                class="jg-form-action-bar__missing-summary"
              >（{{ trimmedMissingSummary }}）</span>
            </span>
            <span
              class="jg-form-action-bar__progress-compact"
            >差 {{ normalizedMissingCount }} 项 ›</span>
          </span>
          <span
            v-else
            class="jg-form-action-bar__progress-text"
          >
            <span class="jg-form-action-bar__progress-full">必填项已填写完整</span>
            <span
              class="jg-form-action-bar__progress-compact"
            >已填齐</span>
          </span>
        </div>
      </div>

      <p
        v-if="trimmedDraftHint"
        class="jg-form-action-bar__draft-hint"
      >
        {{ trimmedDraftHint }}
      </p>
    </div>

    <div class="jg-form-action-bar__actions">
      <t-button
        class="jg-form-action-bar__btn jg-form-action-bar__btn--cancel"
        theme="default"
        variant="outline"
        :disabled="busy"
        @click="emit('cancel')"
      >
        {{ cancelLabel }}
      </t-button>
      <t-button
        v-if="showDraft"
        class="jg-form-action-bar__btn jg-form-action-bar__btn--draft"
        theme="default"
        variant="outline"
        :loading="draftLoading"
        :disabled="isDraftDisabled"
        @click="emit('save-draft')"
      >
        {{ draftLabel }}
      </t-button>
      <t-button
        v-if="showPrimary"
        class="jg-form-action-bar__btn jg-form-action-bar__btn--primary"
        theme="primary"
        :loading="primaryLoading"
        :disabled="isPrimaryDisabled"
        @click="emit('submit')"
      >
        {{ primaryLabel }}
      </t-button>
    </div>

    <t-dialog
      v-if="missingDetailOpen"
      :visible="missingDetailOpen"
      attach="body"
      placement="center"
      width="min(420px, 92vw)"
      class="jg-form-missing-dialog-ctx"
      :footer="false"
      :close-on-overlay-click="true"
      :close-on-esc-keydown="true"
      :z-index="2560"
      :header="`还差 ${normalizedMissingCount} 项必填未完善`"
      data-testid="jg-form-action-bar-missing-dialog"
      @update:visible="(next: boolean) => { missingDetailOpen = next; }"
      @close="missingDetailOpen = false"
    >
      <div class="jg-form-missing-dialog">
        <p class="jg-form-missing-dialog__hint">
          点击任意缺项可快速定位到对应输入区：
        </p>
        <ul class="jg-form-missing-dialog__list">
          <li
            v-for="(item, index) in normalizedMissingItems"
            :key="`${index}:${item.label}`"
            class="jg-form-missing-dialog__item"
          >
            <t-button
              variant="text"
              class="jg-form-missing-dialog__item-btn"
              :data-missing-index="index"
              @click="handleLocateMissingItem(item, index)"
            >
              <span class="jg-form-missing-dialog__item-inner">
                <span class="jg-form-missing-dialog__item-index">{{ index + 1 }}</span>
                <span class="jg-form-missing-dialog__item-label">{{ item.label }}</span>
                <span
                  class="jg-form-missing-dialog__item-action"
                  aria-hidden="true"
                >去填写 ›</span>
              </span>
            </t-button>
          </li>
        </ul>
        <div class="jg-form-missing-dialog__footer">
          <t-button
            variant="outline"
            theme="default"
            class="jg-form-missing-dialog__btn"
            @click="missingDetailOpen = false"
          >
            关闭
          </t-button>
          <t-button
            v-if="normalizedMissingItems.length"
            theme="primary"
            class="jg-form-missing-dialog__btn"
            data-testid="jg-form-action-bar-locate-first"
            @click="handleLocateMissingItem(normalizedMissingItems[0], 0)"
          >
            定位首个缺项
          </t-button>
        </div>
      </div>
    </t-dialog>
  </footer>
</template>

<style scoped>
.jg-form-action-bar {
  position: sticky;
  bottom: 0;
  z-index: var(--jg-z-sticky-bar);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md) var(--jg-space-lg);
  min-width: 0;
  padding: var(--jg-space-md) var(--jg-space-xl);
  background: var(--jg-color-bg-surface);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-sticky-bottom);
}

.jg-form-action-bar__meta {
  display: grid;
  gap: var(--jg-space-xs);
  flex: 1 1 280px;
  min-width: 0;
}

.jg-form-action-bar__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  min-width: 0;
}

.jg-form-action-bar__amount {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-form-action-bar__amount-label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  white-space: nowrap;
}

.jg-form-action-bar__progress {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}

.jg-form-action-bar__progress--pending {
  color: var(--jg-status-warning-ink);
  font-weight: var(--jg-font-weight-medium);
}

.jg-form-action-bar__progress--interactive {
  cursor: pointer;
  border-radius: var(--jg-radius-pill);
}

.jg-form-action-bar__progress--interactive:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

.jg-form-action-bar__progress--ready {
  color: var(--jg-status-success-ink);
  font-weight: var(--jg-font-weight-medium);
}

.jg-form-action-bar__progress-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.jg-form-action-bar__missing-summary {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-regular);
}

.jg-form-action-bar__progress-compact {
  display: none;
}

.jg-form-action-bar__draft-hint {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-form-action-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  flex: 0 0 auto;
  max-width: 100%;
}

.jg-form-missing-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.jg-form-missing-dialog__hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.jg-form-missing-dialog__list {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.jg-form-missing-dialog__item {
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.jg-form-missing-dialog__item-btn {
  width: 100%;
  min-height: 44px;
  height: auto;
  justify-content: flex-start;
  padding: var(--jg-space-sm) var(--jg-space-md);
  text-align: left;
}

.jg-form-missing-dialog__item-btn :deep(.t-button__text) {
  width: 100%;
}

.jg-form-missing-dialog__item-inner {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  width: 100%;
  min-width: 0;
}

.jg-form-missing-dialog__item-index {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  inline-size: 20px;
  block-size: 20px;
  border-radius: 50%;
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-mini);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-form-missing-dialog__item-label {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-compact);
  white-space: normal;
  overflow-wrap: break-word;
}

.jg-form-missing-dialog__item-action {
  flex: 0 0 auto;
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

.jg-form-missing-dialog__footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.jg-form-missing-dialog__btn {
  min-height: 44px;
}

@media (max-width: 767px) {
  .jg-form-action-bar {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
    justify-content: flex-start;
    gap: var(--jg-space-sm);
    margin-inline: calc(var(--jg-layout-content-padding-compact) * -1);
    padding: var(--jg-space-sm) var(--jg-layout-content-padding-compact) max(var(--jg-space-sm), var(--jg-mobile-sticky-safe-bottom, 0px));
    border-radius: 0;
    box-shadow: var(--jg-shadow-sticky-bottom);
  }

  .jg-form-action-bar__meta {
    flex: 0 0 auto;
    width: 100%;
    min-width: 0;
    gap: 0;
  }

  .jg-form-action-bar__summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--jg-space-xs) var(--jg-space-sm);
    width: 100%;
    min-width: 0;
  }

  .jg-form-action-bar__amount {
    flex: 1 1 auto;
    flex-wrap: wrap;
    column-gap: var(--jg-space-xs);
    row-gap: 0;
  }

  .jg-form-action-bar__amount :deep(.jg-amount--size-summary) {
    font-size: var(--jg-font-size-card-title);
    line-height: var(--jg-line-height-tight);
  }

  .jg-form-action-bar__progress {
    flex: 0 0 auto;
    margin-left: auto;
    font-size: var(--jg-font-size-meta);
    white-space: nowrap;
  }

  .jg-form-action-bar__progress--interactive {
    width: fit-content;
    padding: var(--jg-space-xs) var(--jg-space-sm);
    background: var(--jg-color-bg-warning-soft);
    border: var(--jg-border-width-base) solid var(--jg-color-border);
  }

  .jg-form-action-bar__progress-full,
  .jg-form-action-bar__missing-summary,
  .jg-form-action-bar__draft-hint,
  .jg-form-action-bar__btn--cancel {
    display: none;
  }

  .jg-form-action-bar__progress-compact {
    display: inline;
  }

  .jg-form-action-bar__actions {
    display: flex;
    flex: 0 0 auto;
    flex-wrap: wrap;
    align-items: stretch;
    justify-content: flex-end;
    width: 100%;
    gap: var(--jg-space-sm);
  }

  .jg-form-action-bar__actions :deep(.t-button) {
    height: auto;
    min-height: 44px;
    padding: var(--jg-space-xs) var(--jg-space-md);
    white-space: normal;
    line-height: var(--jg-line-height-compact);
    text-align: center;
  }

  .jg-form-action-bar__btn--draft {
    flex: 0 1 auto;
  }

  .jg-form-action-bar__btn--primary {
    flex: 1 1 0%;
    min-width: 0;
    max-width: 100%;
  }

  :global(html[data-keyboard="open"] .jg-form-action-bar) {
    position: static;
  }
}

@media print {
  .jg-form-action-bar {
    display: none;
  }
}
</style>
