<template>
  <div
    v-if="embedded"
    class="jg-filter-bar jg-ledger-card__toolbar jg-filter-bar--embedded"
  >
    <div
      v-if="$slots.actions"
      class="jg-filter-bar__header"
    >
      <div class="jg-filter-bar__actions">
        <slot name="actions" />
      </div>
    </div>
    <div class="jg-filter-bar__filters">
      <slot />
    </div>
  </div>
  <t-card
    v-else
    class="jg-filter-bar"
    :bordered="true"
  >
    <header class="jg-filter-bar__header">
      <div>
        <h2>{{ title }}</h2>
        <p v-if="description">
          {{ description }}
        </p>
      </div>
      <div class="jg-filter-bar__actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="jg-filter-bar__filters">
      <slot />
    </div>
  </t-card>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ title: string; description?: string; embedded?: boolean }>(), {
  description: "",
  embedded: false
});
</script>

<style scoped>
.jg-filter-bar {
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  container-name: jg-filter-bar;
  container-type: inline-size;
}
.jg-filter-bar--embedded {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.jg-filter-bar--embedded .jg-filter-bar__filters {
  order: -1;
  flex: 1;
  min-width: 0;
  margin-top: 0;
}
.jg-filter-bar--embedded .jg-filter-bar__header {
  flex-shrink: 0;
}
.jg-filter-bar__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.jg-filter-bar__header h2 {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}
.jg-filter-bar__header p {
  margin: 2px 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.jg-filter-bar__actions,
.jg-filter-bar__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-sm);
}
.jg-filter-bar__filters {
  margin-top: var(--jg-space-sm);
}
@container jg-filter-bar (max-width: 560px) {
  .jg-filter-bar--embedded {
    flex-direction: column;
    align-items: stretch;
  }
  .jg-filter-bar--embedded .jg-filter-bar__filters {
    flex: 0 0 auto;
  }
  .jg-filter-bar__filters :deep(.filter-field--keyword) {
    flex: 1 1 100%;
    min-width: 180px;
    width: 100%;
    order: -1;
  }
}
@media (max-width: 720px) {
  .jg-filter-bar__header {
    align-items: flex-start;
    flex-direction: column;
  }
  .jg-filter-bar__filters :deep(.filter-field--keyword) {
    flex: 1 1 100%;
    min-width: 180px;
    width: 100%;
    order: -1;
  }
}
</style>
