<template>
  <main class="account-page">
    <section class="account-panel">
      <div class="account-area">
        <span>建工智管</span>
        <span aria-hidden="true">／</span>
        <span>{{ area }}</span>
      </div>
      <header class="account-heading">
        <h1>{{ title }}</h1>
        <p v-if="description">{{ description }}</p>
      </header>
      <slot />
      <div v-if="showBack" class="account-actions account-back">
        <router-link class="account-link" to="/login">返回登录</router-link>
      </div>
    </section>
    <SiteFilingFooter v-if="showFiling" />
  </main>
</template>

<script setup lang="ts">
import SiteFilingFooter from "../../components/SiteFilingFooter.vue";

withDefaults(defineProps<{
  area: string;
  title: string;
  description?: string;
  showBack?: boolean;
  showFiling?: boolean;
}>(), { showBack: true, showFiling: true });
</script>

<style scoped>
.account-page {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--jg-bg-panel);
  color: var(--jg-text-strong);
}

.account-panel {
  width: min(100%, 464px);
  margin: 0 auto;
  padding: var(--jg-space-lg) var(--jg-space-lg) var(--jg-space-xxl);
  box-sizing: border-box;
  flex: 1 0 auto;
}

.account-area {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding-bottom: var(--jg-space-xl);
  border-bottom: var(--jg-border-width-base) solid var(--jg-border);
  color: var(--jg-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.account-heading {
  margin: var(--jg-space-lg) 0 var(--jg-space-xl);
}

.account-heading h1 {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  line-height: var(--jg-line-height-title);
}

.account-heading p {
  margin: var(--jg-space-sm) 0 0;
  color: var(--jg-text-secondary);
}

:deep(.account-form) {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-md);
}

:deep(.account-form p) {
  margin: 0;
  overflow-wrap: anywhere;
}

:deep(.account-field) {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-text-main);
  font-size: var(--jg-font-size-meta);
}

.account-actions,
:deep(.account-actions) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.account-back,
:deep(.account-back) {
  margin-top: var(--jg-space-md);
}

.account-link,
:deep(.account-link) {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  min-height: var(--jg-layout-control-min-height);
  padding: 0 var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  color: var(--jg-text-main);
  font-size: var(--jg-font-size-body);
  text-decoration: none;
}

.account-link:hover,
:deep(.account-link:hover) {
  border-color: var(--jg-color-border-strong);
  background: var(--jg-bg-muted);
}
</style>
