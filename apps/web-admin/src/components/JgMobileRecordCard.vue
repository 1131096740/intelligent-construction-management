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

export interface JgMobileRecordParties {
  payerName?: string | null;
  payeeName?: string | null;
  payerLabel?: string;
  payeeLabel?: string;
  payeeSubtext?: string | null;
  allowSingleSide?: boolean;
}

export interface JgMobileRecordSecondaryAmount {
  label: string;
  value: string;
  tone?: JgAmountTone;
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
import { computed } from "vue";
import JgAmount from "./JgAmount.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgPartyPair, { normalizePartyDisplayValue } from "./JgPartyPair.vue";
import JgStatusTag from "./JgStatusTag.vue";

const props = withDefaults(defineProps<{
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
  secondaryAmounts?: readonly JgMobileRecordSecondaryAmount[];
  parties?: JgMobileRecordParties | null;
  risk?: boolean;
  facts?: readonly JgMobileRecordFact[];
  factsLayout?: "grid" | "inline";
  footerMeta?: string;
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
  secondaryAmounts: () => [],
  parties: null,
  risk: false,
  facts: () => [],
  factsLayout: "grid",
  footerMeta: "",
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

const visibleSecondaryAmounts = computed(() =>
  (props.secondaryAmounts ?? [])
    .filter((item) => Boolean(item.label?.trim() || item.value?.trim()))
    .slice(0, 2)
);

const hasParties = computed(() =>
  Boolean(
    props.parties &&
      (normalizePartyDisplayValue(props.parties.payerName) ||
        normalizePartyDisplayValue(props.parties.payeeName) ||
        normalizePartyDisplayValue(props.parties.payeeSubtext))
  )
);

const resolvedFooterMeta = computed(() => props.footerMeta.trim());

const isCompactCard = computed(
  () =>
    hasParties.value ||
    props.factsLayout === "inline" ||
    Boolean(resolvedFooterMeta.value) ||
    visibleSecondaryAmounts.value.length > 0
);

const inlineFactItems = computed(() =>
  props.facts
    .map((fact, index) => {
      const valueText =
        fact.value === null || fact.value === undefined || fact.value === ""
          ? ""
          : String(fact.value).trim();
      if (!valueText || valueText === "—") return null;
      const label = fact.label?.trim();
      return {
        key: fact.key ?? `${fact.label}-${index}`,
        text: label ? `${label} ${valueText}` : valueText,
        mono: Boolean(fact.mono)
      };
    })
    .filter((item): item is { key: string; text: string; mono: boolean } => Boolean(item))
);
</script>

<template>
  <article
    class="jg-mobile-record-card"
    :class="{
      'jg-mobile-record-card--risk': risk,
      'jg-mobile-record-card--compact': isCompactCard
    }"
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
      v-if="$slots.amount || amount !== undefined || amountCents !== undefined || visibleSecondaryAmounts.length"
      class="jg-mobile-record-card__amount-box"
    >
      <slot name="amount">
        <span
          v-if="amountLabel"
          class="jg-mobile-record-card__amount-label"
        >{{ amountLabel }}</span>
        <div class="jg-mobile-record-card__amount-row">
          <strong
            v-if="amount !== undefined || amountCents !== undefined"
            class="jg-mobile-record-card__amount-value"
          >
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
          <div
            v-if="visibleSecondaryAmounts.length"
            class="jg-mobile-record-card__secondary-amounts"
            data-testid="jg-mobile-record-card-secondary-amounts"
          >
            <span
              v-for="(item, index) in visibleSecondaryAmounts"
              :key="`${index}-${item.label}`"
              class="jg-mobile-record-card__secondary-amount"
            >
              <span class="jg-mobile-record-card__secondary-amount-label">{{ item.label }}</span>
              <JgAmount
                :value="normalizeMobileCardAmount(item.value)"
                :tone="item.tone ?? 'neutral'"
                align="left"
              />
            </span>
          </div>
        </div>
      </slot>
    </div>

    <div
      v-if="hasParties && parties"
      class="jg-mobile-record-card__parties"
      data-testid="jg-mobile-record-card-parties"
    >
      <JgPartyPair
        :payer-name="parties.payerName"
        :payee-name="parties.payeeName"
        :payer-label="parties.payerLabel"
        :payee-label="parties.payeeLabel"
        :payee-subtext="parties.payeeSubtext"
        :allow-single-side="parties.allowSingleSide"
        layout="compact"
      />
    </div>

    <div
      v-if="factsLayout === 'inline' && !$slots.facts && inlineFactItems.length"
      class="jg-mobile-record-card__facts-inline"
      data-testid="jg-mobile-record-card-facts-inline"
    >
      <template
        v-for="(item, index) in inlineFactItems"
        :key="item.key"
      >
        <span
          v-if="index > 0"
          class="jg-mobile-record-card__facts-inline-sep"
          aria-hidden="true"
        >·</span>
        <span
          class="jg-mobile-record-card__facts-inline-item"
          :class="{ 'jg-mobile-record-card__fact-mono': item.mono }"
        >{{ item.text }}</span>
      </template>
    </div>

    <dl
      v-else-if="facts.length || $slots.facts"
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
      v-if="$slots['footer-lead'] || resolvedFooterMeta || $slots.actions || primaryActionLabel"
      class="jg-mobile-record-card__footer"
    >
      <div
        v-if="$slots['footer-lead'] || resolvedFooterMeta"
        class="jg-mobile-record-card__footer-lead"
      >
        <slot name="footer-lead">
          <span
            class="jg-mobile-record-card__footer-meta"
            :title="resolvedFooterMeta"
            data-testid="jg-mobile-record-card-footer-meta"
          >{{ resolvedFooterMeta }}</span>
        </slot>
      </div>
      <div
        v-if="$slots.actions || primaryActionLabel"
        class="jg-mobile-record-card__footer-actions"
      >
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
      </div>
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
  flex-wrap: nowrap;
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
  flex: 1 1 0;
  min-width: 0;
}

.jg-mobile-record-card__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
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
  flex: 0 0 auto;
  max-width: 44%;
}

.jg-mobile-record-card__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}

.jg-mobile-record-card__amount-box {
  display: grid;
  gap: var(--jg-space-xs);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  min-width: 0;
}

.jg-mobile-record-card__amount-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  min-width: 0;
}

.jg-mobile-record-card__secondary-amounts {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-md);
  min-width: 0;
}

.jg-mobile-record-card__secondary-amount {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-mobile-record-card__secondary-amount-label {
  color: var(--jg-color-text-tertiary);
}

.jg-mobile-record-card__parties {
  min-width: 0;
}

.jg-mobile-record-card__facts-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  font-variant-numeric: tabular-nums lining-nums;
  min-width: 0;
}

.jg-mobile-record-card__facts-inline-sep {
  color: var(--jg-color-text-tertiary);
}

.jg-mobile-record-card__facts-inline-item {
  min-width: 0;
  overflow-wrap: anywhere;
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
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-mobile-record-card__footer-lead {
  flex: 1 1 120px;
  min-width: 0;
  margin-inline-end: auto;
}

.jg-mobile-record-card__footer-meta {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-mobile-record-card__footer-actions {
  display: inline-flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
  margin-inline-start: auto;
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

  .jg-mobile-record-card--compact {
    gap: var(--jg-space-xs);
  }

  .jg-mobile-record-card--compact .jg-mobile-record-card__amount-box {
    padding-bottom: var(--jg-space-xs);
  }

  .jg-mobile-record-card--compact .jg-mobile-record-card__footer {
    flex-wrap: nowrap;
    padding-top: var(--jg-space-xs);
  }

  .jg-mobile-record-card--compact .jg-mobile-record-card__footer-actions {
    flex-wrap: nowrap;
  }
}
</style>
