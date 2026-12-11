<template>
  <main :class="['account-page', { 'account-page--plain': !showBackground }]">
    <div class="account-center">
      <section class="account-panel">
        <div class="account-area">
          <span class="account-brand">建工智管</span>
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
  background-color: var(--jg-bg-page);
  background-image: url("/images/auth-background.jpg");
  background-image: image-set(
    url("/images/auth-background.webp") type("image/webp"),
    url("/images/auth-background.jpg") type("image/jpeg")
  );
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  color: var(--jg-text-strong);
}

.account-page--plain {
  background-image: none;
}

.account-center {
  flex: 1 0 auto;
  display: grid;
  place-items: center;
  padding: 24px 16px;
}

.account-panel {
  width: min(100%, 420px);
  padding: 32px 32px 28px;
  box-sizing: border-box;
  background: color-mix(in srgb, var(--jg-bg-panel) 92%, transparent);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-lg);
  backdrop-filter: blur(10px);
}

.account-page :deep(.site-filing-footer) {
  background: color-mix(in srgb, var(--jg-bg-panel) 82%, transparent);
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

  .account-panel {
    background: var(--jg-bg-panel);
    backdrop-filter: none;
  }

  .account-page :deep(.site-filing-footer) {
    background: var(--jg-bg-panel);
    backdrop-filter: none;
  }
}

.account-area {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--jg-border);
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

.account-brand {
  color: var(--jg-brand);
  font-weight: 600;
}

.account-sep {
  color: var(--jg-border);
}

.account-heading {
  margin: 18px 0 20px;
}

.account-heading h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--jg-text-strong);
}

.account-heading p {
  margin: 6px 0 0;
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

:deep(.account-form) {
  display: grid;
  min-width: 0;
  gap: 14px;
}

:deep(.account-form p) {
  margin: 0;
  font-size: 13px;
  color: var(--jg-color-text-secondary);
  overflow-wrap: anywhere;
}

:deep(.account-field) {
  display: grid;
  min-width: 0;
  gap: 6px;
  color: var(--jg-text-strong);
  font-size: 13px;
  font-weight: 500;
}

.account-actions,
:deep(.account-actions) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.account-back,
:deep(.account-back) {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--jg-border);
  justify-content: space-between;
}

.account-link,
:deep(.account-link) {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 4px;
  color: var(--jg-brand);
  font-size: 13px;
  text-decoration: none;
}

.account-link:hover,
:deep(.account-link:hover) {
  text-decoration: underline;
}
</style>
