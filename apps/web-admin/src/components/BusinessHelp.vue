<script setup lang="ts">
import { onMounted, ref } from "vue";
defineProps<{ text: string; label?: string }>();
const visible = ref(false);
const trigger = ref<"hover" | "click">("click");
onMounted(() => { trigger.value = window.matchMedia('(hover: hover)').matches ? "hover" : "click"; });
function focusOpen(event: FocusEvent) {
  if ((event.target as HTMLElement)?.matches(':focus-visible')) visible.value = true;
}
function preventFormSubmission(event: MouseEvent) { event.preventDefault(); }
</script>

<template>
  <t-popup
    v-model:visible="visible"
    :trigger="trigger"
    placement="bottom-left"
    overlay-inner-class-name="jg-business-help-content"
    :content="text"
  >
    <t-button
      class="business-help"
      variant="text"
      shape="circle"
      :aria-label="label ? `${label}填写说明` : '填写说明'"
      :aria-expanded="visible"
      @focus="focusOpen"
      @blur="visible = false"
      @keydown.esc.stop="visible = false"
      @click="preventFormSubmission"
    >
      <svg
        class="business-help__icon"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="10"
          stroke="currentColor"
          stroke-width="2"
        />
        <path
          d="M9.2 9.2C9.5 7.9 10.6 7 12 7C13.7 7 15 8.2 15 9.8C15 11.2 14 12 12.8 12.5C12.2 12.8 12 13.2 12 13.8V14.3"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-width="2"
        />
        <circle
          cx="12"
          cy="17.5"
          r="1"
          fill="currentColor"
        />
      </svg>
    </t-button>
  </t-popup>
</template>

<style scoped>
.business-help { width: 28px; min-width: 28px; height: 28px; padding: 0; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); vertical-align: middle; }
@media (pointer: coarse) { .business-help { width: 44px; min-width: 44px; height: 44px; } }
</style>
