<script setup lang="ts">
import { computed, inject, watch } from "vue";
import { getActiveStoreRegistry } from "../stores/reactive-store";
import { routeLocationKey } from "vue-router";
import { useAuthStore } from "../auth/auth.store";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";

const props = withDefaults(
  defineProps<{
    /** Increment this counter after an approval action succeeds on the current detail page. */
    completedSignal?: number;
    businessType?: string;
    businessId?: string;
    workItemId?: string;
  }>(),
  {
    completedSignal: 0,
    businessType: undefined,
    businessId: undefined,
    workItemId: undefined
  }
);

const injectedRoute = inject(routeLocationKey, null);
const currentUserId = computed(() => (getActiveStoreRegistry() ? (useAuthStore().user?.id ?? "") : ""));

watch(
  () => props.completedSignal,
  async (signal, prev) => {
    if (!signal || signal === prev) return;
    if (!getActiveStoreRegistry()) return;
    const store = useContinuousApprovalStore();
    await store.notifyActionCompleted(
      {
        businessType: props.businessType,
        businessId: props.businessId,
        workItemId: props.workItemId,
        routeFullPath: injectedRoute?.fullPath ?? ""
      },
      { userId: currentUserId.value }
    );
  }
);
</script>

<template>
  <!-- 兼容桥接组件：顶部吸顶连审条已统一挂载在 AdminLayout.vue，页面内不渲染重复 UI -->
  <span
    v-if="false"
    aria-hidden="true"
  />
</template>
