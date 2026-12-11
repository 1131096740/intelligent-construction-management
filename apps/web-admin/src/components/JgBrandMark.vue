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
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
    >
      <!-- Isometric three-pillar construction emblem (shared with site favicon) -->
      <polygon
        class="jg-brand-mark__face--dark"
        points="18.51,19.11 27.01,14.08 27.36,14.29 27.36,48.01 27.01,48.2 18.51,52.99"
      />
      <polygon
        class="jg-brand-mark__face--light"
        points="27.01,14.08 35.51,19.11 35.51,43.41 27.01,48.2"
      />
      <polygon
        class="jg-brand-mark__face--dark"
        points="64.49,19.11 72.99,14.08 73.34,14.29 73.34,48.4 72.99,48.2 64.49,43.41"
      />
      <polygon
        class="jg-brand-mark__face--light"
        points="72.99,14.08 81.49,19.11 81.49,52.99 72.99,48.2"
      />
      <polygon
        class="jg-brand-mark__face--dark"
        points="50,3 50.35,3.19 50.35,55.23 50,55.03 28.57,67.54 50,80 50.35,79.82 50.35,96.81 50,97 13,75.33 13,60.78 38.92,45.81 38.92,9.11"
      />
      <polygon
        class="jg-brand-mark__face--dark"
        points="60.73,45.61 87,60.78 87,61.18 73.32,68.27 60.73,61.12"
      />
      <polygon
        class="jg-brand-mark__face--light"
        points="50,3 61.08,9.11 61.08,61.32 50,55.03"
      />
      <polygon
        class="jg-brand-mark__face--light"
        points="50,80 87,60.78 87,75.33 50,97"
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

.jg-brand-mark__face--dark {
  fill: var(--jg-color-brand-mark-dark);
}

.jg-brand-mark__face--light {
  fill: var(--jg-color-brand-mark-light);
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
