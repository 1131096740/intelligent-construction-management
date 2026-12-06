<template>
  <t-card class="operating-metric-panel">
    <h2>{{ title }}</h2>
    <dl>
      <div
        v-for="item in items"
        :key="item.label"
      >
        <dt>{{ item.label }}</dt>
        <dd>{{ item.value }}</dd>
      </div>
    </dl>
  </t-card>
</template>

<script setup lang="ts">
defineProps<{ title: string; items: readonly { label: string; value: string }[] }>();
</script>

<style scoped>
.operating-metric-panel {
  min-width: 0;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-panel);
}
.operating-metric-panel :deep(.t-card__body) {
  padding: var(--jg-space-lg);
}
h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}
dl {
  display: grid;
  gap: var(--jg-space-sm);
  margin: var(--jg-space-md) 0 0;
}
dl div {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
dl div:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
dd {
  margin: 0;
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}
</style>
