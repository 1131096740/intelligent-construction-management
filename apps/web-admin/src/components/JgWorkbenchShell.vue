<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import JgPageHeader from "./JgPageHeader.vue";

export type JgWorkbenchSkeleton = "ledger" | "workspace" | "flow" | "review" | "detail";

export interface JgWorkbenchShellProps {
  title: string;
  subtitle?: string;
  /** Backward-compatible alias for subtitle */
  description?: string;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
  helpTitle?: string;
  helpText?: string;
  helpTerm?: string;
  skeleton?: JgWorkbenchSkeleton;
}

const props = withDefaults(defineProps<JgWorkbenchShellProps>(), {
  subtitle: "",
  description: "",
  backTo: null,
  backLabel: "",
  helpTitle: "",
  helpText: "",
  helpTerm: "",
  skeleton: "ledger"
});

const emit = defineEmits<{
  back: [];
}>();

const skeletonClass = computed(() => `jg-responsive-${props.skeleton}`);
</script>

<template>
  <section
    :class="[
      'jg-workbench-shell',
      skeletonClass,
      { 'jg-workbench-shell--with-mobile-sticky': Boolean($slots['mobile-sticky']) }
    ]"
  >
    <slot name="header">
      <JgPageHeader
        :title="title"
        :subtitle="subtitle"
        :description="description"
        :back-to="backTo"
        :back-label="backLabel"
        :help-title="helpTitle"
        :help-text="helpText"
        :help-term="helpTerm"
        @back="emit('back')"
      >
        <template
          v-if="$slots.help"
          #help
        >
          <slot name="help" />
        </template>
        <template
          v-if="$slots.actions"
          #actions
        >
          <slot name="actions" />
        </template>
      </JgPageHeader>
    </slot>

    <section
      v-if="$slots.filters"
      class="jg-workbench-shell__filters"
      aria-label="筛选条件"
    >
      <slot name="filters" />
    </section>

    <section
      v-if="$slots.summary"
      class="jg-workbench-shell__summary"
      aria-label="结果摘要"
    >
      <slot name="summary" />
    </section>

    <section class="jg-workbench-shell__content">
      <slot />
    </section>

    <div
      v-if="$slots['mobile-sticky']"
      class="jg-workbench-shell__mobile-sticky"
    >
      <slot name="mobile-sticky" />
    </div>
  </section>
</template>

<style scoped>
.jg-workbench-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
  container-name: jg-page jg-workbench-shell;
  container-type: inline-size;
}

.jg-workbench-shell__filters,
.jg-workbench-shell__summary,
.jg-workbench-shell__content {
  min-width: 0;
}

.jg-workbench-shell__mobile-sticky {
  min-width: 0;
}

@container jg-workbench-shell (max-width: 620px) {
  .jg-workbench-shell {
    gap: var(--jg-space-md);
  }
}

@media (max-width: 767px) {
  .jg-workbench-shell {
    gap: var(--jg-space-md);
  }

  .jg-workbench-shell--with-mobile-sticky {
    padding-bottom: var(--jg-space-lg);
  }
}
</style>
