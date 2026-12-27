<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../stores/reactive-store";
import { routeLocationKey } from "vue-router";
import { registerApprovalDraftHandler } from "../lib/use-unsaved-changes-guard";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";
import ApprovalSelfReviewFields from "./ApprovalSelfReviewFields.vue";
import JgActionButton from "./JgActionButton.vue";
import JgApprovalDecisionSheet, {
  type ApprovalDecisionSheetIntent,
  type JgApprovalDecisionSummary
} from "./JgApprovalDecisionSheet.vue";
import JgStatusTag from "./JgStatusTag.vue";
import { buildApprovalSelfReviewPayload } from "./approval-self-review.config";

export type InlineApprovalReturnTarget = "applicant" | "previous";

export interface JgInlineApprovalActionPayload {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
  returnTarget?: InlineApprovalReturnTarget;
}

let panelInstanceSeq = 0;

const props = withDefaults(
  defineProps<{
    title?: string;
    nodeLabel?: string;
    approvalNodeName?: string;
    nextStepHint?: string;
    busy?: boolean;
    error?: string;
    comment?: string;
    commentPlaceholder?: string;
    approveLabel?: string;
    approveConfirmText?: string;
    approveConfirmBtn?: string;
    showApprove?: boolean;
    approveDisabled?: boolean;
    approveDisabledReason?: string;
    showReturn?: boolean;
    returnLabel?: string;
    returnDisabled?: boolean;
    returnDisabledReason?: string;
    showReject?: boolean;
    rejectLabel?: string;
    rejectDisabled?: boolean;
    rejectDisabledReason?: string;
    rejectRequireConfirm?: boolean;
    rejectConfirmText?: string;
    rejectConfirmBtn?: string;
    canReturnToPrevious?: boolean;
    returnToApplicantLabel?: string;
    returnToPreviousLabel?: string;
    requiresSelfReview?: boolean;
    selfReviewReason?: string;
    confirmationPassword?: string;
    extraValidationError?: string;
    resetKey?: string | number;
    decisionSummary?: JgApprovalDecisionSummary;
    testId?: string;
  }>(),
  {
    title: "审批办理",
    nodeLabel: "",
    approvalNodeName: "",
    nextStepHint: "",
    busy: false,
    error: "",
    comment: undefined,
    commentPlaceholder: "请填写审批意见（退回或驳回时必填）",
    approveLabel: "同意通过",
    approveConfirmText: "确认同意通过本次审批？",
    approveConfirmBtn: "确认通过",
    showApprove: true,
    approveDisabled: false,
    approveDisabledReason: "",
    showReturn: false,
    returnLabel: "退回申请人修改",
    returnDisabled: false,
    returnDisabledReason: "",
    showReject: false,
    rejectLabel: "驳回",
    rejectDisabled: false,
    rejectDisabledReason: "",
    rejectRequireConfirm: true,
    rejectConfirmText: "确认驳回本次审批？",
    rejectConfirmBtn: "确认驳回",
    canReturnToPrevious: false,
    returnToApplicantLabel: "退回原发起人修改重提",
    returnToPreviousLabel: "退回上一审批节点重审",
    requiresSelfReview: false,
    selfReviewReason: undefined,
    confirmationPassword: undefined,
    extraValidationError: "",
    resetKey: undefined,
    decisionSummary: undefined,
    testId: "jg-inline-approval-panel"
  }
);

const emit = defineEmits<{
  approve: [payload: JgInlineApprovalActionPayload];
  return: [payload: JgInlineApprovalActionPayload];
  reject: [payload: JgInlineApprovalActionPayload];
  "update:comment": [value: string];
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
}>();

const commentInputId = `jg-inline-approval-comment-${++panelInstanceSeq}`;

const internalComment = ref("");
const internalSelfReviewReason = ref("");
const internalConfirmationPassword = ref("");
const validationError = ref("");
const rejectConfirmVisible = ref(false);
const sheetRejectConfirmVisible = ref(false);
const selectedReturnTarget = ref<InlineApprovalReturnTarget>("applicant");
const decisionSheetVisible = ref(false);
const decisionSheetIntent = ref<ApprovalDecisionSheetIntent>("approve");

const injectedRoute = inject(routeLocationKey, null);

function reset() {
  internalComment.value = "";
  internalSelfReviewReason.value = "";
  internalConfirmationPassword.value = "";
  validationError.value = "";
  rejectConfirmVisible.value = false;
  sheetRejectConfirmVisible.value = false;
  selectedReturnTarget.value = "applicant";
  decisionSheetVisible.value = false;
  decisionSheetIntent.value = "approve";
  if (props.comment !== undefined && props.comment !== "") {
    emit("update:comment", "");
  }
  if (props.selfReviewReason !== undefined && props.selfReviewReason !== "") {
    emit("update:selfReviewReason", "");
  }
  if (props.confirmationPassword !== undefined && props.confirmationPassword !== "") {
    emit("update:confirmationPassword", "");
  }
}

function openDecisionSheet(intent: ApprovalDecisionSheetIntent = "approve") {
  validationError.value = "";
  sheetRejectConfirmVisible.value = false;
  decisionSheetIntent.value = intent;
  decisionSheetVisible.value = true;
}

watch(
  () => injectedRoute?.fullPath,
  (nextPath, prevPath) => {
    if (nextPath !== prevPath) {
      reset();
    }
  }
);

watch(
  () => props.resetKey,
  (nextKey, prevKey) => {
    if (nextKey !== prevKey) {
      reset();
    }
  }
);

const sameRecordNextStepSignal = computed(() =>
  getActiveStoreRegistry() ? useContinuousApprovalStore().sameRecordNextStepSignal : 0
);

watch(sameRecordNextStepSignal, (nextSignal, prevSignal) => {
  if (nextSignal > 0 && nextSignal !== prevSignal) {
    reset();
  }
});

let unregisterDraftHandler: (() => void) | null = null;
onMounted(() => {
  unregisterDraftHandler = registerApprovalDraftHandler({
    isDirty: () =>
      Boolean(
        commentModel.value.trim() ||
          selfReviewReasonModel.value.trim() ||
          confirmationPasswordModel.value.trim()
      ),
    discard: () => {
      reset();
    }
  });
});

onBeforeUnmount(() => {
  unregisterDraftHandler?.();
  unregisterDraftHandler = null;
});

defineExpose({
  reset,
  openDecisionSheet
});

const showReturnTargetSelector = computed(
  () => Boolean(props.canReturnToPrevious && (props.showReturn || props.showReject))
);

watch(
  () => props.canReturnToPrevious,
  (allowed) => {
    if (!allowed) {
      selectedReturnTarget.value = "applicant";
    }
  }
);

const effectiveReturnTarget = computed<InlineApprovalReturnTarget>(() =>
  showReturnTargetSelector.value ? selectedReturnTarget.value : "applicant"
);

const rejectFollowsReturnTarget = computed(
  () => !props.showReturn && effectiveReturnTarget.value === "previous"
);

const effectiveReturnLabel = computed(() =>
  effectiveReturnTarget.value === "previous" ? props.returnToPreviousLabel : props.returnLabel
);

const effectiveRejectLabel = computed(() =>
  rejectFollowsReturnTarget.value ? props.returnToPreviousLabel : props.rejectLabel
);

const effectiveRejectConfirmText = computed(() =>
  rejectFollowsReturnTarget.value
    ? "确认退回上一审批节点重审？上一节点处理人将收到重审待办，单据内容保持锁定。"
    : props.rejectConfirmText
);

const effectiveRejectConfirmBtn = computed(() =>
  rejectFollowsReturnTarget.value ? "确认退回上一节点" : props.rejectConfirmBtn
);

const commentModel = computed<string>({
  get: () => (props.comment !== undefined ? props.comment : internalComment.value),
  set: (value: string) => {
    internalComment.value = value;
    emit("update:comment", value);
    validationError.value = "";
  }
});

const selfReviewReasonModel = computed<string>({
  get: () => (props.selfReviewReason !== undefined ? props.selfReviewReason : internalSelfReviewReason.value),
  set: (value: string) => {
    internalSelfReviewReason.value = value;
    emit("update:selfReviewReason", value);
    validationError.value = "";
  }
});

const confirmationPasswordModel = computed<string>({
  get: () =>
    props.confirmationPassword !== undefined
      ? props.confirmationPassword
      : internalConfirmationPassword.value,
  set: (value: string) => {
    internalConfirmationPassword.value = value;
    emit("update:confirmationPassword", value);
    validationError.value = "";
  }
});

watch(
  [
    () => props.comment,
    () => props.selfReviewReason,
    () => props.confirmationPassword,
    () => props.extraValidationError,
    () => props.requiresSelfReview
  ],
  () => {
    validationError.value = "";
  }
);

watch(
  [() => props.busy, () => props.rejectDisabled, () => props.rejectRequireConfirm],
  ([nextBusy], [prevBusy]) => {
    rejectConfirmVisible.value = false;
    sheetRejectConfirmVisible.value = false;
    if (prevBusy && !nextBusy && !activeErrorMessage.value) {
      decisionSheetVisible.value = false;
    }
  }
);

watch(decisionSheetVisible, (visible) => {
  if (!visible) {
    sheetRejectConfirmVisible.value = false;
  }
});

const normalizedNodeLabel = computed(() => props.nodeLabel.trim());
const normalizedNextStepHint = computed(() => props.nextStepHint.trim());
const activeErrorMessage = computed(() => validationError.value || props.error.trim());

const commentFieldLabel = computed(() => {
  if (props.showReturn && props.showReject) return "审批意见（退回或驳回时必填）";
  if (props.showReturn) return "审批意见（退回时必填）";
  if (props.showReject) return "审批意见（驳回时必填）";
  return "审批意见（选填）";
});

function buildValidatedPayload(
  requiredCommentMessage?: string,
  includeReturnTarget = true
): JgInlineApprovalActionPayload | null {
  const trimmedComment = commentModel.value.trim();
  if (requiredCommentMessage && !trimmedComment) {
    validationError.value = requiredCommentMessage;
    return null;
  }

  const externalGuard = props.extraValidationError.trim();
  if (externalGuard) {
    validationError.value = externalGuard;
    return null;
  }

  const returnTargetExtra =
    includeReturnTarget && showReturnTargetSelector.value
      ? { returnTarget: effectiveReturnTarget.value }
      : {};

  if (props.requiresSelfReview) {
    try {
      const selfReview = buildApprovalSelfReviewPayload(true, {
        selfReviewReason: selfReviewReasonModel.value,
        confirmationPassword: confirmationPasswordModel.value
      });
      validationError.value = "";
      return {
        comment: trimmedComment,
        selfReviewReason: selfReview.selfReviewReason ?? "",
        confirmationPassword: selfReview.confirmationPassword ?? "",
        ...returnTargetExtra
      };
    } catch (err) {
      validationError.value = err instanceof Error ? err.message : "请完善自审确认信息";
      return null;
    }
  }

  validationError.value = "";
  return {
    comment: trimmedComment,
    selfReviewReason: "",
    confirmationPassword: "",
    ...returnTargetExtra
  };
}

function handleApproveConfirm() {
  if (props.busy || props.approveDisabled) return;
  const payload = buildValidatedPayload(undefined, false);
  if (!payload) return;
  emit("approve", payload);
}

function handleReturnClick() {
  if (props.busy || props.returnDisabled) return;
  const payload = buildValidatedPayload("请填写退回原因", true);
  if (!payload) return;
  emit("return", payload);
}

function handleRejectClick() {
  if (props.busy || props.rejectDisabled) return;
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) return;
  emit("reject", payload);
}

function handleRejectTriggerClick() {
  if (props.busy || props.rejectDisabled) return;
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) {
    rejectConfirmVisible.value = false;
  }
}

function handleRejectPopconfirmVisibleChange(nextVisible: boolean) {
  if (!nextVisible) {
    rejectConfirmVisible.value = false;
    return;
  }
  if (props.busy || props.rejectDisabled) {
    rejectConfirmVisible.value = false;
    return;
  }
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  rejectConfirmVisible.value = Boolean(payload);
}

function handleRejectConfirm() {
  rejectConfirmVisible.value = false;
  sheetRejectConfirmVisible.value = false;
  if (props.busy || props.rejectDisabled) return;
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) return;
  emit("reject", payload);
}

function handleDecisionSheetReject() {
  if (props.busy || props.rejectDisabled) return;
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) {
    sheetRejectConfirmVisible.value = false;
    return;
  }
  if (props.rejectRequireConfirm) {
    sheetRejectConfirmVisible.value = true;
    return;
  }
  emit("reject", payload);
}

function handleDecisionSheetRejectConfirm() {
  handleRejectConfirm();
}

const resolvedDecisionSheetTitle = computed(
  () => props.decisionSummary?.title?.trim() || props.title
);
const resolvedDecisionSheetNodeName = computed(
  () => props.decisionSummary?.nodeName?.trim() || props.approvalNodeName.trim()
);
</script>

<template>
  <section
    class="jg-inline-approval"
    :data-testid="testId"
    :aria-label="title"
  >
    <header class="jg-inline-approval__header">
      <div class="jg-inline-approval__heading">
        <div class="jg-inline-approval__title-row">
          <span
            class="jg-inline-approval__accent"
            aria-hidden="true"
          />
          <h3 class="jg-inline-approval__title">
            {{ title }}
          </h3>
          <JgStatusTag
            v-if="normalizedNodeLabel"
            :label="normalizedNodeLabel"
            tone="primary"
            size="small"
            :dot="false"
            class="jg-inline-approval__node-tag"
          />
        </div>
        <p
          v-if="normalizedNextStepHint"
          class="jg-inline-approval__hint"
        >
          {{ normalizedNextStepHint }}
        </p>
      </div>
      <div
        v-if="$slots['header-extra']"
        class="jg-inline-approval__header-extra"
      >
        <slot name="header-extra" />
      </div>
    </header>

    <div class="jg-inline-approval__body">
      <t-alert
        v-if="activeErrorMessage"
        theme="error"
        :message="activeErrorMessage"
        class="jg-inline-approval__alert"
        data-testid="jg-inline-approval-error"
      />

      <div
        v-if="$slots.extra"
        class="jg-inline-approval__extra"
      >
        <slot name="extra" />
      </div>

      <div class="jg-inline-approval__field">
        <label
          :for="commentInputId"
          class="jg-inline-approval__label"
        >
          {{ commentFieldLabel }}
        </label>
        <t-textarea
          :id="commentInputId"
          v-model="commentModel"
          :placeholder="commentPlaceholder"
          :disabled="busy"
          :autosize="{ minRows: 2, maxRows: 5 }"
          data-testid="jg-inline-approval-comment"
        />
      </div>

      <div
        v-if="showReturnTargetSelector"
        class="jg-inline-approval__field jg-inline-approval__return-target"
        data-testid="jg-inline-approval-return-target"
      >
        <span class="jg-inline-approval__label">驳回 / 退回方式</span>
        <t-radio-group
          v-model="selectedReturnTarget"
          :disabled="busy"
        >
          <t-radio value="applicant">
            {{ returnToApplicantLabel }}
          </t-radio>
          <t-radio value="previous">
            {{ returnToPreviousLabel }}
          </t-radio>
        </t-radio-group>
      </div>

      <ApprovalSelfReviewFields
        v-if="requiresSelfReview"
        :required="requiresSelfReview"
        :self-review-reason="selfReviewReasonModel"
        :confirmation-password="confirmationPasswordModel"
        @update:self-review-reason="(value: string) => { selfReviewReasonModel = value; }"
        @update:confirmation-password="(value: string) => { confirmationPasswordModel = value; }"
      />
    </div>

    <footer class="jg-inline-approval__actions">
      <div class="jg-inline-approval__primary-actions">
        <template v-if="showApprove">
          <t-popconfirm
            v-if="!approveDisabled && !busy"
            theme="default"
            placement="top"
            :content="approveConfirmText"
            :confirm-btn="approveConfirmBtn"
            cancel-btn="取消"
            data-popconfirm-action="approve"
            @confirm="handleApproveConfirm"
          >
            <t-button
              class="jg-inline-approval__btn"
              theme="primary"
              :loading="busy"
              data-action="approve"
            >
              {{ approveLabel }}
            </t-button>
          </t-popconfirm>
          <JgActionButton
            v-else
            class="jg-inline-approval__btn"
            theme="primary"
            :loading="busy"
            :disabled="true"
            :disabled-reason="busy ? '正在提交审批，请稍候' : approveDisabledReason"
            data-action="approve"
          >
            {{ approveLabel }}
          </JgActionButton>
        </template>

        <JgActionButton
          v-if="showReturn"
          class="jg-inline-approval__btn"
          theme="default"
          variant="outline"
          :loading="busy"
          :disabled="returnDisabled || busy"
          :disabled-reason="busy ? '正在提交审批，请稍候' : returnDisabledReason"
          data-action="return"
          @click="handleReturnClick"
        >
          {{ effectiveReturnLabel }}
        </JgActionButton>

        <template v-if="showReject">
          <t-popconfirm
            v-if="rejectRequireConfirm && !rejectDisabled && !busy"
            :visible="rejectConfirmVisible"
            theme="danger"
            placement="top"
            :content="effectiveRejectConfirmText"
            :confirm-btn="effectiveRejectConfirmBtn"
            cancel-btn="取消"
            data-popconfirm-action="reject"
            @visible-change="handleRejectPopconfirmVisibleChange"
            @confirm="handleRejectConfirm"
            @cancel="rejectConfirmVisible = false"
          >
            <t-button
              class="jg-inline-approval__btn"
              theme="danger"
              variant="outline"
              :loading="busy"
              data-action="reject"
              @click="handleRejectTriggerClick"
            >
              {{ effectiveRejectLabel }}
            </t-button>
          </t-popconfirm>
          <JgActionButton
            v-else
            class="jg-inline-approval__btn"
            theme="danger"
            variant="outline"
            :loading="busy"
            :disabled="rejectDisabled || busy"
            :disabled-reason="busy ? '正在提交审批，请稍候' : rejectDisabledReason"
            data-action="reject"
            @click="handleRejectClick"
          >
            {{ effectiveRejectLabel }}
          </JgActionButton>
        </template>
      </div>

      <div
        v-if="$slots['actions-extra']"
        class="jg-inline-approval__actions-extra"
      >
        <slot name="actions-extra" />
      </div>
    </footer>

    <JgApprovalDecisionSheet
      v-model:visible="decisionSheetVisible"
      v-model:comment="commentModel"
      v-model:return-target="selectedReturnTarget"
      v-model:self-review-reason="selfReviewReasonModel"
      v-model:confirmation-password="confirmationPasswordModel"
      v-model:reject-confirm-visible="sheetRejectConfirmVisible"
      :title="resolvedDecisionSheetTitle"
      :panel-title="title"
      :node-name="resolvedDecisionSheetNodeName"
      :node-label="normalizedNodeLabel"
      :payer-name="decisionSummary?.payerName ?? ''"
      :payer-label="decisionSummary?.payerLabel ?? '付款方 / 付款单位'"
      :payee-name="decisionSummary?.payeeName ?? ''"
      :payee-label="decisionSummary?.payeeLabel ?? '收款户名 / 收款方'"
      :payee-bank-account="decisionSummary?.payeeBankAccount ?? ''"
      :payee-bank-tail4="decisionSummary?.payeeBankTail4 ?? ''"
      :amount-text="decisionSummary?.amountText ?? ''"
      :amount-cents="decisionSummary?.amountCents ?? null"
      :amount-label="decisionSummary?.amountLabel ?? '本次审批金额'"
      :initial-intent="decisionSheetIntent"
      :comment-placeholder="commentPlaceholder"
      :busy="busy"
      :error="activeErrorMessage"
      :show-approve="showApprove"
      :approve-disabled="approveDisabled"
      :approve-disabled-reason="approveDisabledReason"
      :show-return="showReturn"
      :return-disabled="returnDisabled"
      :return-disabled-reason="returnDisabledReason"
      :show-reject="showReject"
      :reject-disabled="rejectDisabled"
      :reject-disabled-reason="rejectDisabledReason"
      :reject-require-confirm="rejectRequireConfirm"
      :reject-confirm-text="effectiveRejectConfirmText"
      :reject-confirm-btn="effectiveRejectConfirmBtn"
      :can-return-to-previous="canReturnToPrevious"
      :return-to-applicant-label="returnToApplicantLabel"
      :return-to-previous-label="returnToPreviousLabel"
      :requires-self-review="requiresSelfReview"
      @approve="handleApproveConfirm"
      @return="handleReturnClick"
      @reject="handleDecisionSheetReject"
      @reject-confirm="handleDecisionSheetRejectConfirm"
    />
  </section>
</template>

<style scoped>
.jg-inline-approval {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-top: var(--jg-border-width-accent) solid var(--jg-color-brand);
  border-radius: var(--jg-radius-panel);
  overflow: hidden;
}

.jg-inline-approval__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-inline-approval__heading {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-inline-approval__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-inline-approval__accent {
  width: var(--jg-border-width-accent);
  height: var(--jg-space-md-plus);
  border-radius: var(--jg-radius-pill);
  background: var(--jg-color-brand);
  flex-shrink: 0;
}

.jg-inline-approval__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-inline-approval__hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-inline-approval__header-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-inline-approval__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  padding: var(--jg-space-lg);
}

.jg-inline-approval__extra {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-inline-approval__field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.jg-inline-approval__label {
  margin: 0;
  margin-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-inline-approval__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-inline-approval__primary-actions,
.jg-inline-approval__actions-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

@media (max-width: 767px) {
  .jg-inline-approval__header,
  .jg-inline-approval__body,
  .jg-inline-approval__actions {
    padding: var(--jg-space-md);
  }

  .jg-inline-approval__actions {
    flex-direction: column;
    align-items: stretch;
  }

  .jg-inline-approval__primary-actions,
  .jg-inline-approval__actions-extra {
    flex-direction: column;
    align-items: stretch;
    width: 100%;
  }

  .jg-inline-approval__primary-actions :deep(.t-popup__reference),
  .jg-inline-approval__primary-actions :deep(.jg-disabled-btn-wrap),
  .jg-inline-approval__primary-actions :deep(.jg-action-button),
  .jg-inline-approval__actions-extra :deep(.t-button),
  .jg-inline-approval__btn {
    width: 100%;
    min-height: 44px;
  }
}
</style>
