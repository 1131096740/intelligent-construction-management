<script setup lang="ts">
const props = withDefaults(defineProps<{
  modelValue?: boolean;
  disabled?: boolean;
  feedback?: string;
}>(), {
  modelValue: false,
  disabled: false,
  feedback: ""
});

defineEmits<{
  "update:modelValue": [value: boolean];
}>();
</script>

<template>
  <div
    v-if="props.feedback"
    class="jg-image-compress-bar"
  >
    <span
      class="jg-image-compress-bar__feedback"
      role="status"
    >
      {{ props.feedback }}
    </span>
  </div>
</template>

<style scoped>
.jg-image-compress-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-image-compress-bar__feedback {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}
</style>
