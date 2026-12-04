<script setup lang="ts">
type Action = "edit" | "submit" | "attest" | "confirm" | "return" | "increase";

withDefaults(defineProps<{
  actions: Record<Exclude<Action, "increase">, boolean>;
  canAppend: boolean;
  witnessLabel: string;
  size?: "small" | "medium";
}>(), { size: "small" });
const emit = defineEmits<{ select: [action: Action] }>();
</script>

<template>
  <div class="jg-responsive-actions">
    <t-button
      v-if="actions.edit"
      :size="size"
      variant="text"
      @click="emit('select', 'edit')"
    >
      修改草稿
    </t-button>
    <t-button
      v-if="actions.submit"
      :size="size"
      variant="text"
      @click="emit('select', 'submit')"
    >
      提交
    </t-button>
    <t-button
      v-if="actions.attest"
      :size="size"
      variant="text"
      @click="emit('select', 'attest')"
    >
      {{ witnessLabel }}
    </t-button>
    <t-button
      v-if="actions.confirm"
      :size="size"
      variant="text"
      @click="emit('select', 'confirm')"
    >
      财务确认
    </t-button>
    <t-button
      v-if="actions.return"
      :size="size"
      variant="text"
      theme="danger"
      @click="emit('select', 'return')"
    >
      退回
    </t-button>
    <t-button
      v-if="canAppend"
      :size="size"
      variant="text"
      @click="emit('select', 'increase')"
    >
      追加变化
    </t-button>
  </div>
</template>
