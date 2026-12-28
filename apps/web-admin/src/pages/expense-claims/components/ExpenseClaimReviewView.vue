<script setup lang="ts">
import { computed, ref } from "vue";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../../components/JgInlineApprovalPanel.vue";
import ExpenseClaimAttachmentGallery from "./ExpenseClaimAttachmentGallery.vue";
import ExpenseClaimApprovalPayeeSummary from "./ExpenseClaimApprovalPayeeSummary.vue";
import ExpenseClaimLinesCards from "./ExpenseClaimLinesCards.vue";
import LinkedProcurementsSummaryCard from "./LinkedProcurementsSummaryCard.vue";
import { formatBeijingDate } from "../../../lib/date-display";

export interface ExpenseClaimReviewFormState {
  decision: "approve" | "reject" | "return_to_previous";
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
}

export interface ExpenseClaimReviewTargetState {
  claimId: string;
  actorId?: string;
  parallel: boolean;
  approvalInstanceId?: string;
}

const props = defineProps<{
  detail: ExpenseClaimDetailReadModel;
  displayCostBearingLabel: string;
  displayPaymentSubjectName: string;
  loanChannelLabel: (channel: string | null | undefined) => string;
  incidentalExpenseCategoryLabel: (value: ExpenseClaimDetailReadModel["incidentalExpenseCategory"]) => string;
  activeAttachmentCount: number;
  reviewTarget: ExpenseClaimReviewTargetState | null;
  approvalDuties?: NonNullable<ExpenseClaimDetailReadModel["approval"]>["actionableDuties"];
  selectedApprovalDutyIndex?: number;
  reviewForm: ExpenseClaimReviewFormState;
  reviewing: boolean;
  actionError: string;
  errorCode?: string | null;
  canSubmitReview?: boolean;
  reviewSubmitDisabledReason?: string;
  extraValidationError?: string;
  selfReviewMessage?: string;
  selfReviewQuickReasons?: readonly string[];
  canReturnToPrevious?: boolean;
}>();

const emit = defineEmits<{
  "update:selectedApprovalDutyIndex": [value: number | undefined];
  "update:reviewForm": [value: ExpenseClaimReviewFormState];
  "clear-error": [];
  approve: [payload: JgInlineApprovalActionPayload];
  reject: [payload: JgInlineApprovalActionPayload];
}>();

const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);

const inlineApprovalResetKey = computed(() =>
  [
    props.detail.id,
    props.detail.approval?.approvalInstanceId ?? "",
    props.detail.approval?.currentNodeName ?? ""
  ].join(":")
);

function completeDecision(outcome: InlineApprovalDecisionOutcome = "succeeded") {
  inlineApprovalPanelRef.value?.completeDecision?.(outcome);
}

function reset() {
  inlineApprovalPanelRef.value?.reset?.();
}

defineExpose({
  completeDecision,
  reset
});

function updateReviewField<K extends keyof ExpenseClaimReviewFormState>(
  key: K,
  value: ExpenseClaimReviewFormState[K]
) {
  emit("update:reviewForm", {
    ...props.reviewForm,
    [key]: value
  });
}

const selectedDuty = computed(() =>
  props.approvalDuties?.find((duty) => duty.index === props.selectedApprovalDutyIndex)
);

const nodeLabel = computed(() => {
  if (props.reviewTarget?.parallel) {
    return selectedDuty.value?.name ?? props.detail.approval?.currentNodeName ?? "并行审批";
  }
  return props.detail.approval?.currentNodeName ?? "";
});

const nextStepHint = computed(() => {
  if (props.reviewTarget?.parallel) {
    return selectedDuty.value
      ? `本次将办理「${selectedDuty.value.name}」职责；驳回将退回给报销人修改。`
      : "请先选择本次需要办理的审批职责，再同意或驳回。";
  }
  return "核对费用事由、明细与凭证后直接完成本次审批；驳回时须填写驳回原因。";
});

const approveConfirmText = computed(() =>
  selectedDuty.value
    ? `确认同意通过「${selectedDuty.value.name}」职责审批？`
    : "确认同意通过当前费用申请审批？"
);

const rejectConfirmText = computed(() =>
  props.reviewTarget?.parallel
    ? "确认驳回（退回修改）并将单据退回草稿供经办人修改？"
    : "确认驳回当前费用申请审批？"
);
</script>

<template>
  <section
    class="expense-review-evidence jg-surface-panel"
    aria-label="审批核对资料"
  >
    <div class="expense-review-evidence__block">
      <h2 class="expense-review-evidence__heading">
        费用事由与主体核对
      </h2>
      <dl class="expense-review-evidence__fields">
        <div>
          <dt>报销人 / 借款人</dt>
          <dd class="expense-review-evidence__applicant">
            <span>{{ detail.applicantNameSnapshot }}</span>
            <t-tag
              v-if="detail.applicantUserId === null"
              size="small"
              variant="light"
              theme="warning"
            >
              非系统内人员
            </t-tag>
            <small
              v-if="detail.applicantPhoneSnapshot"
              class="expense-review-evidence__phone"
            >（{{ detail.applicantPhoneSnapshot }}）</small>
          </dd>
        </div>
        <div v-if="detail.claimType !== 'loan'">
          <dt>成本归属</dt>
          <dd>{{ displayCostBearingLabel }}</dd>
        </div>
        <div v-if="detail.claimType !== 'loan'">
          <dt>拟付款主体</dt>
          <dd>{{ displayPaymentSubjectName }}</dd>
        </div>
        <div v-if="detail.claimType === 'loan' && detail.companyEntityNameSnapshot">
          <dt>使用单位</dt>
          <dd>{{ detail.companyEntityNameSnapshot }}</dd>
        </div>
        <div v-if="detail.claimType === 'loan'">
          <dt>放款渠道</dt>
          <dd>{{ loanChannelLabel(detail.loanFundingChannel) }}</dd>
        </div>
        <div v-if="detail.claimType === 'loan'">
          <dt>预计清账日期</dt>
          <dd>{{ formatBeijingDate(detail.loanExpectedClearanceAt, "未填写") }}</dd>
        </div>
        <div v-if="detail.claimType === 'incidental_expense'">
          <dt>零星费用分类</dt>
          <dd>{{ incidentalExpenseCategoryLabel(detail.incidentalExpenseCategory) }}</dd>
        </div>
        <div class="expense-review-evidence__wide-field">
          <dt>事由</dt>
          <dd class="expense-review-evidence__reason jg-readable-prose">
            {{ detail.reason }}
          </dd>
        </div>
      </dl>
    </div>

    <div class="expense-review-evidence__block">
      <h2 class="expense-review-evidence__heading">
        收款方与代办核对
      </h2>
      <ExpenseClaimApprovalPayeeSummary :detail="detail" />
    </div>

    <div
      v-if="detail.linkedProcurements?.length"
      class="expense-review-evidence__block"
    >
      <LinkedProcurementsSummaryCard :items="detail.linkedProcurements" />
    </div>

    <div
      v-if="detail.claimType === 'reimbursement' && detail.lines.length"
      class="expense-review-evidence__block"
    >
      <h2 class="expense-review-evidence__heading">
        费用明细（{{ detail.lines.length }} 项）
      </h2>
      <ExpenseClaimLinesCards
        :lines="detail.lines"
        :scroll-x="960"
        mobile-aria-label="审批费用明细"
      />
    </div>

    <div class="expense-review-evidence__block">
      <h2 class="expense-review-evidence__heading">
        附件与凭证（{{ activeAttachmentCount }} 份）
      </h2>
      <ExpenseClaimAttachmentGallery
        :attachments="detail.attachments"
        preview-reason="费用审批查看附件"
        empty-message="当前费用申请未上传附件凭证。"
      />
    </div>
  </section>

  <section class="expense-review-form-panel">
    <t-alert
      v-if="!detail.approval?.canReview"
      theme="warning"
      :message="detail.approval?.reviewBlockedReason || '当前费用申请审批状态已变化或您暂无待办理职责，请返回费用详情核对。'"
    />
    <JgInlineApprovalPanel
      v-else
      ref="inlineApprovalPanelRef"
      :key="detail.id"
      :reset-key="inlineApprovalResetKey"
      title="审批办理"
      :node-label="nodeLabel"
      :next-step-hint="nextStepHint"
      :comment="reviewForm.comment"
      :self-review-reason="reviewForm.selfReviewReason"
      :confirmation-password="reviewForm.confirmationPassword"
      :requires-self-review="detail.approval?.requiresSelfReviewConfirmation === true"
      :self-review-message="selfReviewMessage"
      :self-review-quick-reasons="selfReviewQuickReasons"
      :busy="reviewing"
      :error="actionError"
      :error-code="errorCode ?? null"
      :extra-validation-error="extraValidationError ?? ''"
      :show-approve="true"
      approve-label="同意通过"
      :approve-confirm-text="approveConfirmText"
      approve-confirm-btn="确认通过"
      :approve-disabled="canSubmitReview === false"
      :approve-disabled-reason="reviewSubmitDisabledReason ?? ''"
      :show-reject="true"
      :reject-label="reviewTarget?.parallel ? '驳回（退回修改）' : '驳回'"
      :reject-disabled="canSubmitReview === false"
      :reject-disabled-reason="reviewSubmitDisabledReason ?? ''"
      :reject-require-confirm="true"
      :reject-confirm-text="rejectConfirmText"
      reject-confirm-btn="确认驳回"
      :can-return-to-previous="Boolean(canReturnToPrevious)"
      comment-placeholder="请填写审批意见（驳回时必填）"
      @update:comment="updateReviewField('comment', $event)"
      @update:self-review-reason="updateReviewField('selfReviewReason', $event)"
      @update:confirmation-password="updateReviewField('confirmationPassword', $event)"
      @clear-error="emit('clear-error')"
      @approve="emit('approve', $event)"
      @reject="emit('reject', $event)"
    >
      <template
        v-if="reviewTarget?.parallel"
        #extra
      >
        <div class="expense-review-form-panel__duty">
          <label
            for="expense-review-view-duty"
            class="expense-review-form-panel__duty-label"
          >
            审批职责
          </label>
          <t-select
            id="expense-review-view-duty"
            :model-value="selectedApprovalDutyIndex"
            aria-label="审批职责"
            placeholder="请选择本次办理的职责"
            :options="(approvalDuties ?? []).map(duty => ({ value: duty.index, label: duty.name }))"
            :disabled="reviewing || !detail.approval?.canReview || detail.approval.approvalInstanceId !== reviewTarget.approvalInstanceId"
            @update:model-value="emit('update:selectedApprovalDutyIndex', typeof $event === 'number' ? $event : undefined)"
          />
        </div>
      </template>
    </JgInlineApprovalPanel>
  </section>
</template>

<style scoped>
.expense-review-evidence {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
  min-width: 0;
  overflow: hidden;
}

.expense-review-evidence__block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.expense-review-evidence__heading {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-review-evidence__fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-review-evidence__fields > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-review-evidence__fields dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-review-evidence__fields dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
  font-variant-numeric: tabular-nums lining-nums;
}

.expense-review-evidence__applicant {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-review-evidence__phone {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-review-evidence__wide-field {
  grid-column: 1 / -1;
}

.expense-review-evidence__fields .expense-review-evidence__reason {
  max-inline-size: var(--jg-layout-readable-line);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  line-height: var(--jg-line-height-relaxed);
  white-space: pre-wrap;
}

.expense-review-form-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.expense-review-form-panel__duty {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-review-form-panel__duty-label {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-body);
}

@container jg-page (max-width: 840px) {
  .expense-review-evidence__fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .expense-review-evidence {
    padding: var(--jg-space-lg);
  }

  .expense-review-evidence__fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
