<template>
  <main :class="['account-page', { 'account-page--plain': !showBackground }]">
    <div class="account-center">
      <section class="account-panel">
        <div class="account-area">
          <JgBrandMark size="sm" />
          <span class="account-sep" aria-hidden="true">/</span>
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
    </div>
    <SiteFilingFooter v-if="showFiling" />
  </main>
</template>

<script setup lang="ts">
import JgBrandMark from "../../components/JgBrandMark.vue";
import SiteFilingFooter from "../../components/SiteFilingFooter.vue";

withDefaults(defineProps<{
  area: string;
  title: string;
  description?: string;
  showBack?: boolean;
  showFiling?: boolean;
  showBackground?: boolean;
}>(), { showBack: true, showFiling: true, showBackground: true });
</script>

<style scoped>
.account-page {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  min-height: 100dvh;
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  box-sizing: border-box;
  background-color: var(--jg-color-bg-page);
  background-image: url("/images/auth-background.jpg");
  background-image: image-set(
    url("/images/auth-background.webp") type("image/webp"),
    url("/images/auth-background.jpg") type("image/jpeg")
  );
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  color: var(--jg-color-text-primary);
}

.account-page--plain {
  background-image: none;
}

.account-center {
  flex: 1 0 auto;
  display: grid;
  place-items: center;
  padding: var(--jg-space-xl) var(--jg-space-lg);
}

.account-panel {
  width: min(100%, 420px);
  padding: var(--jg-space-xxl) var(--jg-space-xxl) var(--jg-space-xl);
  box-sizing: border-box;
  background: color-mix(in srgb, var(--jg-color-bg-panel) 92%, transparent);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  backdrop-filter: blur(10px);
}

.account-page :deep(.site-filing-footer) {
  background: color-mix(in srgb, var(--jg-color-bg-panel) 82%, transparent);
  backdrop-filter: blur(8px);
}

@media (max-width: 767px) {
  .account-page {
    background-image: url("/images/auth-background-mobile.jpg");
    background-image: image-set(
      url("/images/auth-background-mobile.webp") type("image/webp"),
      url("/images/auth-background-mobile.jpg") type("image/jpeg")
    );
  }

  .account-page--plain {
    background-image: none;
  }

  .account-center {
    padding: var(--jg-space-md);
  }

  .account-panel {
    padding: var(--jg-space-lg-plus) var(--jg-space-lg);
    background: var(--jg-color-bg-panel);
    backdrop-filter: none;
  }

  .account-link,
  :deep(.account-link) {
    min-height: 44px;
  }

  .account-page :deep(.site-filing-footer) {
    background: var(--jg-color-bg-panel);
    backdrop-filter: none;
  }
}

.account-area {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding-bottom: var(--jg-space-md-plus);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.account-sep {
  color: var(--jg-color-border);
}

.account-heading {
  margin: var(--jg-space-lg) 0 var(--jg-space-lg-plus);
}

.account-heading h1 {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  text-wrap: balance;
  color: var(--jg-color-text-primary);
}

.account-heading p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

:deep(.account-form) {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-md-plus);
}

:deep(.account-form p) {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  overflow-wrap: anywhere;
}

:deep(.account-field) {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.account-actions,
:deep(.account-actions) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm-plus);
}

.account-back,
:deep(.account-back) {
  margin-top: var(--jg-space-lg);
  padding-top: var(--jg-space-md-plus);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  justify-content: space-between;
}

.account-link,
:deep(.account-link) {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  min-height: var(--jg-layout-control-height);
  padding: 0 var(--jg-space-xs);
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  text-decoration: none;
}

.account-link:hover,
:deep(.account-link:hover) {
  text-decoration: underline;
}
</style>
