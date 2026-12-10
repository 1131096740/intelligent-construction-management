<script setup lang="ts">
const props = withDefaults(defineProps<{
  modelValue: boolean;
  disabled?: boolean;
  feedback?: string;
}>(), {
  disabled: false,
  feedback: ""
});

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

function handleChange(checked: boolean) {
  emit("update:modelValue", Boolean(checked));
}
</script>

<template>
  <div class="jg-image-compress-bar">
    <t-checkbox
      :checked="props.modelValue"
      :disabled="props.disabled"
      @change="handleChange"
    >
      保留原图（不压缩）
    </t-checkbox>
    <span
      v-if="props.feedback"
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
