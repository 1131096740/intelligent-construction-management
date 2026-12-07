<script setup lang="ts">
withDefaults(defineProps<{
  title: string;
  description?: string;
  appearance?: "card" | "plain" | "embedded";
}>(), {
  description: "",
  appearance: "card"
});
</script>

<template>
  <div
    v-if="appearance === 'embedded'"
    class="business-table-toolbar business-table-toolbar--embedded"
  >
    <div class="business-table-toolbar__embedded-row">
      <div class="business-table-toolbar__filters business-table-toolbar__filters--embedded">
        <slot />
      </div>
      <div class="business-table-toolbar__actions">
        <slot name="actions" />
      </div>
    </div>
  </div>
  <t-card
    v-else
    :class="['business-table-toolbar', `business-table-toolbar--${appearance}`]"
    :bordered="appearance === 'card'"
  >
    <div class="business-table-toolbar__header">
      <div>
        <h2>{{ title }}</h2>
        <p v-if="description">
          {{ description }}
        </p>
      </div>
      <div class="business-table-toolbar__actions">
        <slot name="actions" />
      </div>
    </div>
    <div class="business-table-toolbar__filters">
      <slot />
    </div>
  </t-card>
</template>

<style scoped>
.business-table-toolbar {
  min-width: 0;
  background: var(--jg-color-bg-panel);
  container-name: jg-table-toolbar;
  container-type: inline-size;
}

.business-table-toolbar--plain :deep(.t-card__body) {
  padding: var(--jg-space-sm) 0 0;
}

.business-table-toolbar--embedded {
  background: var(--jg-color-bg-surface);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.business-table-toolbar__embedded-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.business-table-toolbar__filters--embedded {
  flex: 1 1 520px;
  margin-top: 0;
  gap: var(--jg-space-sm);
  align-items: flex-end;
}

.business-table-toolbar__header {
  display: flex;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.business-table-toolbar__header h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  line-height: var(--jg-line-height-title);
}

.business-table-toolbar__header p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.business-table-toolbar__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

.business-table-toolbar__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
}

@container jg-table-toolbar (max-width: 720px) {
  .business-table-toolbar__header {
    flex-direction: column;
  }

  .business-table-toolbar__actions {
    flex-wrap: wrap;
  }
}
</style>
