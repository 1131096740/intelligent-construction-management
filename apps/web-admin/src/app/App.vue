<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../auth/auth.store";
import { attemptStaleChunkReload, isStaleChunkError } from "./chunk-reload-guard";

const ROUTE_PROGRESS_DELAY_MS = 150;
const ROUTE_PROGRESS_FINISH_MS = 240;

const router = useRouter();
const auth = useAuthStore();
const routeLoadError = ref<string | null>(null);
const routeProgressPhase = ref<"idle" | "pending" | "active" | "finishing">("idle");

let progressDelayTimer: ReturnType<typeof setTimeout> | undefined;
let progressFinishTimer: ReturnType<typeof setTimeout> | undefined;

function clearProgressTimers() {
  if (progressDelayTimer !== undefined) {
    clearTimeout(progressDelayTimer);
    progressDelayTimer = undefined;
  }
  if (progressFinishTimer !== undefined) {
    clearTimeout(progressFinishTimer);
    progressFinishTimer = undefined;
  }
}

function startRouteProgress() {
  clearProgressTimers();
  routeProgressPhase.value = "pending";
  progressDelayTimer = setTimeout(() => {
    progressDelayTimer = undefined;
    if (routeProgressPhase.value === "pending") {
      routeProgressPhase.value = "active";
    }
  }, ROUTE_PROGRESS_DELAY_MS);
}

function finishRouteProgress() {
  if (progressDelayTimer !== undefined) {
    clearTimeout(progressDelayTimer);
    progressDelayTimer = undefined;
  }
  if (routeProgressPhase.value === "active") {
    routeProgressPhase.value = "finishing";
    if (progressFinishTimer !== undefined) {
      clearTimeout(progressFinishTimer);
    }
    progressFinishTimer = setTimeout(() => {
      progressFinishTimer = undefined;
      routeProgressPhase.value = "idle";
    }, ROUTE_PROGRESS_FINISH_MS);
    return;
  }
  routeProgressPhase.value = "idle";
}

const removeBeforeEach = router.beforeEach((to, from) => {
  if (to.path !== from.path) {
    startRouteProgress();
  }
});

const removeErrorHandler = router.onError((error, to) => {
  finishRouteProgress();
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
  finishRouteProgress();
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
  clearProgressTimers();
  removeBeforeEach();
  removeErrorHandler();
  removeAfterEach();
  stopCrossTabSync();
});

defineExpose({ routeLoadError, routeProgressPhase });
</script>

<template>
  <div
    class="app-route-progress"
    :class="{
      'app-route-progress--active': routeProgressPhase === 'active',
      'app-route-progress--finishing': routeProgressPhase === 'finishing'
    }"
    aria-hidden="true"
  >
    <span class="app-route-progress__bar" />
  </div>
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
.app-route-progress {
  position: fixed;
  top: 0;
  inset-inline: 0;
  z-index: var(--jg-z-progress);
  height: 2px;
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--jg-duration-slow) var(--jg-ease-exit);
}

.app-route-progress__bar {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--jg-color-brand);
  transform-origin: left center;
  transform: scaleX(0);
  transition: transform var(--jg-duration-slow) var(--jg-ease-standard);
}

.app-route-progress--active {
  opacity: 1;
}

.app-route-progress--active .app-route-progress__bar {
  transform: scaleX(0.78);
}

.app-route-progress--finishing {
  opacity: 0;
}

.app-route-progress--finishing .app-route-progress__bar {
  transform: scaleX(1);
}

@media (prefers-reduced-motion: reduce) {
  .app-route-progress,
  .app-route-progress__bar {
    transition: none;
  }
}

.app-route-recovery {
  box-sizing: border-box;
  min-height: var(--jg-visible-height, 100dvh);
  display: grid;
  place-items: center;
  padding:
    max(var(--jg-space-lg), env(safe-area-inset-top))
    max(var(--jg-space-lg), env(safe-area-inset-right))
    max(var(--jg-space-lg), env(safe-area-inset-bottom))
    max(var(--jg-space-lg), env(safe-area-inset-left));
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
