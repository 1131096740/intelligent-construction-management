<script lang="ts">
export type JgPartyPairLayout = "stack" | "inline" | "detail" | "compact";

export interface JgPartyPairProps {
  payerName?: string | null;
  payeeName?: string | null;
  payerLabel?: string;
  payeeLabel?: string;
  payeeSubtext?: string | null;
  layout?: JgPartyPairLayout;
  emptyText?: string;
  emptyFallback?: string;
  allowSingleSide?: boolean;
}

const EMPTY_PARTY_PLACEHOLDERS = new Set(["", "-", "—"]);

export function normalizePartyDisplayValue(value?: string | null): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return EMPTY_PARTY_PLACEHOLDERS.has(trimmed) ? "" : trimmed;
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from "vue";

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
  emptyText: "—",
  emptyFallback: "待确定",
  allowSingleSide: false
});

const resolvedPayer = computed(() => normalizePartyDisplayValue(props.payerName));
const resolvedPayee = computed(() => normalizePartyDisplayValue(props.payeeName));
const resolvedPayeeSubtext = computed(() => normalizePartyDisplayValue(props.payeeSubtext));
const resolvedPayerLabel = computed(() => props.payerLabel.trim() || "付款方");
const resolvedPayeeLabel = computed(() => props.payeeLabel.trim() || "收款方");
const resolvedFallback = computed(() => normalizePartyDisplayValue(props.emptyFallback) || "待确定");

const hasPayer = computed(() => Boolean(resolvedPayer.value));
const hasPayee = computed(() => Boolean(resolvedPayee.value || resolvedPayeeSubtext.value));
const isEmpty = computed(() => !hasPayer.value && !hasPayee.value);
const showPayerRow = computed(() => !props.allowSingleSide || hasPayer.value);
const showPayeeRow = computed(() => !props.allowSingleSide || hasPayee.value);
const displayPayer = computed(() => resolvedPayer.value || resolvedFallback.value);
const displayPayee = computed(() => resolvedPayee.value || resolvedFallback.value);

const isCompact = computed(() => props.layout === "compact");
const isCompactInteractive = computed(() => isCompact.value && !isEmpty.value);
const expanded = ref(false);

watch(
  () => props.layout,
  (next) => {
    if (next !== "compact") {
      expanded.value = false;
    }
  }
);

const compactTitle = computed(() => {
  if (!isCompactInteractive.value) return undefined;
  const parts: string[] = [];
  if (showPayerRow.value) {
    parts.push(`${resolvedPayerLabel.value}：${displayPayer.value}`);
  }
  if (showPayeeRow.value) {
    const payeeFull = [displayPayee.value, resolvedPayeeSubtext.value]
      .filter(Boolean)
      .join(" ");
    parts.push(`${resolvedPayeeLabel.value}：${payeeFull}`);
  }
  return parts.join(" / ");
});

function handleCompactClick(event: MouseEvent) {
  if (!isCompactInteractive.value) return;
  event.stopPropagation();
  expanded.value = !expanded.value;
}

function handleCompactKeydown(event: KeyboardEvent) {
  if (!isCompactInteractive.value) return;
  if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
  event.preventDefault();
  event.stopPropagation();
  expanded.value = !expanded.value;
}
</script>

<template>
  <div
    class="jg-party-pair"
    :class="[`jg-party-pair--${layout}`, { 'is-expanded': isCompact && expanded }]"
    :data-layout="layout"
    :data-expanded="isCompact ? (expanded ? 'true' : 'false') : undefined"
    :role="isCompactInteractive ? 'button' : undefined"
    :tabindex="isCompactInteractive ? 0 : undefined"
    :aria-expanded="isCompactInteractive ? (expanded ? 'true' : 'false') : undefined"
    :title="compactTitle"
    data-testid="jg-party-pair"
    @click="handleCompactClick"
    @keydown="handleCompactKeydown"
  >
    <span
      v-if="isEmpty"
      class="jg-party-pair__empty"
      data-testid="jg-party-pair-empty"
    >{{ emptyText }}</span>
    <template v-else>
      <div
        v-if="showPayerRow"
        class="jg-party-pair__row"
        data-party-role="payer"
      >
        <span class="jg-party-pair__label">{{ resolvedPayerLabel }}</span>
        <span
          class="jg-party-pair__name"
          :data-fallback="!hasPayer ? 'true' : undefined"
          :title="isCompact ? displayPayer : undefined"
          data-testid="jg-party-pair-payer"
        >{{ displayPayer }}</span>
      </div>
      <div
        v-if="showPayeeRow"
        class="jg-party-pair__row"
        data-party-role="payee"
      >
        <span class="jg-party-pair__label">{{ resolvedPayeeLabel }}</span>
        <div class="jg-party-pair__value">
          <span
            class="jg-party-pair__name"
            :data-fallback="!resolvedPayee ? 'true' : undefined"
            :title="isCompact ? displayPayee : undefined"
            data-testid="jg-party-pair-payee"
          >{{ displayPayee }}</span>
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

.jg-party-pair__name[data-fallback="true"] {
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-regular);
}

.jg-party-pair__subtext {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-party-pair--compact {
  display: grid;
  grid-template-columns: minmax(3.2em, max-content) minmax(0, 1fr);
  column-gap: var(--jg-space-sm);
  row-gap: var(--jg-space-xs);
  align-items: baseline;
  cursor: pointer;
  border-radius: var(--jg-radius-tag);
}

.jg-party-pair--compact .jg-party-pair__empty {
  grid-column: 1 / -1;
}

.jg-party-pair--compact:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-border-width-accent);
}

.jg-party-pair--compact .jg-party-pair__row {
  display: contents;
}

.jg-party-pair--compact .jg-party-pair__label {
  min-width: 3.2em;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-tight);
}

.jg-party-pair--compact .jg-party-pair__value {
  min-width: 0;
}

.jg-party-pair--compact .jg-party-pair__name {
  min-width: 0;
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-tight);
}

.jg-party-pair--compact:not(.is-expanded) .jg-party-pair__value {
  flex-wrap: nowrap;
  min-width: 0;
  overflow: hidden;
}

.jg-party-pair--compact:not(.is-expanded) .jg-party-pair__name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jg-party-pair--compact:not(.is-expanded) .jg-party-pair__subtext {
  flex: 0 0 auto;
  white-space: nowrap;
}
</style>
