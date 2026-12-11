<script setup lang="ts">
import { computed } from "vue";

export type JgBrandMarkSize = "sm" | "md";

const props = withDefaults(
  defineProps<{
    collapsed?: boolean;
    size?: JgBrandMarkSize;
    showName?: boolean;
    name?: string;
  }>(),
  {
    collapsed: false,
    size: "md",
    showName: true,
    name: "建工智管"
  }
);

const iconPx = computed(() => (props.size === "sm" ? 24 : 28));
const displayName = computed(() => props.showName && !props.collapsed);
</script>

<template>
  <span
    :class="['jg-brand-mark', `jg-brand-mark--${size}`, { 'jg-brand-mark--collapsed': collapsed }]"
    :title="collapsed ? name : undefined"
  >
    <svg
      class="jg-brand-mark__emblem"
      :width="iconPx"
      :height="iconPx"
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
    >
      <rect
        class="jg-brand-mark__bg"
        x="0"
        y="0"
        width="28"
        height="28"
        rx="4"
      />
      <!-- Geometric architectural emblem inspired by 「建」 -->
      <path
        class="jg-brand-mark__stroke"
        d="M11 7.5H20V12.5H11M11 10H21.5M15.5 6V17.5M11.5 15H20.5"
        stroke-width="1.8"
        stroke-linecap="square"
        stroke-linejoin="miter"
      />
      <path
        class="jg-brand-mark__stroke"
        d="M6.5 9.5H9L7 14.5H9.5C9.3 17.6 8.2 19.8 6.5 21.5M7 17C9.6 19.6 13.4 21 21.5 21"
        stroke-width="1.8"
        stroke-linecap="square"
        stroke-linejoin="miter"
      />
    </svg>
    <span
      v-if="displayName"
      class="jg-brand-mark__name"
    >{{ name }}</span>
  </span>
</template>

<style scoped>
.jg-brand-mark {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  color: var(--jg-color-text-primary);
  user-select: none;
}

.jg-brand-mark--collapsed {
  justify-content: center;
  gap: 0;
}

.jg-brand-mark__emblem {
  flex: 0 0 auto;
  display: block;
}

.jg-brand-mark__bg {
  fill: var(--jg-color-brand);
}

.jg-brand-mark__stroke {
  stroke: var(--jg-color-text-inverse);
}

.jg-brand-mark__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
  letter-spacing: 0.01em;
}

.jg-brand-mark--sm .jg-brand-mark__name {
  font-size: var(--jg-font-size-body);
}
</style>
