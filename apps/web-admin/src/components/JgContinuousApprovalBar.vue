<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getActivePinia } from "pinia";
import { useRoute, useRouter } from "vue-router";
import { fetchWorkItems } from "../api/core-flow-read.api";
import { useAuthStore } from "../auth/auth.store";
import { useWorkItemsStore } from "../stores/work-items.store";
import {
  appendApprovalQueueQuery,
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

const queueActive = computed(() => isContinuousApprovalQuery(route.query as Record<string, unknown>));
const cachedQueue = ref<ApprovalQueueEntry[]>(readApprovalQueueEntries());
const loadingNext = ref(false);
const completionReady = ref(false);
const remainingCount = ref(0);
const nextItem = ref<ApprovalQueueEntry | null>(null);

watch(
  () => route.fullPath,
  () => {
    cachedQueue.value = readApprovalQueueEntries();
    completionReady.value = false;
    nextItem.value = null;
  }
);

watch(
  () => props.completedSignal,
  async (signal, prev) => {
    if (!signal || signal === prev || !queueActive.value) return;
    await refreshNextPendingItem();
  }
);

async function refreshNextPendingItem() {
  loadingNext.value = true;
  try {
    const activePinia = getActivePinia();
    const fresh = activePinia
      ? await useWorkItemsStore().load(useAuthStore().user?.id ?? "", fetchWorkItems, { force: true })
      : await fetchWorkItems();
    const pending = fresh?.approvalCenter?.pendingApproval ?? [];
    const resolved = resolveLiveNextApprovalQueue(pending, route.path);
    remainingCount.value = resolved.remainingCount;
    nextItem.value = resolved.nextItem;
    cachedQueue.value = resolved.queue;
    completionReady.value = true;
  } catch {
    completionReady.value = true;
    remainingCount.value = 0;
    nextItem.value = null;
  } finally {
    loadingNext.value = false;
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
          {{ completionReady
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
      v-if="completionReady && remainingCount > 0 && nextItem"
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
        <t-button
          theme="primary"
          size="small"
          @click="returnToApprovalCenter"
        >
          返回审批中心
        </t-button>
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
</style>
