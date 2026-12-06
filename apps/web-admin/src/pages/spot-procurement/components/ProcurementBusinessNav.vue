<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
const route = useRoute();
const router = useRouter();
const items = [
  { label: "采购台账", path: "/零星采购工作台" },
  { label: "历史收货台账", path: "/零星采购工作台/历史收货" }
];
</script>
<template>
  <nav
    class="jg-core-business-nav procurement-nav"
    aria-label="零星材料业务环节"
  >
    <t-button
      v-for="item in items"
      :key="item.path"
      variant="text"
      size="small"
      :class="['procurement-nav__tab', { 'procurement-nav__tab--active': route.path === item.path }]"
      :aria-current="route.path === item.path ? 'page' : undefined"
      @click="router.push(item.path)"
    >
      {{ item.label }}
    </t-button>
  </nav>
</template>

<style scoped>
.procurement-nav {
  display: flex;
  align-items: stretch;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.procurement-nav__tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.procurement-nav__tab--active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.procurement-nav__tab--active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}
</style>
