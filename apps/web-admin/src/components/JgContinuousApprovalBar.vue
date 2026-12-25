<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { getActivePinia } from "pinia";
import { useRoute, useRouter } from "vue-router";
import { fetchWorkItems } from "../api/core-flow-read.api";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import { useAuthStore } from "../auth/auth.store";
import { useWorkItemsStore } from "../stores/work-items.store";
import {
  appendApprovalQueueQuery,
  clearApprovalQueueEntries,
  isContinuousApprovalQuery,
  readApprovalQueueEntries,
  resolveLiveNextApprovalQueue,
  type ApprovalQueueEntry
} from "../lib/approval-queue";

const props = withDefaults(
  defineProps<{
    /** Increment this counter after an approval action succeeds on the current detail page. */
    completedSignal?: number;
  }>(),
  {
    completedSignal: 0
  }
);

const route = useRoute();
const router = useRouter();

const currentUserId = computed(() => (getActivePinia() ? (useAuthStore().user?.id ?? "") : ""));
const queueActive = computed(() => isContinuousApprovalQuery(route.query as Record<string, unknown>));
const cachedQueue = ref<ApprovalQueueEntry[]>(readApprovalQueueEntries(currentUserId.value));
const loadingNext = ref(false);
const completionReady = ref(false);
const loadError = ref(false);
const remainingCount = ref(0);
const nextItem = ref<ApprovalQueueEntry | null>(null);

let requestGeneration = 0;
let unmounted = false;

function resetTransientState(reloadCache: boolean) {
  requestGeneration += 1;
  loadingNext.value = false;
  completionReady.value = false;
  loadError.value = false;
  remainingCount.value = 0;
  nextItem.value = null;
  cachedQueue.value = reloadCache ? readApprovalQueueEntries(currentUserId.value) : [];
}

watch(
  () => route.fullPath,
  () => {
    resetTransientState(true);
  }
);

watch(
  currentUserId,
  (nextUserId, prevUserId) => {
    if (nextUserId !== prevUserId) {
      if (prevUserId || !nextUserId) {
        clearApprovalQueueEntries();
      }
      resetTransientState(Boolean(nextUserId));
    }
  }
);

watch(
  () => props.completedSignal,
  async (signal, prev) => {
    if (!signal || signal === prev) return;
    if (queueActive.value) {
      await refreshNextPendingItem();
      return;
    }
    // 普通详情页完成审批/复核后，也立即强制刷新全局待办与跨标签页角标
    const capturedUserId = currentUserId.value;
    const activePinia = getActivePinia();
    if (capturedUserId) {
      broadcastWorkItemsMutated(capturedUserId, route.path);
    }
    try {
      if (activePinia && capturedUserId) {
        await useWorkItemsStore().load(capturedUserId, fetchWorkItems, { force: true });
      }
    } catch {
      // Keep approval completion flow resilient if background badge refresh fails.
    }
  }
);

onBeforeUnmount(() => {
  unmounted = true;
  requestGeneration += 1;
});

async function refreshNextPendingItem() {
  const myGeneration = ++requestGeneration;
  const capturedFullPath = route.fullPath;
  const capturedPath = route.path;
  const capturedUserId = currentUserId.value;

  loadingNext.value = true;
  loadError.value = false;
  try {
    const activePinia = getActivePinia();
    const fresh = activePinia
      ? await useWorkItemsStore().load(capturedUserId, fetchWorkItems, { force: true })
      : await fetchWorkItems();
    if (
      unmounted ||
      myGeneration !== requestGeneration ||
      route.fullPath !== capturedFullPath ||
      currentUserId.value !== capturedUserId
    ) {
      return;
    }
    const pending = fresh?.approvalCenter?.pendingApproval ?? [];
    const resolved = resolveLiveNextApprovalQueue(pending, capturedPath, capturedUserId);
    remainingCount.value = resolved.remainingCount;
    nextItem.value = resolved.nextItem;
    cachedQueue.value = resolved.queue;
    loadError.value = false;
    completionReady.value = true;
  } catch {
    if (
      unmounted ||
      myGeneration !== requestGeneration ||
      route.fullPath !== capturedFullPath ||
      currentUserId.value !== capturedUserId
    ) {
      return;
    }
    completionReady.value = false;
    loadError.value = true;
    nextItem.value = null;
  } finally {
    if (!unmounted && myGeneration === requestGeneration) {
      loadingNext.value = false;
    }
  }
}

function goToNextPending() {
  if (!nextItem.value) {
    returnToApprovalCenter();
    return;
  }
  void router.push(appendApprovalQueueQuery(nextItem.value.targetPath));
}

function returnToApprovalCenter() {
  void router.push("/审批中心");
}

defineExpose({
  completionReady,
  loadError,
  remainingCount,
  nextItem,
  cachedQueue,
  loadingNext,
  refreshNextPendingItem
});
</script>

<template>
  <section
    v-if="queueActive"
    class="jg-continuous-bar"
    aria-label="连续审批工具条"
  >
    <div class="jg-continuous-bar__strip jg-surface-panel">
      <div class="jg-continuous-bar__meta">
        <t-tag
          size="small"
          theme="primary"
          variant="light"
        >
          连续审批模式
        </t-tag>
        <span class="jg-continuous-bar__hint jg-money">
          {{ loadError
            ? "审批已提交，但待办队列刷新失败，请点击重试或返回审批中心查看"
            : completionReady
              ? (remainingCount > 0 ? `剩余 ${remainingCount} 条待办审批` : "当前待办审批已全部处理完毕")
              : (cachedQueue.length > 0 ? `待办队列共 ${cachedQueue.length} 条，完成当前签批后自动衔接下一条` : "完成当前签批后将实时核对待办队列") }}
        </span>
      </div>
      <div class="jg-continuous-bar__actions">
        <t-button
          variant="outline"
          size="small"
          @click="returnToApprovalCenter"
        >
          返回审批中心
        </t-button>
      </div>
    </div>

    <t-alert
      v-if="loadError"
      theme="warning"
      title="审批已提交，但待办队列刷新失败"
      message="审批已提交，但待办队列刷新失败，请点击重试或返回审批中心查看"
    >
      <template #operation>
        <div class="jg-continuous-bar__cta">
          <t-button
            theme="primary"
            size="small"
            :loading="loadingNext"
            :disabled="loadingNext"
            @click="refreshNextPendingItem"
          >
            重试
          </t-button>
          <t-button
            variant="outline"
            size="small"
            @click="returnToApprovalCenter"
          >
            返回审批中心
          </t-button>
        </div>
      </template>
    </t-alert>

    <t-alert
      v-else-if="completionReady && remainingCount > 0 && nextItem"
      theme="success"
      :title="`审批已提交，立即处理下一条待办（剩余 ${remainingCount} 条）`"
      :message="`下一条：${nextItem.title}${nextItem.amountText ? ` · ${nextItem.amountText}` : ''}`"
    >
      <template #operation>
        <div class="jg-continuous-bar__cta">
          <t-button
            theme="primary"
            size="small"
            :loading="loadingNext"
            @click="goToNextPending"
          >
            立即处理下一条
          </t-button>
          <t-button
            variant="outline"
            size="small"
            @click="returnToApprovalCenter"
          >
            返回列表
          </t-button>
        </div>
      </template>
    </t-alert>

    <t-alert
      v-else-if="completionReady && remainingCount === 0"
      theme="success"
      title="审批已提交，当前待办已全部处理完毕"
      message="您当前没有更多待审批事项，可以返回审批中心查看记录。"
    >
      <template #operation>
        <div class="jg-continuous-bar__cta">
          <t-button
            theme="primary"
            size="small"
            @click="returnToApprovalCenter"
          >
            返回审批中心
          </t-button>
        </div>
      </template>
    </t-alert>
  </section>
</template>

<style scoped>
.jg-continuous-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.jg-continuous-bar__strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-brand-soft);
  border-color: var(--jg-color-brand);
}

.jg-continuous-bar__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-continuous-bar__hint {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

.jg-continuous-bar__actions,
.jg-continuous-bar__cta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .jg-continuous-bar__actions :deep(.t-button),
  .jg-continuous-bar__cta :deep(.t-button) {
    min-height: 44px;
  }
}

@container jg-page (max-width: 620px) {
  .jg-continuous-bar__actions :deep(.t-button),
  .jg-continuous-bar__cta :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
