<script setup lang="ts">
import { computed } from "vue";
import JgAmount from "./JgAmount.vue";

const LEADING_CURRENCY_AMOUNT_RE = /^(?:([+-])\s*[¥￥]|[¥￥]\s*([+-])?)\s*(\d[\d,]*(?:\.\d+)?)$/u;

const props = withDefaults(defineProps<{
  missingCount?: number;
  missingSummary?: string;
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
}>(), {
  missingCount: undefined,
  missingSummary: "",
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
  disabled: false
});

const emit = defineEmits<{
  cancel: [];
  "save-draft": [];
  submit: [];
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

const isDraftDisabled = computed(() => props.disabled || props.busy || props.primaryLoading);
const isPrimaryDisabled = computed(() => props.disabled || props.busy || props.draftLoading);
</script>

<template>
  <footer
    class="jg-form-action-bar jg-no-print"
    role="region"
    aria-label="表单底部操作栏"
  >
    <div class="jg-form-action-bar__meta">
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
          :class="normalizedMissingCount > 0 ? 'jg-form-action-bar__progress--pending' : 'jg-form-action-bar__progress--ready'"
          role="status"
          aria-live="polite"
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
            >差 {{ normalizedMissingCount }} 项</span>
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
  box-shadow: var(--jg-shadow-sticky);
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

@media (max-width: 767px) {
  .jg-form-action-bar {
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--jg-space-sm);
    margin-inline: calc(var(--jg-layout-content-padding-compact) * -1);
    padding: var(--jg-space-sm) var(--jg-layout-content-padding-compact) max(var(--jg-space-sm), var(--jg-mobile-sticky-safe-bottom, 0px));
    border-radius: 0;
    box-shadow: none;
  }

  .jg-form-action-bar__meta {
    flex: 1 1 auto;
    min-width: 0;
    gap: 0;
  }

  .jg-form-action-bar__summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }

  .jg-form-action-bar__amount {
    flex-wrap: wrap;
    column-gap: var(--jg-space-xs);
    row-gap: 0;
  }

  .jg-form-action-bar__amount :deep(.jg-amount--size-summary) {
    font-size: var(--jg-font-size-card-title);
    line-height: var(--jg-line-height-tight);
  }

  .jg-form-action-bar__progress {
    font-size: var(--jg-font-size-meta);
    white-space: nowrap;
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
    flex: 0 0 auto;
    flex-wrap: nowrap;
    justify-content: flex-end;
    gap: var(--jg-space-sm);
  }

  .jg-form-action-bar__actions :deep(.t-button) {
    min-height: 44px;
    padding-inline: var(--jg-space-md);
    white-space: nowrap;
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
