<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import JgNavIcon from "./JgNavIcon.vue";

const emit = defineEmits<{
  openSearch: [];
}>();

const route = useRoute();
const router = useRouter();

const requestedPath = computed(() => {
  const raw = typeof route.path === "string" ? route.path.trim() : "";
  if (!raw || raw === "/") return "";
  try {
    return decodeURI(raw);
  } catch {
    return raw;
  }
});

function goHome() {
  void router.push("/首页");
}

function goBack() {
  if (typeof window !== "undefined" && window.history.length > 1) {
    router.back();
    return;
  }
  void router.push("/首页");
}

function openQuickSearch() {
  emit("openSearch");
  if (typeof window !== "undefined") {
    const shortcutEvent = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(shortcutEvent);
    if (shortcutEvent.defaultPrevented) {
      return;
    }
  }
  void router.push("/全局搜索");
}
</script>

<template>
  <main
    class="jg-responsive-flow jg-not-found"
    aria-labelledby="jg-not-found-title"
  >
    <section class="jg-not-found__card">
      <span
        class="jg-not-found__code jg-mono-code"
        aria-hidden="true"
      >404</span>
      <h1
        id="jg-not-found-title"
        class="jg-not-found__title"
      >
        页面不存在或链接已更新
      </h1>
      <p class="jg-not-found__desc">
        您访问的地址可能已调整、已失效，或当前链接输入有误。您可以返回首页继续办理业务，或打开快捷搜索定位单据与功能。
      </p>
      <p
        v-if="requestedPath"
        class="jg-not-found__path"
      >
        当前地址：
        <span class="jg-mono-code">{{ requestedPath }}</span>
      </p>
      <div class="jg-not-found__actions">
        <t-button
          theme="primary"
          @click="goHome"
        >
          <template #icon>
            <JgNavIcon
              name="home"
              :size="15"
            />
          </template>
          返回首页
        </t-button>
        <t-button
          variant="outline"
          @click="goBack"
        >
          返回上一页
        </t-button>
        <t-button
          variant="text"
          @click="openQuickSearch"
        >
          <template #icon>
            <JgNavIcon
              name="search"
              :size="15"
            />
          </template>
          打开快捷搜索
        </t-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.jg-not-found {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  min-height: calc(100dvh - var(--jg-layout-header-height) - var(--jg-space-xxl) * 2);
  padding: var(--jg-space-xxl) var(--jg-space-lg);
}

.jg-not-found__card {
  display: grid;
  justify-items: center;
  gap: var(--jg-space-md);
  width: 100%;
  max-width: min(100%, var(--jg-export-panel-width));
  padding: var(--jg-space-xxl) var(--jg-space-xl);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-card);
  text-align: center;
}

.jg-not-found__code {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: var(--jg-space-xs) var(--jg-space-md);
  border-radius: var(--jg-radius-pill);
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand-hover);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-not-found__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-not-found__desc {
  margin: 0;
  max-width: var(--jg-layout-readable-line);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-not-found__path {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--jg-space-xs);
  max-width: 100%;
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm-plus);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.jg-not-found__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .jg-not-found {
    padding: var(--jg-space-lg) var(--jg-space-md);
  }

  .jg-not-found__card {
    padding: var(--jg-space-xl) var(--jg-space-lg);
  }

  .jg-not-found__actions {
    width: 100%;
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
