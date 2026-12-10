<script setup lang="ts">
import { onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../auth/auth.store";
import { attemptStaleChunkReload, isStaleChunkError } from "./chunk-reload-guard";

const router = useRouter();
const auth = useAuthStore();

const removeErrorHandler = router.onError((error, to) => {
  if (isStaleChunkError(error)) {
    attemptStaleChunkReload({
      targetKey:
        to?.fullPath || (typeof window !== "undefined" ? window.location.pathname : undefined)
    });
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

onBeforeUnmount(() => {
  removeErrorHandler();
  stopCrossTabSync();
});
</script>

<template>
  <router-view />
</template>
