<script setup lang="ts">
defineProps<{ loading: boolean; hasResults: boolean; emptyText: string }>();
</script>

<template>
  <div class="template-reading-results">
    <div class="template-reading-results__table jg-ledger-card">
      <slot name="table" />
    </div>
    <div
      class="template-reading-results__cards"
      :aria-busy="loading"
    >
      <t-loading
        v-if="loading"
        :delay="200"
        text="正在读取…"
      />
      <t-empty
        v-else-if="!hasResults && emptyText"
        :description="emptyText"
      />
      <slot
        v-else
        name="cards"
      />
    </div>
  </div>
</template>

<style scoped>
.template-reading-results {
  min-width: 0;
}

.template-reading-results__cards {
  display: none;
}

@container jg-page (max-width: 640px) {
  .template-reading-results__table {
    display: none;
  }

  .template-reading-results__cards {
    display: grid;
    min-width: 0;
    gap: var(--jg-space-md);
    overflow-wrap: anywhere;
  }

  .template-reading-results__cards :deep(dl) {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--jg-space-sm);
    margin: 0;
  }

  .template-reading-results__cards :deep(dt) {
    color: var(--jg-color-text-muted);
  }

  .template-reading-results__cards :deep(dd) {
    min-width: 0;
    margin: 0;
  }
}

@media (max-width: 767px) {
  .template-reading-results__table {
    display: none;
  }

  .template-reading-results__cards {
    display: grid;
    min-width: 0;
    gap: var(--jg-space-md);
    overflow-wrap: anywhere;
  }

  .template-reading-results__cards :deep(dl) {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--jg-space-sm);
    margin: 0;
  }

  .template-reading-results__cards :deep(dt) {
    color: var(--jg-color-text-muted);
  }

  .template-reading-results__cards :deep(dd) {
    min-width: 0;
    margin: 0;
  }
}
</style>
