<script setup lang="ts">
import { computed, inject } from "vue";
import { JG_LEDGER_TABLE_DENSITY_KEY } from "./jg-ledger-table.config";
import {
  sanitizeLedgerDisplayText,
  sanitizeLedgerNameList
} from "../lib/ledger-plain-text";
import {
  formatUpcomingTurnBadgeText,
  formatUpcomingTurnTooltipText,
  hasUpcomingApprovalTurn,
  type ApprovalTurnState
} from "./jg-pending-handler.helpers";

export type PendingHandlerMode = "single" | "any" | "all";
export type { ApprovalTurnState };

export interface JgPendingHandlerCellProps {
  names?: readonly string[] | null;
  mode?: PendingHandlerMode | null;
  subtitle?: string | null;
  fallback?: string | null;
  maxVisible?: number;
  currentUserName?: string | null;
  myApprovalTurnState?: ApprovalTurnState | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

defineOptions({
  name: "JgPendingHandlerCell"
});

const props = withDefaults(defineProps<JgPendingHandlerCellProps>(), {
  names: undefined,
  mode: undefined,
  subtitle: undefined,
  fallback: undefined,
  maxVisible: 3,
  currentUserName: undefined,
  myApprovalTurnState: undefined,
  nodesAheadCount: undefined,
  myUpcomingNodeName: undefined
});

const injectedDensity = inject(JG_LEDGER_TABLE_DENSITY_KEY, null);

const isExpanded = computed(() => injectedDensity?.value === "expanded");
const sanitizedNames = computed(() => sanitizeLedgerNameList(props.names));
const normalizedCurrentUserName = computed(() =>
  sanitizeLedgerDisplayText(props.currentUserName, "")
);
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

interface PendingHandlerNameItem {
  raw: string;
  label: string;
  isSelf: boolean;
}

const visibleNameItems = computed<PendingHandlerNameItem[]>(() => {
  if (!hasNames.value) return [];
  const selfName = normalizedCurrentUserName.value;
  let source: string[];
  if (isTruncated.value) {
    const previewCount = Math.max(1, effectiveMaxVisible.value - 1);
    const baseSlice = sanitizedNames.value.slice(0, previewCount);
    if (
      selfName &&
      sanitizedNames.value.includes(selfName) &&
      !baseSlice.includes(selfName)
    ) {
      source = [selfName, ...sanitizedNames.value.filter((n) => n !== selfName).slice(0, Math.max(0, previewCount - 1))];
    } else {
      source = baseSlice;
    }
  } else {
    source = sanitizedNames.value;
  }
  return source.map((name) => {
    const isSelf = Boolean(selfName) && name === selfName;
    return {
      raw: name,
      label: isSelf ? "你" : name,
      isSelf
    };
  });
});

const hasSelfMatch = computed(() =>
  Boolean(normalizedCurrentUserName.value) &&
  sanitizedNames.value.includes(normalizedCurrentUserName.value)
);

const fallbackText = computed(() => {
  const cleanFallback = sanitizeLedgerDisplayText(props.fallback, "");
  return cleanFallback || "—";
});

const primaryText = computed(() => {
  if (hasNames.value) {
    if (isTruncated.value) {
      const previewCount = Math.max(1, effectiveMaxVisible.value - 1);
      const preview = sanitizedNames.value.slice(0, previewCount).join(separator.value);
      return `${preview} 等 ${sanitizedNames.value.length} 人`;
    }
    return fullNamesText.value;
  }
  return fallbackText.value;
});

const isMutedPrimary = computed(() => !hasNames.value && fallbackText.value === "—");

const secondaryText = computed(() => {
  const cleanSubtitle = sanitizeLedgerDisplayText(props.subtitle, "");
  if (!cleanSubtitle) return "";
  if (cleanSubtitle === primaryText.value || cleanSubtitle === fullNamesText.value) return "";
  return cleanSubtitle;
});

const isUpcomingTurn = computed(() => hasUpcomingApprovalTurn(props));

const normalizedUpcomingNodeName = computed(() =>
  sanitizeLedgerDisplayText(props.myUpcomingNodeName, "")
);

const upcomingBadgeText = computed(() =>
  formatUpcomingTurnBadgeText(props.nodesAheadCount)
);

const upcomingTooltipText = computed(() =>
  formatUpcomingTurnTooltipText(props.nodesAheadCount, props.myUpcomingNodeName)
);
</script>

<template>
  <div class="jg-pending-handler-cell">
    <t-tooltip
      v-if="isTruncated"
      :content="fullNamesText"
      placement="top"
    >
      <span class="jg-pending-handler-cell__primary jg-pending-handler-cell__primary--truncated">
        <template
          v-for="(item, index) in visibleNameItems"
          :key="`${item.raw}-${index}`"
        ><span
          class="jg-pending-handler-cell__name"
          :class="{ 'jg-pending-handler-cell__name--self': item.isSelf }"
          :data-is-self="item.isSelf ? 'true' : undefined"
        >{{ item.label }}</span><span
          v-if="index < visibleNameItems.length - 1"
          class="jg-pending-handler-cell__sep"
        >{{ separator }}</span></template><span class="jg-pending-handler-cell__more"> 等 {{ sanitizedNames.length }} 人</span>
      </span>
    </t-tooltip>
    <span
      v-else-if="hasNames"
      class="jg-pending-handler-cell__primary"
      :title="hasSelfMatch ? fullNamesText : undefined"
    >
      <template
        v-for="(item, index) in visibleNameItems"
        :key="`${item.raw}-${index}`"
      ><span
        class="jg-pending-handler-cell__name"
        :class="{ 'jg-pending-handler-cell__name--self': item.isSelf }"
        :data-is-self="item.isSelf ? 'true' : undefined"
      >{{ item.label }}</span><span
        v-if="index < visibleNameItems.length - 1"
        class="jg-pending-handler-cell__sep"
      >{{ separator }}</span></template>
    </span>
    <span
      v-else
      class="jg-pending-handler-cell__primary"
      :class="{ 'jg-pending-handler-cell__primary--muted': isMutedPrimary }"
    >
      {{ fallbackText }}
    </span>
    <span
      v-if="secondaryText"
      class="jg-pending-handler-cell__subtitle"
    >
      {{ secondaryText }}
    </span>
    <span
      v-if="isUpcomingTurn"
      class="jg-pending-handler-cell__upcoming-wrap"
      data-turn-state="upcoming"
      :title="upcomingTooltipText"
    >
      <span class="jg-pending-handler-cell__upcoming-badge">
        {{ upcomingBadgeText }}
      </span>
      <span
        v-if="normalizedUpcomingNodeName"
        class="jg-pending-handler-cell__upcoming-node"
      >
        轮到你：{{ normalizedUpcomingNodeName }}
      </span>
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
  overflow-wrap: break-word;
}

.jg-pending-handler-cell__name {
  white-space: nowrap;
  word-break: keep-all;
}

.jg-pending-handler-cell__name--self {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.jg-pending-handler-cell__more {
  white-space: nowrap;
  word-break: keep-all;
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
  overflow-wrap: anywhere;
}

.jg-pending-handler-cell__upcoming-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--jg-border-width-accent);
  min-width: 0;
  max-width: 100%;
  cursor: help;
}

.jg-pending-handler-cell__upcoming-badge {
  display: inline-block;
  max-width: 100%;
  padding-inline: var(--jg-space-xs);
  border-radius: var(--jg-radius-tag);
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand-hover);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-pending-handler-cell__upcoming-node {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-tight);
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
