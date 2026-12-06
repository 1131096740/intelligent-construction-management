<script setup lang="ts">
import { computed } from "vue";
import BusinessStatusSummary from "../../../components/BusinessStatusSummary.vue";

const props = defineProps<{
  total: number | null;
  draft: number | null;
  pending: number | null;
  inProgress: number | null;
  closed: number | null;
  inline?: boolean;
}>();

const items = computed(() => [
  { label: "采购单", value: metric(props.total), tone: "default" as const },
  { label: "草稿", value: metric(props.draft), tone: "default" as const },
  {
    label: "审批中",
    value: metric(props.pending),
    tone: "warning" as const
  },
  {
    label: "办理中",
    value: metric(props.inProgress),
    tone: "primary" as const
  },
  {
    label: "已办结",
    value: metric(props.closed),
    tone: "success" as const
  }
]);

function metric(value: number | null) {
  return value === null ? "—" : String(value);
}
</script>

<template>
  <div
    v-if="inline"
    class="procurement-metrics-inline"
    aria-label="采购状态概览"
  >
    <span
      v-for="item in items"
      :key="item.label"
      class="procurement-metric-chip"
    >
      <span>{{ item.label }}</span>
      <strong :class="`tone-${item.tone}`">{{ item.value }}</strong>
    </span>
  </div>
  <BusinessStatusSummary
    v-else
    :items="items"
    appearance="metrics"
  />
</template>

<style scoped>
.procurement-metrics-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}

.procurement-metric-chip {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: nowrap;
}

.procurement-metric-chip strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.procurement-metric-chip strong.tone-warning {
  color: var(--jg-color-warning);
}

.procurement-metric-chip strong.tone-primary {
  color: var(--jg-color-brand);
}

.procurement-metric-chip strong.tone-success {
  color: var(--jg-color-success);
}
</style>
