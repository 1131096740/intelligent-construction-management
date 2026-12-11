<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { PopupPlacement } from "tdesign-vue-next";

export type JgActionButtonTheme = "default" | "primary" | "danger" | "warning" | "success";
export type JgActionButtonVariant = "base" | "outline" | "dashed" | "text";
export type JgActionButtonSize = "small" | "medium" | "large";

const props = withDefaults(
  defineProps<{
    theme?: JgActionButtonTheme;
    variant?: JgActionButtonVariant;
    size?: JgActionButtonSize;
    shape?: "rectangle" | "square" | "round" | "circle";
    type?: "submit" | "reset" | "button";
    block?: boolean;
    ghost?: boolean;
    loading?: boolean;
    disabled?: boolean;
    disabledReason?: string;
    tooltipPlacement?: PopupPlacement;
    ariaLabel?: string;
    ariaControls?: string;
    ariaExpanded?: boolean;
    title?: string;
    dataAction?: string;
  }>(),
  {
    theme: "default",
    variant: "base",
    size: "medium",
    shape: "rectangle",
    type: "button",
    block: false,
    ghost: false,
    loading: false,
    disabled: false,
    disabledReason: "",
    tooltipPlacement: "top",
    ariaLabel: undefined,
    ariaControls: undefined,
    ariaExpanded: undefined,
    title: undefined,
    dataAction: undefined
  }
);

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();

const normalizedDisabledReason = computed(() => props.disabledReason.trim());
const showDisabledTooltip = computed(() => Boolean(props.disabled && normalizedDisabledReason.value));
const isInteractiveDisabled = computed(() => Boolean(props.disabled || props.loading));
const tooltipVisible = ref(false);

watch(showDisabledTooltip, (visible) => {
  if (!visible) {
    tooltipVisible.value = false;
  }
});

function handleDisabledWrapFocus() {
  if (showDisabledTooltip.value) {
    tooltipVisible.value = true;
  }
}

function handleDisabledWrapBlur() {
  tooltipVisible.value = false;
}

function handleDisabledWrapMouseEnter() {
  if (showDisabledTooltip.value) {
    tooltipVisible.value = true;
  }
}

function handleDisabledWrapMouseLeave() {
  tooltipVisible.value = false;
}

function handleClick(event: MouseEvent) {
  if (isInteractiveDisabled.value) return;
  emit("click", event);
}
</script>

<template>
  <t-tooltip
    v-if="showDisabledTooltip"
    :visible="tooltipVisible"
    :content="normalizedDisabledReason"
    :placement="tooltipPlacement"
    @visible-change="(next: boolean) => { tooltipVisible = next; }"
  >
    <span
      :class="['jg-disabled-btn-wrap', { 'jg-disabled-btn-wrap--block': block }]"
      tabindex="0"
      role="group"
      :aria-label="normalizedDisabledReason"
      :title="normalizedDisabledReason"
      @focus="handleDisabledWrapFocus"
      @blur="handleDisabledWrapBlur"
      @keydown.esc.stop="handleDisabledWrapBlur"
      @mouseenter="handleDisabledWrapMouseEnter"
      @mouseleave="handleDisabledWrapMouseLeave"
    >
      <t-button
        class="jg-action-button jg-action-button--in-disabled-wrap"
        :theme="theme"
        :variant="variant"
        :size="size"
        :shape="shape"
        :type="type"
        :block="block"
        :ghost="ghost"
        :loading="loading"
        :disabled="true"
        :aria-disabled="true"
        :aria-label="ariaLabel"
        :aria-controls="ariaControls"
        :aria-expanded="ariaExpanded"
        :data-action="dataAction"
      >
        <template
          v-if="$slots.icon"
          #icon
        >
          <slot name="icon" />
        </template>
        <slot />
        <template
          v-if="$slots.suffix"
          #suffix
        >
          <slot name="suffix" />
        </template>
      </t-button>
    </span>
  </t-tooltip>
  <t-button
    v-else
    class="jg-action-button"
    :theme="theme"
    :variant="variant"
    :size="size"
    :shape="shape"
    :type="type"
    :block="block"
    :ghost="ghost"
    :loading="loading"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :aria-controls="ariaControls"
    :aria-expanded="ariaExpanded"
    :title="title"
    :data-action="dataAction"
    @click="handleClick"
  >
    <template
      v-if="$slots.icon"
      #icon
    >
      <slot name="icon" />
    </template>
    <slot />
    <template
      v-if="$slots.suffix"
      #suffix
    >
      <slot name="suffix" />
    </template>
  </t-button>
</template>

<style scoped>
.jg-disabled-btn-wrap {
  display: inline-flex;
  align-items: center;
  cursor: not-allowed;
  border-radius: var(--jg-radius-control);
}

.jg-disabled-btn-wrap--block {
  display: flex;
  width: 100%;
}

.jg-disabled-btn-wrap:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

.jg-action-button--in-disabled-wrap {
  pointer-events: none;
}

@media (max-width: 767px), (pointer: coarse) {
  .jg-disabled-btn-wrap,
  .jg-action-button {
    min-height: 44px;
  }
}
</style>
