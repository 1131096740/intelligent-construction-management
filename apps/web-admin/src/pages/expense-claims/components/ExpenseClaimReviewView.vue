<script setup lang="ts">
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import ApprovalSelfReviewFields from "../../../components/ApprovalSelfReviewFields.vue";
import ExpenseClaimAttachmentGallery from "./ExpenseClaimAttachmentGallery.vue";
import ExpenseClaimLinesCards from "./ExpenseClaimLinesCards.vue";
import LinkedProcurementsSummaryCard from "./LinkedProcurementsSummaryCard.vue";
import { formatBeijingDate } from "../../../lib/date-display";

export interface ExpenseClaimReviewFormState {
  decision: "approve" | "reject";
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
}>();

const emit = defineEmits<{
  "update:selectedApprovalDutyIndex": [value: number | undefined];
  "update:reviewForm": [value: ExpenseClaimReviewFormState];
}>();

function updateReviewField<K extends keyof ExpenseClaimReviewFormState>(
  key: K,
  value: ExpenseClaimReviewFormState[K]
) {
  emit("update:reviewForm", {
    ...props.reviewForm,
    [key]: value
  });
}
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
          <dd class="expense-review-evidence__reason">
            {{ detail.reason }}
          </dd>
        </div>
      </dl>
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

  <section class="expense-review-form-panel jg-surface-panel">
    <t-alert
      v-if="!detail.approval?.canReview"
      theme="warning"
      :message="detail.approval?.reviewBlockedReason || '当前费用申请审批状态已变化或您暂无待办理职责，请返回费用详情核对。'"
    />
    <div
      v-else
      class="expense-review-form-panel__body"
    >
      <t-alert
        v-if="actionError"
        theme="error"
        :message="actionError"
      />
      <t-form label-align="top">
        <t-form-item
          v-if="reviewTarget?.parallel"
          label="审批职责"
          required-mark
        >
          <t-select
            :model-value="selectedApprovalDutyIndex"
            aria-label="审批职责"
            placeholder="请选择本次办理的职责"
            :options="(approvalDuties ?? []).map(duty => ({ value: duty.index, label: duty.name }))"
            :disabled="reviewing || !detail.approval?.canReview || detail.approval.approvalInstanceId !== reviewTarget.approvalInstanceId"
            @update:model-value="emit('update:selectedApprovalDutyIndex', typeof $event === 'number' ? $event : undefined)"
          />
        </t-form-item>
        <t-alert
          v-else
          theme="info"
          :message="`当前审批环节：${detail.approval?.currentNodeName ?? '未知'}`"
        />
        <t-form-item
          label="审批决定"
          required-mark
        >
          <t-radio-group
            :model-value="reviewForm.decision"
            :disabled="reviewing"
            @update:model-value="updateReviewField('decision', $event === 'reject' ? 'reject' : 'approve')"
          >
            <t-radio value="approve">
              批准
            </t-radio>
            <t-radio value="reject">
              {{ reviewTarget?.parallel ? "驳回（退回修改）" : "驳回" }}
            </t-radio>
          </t-radio-group>
        </t-form-item>
        <t-form-item
          :label="reviewForm.decision === 'reject' ? '驳回意见' : '审批意见（选填）'"
          :required-mark="reviewForm.decision === 'reject'"
        >
          <t-textarea
            :model-value="reviewForm.comment"
            :placeholder="reviewForm.decision === 'reject' ? '请填写驳回意见' : '审批意见（选填）'"
            @update:model-value="updateReviewField('comment', String($event ?? ''))"
          />
        </t-form-item>
      </t-form>
      <ApprovalSelfReviewFields
        :self-review-reason="reviewForm.selfReviewReason"
        :confirmation-password="reviewForm.confirmationPassword"
        :required="detail.approval?.requiresSelfReviewConfirmation === true"
        @update:self-review-reason="updateReviewField('selfReviewReason', $event)"
        @update:confirmation-password="updateReviewField('confirmationPassword', $event)"
      />
    </div>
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
}

.expense-review-evidence__wide-field {
  grid-column: 1 / -1;
}

.expense-review-evidence__reason {
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  white-space: pre-wrap;
}

.expense-review-form-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
}

.expense-review-form-panel__body {
  display: grid;
  gap: var(--jg-space-md);
}

@container jg-page (max-width: 840px) {
  .expense-review-evidence__fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .expense-review-evidence,
  .expense-review-form-panel {
    padding: var(--jg-space-lg);
  }
}
</style>
