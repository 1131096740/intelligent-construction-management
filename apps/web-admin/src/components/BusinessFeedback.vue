<script setup lang="ts">
import { computed } from "vue";
import { splitRequestIdHint } from "../api/error-message";
import JgCopyText from "./JgCopyText.vue";

const props = defineProps<{
  state: "loading" | "error" | "success" | "info" | "permission";
  title: string;
  description: string;
  actionLabel?: string;
}>();

const emit = defineEmits<{
  action: [];
}>();

const theme = computed(() => {
  if (props.state === "error" || props.state === "permission") return "error";
  if (props.state === "success") return "success";
  return "info";
});

const descriptionParts = computed(() => splitRequestIdHint(props.description));
</script>

<template>
  <div
    class="business-feedback"
    :aria-busy="state === 'loading'"
  >
    <t-alert
      :theme="theme"
      :title="title"
      :message="descriptionParts.message"
    >
      <template
        v-if="actionLabel"
        #operation
      >
        <t-button
          class="business-feedback__action"
          size="small"
          variant="outline"
          @click="emit('action')"
        >
          {{ actionLabel }}
        </t-button>
      </template>
    </t-alert>
    <div
      v-if="descriptionParts.requestId"
      class="business-feedback__trace"
    >
      <span>排障编号：</span>
      <JgCopyText
        :text="descriptionParts.requestId"
        label="排障编号"
      />
      <span>（可截图或复制发给管理员快速定位）</span>
    </div>
  </div>
</template>

<style scoped>
.business-feedback {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.business-feedback :deep(.t-alert__description) {
  max-inline-size: var(--jg-layout-readable-line);
  line-height: var(--jg-line-height-relaxed);
  hanging-punctuation: first allow-end;
}

.business-feedback__action {
  flex: 0 0 auto;
}

.business-feedback__trace {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  padding-inline: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}
</style>
