<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  fetchRelatedApprovals,
  type ApprovalProgress,
  type ApprovalRoundRejection
} from "../api/approval-progress.api";
import { formatBeijingDateTime } from "../lib/date-display";

export interface ApprovalRejectionNotice {
  nodeName: string;
  actorName: string;
  comment: string | null;
  actedAt: string;
  canResubmit: boolean;
}

const props = withDefaults(
  defineProps<{
    businessType?: string;
    businessId?: string;
    /** 仅当单据当前仍处于草稿/已驳回/待修改等未重新通过状态时展示，避免已重提或已通过的单据误显旧驳回。 */
    active?: boolean;
    refreshKey?: string;
    viewer?: boolean;
    /** 若父页面详情接口已返回最新驳回事实，可直接透传以省去额外请求。 */
    rejection?: ApprovalRejectionNotice | null;
  }>(),
  {
    active: true,
    viewer: false,
    rejection: undefined
  }
);

const fetched = ref<ApprovalRejectionNotice | null>(null);
let generation = 0;

function toNotice(rejection: ApprovalRoundRejection): ApprovalRejectionNotice {
  return {
    nodeName: rejection.nodeName,
    actorName: rejection.actor.name,
    comment: rejection.comment,
    actedAt: rejection.actedAt,
    canResubmit: rejection.canResubmit
  };
}

function latestFlowRejection(flows: readonly ApprovalProgress[]): ApprovalRejectionNotice | null {
  if (!flows.length) return null;
  const sorted = [...flows].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const latest = sorted[0];
  return latest?.rejection ? toNotice(latest.rejection) : null;
}

async function load() {
  const own = ++generation;
  fetched.value = null;
  if (!props.active || props.rejection !== undefined) return;
  if (!props.businessType || !props.businessId) return;
  try {
    const items: ApprovalProgress[] = [];
    let cursor: string | undefined;
    do {
      const page = await fetchRelatedApprovals({
        businessType: props.businessType,
        businessId: props.businessId,
        cursor,
        view: props.viewer ? "viewable" : "participant"
      });
      if (own !== generation) return;
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (own === generation) {
      fetched.value = latestFlowRejection(items);
    }
  } catch {
    if (own === generation) fetched.value = null;
  }
}

const activeRejection = computed<ApprovalRejectionNotice | null>(() => {
  if (!props.active) return null;
  if (props.rejection !== undefined) return props.rejection;
  return fetched.value;
});

const bannerTitle = computed(() =>
  activeRejection.value?.canResubmit
    ? "本申请已被驳回（退回申请人修改）"
    : "本申请已被驳回"
);

function formatDateTime(value: string) {
  return formatBeijingDateTime(value, { seconds: true });
}

watch(
  () => [props.active, props.businessType, props.businessId, props.refreshKey, props.viewer, props.rejection],
  () => { void load(); },
  { immediate: true }
);
</script>

<template>
  <t-alert
    v-if="activeRejection"
    theme="error"
    class="approval-rejection-banner"
    :title="bannerTitle"
  >
    <div class="approval-rejection-banner__body">
      <p class="approval-rejection-banner__meta">
        <span>驳回环节：<strong>{{ activeRejection.nodeName }}</strong></span>
        <span>驳回人：<strong>{{ activeRejection.actorName }}</strong></span>
        <span>驳回时间：{{ formatDateTime(activeRejection.actedAt) }}</span>
      </p>
      <p class="approval-rejection-banner__comment">
        <strong>驳回意见：</strong>{{ activeRejection.comment || "审批人未填写具体意见，请核对后修改重新提交。" }}
      </p>
      <div
        v-if="$slots.actions"
        class="approval-rejection-banner__actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </t-alert>
</template>

<style scoped>
.approval-rejection-banner {
  margin-bottom: var(--jg-space-md);
}
.approval-rejection-banner__body {
  display: grid;
  gap: var(--jg-space-xs);
}
.approval-rejection-banner__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--jg-color-text-secondary);
}
.approval-rejection-banner__meta strong {
  color: var(--jg-color-text-primary);
}
.approval-rejection-banner__comment {
  max-inline-size: var(--jg-layout-readable-line);
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-relaxed);
  font-variant-numeric: tabular-nums lining-nums;
  overflow-wrap: anywhere;
}
.approval-rejection-banner__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
}
</style>
