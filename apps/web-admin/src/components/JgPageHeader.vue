<script setup lang="ts">
import { computed, inject } from "vue";
import { routerKey, type RouteLocationRaw } from "vue-router";

export interface JgPageHeaderProps {
  title: string;
  subtitle?: string;
  /** Backward-compatible alias for subtitle */
  description?: string;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
}

const props = withDefaults(defineProps<JgPageHeaderProps>(), {
  subtitle: "",
  description: "",
  backTo: null,
  backLabel: ""
});

const emit = defineEmits<{
  back: [];
}>();

const router = inject(routerKey, null);

const resolvedSubtitle = computed(() => props.subtitle.trim() || props.description.trim());
const showBackButton = computed(() => Boolean(props.backTo || props.backLabel.trim()));
const resolvedBackLabel = computed(() => props.backLabel.trim() || "返回");

function handleBack() {
  emit("back");
  if (props.backTo && router) {
    void router.push(props.backTo);
  }
}
</script>

<template>
  <header class="jg-page-header">
    <div class="jg-page-header__layout">
      <div class="jg-page-header__main">
        <t-button
          v-if="showBackButton"
          class="jg-page-header__back"
          variant="outline"
          size="medium"
          @click="handleBack"
        >
          {{ resolvedBackLabel }}
        </t-button>
        <div class="jg-page-header__copy">
          <h1>{{ title }}</h1>
          <p v-if="resolvedSubtitle">
            {{ resolvedSubtitle }}
          </p>
        </div>
      </div>
      <div
        v-if="$slots.actions"
        class="jg-page-header__actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </header>
</template>

<style scoped>
.jg-page-header {
  min-width: 0;
  container-name: jg-page-header;
  container-type: inline-size;
}

.jg-page-header__layout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-lg);
}

.jg-page-header__main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-page-header__copy {
  min-width: 0;
}

.jg-page-header h1,
.jg-page-header p {
  max-inline-size: var(--jg-layout-readable-line);
  margin: 0;
}

.jg-page-header h1 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-title);
}

.jg-page-header p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-page-header__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

@container jg-page-header (max-width: 720px) {
  .jg-page-header__layout {
    align-items: stretch;
    flex-direction: column;
    gap: var(--jg-space-md);
  }
}
</style>
