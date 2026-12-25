<script setup lang="ts">
defineProps<{ title?: string; context?: string }>();
</script>

<template>
  <article class="business-record-card">
    <div
      v-if="$slots.selection"
      class="business-record-card__selection"
    >
      <slot name="selection" />
    </div>
    <div class="business-record-card__body">
      <header>
        <h3 v-if="title">
          {{ title }}
        </h3>
        <div
          v-if="$slots.status"
          class="business-record-card__status"
        >
          <slot name="status" />
        </div>
      </header>
      <p v-if="context">
        {{ context }}
      </p>
      <details v-if="$slots.details">
        <summary>查看详情</summary>
        <slot name="details" />
      </details>
    </div>
    <footer v-if="$slots.actions">
      <slot name="actions" />
    </footer>
  </article>
</template>

<style scoped>
.business-record-card {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.business-record-card__body {
  flex: 1 1 180px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.business-record-card header,
.business-record-card footer {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  align-items: center;
}

.business-record-card h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.business-record-card p,
.business-record-card details {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.business-record-card summary {
  width: fit-content;
  cursor: pointer;
}

.business-record-card__status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.business-record-card footer {
  justify-content: flex-end;
  margin-inline-start: auto;
  min-width: 0;
}

.business-record-card :slotted(dl) {
  display: grid;
  grid-template-columns: minmax(72px, max-content) minmax(0, 1fr);
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: var(--jg-space-sm) 0 0;
}

.business-record-card :slotted(dl) dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .business-record-card :slotted(dl) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
