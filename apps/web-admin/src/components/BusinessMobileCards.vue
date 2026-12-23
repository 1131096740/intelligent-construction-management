<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";

export interface BusinessMobileCard {
  id: string;
  title: string;
  code?: string;
  meta?: string;
  status?: string;
  tone?: "default" | "primary" | "warning" | "danger" | "success";
  amount?: string;
  facts?: Array<{ label: string; value: string }>;
  nextAction: string;
  to?: RouteLocationRaw | null;
}
withDefaults(
  defineProps<{
    items: BusinessMobileCard[];
    loading?: boolean;
    emptyText?: string;
    newTab?: boolean;
  }>(),
  {
    loading: false,
    emptyText: undefined,
    newTab: false
  }
);
const emit = defineEmits<{ open: [id: string] }>();
</script>

<template>
  <div
    class="business-mobile-cards"
    :aria-busy="loading"
  >
    <p
      v-if="loading"
      role="status"
    >
      正在读取记录，请稍候…
    </p>
    <t-empty
      v-else-if="!items.length && emptyText"
      :title="emptyText"
      description="可调整筛选条件后再次查看。"
    />
    <article
      v-for="item in items"
      v-show="!loading"
      :key="item.id"
      class="business-mobile-card"
    >
      <div class="business-mobile-card__heading">
        <div
          v-if="$slots.selection"
          class="business-mobile-card__selection"
        >
          <slot
            name="selection"
            :item="item"
          />
        </div>
        <h3
          v-if="item.to"
          class="business-mobile-card__title"
        >
          <JgBusinessRecordLink
            :new-tab="newTab"
            :to="item.to"
            appearance="block"
            :label="item.title"
          />
        </h3>
        <h3
          v-else
          class="business-mobile-card__title"
          @click="emit('open', item.id)"
        >
          {{ item.title }}
        </h3>
        <t-tag
          v-if="item.status"
          :theme="item.tone || 'default'"
          variant="light"
        >
          {{ item.status }}
        </t-tag>
      </div>
      <strong
        v-if="item.amount"
        class="business-mobile-card__amount"
      >{{ item.amount }}</strong>
      <p
        v-if="item.code"
        class="business-mobile-card__code"
      >
        {{ item.code }}
      </p>
      <p v-if="item.meta">
        {{ item.meta }}
      </p>
      <dl v-if="item.facts?.length">
        <div
          v-for="fact in item.facts"
          :key="fact.label"
        >
          <dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd>
        </div>
      </dl>
      <footer>
        <slot
          name="actions"
          :item="item"
        />
        <JgBusinessRecordLink
          v-if="item.to"
          :to="item.to"
          appearance="mobile-primary"
          class="business-mobile-card__action"
          :label="item.nextAction"
          :new-tab="newTab"
        />
        <t-button
          v-else
          variant="outline"
          theme="primary"
          class="business-mobile-card__action"
          @click="emit('open', item.id)"
        >
          {{ item.nextAction }}
        </t-button>
      </footer>
    </article>
  </div>
</template>

<style scoped>
.business-mobile-cards { display: none; }
@media (max-width: 767px) {
  .business-mobile-cards { display: grid; gap: var(--jg-space-md); }
  .business-mobile-card { min-width: 0; padding: var(--jg-space-lg); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); background: var(--jg-color-bg-surface); }
  .business-mobile-card__heading { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--jg-space-sm); }
  .business-mobile-card__selection { flex: 0 0 auto; padding-top: 2px; }
  .business-mobile-card__title { flex: 1 1 160px; min-width: 0; }
  .business-mobile-card__heading :deep(.t-tag) { flex: 0 0 auto; max-width: 100%; }
  h3 { margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: var(--jg-font-size-section-title); line-height: var(--jg-line-height-body); cursor: pointer; }
  p { margin: var(--jg-space-xs) 0; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); overflow-wrap: anywhere; }
  dl { margin: var(--jg-space-md) 0; display: grid; gap: var(--jg-space-sm); }
  dl > div { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: var(--jg-space-sm); font-size: var(--jg-font-size-body); }
  dt { color: var(--jg-color-text-tertiary); }
  dd { margin: 0; overflow-wrap: anywhere; }
  footer { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); }
  .business-mobile-card__code { font-family: var(--jg-font-family-mono); font-variant-numeric: tabular-nums; }
  .business-mobile-card__amount { display: block; margin-top: var(--jg-space-sm); font-size: var(--jg-font-size-summary-value); font-weight: var(--jg-font-weight-bold); color: var(--jg-color-brand); font-variant-numeric: tabular-nums; line-height: var(--jg-line-height-tight); }
  .business-mobile-card__action { min-height: 44px; }
}
</style>
