<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import type { RoleKey } from "@jiangkong/shared-domain";
import type { ApprovalProgress } from "../../../api/approval-progress.api";
import type { OutboundLoanApprovalDuty } from "../../../api/outbound-loan.api";
import { createImeCompositionGuard } from "../../../lib/ime";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { useContinuousApprovalStore } from "../../../stores/continuous-approval.store";
import ApprovalProgressPanel from "../../../components/ApprovalProgressPanel.vue";
import {
  DEFAULT_SELF_REVIEW_QUICK_REASONS,
  type ApprovalSelfReviewFieldKey
} from "../../../components/ApprovalSelfReviewFields.vue";
import JgActionButton from "../../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgSelfReviewConfirmDialog from "../../../components/JgSelfReviewConfirmDialog.vue";
import { formatOutboundLoanRoleLabel } from "./OutboundLoanFormHelpers";

export type OutboundLoanApprovalDecisionOutcome = "succeeded" | "stolen";

export interface OutboundLoanApprovalSubmitPayload {
  action: "approve" | "reject" | "return_to_previous" | "withdraw";
  nodeIndex?: number;
  reason?: string;
  confirmationPassword?: string;
}

function truncateSummarySnippet(text: string, maxChars = 36): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join("");
  return `${chars.slice(0, maxChars).join("")}…`;
}

function composeSelfReviewApproveReason(comment: string, selfReviewReason: string): string {
  const trimmedComment = comment.trim();
  const trimmedSelf = selfReviewReason.trim();
  if (trimmedComment && trimmedSelf) {
    if (trimmedComment === trimmedSelf) return trimmedSelf;
    return `${trimmedComment}（自审原因：${trimmedSelf}）`;
  }
  return trimmedSelf || trimmedComment;
}

const props = withDefaults(
  defineProps<{
    businessType: "outbound_loan" | "outbound_loan_write_off";
    businessId: string;
    approvalInstanceId?: string | null;
    refreshKey?: string;
    canApprove: boolean;
    canWithdraw: boolean;
    approvalDuties: readonly OutboundLoanApprovalDuty[];
    busy?: boolean;
    error?: string;
    errorCode?: string | null;
    approveLabel?: string;
    rejectLabel?: string;
    withdrawLabel?: string;
  }>(),
  {
    approvalInstanceId: null,
    refreshKey: "",
    busy: false,
    error: "",
    errorCode: null,
    approveLabel: "同意通过（使用本人手写签名）",
    rejectLabel: "驳回",
    withdrawLabel: "撤回申请"
  }
);

const emit = defineEmits<{
  submit: [payload: OutboundLoanApprovalSubmitPayload];
  "clear-error": [];
}>();

const selectedNodeIndex = ref<number | undefined>(undefined);
const localError = ref("");
const dialogError = ref("");
const selfReviewReasonError = ref("");
const selfReviewPasswordError = ref("");
const dismissedServerError = ref(false);
const approvePopconfirmVisible = ref(false);
const selfReviewDialogVisible = ref(false);
const selfReviewPasswordInputKey = ref(0);
const dialogPasswordInputKey = ref(0);
const withdrawDialogVisible = ref(false);
const rejectDialogVisible = ref(false);
const returnToPreviousDialogVisible = ref(false);
const dialogReasonDraft = ref("");
const submittedInModal = ref(false);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const canReturnToPrevious = computed(() => Boolean(latestApprovalFlow.value?.canReturnToPrevious));

const selfReviewDialogRef = ref<{
  focusField?: (field: ApprovalSelfReviewFieldKey) => void;
} | null>(null);

const rejectImeGuard = createImeCompositionGuard();
const returnImeGuard = createImeCompositionGuard();

const form = reactive({
  reason: "",
  selfReviewReason: "",
  confirmationPassword: "",
  withdrawReason: ""
});

let releaseModalCountdownHold: (() => void) | null = null;

function releaseContinuousCountdownHold() {
  if (!releaseModalCountdownHold) return;
  const release = releaseModalCountdownHold;
  releaseModalCountdownHold = null;
  release();
}

function acquireContinuousCountdownHold(reason: string) {
  releaseContinuousCountdownHold();
  if (!getActiveStoreRegistry()) return;
  const store = useContinuousApprovalStore() as {
    acquireModalCountdownHold?: (pauseReason?: string) => () => void;
    pauseCountdown?: (pauseReason: string) => void;
  };
  if (typeof store.acquireModalCountdownHold === "function") {
    releaseModalCountdownHold = store.acquireModalCountdownHold(reason);
    return;
  }
  if (typeof store.pauseCountdown === "function") {
    store.pauseCountdown(reason);
  }
}

function dismissServerError() {
  if ((props.error ?? "").trim() && !dismissedServerError.value) {
    dismissedServerError.value = true;
    emit("clear-error");
  }
}

function formatDutyRoleLabel(roleKeys: readonly RoleKey[]): string {
  if (!roleKeys.length) return "待审职责";
  return roleKeys.map((key) => formatOutboundLoanRoleLabel(key)).join(" / ");
}

const dutyOptions = computed(() =>
  props.approvalDuties.map((duty) => ({
    value: duty.nodeIndex,
    label: `节点 ${duty.nodeIndex + 1} · ${formatDutyRoleLabel(duty.roleKeys)}${duty.requiresSelfPassword ? "（需自审密码）" : ""}`
  }))
);

const activeDuty = computed<OutboundLoanApprovalDuty | null>(() => {
  if (!props.approvalDuties.length) return null;
  return (
    props.approvalDuties.find((duty) => duty.nodeIndex === selectedNodeIndex.value) ??
    props.approvalDuties[0] ??
    null
  );
});

const requiresSelfPassword = computed(() => Boolean(activeDuty.value?.requiresSelfPassword));

const resolvedApproveButtonLabel = computed(() => {
  const baseLabel = props.approveLabel ?? "同意通过（使用本人手写签名）";
  if (!requiresSelfPassword.value) return baseLabel;
  const trimmed = baseLabel.trim();
  if (trimmed.startsWith("自审")) return trimmed;
  if (!trimmed || trimmed.startsWith("同意通过")) return "自审并同意通过";
  return `自审并${trimmed}`;
});

const selfReviewActionSummary = computed(() => {
  const trimmedComment = form.reason.trim();
  if (!trimmedComment) return "同意通过（使用本人手写签名）";
  return `同意通过｜审批意见：${truncateSummarySnippet(trimmedComment)}`;
});

const anyDialogOpen = computed(
  () =>
    selfReviewDialogVisible.value ||
    rejectDialogVisible.value ||
    returnToPreviousDialogVisible.value ||
    withdrawDialogVisible.value
);

const visibleServerError = computed(() => (dismissedServerError.value ? "" : (props.error ?? "").trim()));
const combinedError = computed(
  () => localError.value || (anyDialogOpen.value ? "" : visibleServerError.value)
);
const dialogAlertMessage = computed(() => dialogError.value || visibleServerError.value);

watch(
  () => props.approvalDuties,
  (duties) => {
    if (!duties.length) {
      selectedNodeIndex.value = undefined;
      return;
    }
    if (!duties.some((duty) => duty.nodeIndex === selectedNodeIndex.value)) {
      selectedNodeIndex.value = duties[0]!.nodeIndex;
    }
  },
  { immediate: true }
);

function clearSecrets() {
  form.confirmationPassword = "";
  selfReviewPasswordError.value = "";
  selfReviewPasswordInputKey.value += 1;
  dialogPasswordInputKey.value += 1;
}

function clearDialogTransientState() {
  dialogReasonDraft.value = "";
  dialogError.value = "";
  localError.value = "";
  selfReviewReasonError.value = "";
  selfReviewPasswordError.value = "";
  submittedInModal.value = false;
  clearSecrets();
  dismissServerError();
}

function resetPanelState(options: { clearFlow?: boolean } = {}) {
  form.reason = "";
  form.selfReviewReason = "";
  form.withdrawReason = "";
  dialogReasonDraft.value = "";
  localError.value = "";
  dialogError.value = "";
  selfReviewReasonError.value = "";
  selfReviewPasswordError.value = "";
  dismissedServerError.value = false;
  submittedInModal.value = false;
  approvePopconfirmVisible.value = false;
  selfReviewDialogVisible.value = false;
  withdrawDialogVisible.value = false;
  rejectDialogVisible.value = false;
  returnToPreviousDialogVisible.value = false;
  clearSecrets();
  releaseContinuousCountdownHold();
  selectedNodeIndex.value = props.approvalDuties[0]?.nodeIndex;
  if (options.clearFlow) {
    latestApprovalFlow.value = null;
  }
}

function completeDecision(outcome: OutboundLoanApprovalDecisionOutcome = "succeeded") {
  void outcome;
  submittedInModal.value = false;
  resetPanelState({ clearFlow: false });
}

watch(
  () => props.businessId,
  () => {
    resetPanelState({ clearFlow: true });
  }
);

watch(
  () => props.refreshKey,
  (nextKey, prevKey) => {
    if (nextKey === prevKey) return;
    resetPanelState({ clearFlow: false });
  }
);

watch([() => props.error, () => props.errorCode], () => {
  dismissedServerError.value = false;
});

watch(selectedNodeIndex, (nextIndex, prevIndex) => {
  if (nextIndex === prevIndex || prevIndex === undefined) return;
  localError.value = "";
  dialogError.value = "";
  selfReviewReasonError.value = "";
  selfReviewPasswordError.value = "";
  approvePopconfirmVisible.value = false;
  clearSecrets();
  dismissServerError();
  if (!props.busy) {
    selfReviewDialogVisible.value = false;
    rejectDialogVisible.value = false;
    returnToPreviousDialogVisible.value = false;
    dialogReasonDraft.value = "";
    submittedInModal.value = false;
  }
});

watch(requiresSelfPassword, (nextRequired, prevRequired) => {
  if (!nextRequired && prevRequired) {
    selfReviewReasonError.value = "";
    selfReviewPasswordError.value = "";
    clearSecrets();
    if (!props.busy) {
      selfReviewDialogVisible.value = false;
    }
  }
});

watch(
  () => form.reason,
  () => {
    localError.value = "";
    if (!props.busy) {
      dismissServerError();
    }
  }
);

watch(
  () => form.selfReviewReason,
  () => {
    selfReviewReasonError.value = "";
    localError.value = "";
    if (!props.busy) {
      dismissServerError();
    }
  }
);

watch(
  () => form.confirmationPassword,
  () => {
    selfReviewPasswordError.value = "";
    dialogError.value = "";
    localError.value = "";
    if (!props.busy) {
      dismissServerError();
    }
  }
);

watch(dialogReasonDraft, () => {
  dialogError.value = "";
  localError.value = "";
  if (!props.busy) {
    dismissServerError();
  }
});

watch(
  () => form.withdrawReason,
  () => {
    dialogError.value = "";
    localError.value = "";
    if (!props.busy) {
      dismissServerError();
    }
  }
);

watch(
  () => props.busy,
  (nextBusy, prevBusy) => {
    approvePopconfirmVisible.value = false;
    if (prevBusy && !nextBusy) {
      const serverErr = (props.error ?? "").trim();
      if (serverErr) {
        dismissedServerError.value = false;
      }
      const wasModalSubmit = submittedInModal.value;
      submittedInModal.value = false;
      if (wasModalSubmit && !serverErr && !dialogError.value && !localError.value) {
        selfReviewDialogVisible.value = false;
        rejectDialogVisible.value = false;
        returnToPreviousDialogVisible.value = false;
        withdrawDialogVisible.value = false;
        dialogReasonDraft.value = "";
        form.withdrawReason = "";
        clearSecrets();
      }
    }
  }
);

watch(anyDialogOpen, (open) => {
  if (!open) {
    releaseContinuousCountdownHold();
  }
});

onBeforeUnmount(() => {
  releaseContinuousCountdownHold();
  clearSecrets();
});

defineExpose({
  reset: () => resetPanelState({ clearFlow: true }),
  completeDecision
});

function handleApprovePopconfirmVisibleChange(nextVisible: boolean) {
  if (!nextVisible || props.busy || requiresSelfPassword.value) {
    approvePopconfirmVisible.value = false;
    return;
  }
  approvePopconfirmVisible.value = true;
}

function submitApprove() {
  approvePopconfirmVisible.value = false;
  if (props.busy) return;
  if (requiresSelfPassword.value) {
    openSelfReviewApproveDialog();
    return;
  }
  localError.value = "";
  dismissServerError();
  const effectiveReason = form.reason.trim() || "同意";
  emit("submit", {
    action: "approve",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason: effectiveReason
  });
}

function openSelfReviewApproveDialog() {
  if (props.busy) return;
  approvePopconfirmVisible.value = false;
  localError.value = "";
  dialogError.value = "";
  selfReviewReasonError.value = "";
  selfReviewPasswordError.value = "";
  submittedInModal.value = false;
  clearSecrets();
  dismissServerError();
  acquireContinuousCountdownHold("正在办理自审确认");
  selfReviewDialogVisible.value = true;
}

function handleSelfReviewDialogVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  selfReviewDialogVisible.value = nextVisible;
  if (!nextVisible) {
    selfReviewReasonError.value = "";
    selfReviewPasswordError.value = "";
    localError.value = "";
    submittedInModal.value = false;
    clearSecrets();
    dismissServerError();
  }
}

function cancelSelfReviewApprove() {
  if (props.busy) return;
  handleSelfReviewDialogVisibleChange(false);
}

function confirmSelfReviewApprove() {
  if (props.busy) return;
  localError.value = "";
  selfReviewReasonError.value = "";
  selfReviewPasswordError.value = "";

  if (!form.selfReviewReason.trim()) {
    selfReviewReasonError.value = "当前审批为您本人单据自审，请填写独立的自审原因";
    selfReviewDialogRef.value?.focusField?.("reason");
    return;
  }
  if (!form.confirmationPassword.trim()) {
    selfReviewPasswordError.value = "本人单据自审必须输入当前登录密码二次确认";
    selfReviewDialogRef.value?.focusField?.("password");
    return;
  }

  const effectiveReason = composeSelfReviewApproveReason(form.reason, form.selfReviewReason);
  const password = form.confirmationPassword;
  clearSecrets();
  submittedInModal.value = true;

  emit("submit", {
    action: "approve",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason: effectiveReason,
    confirmationPassword: password
  });
}

function openRejectDialog() {
  if (props.busy) return;
  approvePopconfirmVisible.value = false;
  localError.value = "";
  dialogError.value = "";
  submittedInModal.value = false;
  clearSecrets();
  dismissServerError();
  dialogReasonDraft.value = form.reason;
  acquireContinuousCountdownHold("正在办理审批确认");
  rejectDialogVisible.value = true;
}

function handleRejectDialogVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  rejectDialogVisible.value = nextVisible;
  if (!nextVisible) {
    clearDialogTransientState();
  }
}

function handleRejectPasswordEnter(_value: string | number, context?: { e?: KeyboardEvent }) {
  if (props.busy) return;
  if (rejectImeGuard.shouldIgnoreEnter(context?.e)) return;
  submitReject();
}

function submitReject() {
  if (props.busy) return;
  dialogError.value = "";
  localError.value = "";
  const reason = dialogReasonDraft.value.trim();
  if (!reason) {
    dialogError.value = "驳回时必须填写驳回原因";
    return;
  }
  if (requiresSelfPassword.value && !form.confirmationPassword.trim()) {
    dialogError.value = "本人单据自审操作必须输入当前登录密码二次确认";
    return;
  }
  const password = requiresSelfPassword.value ? form.confirmationPassword : undefined;
  clearSecrets();
  submittedInModal.value = true;

  emit("submit", {
    action: "reject",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason,
    ...(password ? { confirmationPassword: password } : {})
  });
}

function openReturnToPreviousDialog() {
  if (props.busy) return;
  approvePopconfirmVisible.value = false;
  localError.value = "";
  dialogError.value = "";
  submittedInModal.value = false;
  clearSecrets();
  dismissServerError();
  dialogReasonDraft.value = form.reason;
  acquireContinuousCountdownHold("正在办理审批确认");
  returnToPreviousDialogVisible.value = true;
}

function handleReturnToPreviousDialogVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  returnToPreviousDialogVisible.value = nextVisible;
  if (!nextVisible) {
    clearDialogTransientState();
  }
}

function handleReturnPasswordEnter(_value: string | number, context?: { e?: KeyboardEvent }) {
  if (props.busy) return;
  if (returnImeGuard.shouldIgnoreEnter(context?.e)) return;
  submitReturnToPrevious();
}

function submitReturnToPrevious() {
  if (props.busy) return;
  dialogError.value = "";
  localError.value = "";
  const reason = dialogReasonDraft.value.trim();
  if (!reason) {
    dialogError.value = "退回上一审批节点时必须填写原因";
    return;
  }
  if (requiresSelfPassword.value && !form.confirmationPassword.trim()) {
    dialogError.value = "本人单据自审操作必须输入当前登录密码二次确认";
    return;
  }
  const password = requiresSelfPassword.value ? form.confirmationPassword : undefined;
  clearSecrets();
  submittedInModal.value = true;

  emit("submit", {
    action: "return_to_previous",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason,
    ...(password ? { confirmationPassword: password } : {})
  });
}

function openWithdrawDialog() {
  if (props.busy) return;
  approvePopconfirmVisible.value = false;
  localError.value = "";
  dialogError.value = "";
  submittedInModal.value = false;
  dismissServerError();
  form.withdrawReason = "";
  acquireContinuousCountdownHold("正在办理撤回确认");
  withdrawDialogVisible.value = true;
}

function handleWithdrawDialogVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  withdrawDialogVisible.value = nextVisible;
  if (!nextVisible) {
    form.withdrawReason = "";
    dialogError.value = "";
    localError.value = "";
    submittedInModal.value = false;
    dismissServerError();
  }
}

function submitWithdraw() {
  if (props.busy) return;
  dialogError.value = "";
  localError.value = "";
  const reason = form.withdrawReason.trim();
  submittedInModal.value = true;
  emit("submit", {
    action: "withdraw",
    ...(reason ? { reason } : {})
  });
}
</script>

<template>
  <section
    class="outbound-loan-approval-panel"
    aria-label="审批进度与办理"
  >
    <t-card
      v-if="canApprove || canWithdraw"
      title="审批办理"
      :bordered="true"
    >
      <div class="outbound-loan-approval-panel__body">
        <t-alert
          v-if="canApprove"
          theme="info"
          message="点击同意通过时将自动留存您本人当前有效的手写签名。如尚未设置手写签名，请先前往手写签名页完成录入。"
        >
          <template #operation>
            <JgBusinessRecordLink
              to="/手写签名"
              label="去设置手写签名"
              size="small"
              :new-tab="true"
            />
          </template>
        </t-alert>

        <t-alert
          v-if="combinedError"
          theme="error"
          :message="combinedError"
        />

        <template v-if="canApprove">
          <div
            v-if="approvalDuties.length > 1"
            class="outbound-loan-approval-panel__field"
          >
            <label class="outbound-loan-approval-panel__label">当前账号同时承担多项待审职责，请选择本次办理节点</label>
            <t-select
              v-model="selectedNodeIndex"
              :options="dutyOptions"
              :disabled="busy"
            />
          </div>

          <div class="outbound-loan-approval-panel__field">
            <label class="outbound-loan-approval-panel__label">
              审批意见（同意时选填，默认“同意”；驳回或退回时可在确认弹窗中填写）
            </label>
            <t-textarea
              v-model="form.reason"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="请填写审批意见或驳回原因"
              :disabled="busy"
            />
          </div>

          <p
            v-if="requiresSelfPassword"
            class="outbound-loan-approval-panel__self-review-hint"
            data-testid="outbound-loan-self-review-hint"
          >
            本单涉及本人自审，点击下方按钮后将填写自审原因并核验登录密码
          </p>

          <div class="outbound-loan-approval-panel__actions">
            <JgActionButton
              v-if="requiresSelfPassword"
              theme="primary"
              :loading="busy"
              :disabled="busy"
              data-testid="outbound-loan-self-review-approve-btn"
              @click="openSelfReviewApproveDialog"
            >
              {{ resolvedApproveButtonLabel }}
            </JgActionButton>
            <t-popconfirm
              v-else
              :visible="approvePopconfirmVisible"
              content="确认同意通过本审批职责并留存本人手写签名？"
              :confirm-btn="{ content: '确认通过', loading: busy }"
              @visible-change="handleApprovePopconfirmVisibleChange"
              @confirm="submitApprove"
              @cancel="approvePopconfirmVisible = false"
            >
              <JgActionButton
                theme="primary"
                :loading="busy"
                :disabled="busy"
              >
                {{ resolvedApproveButtonLabel }}
              </JgActionButton>
            </t-popconfirm>

            <JgActionButton
              v-if="canReturnToPrevious"
              theme="warning"
              variant="outline"
              :disabled="busy"
              @click="openReturnToPreviousDialog"
            >
              退回上一节点
            </JgActionButton>

            <JgActionButton
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openRejectDialog"
            >
              {{ rejectLabel }}
            </JgActionButton>

            <JgActionButton
              v-if="canWithdraw"
              theme="warning"
              variant="outline"
              :disabled="busy"
              @click="openWithdrawDialog"
            >
              {{ withdrawLabel }}
            </JgActionButton>
          </div>
        </template>

        <div
          v-else-if="canWithdraw"
          class="outbound-loan-approval-panel__actions"
        >
          <JgActionButton
            theme="warning"
            variant="outline"
            :disabled="busy"
            @click="openWithdrawDialog"
          >
            {{ withdrawLabel }}
          </JgActionButton>
        </div>
      </div>
    </t-card>

    <ApprovalProgressPanel
      v-if="approvalInstanceId || businessId"
      :instance-id="approvalInstanceId || undefined"
      :business-type="approvalInstanceId ? undefined : businessType"
      :business-id="approvalInstanceId ? undefined : businessId"
      :refresh-key="refreshKey"
      @loaded="latestApprovalFlow = $event"
    />

    <JgSelfReviewConfirmDialog
      ref="selfReviewDialogRef"
      :visible="selfReviewDialogVisible"
      intent="approve"
      action-label="同意通过"
      :action-summary="selfReviewActionSummary"
      :quick-reasons="DEFAULT_SELF_REVIEW_QUICK_REASONS"
      v-model:self-review-reason="form.selfReviewReason"
      v-model:confirmation-password="form.confirmationPassword"
      :password-input-key="selfReviewPasswordInputKey"
      :busy="busy"
      :error="visibleServerError"
      :error-code="errorCode"
      :reason-error="selfReviewReasonError"
      :password-error="selfReviewPasswordError"
      @update:visible="handleSelfReviewDialogVisibleChange"
      @confirm="confirmSelfReviewApprove"
      @cancel="cancelSelfReviewApprove"
    />

    <t-dialog
      attach="body"
      :visible="returnToPreviousDialogVisible"
      header="确认退回上一审批节点重审"
      :confirm-btn="{ content: '确认退回上一节点', theme: 'warning', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      :close-btn="!busy"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @update:visible="handleReturnToPreviousDialogVisibleChange"
      @confirm="submitReturnToPrevious"
    >
      <div
        class="outbound-loan-approval-panel__dialog"
        @compositionstart="returnImeGuard.onCompositionStart()"
        @compositionend="returnImeGuard.onCompositionEnd()"
      >
        <t-alert
          v-if="dialogAlertMessage"
          theme="error"
          :message="dialogAlertMessage"
        />
        <p>退回后将交由上一审批节点重新核对，不退回草稿，请填写退回原因。</p>
        <t-textarea
          v-model="dialogReasonDraft"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :disabled="busy"
          placeholder="请输入退回上一节点原因（必填）"
        />
        <t-input
          v-if="requiresSelfPassword"
          :key="dialogPasswordInputKey"
          v-model="form.confirmationPassword"
          type="password"
          size="large"
          autocomplete="current-password"
          :clearable="false"
          :disabled="busy"
          placeholder="本人单据自审操作请输入当前登录密码二次确认"
          @enter="handleReturnPasswordEnter"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      :visible="rejectDialogVisible"
      header="确认驳回审批"
      :confirm-btn="{ content: '确认驳回', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      :close-btn="!busy"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @update:visible="handleRejectDialogVisibleChange"
      @confirm="submitReject"
    >
      <div
        class="outbound-loan-approval-panel__dialog"
        @compositionstart="rejectImeGuard.onCompositionStart()"
        @compositionend="rejectImeGuard.onCompositionEnd()"
      >
        <t-alert
          v-if="dialogAlertMessage"
          theme="error"
          :message="dialogAlertMessage"
        />
        <p>驳回后本轮审批将立即终止，请确认驳回原因准确清晰。</p>
        <t-textarea
          v-model="dialogReasonDraft"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :disabled="busy"
          placeholder="请输入驳回原因（必填）"
        />
        <t-input
          v-if="requiresSelfPassword"
          :key="dialogPasswordInputKey"
          v-model="form.confirmationPassword"
          type="password"
          size="large"
          autocomplete="current-password"
          :clearable="false"
          :disabled="busy"
          placeholder="本人单据自审操作请输入当前登录密码二次确认"
          @enter="handleRejectPasswordEnter"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      :visible="withdrawDialogVisible"
      header="确认撤回审批申请"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      :close-btn="!busy"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @update:visible="handleWithdrawDialogVisibleChange"
      @confirm="submitWithdraw"
    >
      <div class="outbound-loan-approval-panel__dialog">
        <t-alert
          v-if="dialogAlertMessage"
          theme="error"
          :message="dialogAlertMessage"
        />
        <p>撤回后将终止本轮审批，单据自动退回「草稿」状态，您可修改内容后重新发起审批或放弃申请。</p>
        <t-textarea
          v-model="form.withdrawReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :disabled="busy"
          placeholder="撤回原因（选填）"
        />
      </div>
    </t-dialog>
  </section>
</template>

<style scoped>
.outbound-loan-approval-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
  scroll-margin-top: var(--jg-layout-header-height);
}

.outbound-loan-approval-panel__body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-approval-panel__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.outbound-loan-approval-panel__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-approval-panel__self-review-hint {
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-warning-soft);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-warning);
  border-radius: var(--jg-radius-control);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.outbound-loan-approval-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.outbound-loan-approval-panel__dialog {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-approval-panel__dialog p {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}
</style>
