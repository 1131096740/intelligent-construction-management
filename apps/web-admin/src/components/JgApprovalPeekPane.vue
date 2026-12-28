<script lang="ts">
import type {
  ApprovalPeekRow,
  ApprovalPeekTabKey
} from "../lib/document-summary-display";
import type { ApprovalProgressQueueStage } from "../api/approval-progress.api";

export type JgApprovalPeekTabKey = ApprovalPeekTabKey | "upcomingApproval" | "allActive";

export interface JgApprovalPeekRow extends ApprovalPeekRow {
  myQueueStage?: ApprovalProgressQueueStage;
  currentNodeIndex?: number;
  totalNodeCount?: number;
  myUpcomingNodeIndex?: number | null;
  myUpcomingNodeName?: string | null;
  nodesAheadCount?: number | null;
  canRemind?: boolean;
}
</script>

<script setup lang="ts" generic="T extends JgApprovalPeekRow = JgApprovalPeekRow">
import { computed } from "vue";
import { isSingleSideApprovalBusinessType } from "../lib/approval-party-labels";
import { formatBeijingDateTime } from "../lib/date-display";
import {
  isApprovalPeekReviewItem,
  isSummaryRiskTag,
  normalizeApprovalAmount,
  resolveVisibleSummaryTags
} from "../lib/document-summary-display";
import JgAmount from "./JgAmount.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgCopyText from "./JgCopyText.vue";
import JgPartyPair from "./JgPartyPair.vue";
import JgPendingHandlerCell from "./JgPendingHandlerCell.vue";
import JgStatusTag from "./JgStatusTag.vue";

defineOptions({
  name: "JgApprovalPeekPane"
});

const props = withDefaults(
  defineProps<{
    row: T;
    activeView: JgApprovalPeekTabKey;
    currentUserName?: string | null;
    canWithdraw?: boolean;
    resolveTarget?: (row: T) => string;
  }>(),
  {
    currentUserName: undefined,
    canWithdraw: false,
    resolveTarget: undefined
  }
);

const emit = defineEmits<{
  close: [];
  "open-progress": [row: T];
  withdraw: [row: T];
}>();

const normalizedAmount = computed(() => normalizeApprovalAmount(props.row.amountText));

const isReviewItem = computed(() => isApprovalPeekReviewItem(props.row));

const hasProjectName = computed(
  () => Boolean(props.row.projectName && props.row.projectName !== "—")
);

const visibleSummaryTags = computed(() =>
  resolveVisibleSummaryTags(props.row.summaryTags, props.row.businessTypeLabel, 4)
);

const showDistinctPurchaser = computed(
  () => Boolean(props.row.purchaserName && props.row.purchaserName !== props.row.handlerName)
);

const isSamePurchaser = computed(
  () => Boolean(props.row.purchaserName && props.row.purchaserName === props.row.handlerName)
);

const showDistinctApplicant = computed(
  () =>
    Boolean(
      props.row.applicantName &&
        props.row.applicantName !== "—" &&
        props.row.applicantName !== props.row.handlerName &&
        props.row.applicantName !== props.row.purchaserName
    )
);

const handlerFactDisplay = computed(() =>
  isSamePurchaser.value ? `${props.row.handlerName}（采购）` : props.row.handlerName
);

const resolvedTargetPath = computed(() => {
  if (props.resolveTarget) {
    return props.resolveTarget(props.row);
  }
  return props.row.targetPath ?? "";
});

const overdueDisplayText = computed(() => props.row.overdueText || "已逾期");

const showStayedSubtext = computed(
  () => Boolean(props.row.stayedText && props.row.stayedText !== props.row.submittedAtText)
);

const showHeroParallelCompletion = computed(() => {
  const completion = props.row.parallelCompletionText?.trim();
  if (!completion) return false;
  return !(props.row.currentHandlerSubtitle ?? "").includes(completion);
});

const isUpcomingPeek = computed(
  () => props.activeView === "upcomingApproval" || props.row.myQueueStage === "upcoming_me"
);

const canRemindUpcomingPeek = computed(
  () => isUpcomingPeek.value && props.row.canRemind !== false
);

const upcomingBannerText = computed(() => {
  if (!isUpcomingPeek.value) return "";
  const stepIndex =
    typeof props.row.currentNodeIndex === "number" && props.row.currentNodeIndex >= 0
      ? props.row.currentNodeIndex + 1
      : null;
  const total =
    typeof props.row.totalNodeCount === "number" && props.row.totalNodeCount > 0
      ? props.row.totalNodeCount
      : null;
  const stepPart = stepIndex && total ? `第 ${stepIndex}/${total} 棒` : "当前审批节点";
  const handlerNames = (props.row.currentHandlerNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  const waitTarget = handlerNames.length > 0 ? handlerNames.join("、") : props.row.currentNode;
  const waitPart = waitTarget && waitTarget !== "—" ? `（等待 ${waitTarget}）` : "";
  const ahead = props.row.nodesAheadCount;
  const aheadPart =
    typeof ahead === "number" && ahead > 0
      ? `，前方还差 ${ahead} 棒轮到你审批`
      : "，后续将轮到你审批";
  const actionPart = canRemindUpcomingPeek.value
    ? "可查看原单或点击催办"
    : "可查看原单或查看进度";
  return `当前在${stepPart}${waitPart}${aheadPart}；暂不可审批，${actionPart}`;
});

const progressActionLabel = computed(() =>
  canRemindUpcomingPeek.value ? "催办 / 查看进度" : "查看进度"
);

const reminderText = computed(() => {
  if (props.activeView !== "pendingApproval" || !props.row.latestInAppReminder) {
    return "";
  }
  const reminder = props.row.latestInAppReminder;
  const timeText = formatBeijingDateTime(reminder.remindedAt);
  const head = `${reminder.actorName}于 ${timeText} 催办`;
  return reminder.note ? `${head}：${reminder.note}` : head;
});
</script>

<template>
  <aside
    class="jg-approval-peek-pane"
    aria-label="审批事项快览"
  >
    <header class="jg-approval-peek-pane__header">
      <div class="jg-approval-peek-pane__eyebrow">
        <span class="jg-approval-peek-pane__eyebrow-item">{{ row.businessTypeLabel }}</span>
        <span
          v-if="hasProjectName"
          class="jg-approval-peek-pane__eyebrow-item"
        >{{ row.projectName }}</span>
        <span
          v-else-if="row.scopeDisplayText"
          class="jg-approval-peek-pane__eyebrow-item"
        >{{ row.scopeDisplayText }}</span>
        <span
          v-if="isReviewItem"
          class="jg-approval-peek-pane__eyebrow-review"
        >待复核确认</span>
      </div>
      <t-button
        variant="text"
        theme="default"
        size="small"
        class="jg-approval-peek-pane__close"
        aria-label="收起快览"
        @click="emit('close')"
      >
        收起
      </t-button>
    </header>

    <div class="jg-approval-peek-pane__body">
      <h3 class="jg-approval-peek-pane__title">
        {{ row.summary }}
      </h3>

      <div
        v-if="visibleSummaryTags.length"
        class="jg-approval-peek-pane__tags"
        data-testid="peek-summary-tags"
      >
        <template
          v-for="(tag, index) in visibleSummaryTags"
          :key="`${index}-${tag}`"
        >
          <span
            v-if="index > 0"
            class="jg-approval-peek-pane__tag-sep"
            aria-hidden="true"
          >·</span>
          <span
            class="jg-approval-peek-pane__tag"
            :class="{ 'jg-approval-peek-pane__tag--risk': isSummaryRiskTag(tag) }"
          >{{ tag }}</span>
        </template>
      </div>

      <div class="jg-approval-peek-pane__hero">
        <JgAmount
          :value="normalizedAmount"
          size="summary"
          align="left"
        />
        <div class="jg-approval-peek-pane__status-row">
          <JgStatusTag
            variant="dot"
            :label="row.statusLabel"
            :tone="row.statusTheme"
          />
          <span
            v-if="row.overdue"
            class="jg-approval-peek-pane__overdue"
          >{{ overdueDisplayText }}</span>
          <span
            v-if="showHeroParallelCompletion"
            class="jg-approval-peek-pane__parallel"
          >{{ row.parallelCompletionText }}</span>
        </div>
      </div>

      <section
        class="jg-approval-peek-pane__parties"
        aria-label="交易双方"
      >
        <JgPartyPair
          :payer-name="row.payerName"
          :payee-name="row.payeeName"
          :payer-label="row.payerLabel"
          :payee-label="row.payeeLabel"
          :allow-single-side="isSingleSideApprovalBusinessType(row.businessType)"
          layout="detail"
        />
      </section>

      <div
        v-if="isUpcomingPeek"
        class="jg-approval-peek-pane__notice jg-approval-peek-pane__notice--upcoming"
        data-testid="peek-upcoming-banner"
        role="note"
      >
        <span class="jg-approval-peek-pane__notice-title">排队待到你</span>
        <span class="jg-approval-peek-pane__notice-body">{{ upcomingBannerText }}</span>
      </div>

      <div
        v-if="row.isRejected && row.nextAction"
        class="jg-approval-peek-pane__notice jg-approval-peek-pane__notice--danger"
        role="alert"
      >
        <span class="jg-approval-peek-pane__notice-title">单据已被退回</span>
        <span class="jg-approval-peek-pane__notice-body">下一步：{{ row.nextAction }}</span>
      </div>

      <div
        v-if="reminderText"
        class="jg-approval-peek-pane__notice jg-approval-peek-pane__notice--reminder"
        role="note"
      >
        <span class="jg-approval-peek-pane__notice-title">站内催办提醒</span>
        <span class="jg-approval-peek-pane__notice-body">{{ reminderText }}</span>
      </div>

      <dl class="jg-approval-peek-pane__facts">
        <div class="jg-approval-peek-pane__fact">
          <dt>经办人</dt>
          <dd>
            <span>{{ handlerFactDisplay }}</span>
          </dd>
        </div>

        <div
          v-if="showDistinctPurchaser"
          class="jg-approval-peek-pane__fact"
          data-testid="peek-fact-purchaser"
        >
          <dt>采购人</dt>
          <dd>{{ row.purchaserName }}</dd>
        </div>

        <div
          v-if="showDistinctApplicant"
          class="jg-approval-peek-pane__fact"
          data-testid="peek-fact-applicant"
        >
          <dt>{{ row.applicantRoleLabel }}</dt>
          <dd>{{ row.applicantName }}</dd>
        </div>

        <div class="jg-approval-peek-pane__fact">
          <dt>{{ hasProjectName ? "所属项目" : "业务归属" }}</dt>
          <dd>{{ row.scopeDisplayText }}</dd>
        </div>

        <div class="jg-approval-peek-pane__fact">
          <dt>业务单号</dt>
          <dd>
            <JgCopyText
              :text="row.businessCode"
              label="业务单号"
              mono
            />
          </dd>
        </div>

        <div class="jg-approval-peek-pane__fact">
          <dt>提交时间</dt>
          <dd>
            <time
              v-if="row.submittedAt"
              :datetime="row.submittedAt"
            >{{ row.submittedAtText }}</time>
            <span v-else>{{ row.submittedAtText }}</span>
            <span
              v-if="showStayedSubtext"
              class="jg-approval-peek-pane__sub"
            >{{ row.stayedText }}</span>
          </dd>
        </div>

        <div class="jg-approval-peek-pane__fact">
          <dt>当前待办人</dt>
          <dd>
            <JgPendingHandlerCell
              :names="row.currentHandlerNames"
              :mode="row.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle"
              :fallback="row.currentNode"
              :current-user-name="currentUserName"
            />
          </dd>
        </div>
        <div
          v-if="isUpcomingPeek && row.myUpcomingNodeName"
          class="jg-approval-peek-pane__fact"
          data-testid="peek-fact-upcoming-node"
        >
          <dt>轮到你的节点</dt>
          <dd>{{ row.myUpcomingNodeName }}</dd>
        </div>
      </dl>
    </div>

    <footer class="jg-approval-peek-pane__footer">
      <div class="jg-approval-peek-pane__actions">
        <JgBusinessRecordLink
          v-if="resolvedTargetPath"
          :to="resolvedTargetPath"
          :new-tab="true"
          appearance="button-primary"
          size="medium"
          label="查看原单"
        />
        <t-button
          variant="outline"
          theme="default"
          size="medium"
          @click="emit('open-progress', row)"
        >
          {{ progressActionLabel }}
        </t-button>
        <t-button
          v-if="canWithdraw"
          variant="outline"
          theme="default"
          size="medium"
          @click="emit('withdraw', row)"
        >
          撤回审批
        </t-button>
      </div>
      <p class="jg-approval-peek-pane__shortcuts">
        ↑↓ 切换 · O 打开原单 · Esc 收起
      </p>
    </footer>
  </aside>
</template>

<style scoped>
.jg-approval-peek-pane {
  position: sticky;
  top: var(--jg-space-md);
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: calc(100dvh - var(--jg-layout-header-height) - var(--jg-space-xl));
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-surface);
  border-radius: var(--jg-radius-panel);
  box-shadow: var(--jg-shadow-hero);
  overflow: hidden;
}

.jg-approval-peek-pane__header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg) var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-approval-peek-pane__eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-sm);
  row-gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-approval-peek-pane__eyebrow-item {
  min-width: 0;
  overflow-wrap: anywhere;
}

.jg-approval-peek-pane__eyebrow-review {
  color: var(--jg-status-warning-ink);
  font-weight: var(--jg-font-weight-medium);
  white-space: nowrap;
}

.jg-approval-peek-pane__close {
  flex: 0 0 auto;
  color: var(--jg-color-text-secondary);
}

.jg-approval-peek-pane__body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  align-content: start;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.jg-approval-peek-pane__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  overflow-wrap: anywhere;
}

.jg-approval-peek-pane__tags {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-xs);
  row-gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-approval-peek-pane__tag-sep {
  color: var(--jg-color-text-tertiary);
}

.jg-approval-peek-pane__tag--risk {
  color: var(--jg-status-warning-ink);
  font-weight: var(--jg-font-weight-medium);
}

.jg-approval-peek-pane__hero {
  display: grid;
  gap: var(--jg-space-sm);
  padding-bottom: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-approval-peek-pane__parties {
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-inset);
  border: var(--jg-border-width-base) solid transparent;
  border-radius: var(--jg-radius-control);
  min-width: 0;
}

@media (max-width: 767px) {
  .jg-approval-peek-pane__parties {
    background: var(--jg-color-bg-surface);
    border-color: var(--jg-color-border);
  }
}

.jg-approval-peek-pane__status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: var(--jg-space-md);
  row-gap: var(--jg-space-xs);
}

.jg-approval-peek-pane__overdue {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  white-space: nowrap;
}

.jg-approval-peek-pane__parallel {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  white-space: nowrap;
}

.jg-approval-peek-pane__notice {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-approval-peek-pane__notice--upcoming {
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-text-primary);
  border: var(--jg-border-width-base) dashed var(--jg-color-brand);
}

.jg-approval-peek-pane__notice--danger {
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
}

.jg-approval-peek-pane__notice--reminder {
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
}

.jg-approval-peek-pane__notice-title {
  font-weight: var(--jg-font-weight-semibold);
}

.jg-approval-peek-pane__facts {
  display: grid;
  gap: var(--jg-space-md);
  margin: 0;
  min-width: 0;
}

.jg-approval-peek-pane__fact {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-approval-peek-pane__fact dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-approval-peek-pane__fact dd {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  min-width: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
  white-space: normal;
  overflow-wrap: anywhere;
}

.jg-approval-peek-pane__sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-approval-peek-pane__footer {
  flex-shrink: 0;
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-approval-peek-pane__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-approval-peek-pane__shortcuts {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}
</style>
