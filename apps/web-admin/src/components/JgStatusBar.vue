<script lang="ts">
export type JgStatusBarTone = "spent" | "locked" | "free" | "risk";

export interface JgStatusBarSegment {
  key: string;
  label: string;
  amountLabel: string;
  pct: number;
  pctText: string;
  tone: JgStatusBarTone;
  detail?: string | null;
}
export interface JgStatusBarMetaToken {
  text: string;
  isAmount: boolean;
}

export interface JgStatusBarMetaItem {
  raw: string;
  tokens: readonly JgStatusBarMetaToken[];
}

const META_AMOUNT_RE = /(?:[+-−]\s*)?[¥￥]\s*\d[\d,]*(?:\.\d+)?/gu;

export function parseStatusBarMetaItems(meta?: string | null): JgStatusBarMetaItem[] {
  const trimmed = (meta ?? "").trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\s*·\s*/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((raw) => {
      const tokens: JgStatusBarMetaToken[] = [];
      let lastIndex = 0;
      for (const match of raw.matchAll(META_AMOUNT_RE)) {
        const index = match.index ?? 0;
        if (index > lastIndex) {
          tokens.push({ text: raw.slice(lastIndex, index), isAmount: false });
        }
        tokens.push({ text: match[0], isAmount: true });
        lastIndex = index + match[0].length;
      }
      if (lastIndex < raw.length) {
        tokens.push({ text: raw.slice(lastIndex), isAmount: false });
      }
      return { raw, tokens };
    });
}
</script>

<script setup lang="ts">
import { computed } from "vue";

defineOptions({
  name: "JgStatusBar"
});

const props = withDefaults(
  defineProps<{
    title: string;
    meta?: string;
    segments: readonly JgStatusBarSegment[];
    reconciled?: boolean;
    reconcileWarning?: string | null;
  }>(),
  {
    meta: undefined,
    reconciled: true,
    reconcileWarning: null
  }
);

function isNonZeroSegment(segment: JgStatusBarSegment): boolean {
  const pctText = segment.pctText.trim();
  if (pctText && pctText !== "0%" && pctText !== "0.0%") {
    return true;
  }
  return Number.isFinite(segment.pct) && segment.pct > 0;
}

const visibleTrackSegments = computed(() => props.segments.filter(isNonZeroSegment));
const metaItems = computed(() => parseStatusBarMetaItems(props.meta));
const normalizedWarning = computed(() => props.reconcileWarning?.trim() || "");
const showReconcileWarning = computed(
  () => props.reconciled === false && Boolean(normalizedWarning.value)
);

function segmentWidthStyle(segment: JgStatusBarSegment): { width: string } {
  const clamped = Number.isFinite(segment.pct)
    ? Math.min(100, Math.max(0, segment.pct))
    : 0;
  return { width: `${clamped}%` };
}

function segmentTitle(segment: JgStatusBarSegment): string {
  const base = `${segment.label} ${segment.amountLabel}（${segment.pctText}）`;
  const detail = segment.detail?.trim();
  return detail ? `${base}：${detail}` : base;
}
</script>

<template>
  <section
    class="jg-status-bar"
    :aria-label="title"
  >
    <div class="jg-status-bar__head">
      <span class="jg-status-bar__title">{{ title }}</span>
      <span
        v-if="metaItems.length"
        class="jg-status-bar__meta"
      >
        <template
          v-for="(item, idx) in metaItems"
          :key="`${idx}:${item.raw}`"
        >
          <span
            v-if="idx > 0"
            class="jg-status-bar__meta-sep"
            aria-hidden="true"
          >·</span>
          <span class="jg-status-bar__meta-item">
            <template
              v-for="(token, tokenIdx) in item.tokens"
              :key="tokenIdx"
            >
              <span
                v-if="token.isAmount"
                class="jg-status-bar__meta-amount jg-money"
              >{{ token.text }}</span>
              <span
                v-else
                class="jg-status-bar__meta-text"
              >{{ token.text }}</span>
            </template>
          </span>
        </template>
      </span>
    </div>

    <div
      class="jg-status-bar__track"
      role="presentation"
    >
      <div
        v-for="seg in visibleTrackSegments"
        :key="seg.key"
        class="jg-status-bar__seg jg-status-bar__seg--has-value"
        :class="`jg-status-bar__seg--${seg.tone}`"
        :data-segment-key="seg.key"
        :style="segmentWidthStyle(seg)"
        :title="segmentTitle(seg)"
      />
    </div>

    <div class="jg-status-bar__legend">
      <span
        v-for="seg in segments"
        :key="seg.key"
        class="jg-status-bar__legend-item"
        :title="segmentTitle(seg)"
      >
        <span
          class="jg-status-bar__dot"
          :class="`jg-status-bar__dot--${seg.tone}`"
          aria-hidden="true"
        />
        <span>{{ seg.label }}</span>
        <strong class="jg-status-bar__legend-amount jg-money">{{ seg.amountLabel }}</strong>
        <span class="jg-status-bar__legend-pct">（{{ seg.pctText }}）</span>
        <span
          v-if="seg.detail"
          class="jg-status-bar__legend-detail"
        >
          {{ seg.detail }}
        </span>
      </span>
    </div>

    <p
      v-if="showReconcileWarning"
      class="jg-status-bar__warning"
      role="status"
    >
      {{ normalizedWarning }}
    </p>
  </section>
</template>

<style scoped>
.jg-status-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-status-bar__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.jg-status-bar__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}

.jg-status-bar__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-xs);
  row-gap: var(--jg-space-xs);
  min-width: 0;
  max-width: 100%;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: normal;
}

.jg-status-bar__meta-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  min-width: 0;
  max-width: 100%;
}

.jg-status-bar__meta-text {
  overflow-wrap: break-word;
}

.jg-status-bar__meta-amount {
  white-space: nowrap;
}

.jg-status-bar__meta-sep {
  color: var(--jg-color-text-tertiary);
}

.jg-status-bar__track {
  display: flex;
  gap: var(--jg-border-width-accent);
  width: 100%;
  height: var(--jg-space-sm);
  border-radius: var(--jg-radius-pill);
  overflow: hidden;
  background: var(--jg-color-bg-subtle);
}

.jg-status-bar__seg {
  height: 100%;
  min-width: 0;
}

.jg-status-bar__seg--has-value {
  min-width: 3px;
}

.jg-status-bar__seg--spent {
  background: var(--jg-data-spent);
}

.jg-status-bar__seg--locked {
  background: var(--jg-color-border-strong);
}

.jg-status-bar__seg--free {
  background: var(--jg-color-success);
}

.jg-status-bar__seg--risk {
  background: var(--jg-color-danger);
}

.jg-status-bar__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-status-bar__legend-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
  max-width: 100%;
}

.jg-status-bar__legend-amount {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-status-bar__legend-pct {
  color: var(--jg-color-text-tertiary);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-status-bar__legend-detail {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-status-bar__dot {
  flex: 0 0 auto;
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  border-radius: 50%;
}

.jg-status-bar__dot--spent {
  background: var(--jg-data-spent);
}

.jg-status-bar__dot--locked {
  background: var(--jg-color-border-strong);
}

.jg-status-bar__dot--free {
  background: var(--jg-color-success);
}

.jg-status-bar__dot--risk {
  background: var(--jg-color-danger);
}

.jg-status-bar__warning {
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

@media (max-width: 767px) {
  .jg-status-bar {
    padding: var(--jg-space-md);
  }
}
</style>
