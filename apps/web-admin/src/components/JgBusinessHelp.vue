<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { PopupPlacement } from "tdesign-vue-next";
import { getBusinessGlossaryEntry, type BusinessGlossaryKey } from "../lib/business-glossary";
import JgNavIcon from "./JgNavIcon.vue";

const props = withDefaults(
  defineProps<{
    term?: BusinessGlossaryKey | string;
    text?: string;
    title?: string;
    label?: string;
    placement?: PopupPlacement;
  }>(),
  {
    term: undefined,
    text: undefined,
    title: undefined,
    label: undefined,
    placement: "top"
  }
);

const visible = ref(false);
const trigger = ref<"hover" | "click">("click");

const glossaryEntry = computed(() => getBusinessGlossaryEntry(props.term));
const resolvedTitle = computed(
  () => props.title?.trim() || glossaryEntry.value?.label || props.label?.trim() || props.term?.trim() || ""
);
const resolvedText = computed(
  () => props.text?.trim() || glossaryEntry.value?.description || ""
);
const ariaLabel = computed(() =>
  resolvedTitle.value ? `${resolvedTitle.value}业务释义` : "业务名词说明"
);

onMounted(() => {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    trigger.value = window.matchMedia("(hover: hover)").matches ? "hover" : "click";
  }
});

function handleFocus(event: FocusEvent) {
  if ((event.target as HTMLElement | null)?.matches?.(":focus-visible")) {
    visible.value = true;
  }
}

function handleClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <t-popup
    v-if="resolvedText"
    v-model:visible="visible"
    :trigger="trigger"
    :placement="placement"
    :z-index="2550"
    overlay-inner-class-name="jg-business-help-content"
  >
    <template #content>
      <div class="jg-business-help__popover">
        <strong
          v-if="resolvedTitle"
          class="jg-business-help__title"
        >{{ resolvedTitle }}</strong>
        <p class="jg-business-help__body">
          {{ resolvedText }}
        </p>
      </div>
    </template>
    <t-button
      class="jg-business-help"
      variant="text"
      shape="circle"
      size="small"
      :aria-label="ariaLabel"
      :aria-expanded="visible"
      @focus="handleFocus"
      @blur="visible = false"
      @keydown.esc.stop="visible = false"
      @click="handleClick"
    >
      <JgNavIcon
        name="help-circle"
        :size="14"
      />
    </t-button>
  </t-popup>
</template>

<style scoped>
.jg-business-help {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  min-width: 24px;
  height: 24px;
  padding: 0;
  margin-left: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  overflow: visible;
  vertical-align: middle;
}

.jg-business-help:hover,
.jg-business-help:focus-visible {
  color: var(--jg-color-brand);
}

.jg-business-help__popover {
  display: grid;
  gap: var(--jg-space-xs);
}

.jg-business-help__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-business-help__body {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

@media (max-width: 767px), (pointer: coarse) {
  .jg-business-help {
    width: 36px;
    min-width: 36px;
    height: 36px;
    margin-block: calc(var(--jg-space-xs) * -1.5);
    margin-inline: 0 calc(var(--jg-space-xs) * -1);
  }

  .jg-business-help::before {
    content: "";
    position: absolute;
    inset: 50% auto auto 50%;
    width: 44px;
    min-width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
}

@media (pointer: coarse) {
  .jg-business-help {
    width: 36px;
    min-width: 36px;
    height: 36px;
  }
}
</style>
