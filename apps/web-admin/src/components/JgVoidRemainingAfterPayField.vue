<script setup lang="ts">
import { computed } from "vue";
import { formatYuanDisplay } from "../lib/money";

const props = defineProps<{
  checked: boolean;
  reason: string;
  remainingAfterPayYuanText: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:checked", value: boolean): void;
  (e: "update:reason", value: string): void;
}>();

const remainingDisplay = computed(() =>
  formatYuanDisplay(props.remainingAfterPayYuanText.replace(/,/g, "").trim() || "0.00")
);
</script>

<template>
  <div class="jg-void-after-pay-box">
    <t-checkbox
      :checked="checked"
      :disabled="disabled"
      @change="(val: boolean) => emit('update:checked', Boolean(val))"
    >
      按本次金额结清，同时作废剩余未付 {{ remainingDisplay }}（不再继续补付）
    </t-checkbox>
    <div v-if="checked" class="jg-void-after-pay-reason">
      <t-input
        :value="reason"
        :disabled="disabled"
        :maxlength="500"
        placeholder="请填写作废剩余未付原因（2-500字），如实付优惠、零头尾差等"
        @change="(val: string) => emit('update:reason', String(val ?? ''))"
      />
    </div>
  </div>
</template>

<style scoped>
.jg-void-after-pay-box {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-panel);
  border: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.jg-void-after-pay-reason {
  padding-top: var(--jg-space-xs);
}
</style>
