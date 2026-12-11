<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../auth/auth.store";
import { attemptStaleChunkReload, isStaleChunkError } from "./chunk-reload-guard";

const router = useRouter();
const auth = useAuthStore();
const routeLoadError = ref<string | null>(null);

const removeErrorHandler = router.onError((error, to) => {
  if (isStaleChunkError(error)) {
    const reloaded = attemptStaleChunkReload({
      targetKey:
        to?.fullPath || (typeof window !== "undefined" ? window.location.pathname : undefined)
    });
    if (reloaded) {
      return;
    }
    routeLoadError.value =
      "页面资源加载失败（可能是网络波动、系统刚升级或浏览器旧缓存异常），请点击下方「重新加载页面」；若仍无法打开，请按 Ctrl+Shift+R（Mac 按 ⌘+Shift+R）强制刷新。";
    return;
  }
  routeLoadError.value = "页面加载遇到异常，请点击下方「重新加载页面」或返回首页重试。";
  console.error("[web-admin] 路由加载异常", to?.fullPath, error);
});

const removeAfterEach = router.afterEach((_to, _from, failure) => {
  if (!failure) {
    routeLoadError.value = null;
  }
});

const stopCrossTabSync =
  typeof window !== "undefined"
    ? auth.installCrossTabSync(window, () => {
        const current = router.currentRoute.value;
        if (!current.meta.public) {
          void router.replace({ path: "/login", query: { redirect: current.fullPath } });
        }
      })
    : () => {};

function reloadCurrentPage() {
  if (typeof window !== "undefined") {
    window.location.reload();
  }
}

function goHomePage() {
  if (typeof window !== "undefined") {
    window.location.assign("/首页");
  }
}

onBeforeUnmount(() => {
  removeErrorHandler();
  removeAfterEach();
  stopCrossTabSync();
});

defineExpose({ routeLoadError });
</script>

<template>
  <main
    v-if="routeLoadError"
    class="app-route-recovery"
    role="alert"
  >
    <section class="app-route-recovery__card">
      <h1 class="app-route-recovery__title">
        页面暂时无法打开
      </h1>
      <p class="app-route-recovery__message">
        {{ routeLoadError }}
      </p>
      <div class="app-route-recovery__actions">
        <t-button
          theme="primary"
          @click="reloadCurrentPage"
        >
          重新加载页面
        </t-button>
        <t-button
          variant="outline"
          @click="goHomePage"
        >
          返回首页
        </t-button>
      </div>
    </section>
  </main>
  <router-view v-else />
</template>

<style scoped>
.app-route-recovery {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-page);
}

.app-route-recovery__card {
  width: min(560px, 100%);
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-paper);
}

.app-route-recovery__title {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-danger);
}

.app-route-recovery__message {
  margin: 0;
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
  color: var(--jg-color-text-secondary);
}

.app-route-recovery__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}
</style>
