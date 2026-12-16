<script setup lang="ts">
import { computed, inject } from "vue";
import { JG_LEDGER_TABLE_DENSITY_KEY } from "./jg-ledger-table.config";
import {
  sanitizeLedgerDisplayText,
  sanitizeLedgerNameList
} from "../lib/ledger-plain-text";

export type PendingHandlerMode = "single" | "any" | "all";

export interface JgPendingHandlerCellProps {
  names?: readonly string[] | null;
  mode?: PendingHandlerMode | null;
  subtitle?: string | null;
  fallback?: string | null;
  maxVisible?: number;
}

defineOptions({
  name: "JgPendingHandlerCell"
});

const props = withDefaults(defineProps<JgPendingHandlerCellProps>(), {
  names: undefined,
  mode: undefined,
  subtitle: undefined,
  fallback: undefined,
  maxVisible: 3
});

const injectedDensity = inject(JG_LEDGER_TABLE_DENSITY_KEY, null);

const isExpanded = computed(() => injectedDensity?.value === "expanded");
const sanitizedNames = computed(() => sanitizeLedgerNameList(props.names));
const separator = computed(() => (props.mode === "any" ? " / " : "、"));
const effectiveMaxVisible = computed(() =>
  typeof props.maxVisible === "number" && Number.isFinite(props.maxVisible) && props.maxVisible >= 1
    ? Math.floor(props.maxVisible)
    : 3
);

const fullNamesText = computed(() => sanitizedNames.value.join(separator.value));
const hasNames = computed(() => sanitizedNames.value.length > 0);
const isTruncated = computed(
  () => !isExpanded.value && sanitizedNames.value.length > effectiveMaxVisible.value
);

const primaryText = computed(() => {
  if (hasNames.value) {
    if (isTruncated.value) {
      const previewCount = Math.max(1, effectiveMaxVisible.value - 1);
      const preview = sanitizedNames.value.slice(0, previewCount).join(separator.value);
      return `${preview} 等 ${sanitizedNames.value.length} 人`;
    }
    return fullNamesText.value;
  }
  const cleanFallback = sanitizeLedgerDisplayText(props.fallback, "");
  return cleanFallback || "—";
});

const isMutedPrimary = computed(() => !hasNames.value && primaryText.value === "—");

const secondaryText = computed(() => {
  const cleanSubtitle = sanitizeLedgerDisplayText(props.subtitle, "");
  if (!cleanSubtitle) return "";
  if (cleanSubtitle === primaryText.value || cleanSubtitle === fullNamesText.value) return "";
  return cleanSubtitle;
});
</script>

<template>
  <div class="jg-pending-handler-cell">
    <t-tooltip
      v-if="isTruncated"
      :content="fullNamesText"
      placement="top"
    >
      <span class="jg-pending-handler-cell__primary jg-pending-handler-cell__primary--truncated">
        {{ primaryText }}
      </span>
    </t-tooltip>
    <span
      v-else
      class="jg-pending-handler-cell__primary"
      :class="{ 'jg-pending-handler-cell__primary--muted': isMutedPrimary }"
    >
      {{ primaryText }}
    </span>
    <span
      v-if="secondaryText"
      class="jg-pending-handler-cell__subtitle"
    >
      {{ secondaryText }}
    </span>
  </div>
</template>

<style scoped>
.jg-pending-handler-cell {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-pending-handler-cell__primary {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.jg-pending-handler-cell__primary--muted {
  color: var(--jg-color-text-tertiary);
}

.jg-pending-handler-cell__primary--truncated {
  cursor: help;
}

.jg-pending-handler-cell__subtitle {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-tight);
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
</style>
