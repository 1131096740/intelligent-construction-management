<script setup lang="ts">
import { computed } from "vue";
import {
  formatBeijingDate,
  formatBeijingDateTime,
  splitBeijingDateTime
} from "../lib/date-display";

const props = withDefaults(defineProps<{
  value?: string | Date | null;
  mode?: "date" | "datetime" | "datetime-seconds";
  emptyText?: string;
  showUtcTitle?: boolean;
}>(), {
  value: undefined,
  mode: "date",
  emptyText: "—",
  showUtcTitle: true
});

const parts = computed(() => splitBeijingDateTime(props.value));

const displayText = computed(() => {
  if (props.value === null || props.value === undefined) return props.emptyText;
  if (typeof props.value === "string" && !props.value.trim()) return props.emptyText;
  if (props.mode === "datetime") {
    return formatBeijingDateTime(props.value, { seconds: false, emptyText: props.emptyText });
  }
  if (props.mode === "datetime-seconds") {
    return formatBeijingDateTime(props.value, { seconds: true, emptyText: props.emptyText });
  }
  return formatBeijingDate(props.value, props.emptyText);
});

const isEmpty = computed(() => displayText.value === props.emptyText);
const datetimeAttr = computed(() => (isEmpty.value ? undefined : parts.value?.rawIso));
const titleAttr = computed(() => {
  if (!props.showUtcTitle || isEmpty.value || !parts.value) return undefined;
  return props.mode === "date"
    ? `北京时间 ${parts.value.date}（UTC+8）`
    : `北京时间 ${parts.value.full}（UTC+8）`;
});
</script>

<template>
  <time
    v-if="datetimeAttr"
    class="jg-date-text"
    :datetime="datetimeAttr"
    :title="titleAttr"
  >{{ displayText }}</time>
  <span
    v-else
    class="jg-date-text jg-date-text--empty"
  >{{ displayText }}</span>
</template>

<style scoped>
.jg-date-text {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

.jg-date-text--empty {
  color: var(--jg-color-text-tertiary);
}
</style>
