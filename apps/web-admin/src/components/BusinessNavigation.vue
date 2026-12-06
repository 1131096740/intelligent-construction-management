<script setup lang="ts">
import type { AdminNavigationGroup, AdminNavigationItem } from "../routes/route-records";
defineProps<{ groups: AdminNavigationGroup[]; activePath: string; counts: Record<string, number> }>();
const emit = defineEmits<{ navigate: [path: string]; external: [item: AdminNavigationItem] }>();
</script>

<template>
  <nav
    class="business-navigation"
    aria-label="业务导航"
  >
    <section
      v-for="group in groups"
      :key="group.label"
    >
      <h2>{{ group.label }}</h2>
      <template
        v-for="item in group.items"
        :key="item.path"
      >
        <t-button
          v-if="item.externalAction"
          variant="text"
          class="business-navigation__item business-navigation__external"
          :aria-label="`${item.label}（新窗口打开）`"
          @click="emit('external', item)"
        >
          <span>{{ item.label }}</span>
          <span
            class="business-navigation__external-icon"
            aria-hidden="true"
          >↗</span>
        </t-button>
        <router-link
          v-else
          :to="item.path"
          :class="['business-navigation__item', { 'is-active': activePath === item.path }]"
          :aria-current="activePath === item.path ? 'page' : undefined"
          @click="emit('navigate', item.path)"
        >
          <span>{{ item.label }}</span>
          <t-badge
            v-if="counts[item.path]"
            :count="counts[item.path]"
            :max-count="99"
          />
        </router-link>
      </template>
    </section>
  </nav>
</template>

<style scoped>
.business-navigation { padding: var(--jg-space-lg) var(--jg-space-md) var(--jg-space-xxl); }
.business-navigation section + section { margin-top: var(--jg-space-section); }
.business-navigation h2 { margin: 0 0 var(--jg-space-xs); padding: 0 var(--jg-space-md); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-body); color: var(--jg-color-text-tertiary); font-weight: var(--jg-font-weight-medium); }
.business-navigation__item { box-sizing: border-box; display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); width: 100%; min-height: 38px; text-align: left; padding: var(--jg-space-sm) var(--jg-space-md); border-radius: var(--jg-radius-control); white-space: normal; overflow-wrap: anywhere; text-decoration: none; color: var(--jg-color-text-secondary); }
.business-navigation__external { border: 0; background: transparent; font: inherit; cursor: pointer; }
.business-navigation__external-icon { flex: 0 0 auto; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); }
.business-navigation__item:focus-visible { outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline); outline-offset: var(--jg-space-xs); }
.business-navigation__item.is-active { background: var(--jg-color-bg-brand-soft); color: var(--jg-color-brand); font-weight: var(--jg-font-weight-semibold); }
@media (max-width: 720px) { .business-navigation__item { min-height: 44px; } }
</style>
