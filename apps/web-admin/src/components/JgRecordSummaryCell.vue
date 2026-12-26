<script lang="ts">
export type JgRecordSummaryEyebrowTone = "default" | "warning" | "primary";
</script>

<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";

defineOptions({
  name: "JgRecordSummaryCell"
});

const props = withDefaults(defineProps<{
  title: string;
  eyebrow?: string;
  eyebrowTone?: JgRecordSummaryEyebrowTone;
  subtitle?: string;
  code?: string;
  codeTo?: RouteLocationRaw | string;
  codeBusinessType?: string;
  codeRecordId?: string;
  codeNewTab?: boolean;
  secondaryItems?: readonly string[];
}>(), {
  eyebrow: undefined,
  eyebrowTone: "default",
  subtitle: undefined,
  code: undefined,
  codeTo: undefined,
  codeBusinessType: undefined,
  codeRecordId: undefined,
  codeNewTab: false,
  secondaryItems: () => []
});

const EMPTY_PLACEHOLDERS = new Set(["", "-", "—"]);

function normalizeDisplaySegment(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return EMPTY_PLACEHOLDERS.has(trimmed) ? "" : trimmed;
}

const normalizedTitle = computed(() => normalizeDisplaySegment(props.title));
const displayTitle = computed(() => normalizedTitle.value || "—");
const isMutedTitle = computed(() => !normalizedTitle.value);

const normalizedEyebrow = computed(() => normalizeDisplaySegment(props.eyebrow));
const normalizedCode = computed(() => normalizeDisplaySegment(props.code));
const normalizedSubtitle = computed(() => normalizeDisplaySegment(props.subtitle));

const cleanedSecondaryItems = computed(() =>
  (props.secondaryItems ?? [])
    .map((item) => normalizeDisplaySegment(item))
    .filter(Boolean)
);

const hasCodeLink = computed(() =>
  Boolean(props.codeTo || (props.codeBusinessType && props.codeRecordId))
);

const hasSecondaryTrack = computed(() =>
  Boolean(
    normalizedCode.value ||
      normalizedSubtitle.value ||
      cleanedSecondaryItems.value.length > 0
  )
);
</script>

<template>
  <div class="jg-record-summary-cell">
    <div
      v-if="normalizedEyebrow || $slots['eyebrow-extra']"
      class="jg-record-summary-cell__eyebrow-row"
    >
      <span
        v-if="normalizedEyebrow"
        class="jg-record-summary-cell__eyebrow"
        :class="`jg-record-summary-cell__eyebrow--${eyebrowTone}`"
      >
        {{ normalizedEyebrow }}
      </span>
      <slot name="eyebrow-extra" />
    </div>

    <div
      class="jg-record-summary-cell__title"
      :class="{ 'jg-record-summary-cell__title--muted': isMutedTitle }"
      :title="normalizedTitle || undefined"
    >
      {{ displayTitle }}
    </div>

    <div
      v-if="hasSecondaryTrack"
      class="jg-record-summary-cell__meta"
    >
      <span
        v-if="normalizedCode"
        class="jg-record-summary-cell__code"
      >
        <JgBusinessRecordLink
          v-if="hasCodeLink"
          :to="codeTo"
          :business-type="codeBusinessType"
          :record-id="codeRecordId"
          :new-tab="codeNewTab"
          :label="normalizedCode"
          mono
          size="small"
          theme="default"
          stop-propagation
        />
        <span
          v-else
          class="jg-mono-code"
          :title="normalizedCode"
        >
          {{ normalizedCode }}
        </span>
      </span>

      <span
        v-if="normalizedSubtitle"
        class="jg-record-summary-cell__subtitle"
      >
        {{ normalizedSubtitle }}
      </span>

      <span
        v-for="(item, index) in cleanedSecondaryItems"
        :key="`${index}-${item}`"
        class="jg-record-summary-cell__meta-item"
      >
        {{ item }}
      </span>
    </div>

    <div
      v-if="$slots.extra"
      class="jg-record-summary-cell__extra"
    >
      <slot name="extra" />
    </div>
  </div>
</template>

<style scoped>
.jg-record-summary-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--jg-space-xs);
  min-width: 0;
  vertical-align: top;
}

.jg-record-summary-cell__eyebrow-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-sm);
  row-gap: var(--jg-space-xs);
  min-width: 0;
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-record-summary-cell__eyebrow {
  font-weight: var(--jg-font-weight-regular);
  overflow-wrap: anywhere;
}

.jg-record-summary-cell__eyebrow--default {
  color: var(--jg-color-text-tertiary);
}

.jg-record-summary-cell__eyebrow--warning {
  color: var(--jg-status-warning-ink);
  font-weight: var(--jg-font-weight-medium);
}

.jg-record-summary-cell__eyebrow--primary {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-medium);
}

.jg-record-summary-cell__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-record-summary-cell__title--muted {
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-regular);
}

.jg-record-summary-cell__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-sm);
  row-gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-record-summary-cell__code {
  display: inline-flex;
  align-items: baseline;
  max-width: 100%;
  min-width: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-record-summary-cell__code :deep(.t-link) {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-body);
}

.jg-record-summary-cell__code :deep(.t-link:hover) {
  color: var(--jg-color-brand);
}

.jg-record-summary-cell__subtitle {
  color: var(--jg-color-text-secondary);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-record-summary-cell__meta-item {
  color: var(--jg-color-text-tertiary);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-record-summary-cell__extra {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}
</style>
