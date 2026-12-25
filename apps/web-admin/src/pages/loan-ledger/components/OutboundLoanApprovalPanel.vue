<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { RoleKey } from "@jiangkong/shared-domain";
import type { ApprovalProgress } from "../../../api/approval-progress.api";
import type { OutboundLoanApprovalDuty } from "../../../api/outbound-loan.api";
import ApprovalProgressPanel from "../../../components/ApprovalProgressPanel.vue";
import ApprovalSelfReviewFields from "../../../components/ApprovalSelfReviewFields.vue";
import JgActionButton from "../../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import { formatOutboundLoanRoleLabel } from "./OutboundLoanFormHelpers";

export interface OutboundLoanApprovalSubmitPayload {
  action: "approve" | "reject" | "return_to_previous" | "withdraw";
  nodeIndex?: number;
  reason?: string;
  confirmationPassword?: string;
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
    approveLabel?: string;
    rejectLabel?: string;
    withdrawLabel?: string;
  }>(),
  {
    approvalInstanceId: null,
    refreshKey: "",
    busy: false,
    error: "",
    approveLabel: "同意通过（使用本人手写签名）",
    rejectLabel: "驳回",
    withdrawLabel: "撤回申请"
  }
);

const emit = defineEmits<{
  submit: [payload: OutboundLoanApprovalSubmitPayload];
}>();

const selectedNodeIndex = ref<number | undefined>(undefined);
const localError = ref("");
const withdrawDialogVisible = ref(false);
const rejectDialogVisible = ref(false);
const returnToPreviousDialogVisible = ref(false);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const canReturnToPrevious = computed(() => Boolean(latestApprovalFlow.value?.canReturnToPrevious));

const form = reactive({
  reason: "",
  selfReviewReason: "",
  confirmationPassword: "",
  withdrawReason: ""
});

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
const combinedError = computed(() => localError.value || props.error);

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
}

function resetPanelState(options: { clearFlow?: boolean } = {}) {
  form.reason = "";
  form.selfReviewReason = "";
  form.confirmationPassword = "";
  form.withdrawReason = "";
  localError.value = "";
  withdrawDialogVisible.value = false;
  rejectDialogVisible.value = false;
  returnToPreviousDialogVisible.value = false;
  selectedNodeIndex.value = props.approvalDuties[0]?.nodeIndex;
  if (options.clearFlow) {
    latestApprovalFlow.value = null;
  }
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

defineExpose({
  reset: () => resetPanelState({ clearFlow: true })
});

function submitApprove() {
  localError.value = "";
  const effectiveReason = requiresSelfPassword.value
    ? form.selfReviewReason.trim() || form.reason.trim()
    : form.reason.trim() || "同意";

  if (requiresSelfPassword.value) {
    if (!form.selfReviewReason.trim()) {
      localError.value = "当前审批为您本人单据自审，请填写独立的自审原因";
      return;
    }
    if (!form.confirmationPassword.trim()) {
      localError.value = "本人单据自审必须输入当前登录密码二次确认";
      return;
    }
  }

  const password = requiresSelfPassword.value ? form.confirmationPassword : undefined;
  clearSecrets();

  emit("submit", {
    action: "approve",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason: effectiveReason,
    ...(password ? { confirmationPassword: password } : {})
  });
}

function openRejectDialog() {
  localError.value = "";
  rejectDialogVisible.value = true;
}

function submitReject() {
  localError.value = "";
  const reason = form.reason.trim();
  if (!reason) {
    localError.value = "驳回时必须填写驳回原因";
    return;
  }
  if (requiresSelfPassword.value && !form.confirmationPassword.trim()) {
    localError.value = "本人单据自审操作必须输入当前登录密码二次确认";
    return;
  }
  const password = requiresSelfPassword.value ? form.confirmationPassword : undefined;
  clearSecrets();
  rejectDialogVisible.value = false;

  emit("submit", {
    action: "reject",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason,
    ...(password ? { confirmationPassword: password } : {})
  });
}

function openReturnToPreviousDialog() {
  localError.value = "";
  returnToPreviousDialogVisible.value = true;
}

function submitReturnToPrevious() {
  localError.value = "";
  const reason = form.reason.trim();
  if (!reason) {
    localError.value = "退回上一审批节点时必须填写原因";
    return;
  }
  if (requiresSelfPassword.value && !form.confirmationPassword.trim()) {
    localError.value = "本人单据自审操作必须输入当前登录密码二次确认";
    return;
  }
  const password = requiresSelfPassword.value ? form.confirmationPassword : undefined;
  clearSecrets();
  returnToPreviousDialogVisible.value = false;

  emit("submit", {
    action: "return_to_previous",
    nodeIndex: activeDuty.value?.nodeIndex,
    reason,
    ...(password ? { confirmationPassword: password } : {})
  });
}

function openWithdrawDialog() {
  localError.value = "";
  form.withdrawReason = "";
  withdrawDialogVisible.value = true;
}

function submitWithdraw() {
  localError.value = "";
  const reason = form.withdrawReason.trim();
  withdrawDialogVisible.value = false;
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

          <ApprovalSelfReviewFields
            v-model:self-review-reason="form.selfReviewReason"
            v-model:confirmation-password="form.confirmationPassword"
            :required="requiresSelfPassword"
          />

          <div class="outbound-loan-approval-panel__field">
            <label class="outbound-loan-approval-panel__label">
              审批意见（同意时选填，默认“同意”；驳回时必填）
            </label>
            <t-textarea
              v-model="form.reason"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="请填写审批意见或驳回原因"
              :disabled="busy"
            />
          </div>

          <div class="outbound-loan-approval-panel__actions">
            <t-popconfirm
              content="确认同意通过本审批职责并留存本人手写签名？"
              :confirm-btn="{ content: '确认通过', loading: busy }"
              @confirm="submitApprove"
            >
              <JgActionButton
                theme="primary"
                :loading="busy"
                :disabled="busy"
              >
                {{ approveLabel }}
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

    <t-dialog
      attach="body"
      v-model:visible="returnToPreviousDialogVisible"
      header="确认退回上一审批节点重审"
      :confirm-btn="{ content: '确认退回上一节点', theme: 'warning', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReturnToPrevious"
      @closed="() => { if (!returnToPreviousDialogVisible) { form.reason = ''; clearSecrets(); localError = ''; } }"
    >
      <div class="outbound-loan-approval-panel__dialog">
        <t-alert
          v-if="localError"
          theme="error"
          :message="localError"
        />
        <p>退回后将交由上一审批节点重新核对，不退回草稿，请填写退回原因。</p>
        <t-textarea
          v-model="form.reason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请输入退回上一节点原因（必填）"
        />
        <t-input
          v-if="requiresSelfPassword"
          v-model="form.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="本人单据自审操作请输入当前登录密码二次确认"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="rejectDialogVisible"
      header="确认驳回审批"
      :confirm-btn="{ content: '确认驳回', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReject"
      @closed="() => { if (!rejectDialogVisible) { form.reason = ''; clearSecrets(); localError = ''; } }"
    >
      <div class="outbound-loan-approval-panel__dialog">
        <t-alert
          v-if="localError"
          theme="error"
          :message="localError"
        />
        <p>驳回后本轮审批将立即终止，请确认驳回原因准确清晰。</p>
        <t-textarea
          v-model="form.reason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请输入驳回原因（必填）"
        />
        <t-input
          v-if="requiresSelfPassword"
          v-model="form.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="本人单据自审操作请输入当前登录密码二次确认"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="withdrawDialogVisible"
      header="确认撤回审批申请"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitWithdraw"
      @closed="() => { if (!withdrawDialogVisible) { form.withdrawReason = ''; localError = ''; } }"
    >
      <div class="outbound-loan-approval-panel__dialog">
        <t-alert
          v-if="localError"
          theme="error"
          :message="localError"
        />
        <p>撤回后将终止本轮审批，单据自动退回「草稿」状态，您可修改内容后重新发起审批或放弃申请。</p>
        <t-textarea
          v-model="form.withdrawReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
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
