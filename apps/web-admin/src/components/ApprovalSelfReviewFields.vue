<template>
  <div
    v-if="required"
    class="approval-self-review-fields"
  >
    <t-alert
      theme="warning"
      title="本人单据审批确认"
      message="当前单据由您本人创建或提交，且已进入您的审批节点。请说明自审原因并输入当前密码。"
    />
    <t-textarea
      v-model="reasonModel"
      :disabled="disabled"
      placeholder="请填写独立的自审原因"
    />
    <t-input
      v-model="passwordModel"
      type="password"
      autocomplete="current-password"
      :disabled="disabled"
      placeholder="请输入当前密码"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    required: boolean;
    selfReviewReason: string;
    confirmationPassword: string;
    disabled?: boolean;
  }>(),
  {
    disabled: false
  }
);

const emit = defineEmits<{
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
}>();

const reasonModel = computed({
  get: () => props.selfReviewReason,
  set: (value: string) => emit("update:selfReviewReason", value)
});
const passwordModel = computed({
  get: () => props.confirmationPassword,
  set: (value: string) => emit("update:confirmationPassword", value)
});
</script>

<style scoped>
.approval-self-review-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}
</style>
