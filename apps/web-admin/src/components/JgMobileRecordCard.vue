<script lang="ts">
import type { RouteLocationRaw } from "vue-router";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import type { JgAmountTone } from "./jg-amount.config";

export interface JgMobileRecordFact {
  key?: string;
  label: string;
  value?: string | number | null;
  subtext?: string | null;
  amount?: string | number | bigint | null;
  amountCents?: string | number | bigint | null;
  amountPrefix?: string;
  amountTone?: JgAmountTone;
  mono?: boolean;
  fullWidth?: boolean;
}

const PREFORMATTED_YUAN_RE = /^([-+−]?)\s*[¥￥]\s*([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)(?:\s*元)?$/u;
const PREFORMATTED_YUAN_SUFFIX_RE = /^([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)\s*元$/u;

export function normalizeMobileCardAmount(
  value: string | number | bigint | null | undefined
): string | number | bigint | null | undefined {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const match = PREFORMATTED_YUAN_RE.exec(trimmed);
  if (match) {
    const signRaw = match[1] || match[2] || "";
    const sign = signRaw === "-" || signRaw === "−" ? "-" : "";
    return `${sign}${match[3]}`;
  }
  const suffixMatch = PREFORMATTED_YUAN_SUFFIX_RE.exec(trimmed);
  if (suffixMatch) {
    const sign = suffixMatch[1] === "-" || suffixMatch[1] === "−" ? "-" : "";
    return `${sign}${suffixMatch[2]}`;
  }
  return value;
}
</script>

<script setup lang="ts">
import JgAmount from "./JgAmount.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgStatusTag from "./JgStatusTag.vue";

withDefaults(defineProps<{
  title: string;
  code?: string;
  subtitle?: string;
  statusLabel?: string;
  statusTone?: BusinessSummaryTone;
  statusVariant?: "light" | "dot";
  amount?: string | number | bigint | null;
  amountCents?: string | number | bigint | null;
  amountLabel?: string;
  amountPrefix?: string;
  amountTone?: JgAmountTone;
  amountEmptyText?: string;
  risk?: boolean;
  facts?: readonly JgMobileRecordFact[];
  primaryActionLabel?: string;
  primaryActionTo?: RouteLocationRaw | null;
  primaryActionNewTab?: boolean;
  primaryActionTheme?: "primary" | "default" | "danger" | "warning" | "success";
  primaryActionDisabled?: boolean;
  ariaLabel?: string;
}>(), {
  code: undefined,
  subtitle: undefined,
  statusLabel: undefined,
  statusTone: "default",
  statusVariant: "light",
  amount: undefined,
  amountCents: undefined,
  amountLabel: "",
  amountPrefix: "¥",
  amountTone: "neutral",
  amountEmptyText: "—",
  risk: false,
  facts: () => [],
  primaryActionLabel: undefined,
  primaryActionTo: undefined,
  primaryActionNewTab: false,
  primaryActionTheme: "primary",
  primaryActionDisabled: false,
  ariaLabel: undefined
});

const emit = defineEmits<{
  primary: [];
}>();
</script>

<template>
  <article
    class="jg-mobile-record-card"
    :class="{ 'jg-mobile-record-card--risk': risk }"
    :aria-label="ariaLabel || title"
  >
    <header class="jg-mobile-record-card__header">
      <div
        v-if="$slots.selection"
        class="jg-mobile-record-card__selection"
      >
        <slot name="selection" />
      </div>
      <div class="jg-mobile-record-card__heading">
        <h3 class="jg-mobile-record-card__title">
          <slot name="title">
            {{ title }}
          </slot>
        </h3>
        <span
          v-if="code || $slots.code"
          class="jg-mobile-record-card__code"
          :title="code || undefined"
        >
          <slot name="code">{{ code }}</slot>
        </span>
      </div>
      <div
        v-if="statusLabel || $slots.tags"
        class="jg-mobile-record-card__tags"
      >
        <JgStatusTag
          v-if="statusLabel"
          :label="statusLabel"
          :tone="statusTone"
          :variant="statusVariant"
          size="small"
        />
        <slot name="tags" />
      </div>
    </header>

    <p
      v-if="subtitle || $slots.subtitle"
      class="jg-mobile-record-card__subtitle"
    >
      <slot name="subtitle">
        {{ subtitle }}
      </slot>
    </p>

    <div
      v-if="$slots.amount || amount !== undefined || amountCents !== undefined"
      class="jg-mobile-record-card__amount-box"
    >
      <slot name="amount">
        <span
          v-if="amountLabel"
          class="jg-mobile-record-card__amount-label"
        >{{ amountLabel }}</span>
        <strong class="jg-mobile-record-card__amount-value">
          <JgAmount
            v-if="amountCents !== undefined"
            :cents="amountCents"
            :prefix="amountPrefix"
            :tone="amountTone"
            :empty-text="amountEmptyText"
            size="summary"
            align="left"
          />
          <JgAmount
            v-else
            :value="normalizeMobileCardAmount(amount)"
            :prefix="amountPrefix"
            :tone="amountTone"
            :empty-text="amountEmptyText"
            size="summary"
            align="left"
          />
        </strong>
      </slot>
    </div>

    <dl
      v-if="facts.length || $slots.facts"
      class="jg-mobile-record-card__facts"
    >
      <slot name="facts">
        <div
          v-for="(fact, index) in facts"
          :key="fact.key ?? `${fact.label}-${index}`"
          class="jg-mobile-record-card__fact"
          :class="{
            'jg-mobile-record-card__fact--full': fact.fullWidth,
            'jg-mobile-record-card__fact--money': fact.amountCents !== undefined || fact.amount !== undefined
          }"
        >
          <dt>{{ fact.label }}</dt>
          <dd :class="{ 'jg-mobile-record-card__fact-mono': fact.mono }">
            <JgAmount
              v-if="fact.amountCents !== undefined"
              :cents="fact.amountCents"
              :prefix="fact.amountPrefix ?? '¥'"
              :tone="fact.amountTone ?? 'neutral'"
              align="left"
            />
            <JgAmount
              v-else-if="fact.amount !== undefined"
              :value="normalizeMobileCardAmount(fact.amount)"
              :prefix="fact.amountPrefix ?? '¥'"
              :tone="fact.amountTone ?? 'neutral'"
              align="left"
            />
            <template v-else>
              <span>{{ fact.value === null || fact.value === undefined || fact.value === "" ? "—" : fact.value }}</span>
              <span
                v-if="fact.subtext"
                class="jg-mobile-record-card__fact-subtext"
              >{{ fact.subtext }}</span>
            </template>
          </dd>
        </div>
      </slot>
    </dl>

    <div
      v-if="$slots.extra"
      class="jg-mobile-record-card__extra"
    >
      <slot name="extra" />
    </div>

    <footer
      v-if="$slots['footer-lead'] || $slots.actions || primaryActionLabel"
      class="jg-mobile-record-card__footer"
    >
      <div
        v-if="$slots['footer-lead']"
        class="jg-mobile-record-card__footer-lead"
      >
        <slot name="footer-lead" />
      </div>
      <slot name="actions">
        <JgBusinessRecordLink
          v-if="primaryActionLabel && primaryActionTo"
          :to="primaryActionTo"
          :label="primaryActionLabel"
          :new-tab="primaryActionNewTab"
          :theme="primaryActionTheme === 'default' ? 'default' : 'primary'"
          :disabled="primaryActionDisabled"
          appearance="mobile-primary"
          class="jg-mobile-record-card__action"
        />
        <t-button
          v-else-if="primaryActionLabel"
          :theme="primaryActionTheme"
          variant="outline"
          :disabled="primaryActionDisabled"
          class="jg-mobile-record-card__action"
          @click="emit('primary')"
        >
          {{ primaryActionLabel }}
        </t-button>
      </slot>
    </footer>
  </article>
</template>

<style scoped>
.jg-mobile-record-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--jg-space-sm);
  min-width: 0;
  max-width: 100%;
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow-wrap: anywhere;
}

.jg-mobile-record-card--risk {
  border-color: var(--jg-color-danger);
}

.jg-mobile-record-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-mobile-record-card__selection {
  flex: 0 0 auto;
  padding-top: var(--jg-space-xs);
}

.jg-mobile-record-card__heading {
  display: grid;
  gap: var(--jg-space-xs);
  flex: 1 1 160px;
  min-width: 0;
}

.jg-mobile-record-card__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  overflow-wrap: anywhere;
}

.jg-mobile-record-card__code {
  color: var(--jg-color-text-tertiary);
  font-family: var(--jg-font-family-mono);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  line-height: var(--jg-line-height-compact);
  letter-spacing: var(--jg-letter-spacing-code);
  overflow-wrap: anywhere;
}

.jg-mobile-record-card__tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--jg-space-xs);
  flex: 0 1 auto;
  max-width: 100%;
}

.jg-mobile-record-card__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-mobile-record-card__amount-box {
  display: grid;
  gap: var(--jg-space-xs);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  min-width: 0;
}

.jg-mobile-record-card__amount-label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-mobile-record-card__amount-value {
  display: block;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
  letter-spacing: var(--jg-letter-spacing-title);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-mobile-record-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  min-width: 0;
}

.jg-mobile-record-card__fact,
.jg-mobile-record-card__facts :slotted(.jg-mobile-record-card__fact) {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-mobile-record-card__fact--full,
.jg-mobile-record-card__fact--money,
.jg-mobile-record-card__facts :slotted(.jg-mobile-record-card__fact--full),
.jg-mobile-record-card__facts :slotted(.jg-mobile-record-card__fact--money) {
  grid-column: 1 / -1;
}

.jg-mobile-record-card__fact dt,
.jg-mobile-record-card__facts :slotted(dt) {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-mobile-record-card__fact dd,
.jg-mobile-record-card__facts :slotted(dd) {
  min-width: 0;
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
  font-variant-numeric: tabular-nums lining-nums;
  overflow-wrap: anywhere;
}

.jg-mobile-record-card__fact-subtext {
  display: block;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-mobile-record-card__amount-value,
.jg-mobile-record-card__amount-value :deep(.jg-amount),
.jg-mobile-record-card__amount-value :deep(.jg-money),
.jg-mobile-record-card__fact dd :deep(.jg-amount),
.jg-mobile-record-card__fact dd :deep(.jg-money) {
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: keep-all;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-mobile-record-card__fact-mono {
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-mobile-record-card__extra {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-mobile-record-card__footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-mobile-record-card__footer-lead {
  flex: 1 1 140px;
  min-width: 0;
  margin-inline-end: auto;
}

.jg-mobile-record-card__action,
.jg-mobile-record-card__footer :deep(.t-button),
.jg-mobile-record-card__footer :deep(.jg-business-link) {
  min-height: 44px;
}

@media (max-width: 767px) {
  .jg-mobile-record-card {
    padding: var(--jg-space-md);
  }
}
</style>
