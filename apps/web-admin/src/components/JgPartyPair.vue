<script lang="ts">
export type JgPartyPairLayout = "stack" | "inline" | "detail";

export interface JgPartyPairProps {
  payerName?: string | null;
  payeeName?: string | null;
  payerLabel?: string;
  payeeLabel?: string;
  payeeSubtext?: string | null;
  layout?: JgPartyPairLayout;
  emptyText?: string;
}

const EMPTY_PARTY_PLACEHOLDERS = new Set(["", "-", "—"]);

export function normalizePartyDisplayValue(value?: string | null): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return EMPTY_PARTY_PLACEHOLDERS.has(trimmed) ? "" : trimmed;
}
</script>

<script setup lang="ts">
import { computed } from "vue";

defineOptions({
  name: "JgPartyPair"
});

const props = withDefaults(defineProps<JgPartyPairProps>(), {
  payerName: null,
  payeeName: null,
  payerLabel: "付款方",
  payeeLabel: "收款方",
  payeeSubtext: null,
  layout: "stack",
  emptyText: "—"
});

const resolvedPayer = computed(() => normalizePartyDisplayValue(props.payerName));
const resolvedPayee = computed(() => normalizePartyDisplayValue(props.payeeName));
const resolvedPayeeSubtext = computed(() => normalizePartyDisplayValue(props.payeeSubtext));
const resolvedPayerLabel = computed(() => props.payerLabel.trim() || "付款方");
const resolvedPayeeLabel = computed(() => props.payeeLabel.trim() || "收款方");

const hasPayer = computed(() => Boolean(resolvedPayer.value));
const hasPayee = computed(() => Boolean(resolvedPayee.value || resolvedPayeeSubtext.value));
const isEmpty = computed(() => !hasPayer.value && !hasPayee.value);
</script>

<template>
  <div
    class="jg-party-pair"
    :class="`jg-party-pair--${layout}`"
    :data-layout="layout"
    data-testid="jg-party-pair"
  >
    <span
      v-if="isEmpty"
      class="jg-party-pair__empty"
      data-testid="jg-party-pair-empty"
    >{{ emptyText }}</span>
    <template v-else>
      <div
        v-if="hasPayer"
        class="jg-party-pair__row"
        data-party-role="payer"
      >
        <span class="jg-party-pair__label">{{ resolvedPayerLabel }}</span>
        <span
          class="jg-party-pair__name"
          data-testid="jg-party-pair-payer"
        >{{ resolvedPayer }}</span>
      </div>
      <div
        v-if="hasPayee"
        class="jg-party-pair__row"
        data-party-role="payee"
      >
        <span class="jg-party-pair__label">{{ resolvedPayeeLabel }}</span>
        <div class="jg-party-pair__value">
          <span
            class="jg-party-pair__name"
            data-testid="jg-party-pair-payee"
          >{{ resolvedPayee || emptyText }}</span>
          <span
            v-if="resolvedPayeeSubtext"
            class="jg-party-pair__subtext jg-mono-code"
            data-testid="jg-party-pair-payee-subtext"
          >{{ resolvedPayeeSubtext }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.jg-party-pair {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-party-pair--inline {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-md);
  row-gap: var(--jg-space-xs);
}

.jg-party-pair--detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.jg-party-pair__empty {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-compact);
}

.jg-party-pair__row {
  display: flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-party-pair--inline .jg-party-pair__row {
  display: inline-flex;
}

.jg-party-pair--detail .jg-party-pair__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
}

.jg-party-pair__label {
  flex: 0 0 auto;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
  white-space: nowrap;
}

.jg-party-pair__value {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-sm);
  row-gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-party-pair__name {
  min-width: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-party-pair__subtext {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}
</style>
