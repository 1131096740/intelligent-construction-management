<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, reactive, ref, watch } from "vue";
import { extractApiErrorCode, formatUnknownApiError } from "../../../api/error-message";
import { useAuthStore } from "../../../auth/auth.store";
import { useContinuousApprovalStore } from "../../../stores/continuous-approval.store";
import {
  abandonPaymentCorrection,
  confirmPaymentCorrection,
  fetchPaymentCorrections,
  fetchPaymentRefundCapability,
  recordPaymentRefund,
  rejectPaymentCorrection,
  requestPaymentCorrection,
  resubmitPaymentCorrection,
  updatePaymentCorrectionDraft,
  withdrawPaymentCorrection,
  type PaymentExecutionCorrectionItem,
  type PaymentRefundCapability,
  type PaymentRefundCapabilityExecution
} from "../../../api/payment-financial.api";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../../components/ApprovalWithdrawDialog.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../../components/sensitive-action-dialog.config";
import { formatBeijingDate, formatBeijingDateTime } from "../../../lib/date-display";
import {
  buildCorrectionImpactPreview,
  centsToPlainYuanInput,
  correctionStatusLabel,
  correctionStatusTheme,
  formatCentsDisplay,
  formatSignedCentsDelta,
  validateCorrectionRequestInput,
  validateRefundInput
} from "../../../lib/payment-financial.helpers";

const props = withDefaults(
  defineProps<{
    paymentId: string;
    paymentCode?: string;
    highlightCorrectionId?: string;
    refreshKey?: string;
  }>(),
  {
    paymentCode: "",
    highlightCorrectionId: "",
    refreshKey: ""
  }
);

const emit = defineEmits<{
  mutated: [];
  correctionReviewed: [payload: { decision: "confirm" | "reject"; correctionId: string }];
}>();

const loading = ref(false);
const loadError = ref("");
const actionFeedback = ref<{ tone: "success" | "error"; message: string } | null>(null);
const capability = ref<PaymentRefundCapability | null>(null);
const corrections = ref<PaymentExecutionCorrectionItem[]>([]);
let loadSequence = 0;

// Correction request / draft edit dialog state
const requestDialogVisible = ref(false);
const requestTarget = ref<PaymentRefundCapabilityExecution | null>(null);
const editingDraftCorrection = ref<PaymentExecutionCorrectionItem | null>(null);
const requestBusy = ref(false);
const requestError = ref("");
const requestInitialAmountYuan = ref("");
const requestInitialPaidAt = ref("");
const requestDirty = ref(false);
const requestForm = reactive({
  correctedAmountYuan: "",
  correctedPaidAt: "",
  correctionReason: "",
  idempotencyKey: ""
});

// Initiator withdraw / abandon draft dialog state
const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<PaymentExecutionCorrectionItem | null>(null);
const withdrawBusy = ref(false);
const withdrawError = ref("");
const abandonDialogVisible = ref(false);
const abandonTarget = ref<PaymentExecutionCorrectionItem | null>(null);
const abandonBusy = ref(false);
const abandonError = ref("");
const abandonReason = ref("");

// Director confirmation dialog state
const confirmDialogVisible = ref(false);
const confirmTarget = ref<PaymentExecutionCorrectionItem | null>(null);
const confirmBusy = ref(false);
const confirmError = ref("");
const confirmErrorCode = ref<string | null>(null);
const confirmReviewNote = ref("");
const confirmIdempotencyKey = ref("");

function getCurrentReviewerUserId(): string {
  try {
    return useAuthStore().user?.id ?? "";
  } catch {
    return "";
  }
}

function isExecutorSelfReviewOnly(item: PaymentExecutionCorrectionItem | null | undefined): boolean {
  if (!item?.requiresSelfReview) return false;
  const currentUserId = getCurrentReviewerUserId();
  if (!currentUserId) return false;
  const executedByUserId =
    item.executedByUserId || executionById.value.get(item.executionId)?.executedByUserId || "";
  return Boolean(
    executedByUserId &&
      executedByUserId === currentUserId &&
      item.requestedByUserId !== currentUserId
  );
}

function buildSelfReviewConfirmationNotice(item: PaymentExecutionCorrectionItem | null | undefined): string {
  if (!item?.requiresSelfReview) return "";
  if (isExecutorSelfReviewOnly(item)) {
    return "原实付记录由您经办，按内控规定，复核本人经办实付的更正/退款须说明自审原因并验证当前登录密码。";
  }
  const currentUserId = getCurrentReviewerUserId();
  const executedByUserId =
    item.executedByUserId || executionById.value.get(item.executionId)?.executedByUserId || "";
  if (currentUserId && executedByUserId === currentUserId && item.requestedByUserId === currentUserId) {
    return "原实付记录与本条更正申请均由您本人经办，按内控规定，复核确认须说明自审原因并验证当前登录密码。";
  }
  if (currentUserId && item.requestedByUserId === currentUserId) {
    return "本条实付更正申请由您本人发起，按内控规定，本人复核确认须说明自审原因并验证当前登录密码。";
  }
  return "本条实付更正涉及本人自审，按内控规定须说明自审原因并验证当前登录密码。";
}

// Director rejection dialog state
const rejectDialogVisible = ref(false);
const rejectTarget = ref<PaymentExecutionCorrectionItem | null>(null);
const rejectBusy = ref(false);
const rejectError = ref("");
const rejectReason = ref("");
const rejectIdempotencyKey = ref("");

// Refund dialog state
const refundDialogVisible = ref(false);
const refundTarget = ref<PaymentRefundCapabilityExecution | null>(null);
const refundBusy = ref(false);
const refundError = ref("");
const refundForm = reactive({
  amountYuan: "",
  receivedAt: chinaDateOnly(),
  accountId: "",
  evidenceReference: "",
  reason: "",
  idempotencyKey: ""
});

const pendingCorrections = computed(() =>
  corrections.value.filter((item) => item.status === "pending_confirm")
);

const draftCorrections = computed(() =>
  corrections.value.filter((item) => item.status === "draft")
);

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const target = withdrawTarget.value;
  if (!target) return [];
  return [
    { label: "付款单号", value: target.code || props.paymentCode || target.paymentId },
    { label: "原有效金额 / 日期", value: `${formatCentsDisplay(target.originalAmountCents)}（${target.originalPaidAt}）` },
    { label: "拟更正金额 / 日期", value: `${formatCentsDisplay(target.correctedAmountCents)}（${target.correctedPaidAt}）`, emphasis: true },
    { label: "更正原因", value: target.correctionReason }
  ];
});

const executionById = computed(
  () => new Map((capability.value?.executions ?? []).map((exec) => [exec.executionId, exec]))
);

const hasVisibleContent = computed(() => {
  if (loading.value || loadError.value) return true;
  if (!capability.value) return false;
  return capability.value.executions.length > 0 || corrections.value.length > 0;
});

const isReadOnlyViewer = computed(() => {
  if (!capability.value) return true;
  return (
    !capability.value.canCorrect &&
    !capability.value.canRefund &&
    !capability.value.canConfirmCorrection
  );
});

const requestChanged = computed(() =>
  requestForm.correctedAmountYuan.trim() !== requestInitialAmountYuan.value.trim() ||
  requestForm.correctedPaidAt.trim() !== requestInitialPaidAt.value.trim()
);

const requestImpactPreview = computed(() => {
  if (!requestTarget.value || !requestChanged.value) return null;
  return buildCorrectionImpactPreview(
    requestTarget.value,
    requestForm.correctedAmountYuan,
    requestForm.correctedPaidAt
  );
});

const refundAccountSelectOptions = computed(() =>
  (capability.value?.refundAccounts ?? []).map((acc) => ({
    value: acc.accountId,
    label: acc.eligible ? acc.name : `${acc.name}（${acc.blockedReason || "暂不可用"}）`,
    disabled: !acc.eligible
  }))
);

const confirmDialogFacts = computed<SensitiveActionFact[]>(() => {
  const target = confirmTarget.value;
  if (!target) return [];
  const exec = executionById.value.get(target.executionId);
  const delta = BigInt(target.amountDeltaCents);
  const facts: SensitiveActionFact[] = [
    { label: "付款单号", value: target.code || props.paymentCode || target.paymentId },
    { label: "原有效金额 / 日期", value: `${formatCentsDisplay(target.originalAmountCents)}（${target.originalPaidAt}）` },
    {
      label: "更正后金额 / 日期",
      value: `${formatCentsDisplay(target.correctedAmountCents)}（${target.correctedPaidAt}）`,
      emphasis: true
    },
    { label: "本次金额变动", value: formatSignedCentsDelta(delta), emphasis: delta !== 0n },
    ...(target.executedByName || exec?.executedByName
      ? [{ label: "原实付经办人", value: target.executedByName || exec?.executedByName || "" }]
      : []),
    { label: "更正发起人", value: target.requestedByName || "经办人" },
    { label: "更正原因", value: target.correctionReason }
  ];
  if (target.fundingAccountName) {
    facts.push({
      label: "原付款资金账户",
      value:
        target.openingTreatment === "included"
          ? `${target.fundingAccountName}（已含期初，不动当前余额）`
          : target.fundingAccountName
    });
  }
  if (exec?.outboundLoanOffset && delta !== 0n) {
    facts.push({
      label: "关联对外出借抵扣",
      value: `将自动冲销 ${formatCentsDisplay(exec.outboundLoanOffset.offsetAmountCents)}（${exec.outboundLoanOffset.borrowerName}）`,
      emphasis: true
    });
  }
  return facts;
});

const confirmDialogDescription = computed(() => {
  const target = confirmTarget.value;
  if (!target) return "确认后将追加生效更正记录并重算付款净已付，原实付记录保留。";
  const selfReviewPrefix = buildSelfReviewConfirmationNotice(target);
  let impactMessage =
    "确认后将按差额同步回补或补扣原资金账户余额，并重算付款单与结算单净已付，原实付记录完整保留。";
  if (target.openingTreatment === "included") {
    impactMessage =
      "确认后将更新付款单、结算单及经营账对外支付依据；因原实付已含期初余额，不会变动当前资金账户余额。";
  } else {
    const exec = executionById.value.get(target.executionId);
    if (exec?.outboundLoanOffset && BigInt(target.amountDeltaCents) !== 0n) {
      impactMessage =
        "确认后将同事务自动冲销原对外出借抵扣及跨公司往来，并按更正后金额与原现金打款的差额重算资金账户余额，原实付记录保留。";
    }
  }
  return selfReviewPrefix ? `${selfReviewPrefix}${impactMessage}` : impactMessage;
});

async function loadData() {
  const targetId = props.paymentId.trim();
  if (!targetId) return;
  const seq = ++loadSequence;
  loading.value = true;
  loadError.value = "";
  try {
    const capResult = await fetchPaymentRefundCapability(targetId);
    const corrResult = await fetchPaymentCorrections(targetId);
    if (seq !== loadSequence) return;
    capability.value = capResult;
    corrections.value = corrResult.items;
    if (props.highlightCorrectionId) {
      await nextTick();
      const el = document.getElementById(`payment-correction-${props.highlightCorrectionId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  } catch (cause) {
    if (seq !== loadSequence) return;
    loadError.value = formatUnknownApiError(cause, "读取实付更正与退款资料失败，请稍后重试");
  } finally {
    if (seq === loadSequence) loading.value = false;
  }
}

watch(
  () => [props.paymentId, props.refreshKey, props.highlightCorrectionId],
  () => {
    void loadData();
  },
  { immediate: true }
);

function openRequestDialog(execution: PaymentRefundCapabilityExecution) {
  const initialAmount = centsToPlainYuanInput(execution.effectiveAmountCents);
  editingDraftCorrection.value = null;
  requestTarget.value = execution;
  requestInitialAmountYuan.value = initialAmount;
  requestInitialPaidAt.value = execution.effectivePaidAt;
  requestDirty.value = false;
  requestForm.correctedAmountYuan = initialAmount;
  requestForm.correctedPaidAt = execution.effectivePaidAt;
  requestForm.correctionReason = "";
  requestForm.idempotencyKey = crypto.randomUUID();
  requestError.value = "";
  requestDialogVisible.value = true;
}

function openDraftEditDialog(item: PaymentExecutionCorrectionItem) {
  const exec = executionById.value.get(item.executionId);
  if (!exec) return;
  editingDraftCorrection.value = item;
  requestTarget.value = exec;
  requestInitialAmountYuan.value = centsToPlainYuanInput(exec.effectiveAmountCents);
  requestInitialPaidAt.value = exec.effectivePaidAt;
  requestDirty.value = true;
  requestForm.correctedAmountYuan = centsToPlainYuanInput(item.correctedAmountCents);
  requestForm.correctedPaidAt = item.correctedPaidAt;
  requestForm.correctionReason = item.correctionReason;
  requestForm.idempotencyKey = crypto.randomUUID();
  requestError.value = "";
  requestDialogVisible.value = true;
}

function openWithdrawDialog(item: PaymentExecutionCorrectionItem) {
  withdrawTarget.value = item;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawPaymentCorrectionWithCapability(
  correctionId: string,
  payload: Parameters<typeof withdrawPaymentCorrection>[1]
) {
  const correctionList = await fetchPaymentCorrections(props.paymentId);
  const correctionCapability = correctionList.items.find((item) => item.correctionId === correctionId);
  const operationAllowed = Boolean(correctionCapability?.canWithdraw);
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回该实付更正");
  return withdrawPaymentCorrection(correctionId, payload);
}

async function updatePaymentCorrectionDraftWithCapability(
  correctionId: string,
  payload: Parameters<typeof updatePaymentCorrectionDraft>[1]
) {
  const correctionList = await fetchPaymentCorrections(props.paymentId);
  const correctionCapability = correctionList.items.find((item) => item.correctionId === correctionId);
  const operationAllowed = Boolean(correctionCapability?.canEditDraft);
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权编辑该实付更正草稿");
  return updatePaymentCorrectionDraft(correctionId, payload);
}

async function resubmitPaymentCorrectionWithCapability(
  correctionId: string,
  payload: Parameters<typeof resubmitPaymentCorrection>[1]
) {
  const correctionList = await fetchPaymentCorrections(props.paymentId);
  const correctionCapability = correctionList.items.find((item) => item.correctionId === correctionId);
  const operationAllowed = Boolean(correctionCapability?.canResubmit);
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交该实付更正");
  return resubmitPaymentCorrection(correctionId, payload);
}

async function abandonPaymentCorrectionWithCapability(
  correctionId: string,
  payload: Parameters<typeof abandonPaymentCorrection>[1]
) {
  const correctionList = await fetchPaymentCorrections(props.paymentId);
  const correctionCapability = correctionList.items.find((item) => item.correctionId === correctionId);
  const operationAllowed = Boolean(correctionCapability?.canAbandon);
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃该实付更正草稿");
  return abandonPaymentCorrection(correctionId, payload);
}

async function submitWithdrawCorrection(reasonText: string) {
  const target = withdrawTarget.value;
  if (!target) return;
  withdrawBusy.value = true;
  withdrawError.value = "";
  try {
    await withdrawPaymentCorrectionWithCapability(target.correctionId, reasonText.trim() ? { reason: reasonText.trim() } : {});
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    actionFeedback.value = {
      tone: "success",
      message: "已撤回实付更正至草稿状态，您可继续编辑重提或放弃。"
    };
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await loadData();
    emit("mutated");
  } catch (cause) {
    withdrawError.value = formatUnknownApiError(cause, "撤回实付更正失败，请刷新后重试");
  } finally {
    withdrawBusy.value = false;
  }
}

async function saveDraftCorrectionOnly() {
  const draft = editingDraftCorrection.value;
  const payload = requestPayload.value;
  if (!draft || !payload) return;
  requestBusy.value = true;
  requestError.value = "";
  try {
    await updatePaymentCorrectionDraftWithCapability(draft.correctionId, {
      correctedAmountCents: payload.correctedAmountCents,
      correctedPaidAt: payload.correctedPaidAt,
      correctionReason: payload.correctionReason
    });
    requestDialogVisible.value = false;
    editingDraftCorrection.value = null;
    actionFeedback.value = {
      tone: "success",
      message: "实付更正草稿已保存。"
    };
    await loadData();
    emit("mutated");
  } catch (cause) {
    requestError.value = formatUnknownApiError(cause, "保存草稿失败，请核对填写后重试");
  } finally {
    requestBusy.value = false;
  }
}

async function resubmitDraftCorrection() {
  const draft = editingDraftCorrection.value;
  const payload = requestPayload.value;
  if (!draft || !payload) return;
  requestBusy.value = true;
  requestError.value = "";
  try {
    await resubmitPaymentCorrectionWithCapability(draft.correctionId, {
      correctedAmountCents: payload.correctedAmountCents,
      correctedPaidAt: payload.correctedPaidAt,
      correctionReason: payload.correctionReason
    });
    requestDialogVisible.value = false;
    editingDraftCorrection.value = null;
    actionFeedback.value = {
      tone: "success",
      message: "实付更正草稿已重新提交财务主管复核。"
    };
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await loadData();
    emit("mutated");
  } catch (cause) {
    requestError.value = formatUnknownApiError(cause, "重新提交实付更正失败，请核对填写后重试");
  } finally {
    requestBusy.value = false;
  }
}

function openAbandonDialog(item: PaymentExecutionCorrectionItem) {
  abandonTarget.value = item;
  abandonReason.value = "";
  abandonError.value = "";
  abandonDialogVisible.value = true;
}

async function submitAbandonCorrection() {
  const target = abandonTarget.value;
  if (!target) return;
  abandonBusy.value = true;
  abandonError.value = "";
  try {
    await abandonPaymentCorrectionWithCapability(target.correctionId, abandonReason.value.trim() ? { reason: abandonReason.value.trim() } : {});
    abandonDialogVisible.value = false;
    abandonTarget.value = null;
    actionFeedback.value = {
      tone: "success",
      message: "实付更正草稿已放弃，原实付记录保持不变。"
    };
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await loadData();
    emit("mutated");
  } catch (cause) {
    abandonError.value = formatUnknownApiError(cause, "放弃草稿失败，请稍后重试");
  } finally {
    abandonBusy.value = false;
  }
}

watch(
  () => [requestForm.correctedAmountYuan, requestForm.correctedPaidAt, requestForm.correctionReason],
  () => {
    if (!requestDialogVisible.value) return;
    if (
      requestForm.correctedAmountYuan.trim() !== requestInitialAmountYuan.value.trim() ||
      requestForm.correctedPaidAt.trim() !== requestInitialPaidAt.value.trim() ||
      requestForm.correctionReason.trim().length > 0
    ) {
      requestDirty.value = true;
    }
  }
);

const requestValidation = computed(() => {
  const target = requestTarget.value;
  if (!target) {
    return { ok: false as const, error: "请选择要更正的实付记录" };
  }
  return validateCorrectionRequestInput({
    execution: target,
    correctedAmountYuan: requestForm.correctedAmountYuan,
    correctedPaidAt: requestForm.correctedPaidAt,
    correctionReason: requestForm.correctionReason
  });
});

const requestPayload = computed(() =>
  requestValidation.value.ok ? requestValidation.value : null
);

function submitCorrectionRequest() {
  const target = requestTarget.value!;
  const payload = requestPayload.value!;
  requestBusy.value = true;
  requestError.value = "";
  const request = requestPaymentCorrection(props.paymentId, target.executionId, {
    correctedAmountCents: payload.correctedAmountCents,
    correctedPaidAt: payload.correctedPaidAt,
    correctionReason: payload.correctionReason,
    idempotencyKey: requestForm.idempotencyKey
  });
  return request
    .then(async () => {
      requestDialogVisible.value = false;
      actionFeedback.value = {
        tone: "success",
        message: "已提交实付更正申请，等待财务主管复核确认后生效。"
      };
      await loadData();
      emit("mutated");
    })
    .catch((cause) => {
      requestError.value = formatUnknownApiError(cause, "提交实付更正失败，请核对填写后重试");
    })
    .finally(() => {
      requestBusy.value = false;
    });
}

function openConfirmDialog(item: PaymentExecutionCorrectionItem) {
  confirmTarget.value = item;
  confirmReviewNote.value = "";
  confirmError.value = "";
  confirmErrorCode.value = null;
  confirmIdempotencyKey.value = crypto.randomUUID();
  confirmDialogVisible.value = true;
}

function submitConfirmCorrection(values: { reason: string; password: string }) {
  const target = confirmTarget.value!;
  confirmBusy.value = true;
  confirmError.value = "";
  confirmErrorCode.value = null;
  const request = confirmPaymentCorrection(target.correctionId, {
    confirmationPassword: values.password,
    idempotencyKey: confirmIdempotencyKey.value,
    selfReviewReason: values.reason.trim(),
    reviewNote: confirmReviewNote.value.trim()
  });
  return request
    .then(async () => {
      confirmDialogVisible.value = false;
      actionFeedback.value = {
        tone: "success",
        message: "实付更正已确认生效，付款净已付与相关台账已同步更新。"
      };
      await loadData();
      emit("mutated");
      emit("correctionReviewed", { decision: "confirm", correctionId: target.correctionId });
    })
    .catch(async (cause) => {
      let stolenHandled = false;
      try {
        const result = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(cause, {
          action: "confirm_correction",
          businessType: "payment_execution_correction",
          businessId: target.correctionId
        });
        if (result.handledAsStolen) {
          stolenHandled = true;
          confirmDialogVisible.value = false;
          confirmError.value = "";
          confirmErrorCode.value = null;
        }
      } catch {
        // Ignore when continuous approval store is unavailable in isolated unit tests.
      }
      if (!stolenHandled) {
        confirmError.value = formatUnknownApiError(cause, "确认实付更正失败，请核对密码及资金状态后重试");
        confirmErrorCode.value = extractApiErrorCode(cause);
      }
    })
    .finally(() => {
      confirmBusy.value = false;
    });
}

function openRejectDialog(item: PaymentExecutionCorrectionItem) {
  rejectTarget.value = item;
  rejectReason.value = "";
  rejectError.value = "";
  rejectIdempotencyKey.value = crypto.randomUUID();
  rejectDialogVisible.value = true;
}

function submitRejectCorrection() {
  const target = rejectTarget.value!;
  rejectBusy.value = true;
  rejectError.value = "";
  const request = rejectPaymentCorrection(target.correctionId, {
    rejectionReason: rejectReason.value.trim(),
    idempotencyKey: rejectIdempotencyKey.value
  });
  return request
    .then(async () => {
      rejectDialogVisible.value = false;
      actionFeedback.value = {
        tone: "success",
        message: "已驳回该条实付更正申请，该笔实付现可重新发起正确的更正。"
      };
      await loadData();
      emit("mutated");
      emit("correctionReviewed", { decision: "reject", correctionId: target.correctionId });
    })
    .catch(async (cause) => {
      let stolenHandled = false;
      try {
        const result = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(cause, {
          action: "reject_correction",
          businessType: "payment_execution_correction",
          businessId: target.correctionId
        });
        if (result.handledAsStolen) {
          stolenHandled = true;
          rejectDialogVisible.value = false;
          rejectError.value = "";
        }
      } catch {
        // Ignore when continuous approval store is unavailable in isolated unit tests.
      }
      if (!stolenHandled) {
        rejectError.value = formatUnknownApiError(cause, "驳回实付更正失败，请稍后重试");
      }
    })
    .finally(() => {
      rejectBusy.value = false;
    });
}

function openRefundDialog(execution: PaymentRefundCapabilityExecution) {
  refundTarget.value = execution;
  const eligibleAccounts = (capability.value?.refundAccounts ?? []).filter((acc) => acc.eligible);
  const defaultAccount =
    eligibleAccounts.find((acc) => acc.accountId === execution.fundingAccountId) ??
    eligibleAccounts[0] ??
    null;
  refundForm.amountYuan = "";
  refundForm.receivedAt = chinaDateOnly();
  refundForm.accountId = defaultAccount?.accountId ?? "";
  refundForm.evidenceReference = "";
  refundForm.reason = "";
  refundForm.idempotencyKey = crypto.randomUUID();
  refundError.value = "";
  refundDialogVisible.value = true;
}

const refundValidation = computed(() => {
  const target = refundTarget.value;
  if (!target) {
    return { ok: false as const, error: "请选择对应的实付记录" };
  }
  return validateRefundInput({
    execution: target,
    amountYuan: refundForm.amountYuan,
    receivedAt: refundForm.receivedAt,
    accountId: refundForm.accountId,
    reason: refundForm.reason
  });
});

const refundPayload = computed(() =>
  refundValidation.value.ok ? refundValidation.value : null
);

function submitRefund() {
  const target = refundTarget.value!;
  const payload = refundPayload.value!;
  refundBusy.value = true;
  refundError.value = "";
  const request = recordPaymentRefund(props.paymentId, target.executionId, {
    amountCents: payload.amountCents,
    receivedAt: payload.receivedAt,
    accountId: payload.accountId,
    reason: payload.reason,
    evidenceReference: refundForm.evidenceReference.trim(),
    idempotencyKey: refundForm.idempotencyKey
  });
  return request
    .then(async () => {
      refundDialogVisible.value = false;
      actionFeedback.value = {
        tone: "success",
        message: "实际退款已登记入账，收款资金账户余额与付款净已付已同步更新。"
      };
      await loadData();
      emit("mutated");
    })
    .catch((cause) => {
      refundError.value = formatUnknownApiError(cause, "登记实际退款失败，请核对后重试");
    })
    .finally(() => {
      refundBusy.value = false;
    });
}
</script>

<template>
  <section
    v-if="hasVisibleContent"
    class="content-panel payment-fin-panel"
    aria-label="已入账实付更正与退款管理"
  >
    <header class="payment-fin-panel__header">
      <div>
        <h2>已入账实付更正与退款</h2>
        <p>原实付记录永久保留；金额或日期更正须经财务主管密码复核生效，退款直接回补所选资金账户。</p>
      </div>
    </header>

    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />

    <t-alert
      v-if="actionFeedback"
      :theme="actionFeedback.tone === 'success' ? 'success' : 'error'"
      :message="actionFeedback.message"
      close
      @close="actionFeedback = null"
    />

    <template v-if="capability">
      <dl class="payment-fin-panel__summary">
        <div>
          <dt>批复金额</dt>
          <dd>{{ formatCentsDisplay(capability.approvedAmountCents) }}</dd>
        </div>
        <div>
          <dt>当前净已付</dt>
          <dd>{{ formatCentsDisplay(capability.netPaidCents) }}</dd>
        </div>
        <div>
          <dt>累计已退款</dt>
          <dd>{{ formatCentsDisplay(capability.refundedCents) }}</dd>
        </div>
        <div>
          <dt>待复核更正</dt>
          <dd>{{ pendingCorrections.length }} 笔</dd>
        </div>
      </dl>

      <!-- 待财务主管复核的实付更正 -->
      <section
        v-if="pendingCorrections.length"
        class="payment-fin-panel__block"
        aria-label="待复核的实付更正"
      >
        <h3>待财务主管复核的实付更正</h3>
        <article
          v-for="item in pendingCorrections"
          :id="`payment-correction-${item.correctionId}`"
          :key="item.correctionId"
          class="payment-fin-panel__pending-card"
          :class="{ 'is-highlighted': highlightCorrectionId === item.correctionId }"
        >
          <div class="payment-fin-panel__card-head">
            <div class="payment-fin-panel__card-title">
              <strong>
                {{ executionById.get(item.executionId)?.batchLabel || '实付记录' }}
              </strong>
              <t-tag
                size="small"
                theme="warning"
                variant="light"
              >
                待财务主管复核
              </t-tag>
              <t-tag
                v-if="item.requiresSelfReview"
                size="small"
                theme="danger"
                variant="light"
              >
                {{ isExecutorSelfReviewOnly(item) ? "本人经办实付自审（须填自审原因）" : "本人自审（须填自审原因）" }}
              </t-tag>
              <t-tag
                v-if="item.openingTreatment === 'included'"
                size="small"
                theme="default"
                variant="light"
              >
                期初已含（不动当前余额）
              </t-tag>
            </div>
            <div
              v-if="item.canConfirm || item.canReject || item.canWithdraw"
              class="payment-fin-panel__card-actions"
            >
              <t-button
                v-if="item.canConfirm"
                size="small"
                theme="primary"
                @click="openConfirmDialog(item)"
              >
                复核确认
              </t-button>
              <t-button
                v-if="item.canReject"
                size="small"
                theme="danger"
                variant="outline"
                @click="openRejectDialog(item)"
              >
                驳回退回
              </t-button>
              <t-button
                v-if="item.canWithdraw"
                size="small"
                theme="warning"
                variant="outline"
                @click="openWithdrawDialog(item)"
              >
                撤回至草稿
              </t-button>
            </div>
          </div>

          <div class="payment-fin-panel__meta-grid">
            <span>原有效实付：{{ formatCentsDisplay(item.originalAmountCents) }}（{{ item.originalPaidAt }}）</span>
            <span>
              更正为：<strong>{{ formatCentsDisplay(item.correctedAmountCents) }}</strong>（{{ item.correctedPaidAt }}）
            </span>
            <span>变动差额：<strong>{{ formatSignedCentsDelta(BigInt(item.amountDeltaCents)) }}</strong></span>
            <span>发起人：{{ item.requestedByName || '经办人' }}</span>
            <span v-if="item.fundingAccountName">资金账户：{{ item.fundingAccountName }}</span>
          </div>
          <p class="payment-fin-panel__reason">
            更正原因：{{ item.correctionReason }}
          </p>
        </article>
      </section>

      <!-- 草稿状态的实付更正 -->
      <section
        v-if="draftCorrections.length"
        class="payment-fin-panel__block"
        aria-label="草稿状态的实付更正"
      >
        <h3>草稿状态的实付更正</h3>
        <article
          v-for="item in draftCorrections"
          :id="`payment-correction-${item.correctionId}`"
          :key="`draft-${item.correctionId}`"
          class="payment-fin-panel__pending-card"
        >
          <div class="payment-fin-panel__card-head">
            <div class="payment-fin-panel__card-title">
              <strong>
                {{ executionById.get(item.executionId)?.batchLabel || '实付记录' }}
              </strong>
              <t-tag
                size="small"
                theme="default"
                variant="light"
              >
                草稿
              </t-tag>
            </div>
            <div
              v-if="item.canEditDraft || item.canAbandon"
              class="payment-fin-panel__card-actions"
            >
              <t-button
                v-if="item.canEditDraft"
                size="small"
                theme="primary"
                @click="openDraftEditDialog(item)"
              >
                编辑草稿 / 重提
              </t-button>
              <t-button
                v-if="item.canAbandon"
                size="small"
                theme="danger"
                variant="outline"
                @click="openAbandonDialog(item)"
              >
                放弃草稿
              </t-button>
            </div>
          </div>
          <div class="payment-fin-panel__meta-grid">
            <span>原有效实付：{{ formatCentsDisplay(item.originalAmountCents) }}（{{ item.originalPaidAt }}）</span>
            <span>
              拟更正为：<strong>{{ formatCentsDisplay(item.correctedAmountCents) }}</strong>（{{ item.correctedPaidAt }}）
            </span>
            <span>发起人：{{ item.requestedByName || '经办人' }}</span>
          </div>
          <p class="payment-fin-panel__reason">
            更正原因：{{ item.correctionReason }}
          </p>
        </article>
      </section>

      <!-- 各笔已入账实付及可办理动作 -->
      <section
        v-if="capability.executions.length"
        class="payment-fin-panel__block"
        aria-label="各笔实付更正与退款办理"
      >
        <h3>各笔实付明细</h3>
        <article
          v-for="exec in capability.executions"
          :key="exec.executionId"
          class="payment-fin-panel__exec-card"
        >
          <div class="payment-fin-panel__card-head">
            <div class="payment-fin-panel__card-title">
              <strong>{{ exec.batchLabel }}</strong>
              <span class="payment-fin-panel__amount-main">
                当前有效 {{ formatCentsDisplay(exec.effectiveAmountCents) }}
              </span>
              <span class="payment-fin-panel__meta-muted">
                付款日 {{ formatBeijingDate(exec.effectivePaidAt) }}
              </span>
              <t-tag
                v-if="exec.isCorrected"
                size="small"
                theme="primary"
                variant="light"
              >
                已更正（原 {{ formatCentsDisplay(exec.amountCents) }} / {{ formatBeijingDate(exec.paidAt) }}）
              </t-tag>
              <t-tag
                v-if="exec.openingTreatment === 'included'"
                size="small"
                theme="default"
                variant="light"
              >
                期初已含
              </t-tag>
              <t-tag
                v-if="exec.hasPendingCorrection"
                size="small"
                theme="warning"
                variant="light"
              >
                存在待复核更正
              </t-tag>
            </div>
            <div
              v-if="!isReadOnlyViewer"
              class="payment-fin-panel__card-actions"
            >
              <t-button
                size="small"
                variant="outline"
                :disabled="!exec.canCorrectExecution"
                @click="openRequestDialog(exec)"
              >
                发起实付更正
              </t-button>
              <t-button
                size="small"
                variant="outline"
                :disabled="!exec.canRefundExecution"
                @click="openRefundDialog(exec)"
              >
                登记实际退款
              </t-button>
            </div>
          </div>

          <div class="payment-fin-panel__meta-grid">
            <span>登记人：{{ exec.executedByName }}</span>
            <span>资金账户：{{ exec.fundingAccountName || '历史无登记资金账户' }}</span>
            <span>已退金额：{{ formatCentsDisplay(exec.refundedCents) }}</span>
            <span>当前可退现金上限：{{ formatCentsDisplay(exec.refundableCents) }}</span>
          </div>

          <div
            v-if="exec.outboundLoanOffset || exec.attachedBankFee"
            class="payment-fin-panel__hints"
          >
            <t-tag
              v-if="exec.outboundLoanOffset"
              size="small"
              theme="warning"
              variant="light"
            >
              {{
                exec.outboundLoanOffset.isZeroCashFullOffset
                  ? `全额抵扣对外出借 ${formatCentsDisplay(exec.outboundLoanOffset.offsetAmountCents)}（借款人：${exec.outboundLoanOffset.borrowerName}，0元打款不可登记现金退款或改金额）`
                  : `关联对外出借抵扣 ${formatCentsDisplay(exec.outboundLoanOffset.offsetAmountCents)}（借款人：${exec.outboundLoanOffset.borrowerName}，现金打款 ${formatCentsDisplay(exec.outboundLoanOffset.cashPaidCents)}）`
              }}
            </t-tag>
            <div
              v-if="exec.attachedBankFee"
              class="payment-fin-panel__fee-hint"
            >
              <t-tag
                size="small"
                theme="primary"
                variant="light"
              >
                随单银行手续费 {{ formatCentsDisplay(exec.attachedBankFee.amountCents) }}
              </t-tag>
              <span>实付更正或退款不会自动冲销银行手续费；如需冲销请前往</span>
              <JgBusinessRecordLink
                :to="exec.attachedBankFee.detailPath"
                :label="`银行扣费 ${exec.attachedBankFee.code}`"
                new-tab
              />
            </div>
          </div>

          <p
            v-if="exec.crossBalanceCorrectionBlocked && exec.crossBalanceCorrectionReason"
            class="payment-fin-panel__blocked-note"
          >
            金额更正受限：{{ exec.crossBalanceCorrectionReason }}
          </p>
          <p
            v-else-if="!isReadOnlyViewer && !exec.canCorrectExecution && exec.correctBlockedReason"
            class="payment-fin-panel__blocked-note"
          >
            更正说明：{{ exec.correctBlockedReason }}
          </p>
          <p
            v-if="!isReadOnlyViewer && !exec.canRefundExecution && exec.refundBlockedReason"
            class="payment-fin-panel__blocked-note"
          >
            退款说明：{{ exec.refundBlockedReason }}
          </p>
        </article>
      </section>

      <!-- 更正留痕历史 -->
      <section
        v-if="corrections.length"
        class="payment-fin-panel__block"
        aria-label="实付更正留痕记录"
      >
        <h3>实付更正留痕（共 {{ corrections.length }} 条）</h3>
        <article
          v-for="item in corrections"
          :id="item.status === 'pending_confirm' ? undefined : `payment-correction-${item.correctionId}`"
          :key="`hist-${item.correctionId}`"
          class="payment-fin-panel__history-item"
          :class="{ 'is-highlighted': item.status !== 'pending_confirm' && highlightCorrectionId === item.correctionId }"
        >
          <div class="payment-fin-panel__card-title">
            <t-tag
              size="small"
              :theme="correctionStatusTheme(item.status)"
              variant="light"
            >
              {{ correctionStatusLabel(item.status) }}
            </t-tag>
            <span>
              {{ formatCentsDisplay(item.originalAmountCents) }}（{{ item.originalPaidAt }}）→
              <strong>{{ formatCentsDisplay(item.correctedAmountCents) }}</strong>（{{ item.correctedPaidAt }}）
            </span>
            <span>差额 {{ formatSignedCentsDelta(BigInt(item.amountDeltaCents)) }}</span>
          </div>
          <div class="payment-fin-panel__meta-grid">
            <span>发起人：{{ item.requestedByName || '经办人' }}</span>
            <span>发起时间：{{ formatBeijingDateTime(item.createdAt) }}</span>
            <span v-if="item.confirmedByName">确认人：{{ item.confirmedByName }}（{{ formatBeijingDateTime(item.confirmedAt) }}）</span>
            <span v-if="item.rejectedByName">驳回人：{{ item.rejectedByName }}（{{ formatBeijingDateTime(item.rejectedAt) }}）</span>
          </div>
          <p class="payment-fin-panel__reason">更正原因：{{ item.correctionReason }}</p>
          <p
            v-if="item.selfReviewReason"
            class="payment-fin-panel__meta-muted"
          >
            本人自审原因：{{ item.selfReviewReason }}
          </p>
          <p
            v-if="item.rejectionReason"
            class="payment-fin-panel__blocked-note"
          >
            驳回原因：{{ item.rejectionReason }}
          </p>
          <p
            v-else-if="item.reviewNote"
            class="payment-fin-panel__meta-muted"
          >
            复核备注：{{ item.reviewNote }}
          </p>
        </article>
      </section>

      <!-- 实际退款留痕历史 -->
      <section
        v-if="capability.refunds.length"
        class="payment-fin-panel__block"
        aria-label="实际退款留痕记录"
      >
        <h3>实际退款记录（共 {{ capability.refunds.length }} 笔）</h3>
        <article
          v-for="refund in capability.refunds"
          :key="refund.refundId"
          class="payment-fin-panel__history-item"
        >
          <div class="payment-fin-panel__card-title">
            <t-tag
              size="small"
              theme="success"
              variant="light"
            >
              退款入账
            </t-tag>
            <strong>{{ formatCentsDisplay(refund.amountCents) }}</strong>
            <span>到账日期：{{ formatBeijingDate(refund.receivedAt) }}</span>
            <span v-if="refund.accountName">收款账户：{{ refund.accountName }}</span>
          </div>
          <div class="payment-fin-panel__meta-grid">
            <span>对应实付：{{ executionById.get(refund.executionId)?.batchLabel || '原实付' }}</span>
            <span>登记人：{{ refund.recordedByName }}</span>
            <span v-if="refund.evidenceReference">流水/凭据号：{{ refund.evidenceReference }}</span>
          </div>
          <p class="payment-fin-panel__reason">退款原因：{{ refund.reason }}</p>
        </article>
      </section>
    </template>

    <!-- 发起/编辑实付更正弹窗 -->
    <t-dialog
      attach="body"
      v-if="capability?.canCorrect || editingDraftCorrection"
      v-model:visible="requestDialogVisible"
      :header="editingDraftCorrection ? '编辑实付更正草稿' : '发起已入账实付更正'"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      @close="editingDraftCorrection = null"
    >
      <div
        v-if="requestTarget"
        class="payment-fin-panel__dialog-body"
      >
        <dl class="payment-fin-panel__dialog-facts">
          <div>
            <dt>实付批次</dt>
            <dd>{{ requestTarget.batchLabel }}</dd>
          </div>
          <div>
            <dt>当前有效实付</dt>
            <dd>{{ formatCentsDisplay(requestTarget.effectiveAmountCents) }}（{{ requestTarget.effectivePaidAt }}）</dd>
          </div>
          <div>
            <dt>原资金账户</dt>
            <dd>{{ requestTarget.fundingAccountName || '历史无登记资金账户' }}</dd>
          </div>
          <div>
            <dt>本笔已退款</dt>
            <dd>{{ formatCentsDisplay(requestTarget.refundedCents) }}</dd>
          </div>
        </dl>

        <t-alert
          v-if="!requestTarget.canCorrectAmount && requestTarget.correctAmountBlockedReason"
          theme="warning"
          :message="requestTarget.correctAmountBlockedReason"
        />

        <div class="payment-fin-panel__form-grid">
          <div class="payment-fin-panel__field">
            <span>更正后实付金额（元）<b aria-hidden="true">*</b></span>
            <JgMoneyInput
              v-model="requestForm.correctedAmountYuan"
              unit="yuan"
              aria-label="更正后实付金额"
              :disabled="!requestTarget.canCorrectAmount || requestBusy"
            />
          </div>
          <div class="payment-fin-panel__field">
            <span>更正后付款日期<b aria-hidden="true">*</b></span>
            <t-date-picker
              v-model="requestForm.correctedPaidAt"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
              :disabled="requestBusy"
            />
          </div>
        </div>

        <div class="payment-fin-panel__field">
          <span>更正原因与核对依据<b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="requestForm.correctionReason"
            :maxlength="2000"
            :autosize="{ minRows: 3, maxRows: 5 }"
            :disabled="requestBusy"
            placeholder="请说明原登记错误原因及核对后的银行流水/回单依据"
          />
        </div>

        <t-alert
          v-if="requestImpactPreview"
          :theme="requestImpactPreview.tone"
          :message="requestImpactPreview.summary"
        />
        <t-alert
          v-if="requestImpactPreview?.offsetWarning"
          theme="warning"
          title="对外出借抵扣联动冲销提醒"
          :message="requestImpactPreview.offsetWarning"
        />
        <t-alert
          v-if="requestTarget.attachedBankFee"
          theme="info"
          :message="`本笔实付关联随单银行手续费 ${formatCentsDisplay(requestTarget.attachedBankFee.amountCents)}（${requestTarget.attachedBankFee.code}），实付更正不会自动冲销手续费，如需调整请单独办理。`"
        />
        <p
          v-if="!requestDirty"
          class="payment-fin-panel__meta-muted"
        >
          修改更正后的金额或付款日期并填写更正原因后即可提交财务主管复核。
        </p>
        <t-alert
          v-if="!requestValidation.ok && requestDirty"
          theme="warning"
          :message="requestValidation.error"
        />
        <t-alert
          v-if="requestError"
          theme="error"
          :message="requestError"
        />
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="requestBusy"
          @click="requestDialogVisible = false; editingDraftCorrection = null"
        >
          取消
        </t-button>
        <template v-if="editingDraftCorrection">
          <t-button
            variant="outline"
            :loading="requestBusy"
            :disabled="requestBusy || !requestValidation.ok"
            @click="saveDraftCorrectionOnly"
          >
            仅保存草稿
          </t-button>
          <t-button
            theme="primary"
            :loading="requestBusy"
            :disabled="requestBusy || !requestValidation.ok"
            @click="resubmitDraftCorrection"
          >
            保存并重新提交复核
          </t-button>
        </template>
        <t-button
          v-else-if="capability?.canCorrect"
          theme="primary"
          :loading="requestBusy"
          :disabled="requestBusy || !requestValidation.ok"
          @click="submitCorrectionRequest"
        >
          提交财务主管复核
        </t-button>
      </template>
    </t-dialog>

    <!-- 发起人撤回实付更正弹窗 -->
    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="撤回实付更正申请"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后本条实付更正将退回「草稿」状态，原实付记录保持不变，您可编辑后重新提交或放弃。"
      :loading="withdrawBusy"
      :error="withdrawError || null"
      confirm-text="确认撤回"
      cancel-text="继续待复核"
      @confirm="submitWithdrawCorrection"
      @cancel="withdrawError = ''"
    />

    <!-- 发起人放弃草稿弹窗 -->
    <t-dialog
      attach="body"
      v-model:visible="abandonDialogVisible"
      header="放弃实付更正草稿"
      width="min(480px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: abandonBusy, disabled: abandonBusy }"
      :cancel-btn="{ content: '取消', disabled: abandonBusy }"
      @confirm="submitAbandonCorrection"
    >
      <div
        v-if="abandonTarget"
        class="payment-fin-panel__dialog-body"
      >
        <t-alert
          theme="warning"
          message="放弃后该实付更正草稿将终止且保留留痕，原实付金额与资金账户不受影响。"
        />
        <div class="payment-fin-panel__field">
          <span>放弃原因（选填）</span>
          <t-textarea
            v-model="abandonReason"
            :maxlength="1000"
            :autosize="{ minRows: 2, maxRows: 4 }"
            :disabled="abandonBusy"
            placeholder="选填：可说明放弃原因"
          />
        </div>
        <t-alert
          v-if="abandonError"
          theme="error"
          :message="abandonError"
        />
      </div>
    </t-dialog>

    <!-- 财务主管密码确认实付更正 -->
    <SensitiveActionDialog
      v-if="capability?.canConfirmCorrection"
      v-model="confirmDialogVisible"
      title="财务主管复核确认实付更正"
      :description="confirmDialogDescription"
      :facts="confirmDialogFacts"
      confirm-text="确认更正生效"
      confirm-theme="primary"
      :require-reason="Boolean(confirmTarget?.requiresSelfReview)"
      reason-label="本人自审原因"
      :require-password="true"
      :loading="confirmBusy"
      :error="confirmError"
      :error-code="confirmErrorCode"
      @confirm="submitConfirmCorrection"
      @cancel="confirmError = ''; confirmErrorCode = null"
      @clear-error="confirmError = ''; confirmErrorCode = null"
    >
      <div class="payment-fin-panel__field">
        <span>复核备注（选填）</span>
        <t-textarea
          v-model="confirmReviewNote"
          :maxlength="2000"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :disabled="confirmBusy"
          placeholder="可补充核对流水号或复核说明"
        />
      </div>
    </SensitiveActionDialog>

    <!-- 财务主管驳回实付更正弹窗 -->
    <t-dialog
      attach="body"
      v-if="capability?.canConfirmCorrection"
      v-model:visible="rejectDialogVisible"
      header="驳回实付更正申请"
      width="min(480px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认驳回', theme: 'danger', loading: rejectBusy, disabled: rejectBusy || !rejectReason.trim() }"
      :cancel-btn="{ content: '取消', disabled: rejectBusy }"
      @confirm="submitRejectCorrection"
    >
      <div
        v-if="rejectTarget"
        class="payment-fin-panel__dialog-body"
      >
        <t-alert
          theme="warning"
          message="驳回后本条更正申请终止且保留审计留痕，不会变动原实付金额与资金账户；经办人随后可重新发起正确的更正申请。"
        />
        <div class="payment-fin-panel__field">
          <span>驳回原因<b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="rejectReason"
            :maxlength="2000"
            :autosize="{ minRows: 3, maxRows: 5 }"
            :disabled="rejectBusy"
            placeholder="请写明驳回原因，便于经办人核对后重新提交"
          />
        </div>
        <t-alert
          v-if="rejectError"
          theme="error"
          :message="rejectError"
        />
      </div>
    </t-dialog>

    <!-- 登记实际退款弹窗 -->
    <t-dialog
      attach="body"
      v-if="capability?.canRefund"
      v-model:visible="refundDialogVisible"
      header="登记实际收到的退款"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认登记退款', loading: refundBusy, disabled: refundBusy || !refundValidation.ok }"
      :cancel-btn="{ content: '取消', disabled: refundBusy }"
      @confirm="submitRefund"
    >
      <div
        v-if="refundTarget"
        class="payment-fin-panel__dialog-body"
      >
        <dl class="payment-fin-panel__dialog-facts">
          <div>
            <dt>对应实付</dt>
            <dd>{{ refundTarget.batchLabel }}（有效 {{ formatCentsDisplay(refundTarget.effectiveAmountCents) }}）</dd>
          </div>
          <div>
            <dt>当前现金可退上限</dt>
            <dd><strong>{{ formatCentsDisplay(refundTarget.refundableCents) }}</strong></dd>
          </div>
          <div>
            <dt>有效付款日期</dt>
            <dd>{{ refundTarget.effectivePaidAt }}（退款到账日不可早于此日）</dd>
          </div>
        </dl>

        <div class="payment-fin-panel__form-grid">
          <div class="payment-fin-panel__field">
            <span>实际退款金额（元）<b aria-hidden="true">*</b></span>
            <JgMoneyInput
              v-model="refundForm.amountYuan"
              unit="yuan"
              aria-label="实际退款金额"
              :disabled="refundBusy"
            />
          </div>
          <div class="payment-fin-panel__field">
            <span>退款到账日期<b aria-hidden="true">*</b></span>
            <t-date-picker
              v-model="refundForm.receivedAt"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
              :disabled="refundBusy"
            />
          </div>
        </div>

        <div class="payment-fin-panel__field">
          <span>实际收款资金账户<b aria-hidden="true">*</b></span>
          <t-select
            v-model="refundForm.accountId"
            :options="refundAccountSelectOptions"
            :disabled="refundBusy"
            placeholder="请选择实际收到退款的资金账户"
          />
        </div>

        <div class="payment-fin-panel__field">
          <span>银行退款流水/凭据号（选填）</span>
          <t-input
            v-model="refundForm.evidenceReference"
            :maxlength="200"
            :disabled="refundBusy"
            placeholder="例如银行回单编号或转账流水号"
          />
        </div>

        <div class="payment-fin-panel__field">
          <span>退款原因<b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="refundForm.reason"
            :maxlength="2000"
            :autosize="{ minRows: 3, maxRows: 5 }"
            :disabled="refundBusy"
            placeholder="请说明对方退款的具体原因"
          />
        </div>

        <t-alert
          v-if="refundTarget.attachedBankFee"
          theme="info"
          :message="`本笔实付关联随单银行手续费 ${formatCentsDisplay(refundTarget.attachedBankFee.amountCents)}，退款登记不会自动冲销原银行手续费。`"
        />
        <t-alert
          v-if="!refundValidation.ok && (refundForm.amountYuan || refundForm.reason.trim())"
          theme="warning"
          :message="refundValidation.error"
        />
        <t-alert
          v-if="refundError"
          theme="error"
          :message="refundError"
        />
      </div>
    </t-dialog>
  </section>
</template>

<style scoped>
.payment-fin-panel {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.payment-fin-panel__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
  flex-wrap: wrap;
}

.payment-fin-panel__header h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.payment-fin-panel__header p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-fin-panel__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.payment-fin-panel__summary dt {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-fin-panel__summary dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.payment-fin-panel__block {
  display: grid;
  gap: var(--jg-space-sm);
}

.payment-fin-panel__block h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.payment-fin-panel__pending-card,
.payment-fin-panel__exec-card,
.payment-fin-panel__history-item {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.payment-fin-panel__pending-card {
  background: var(--jg-color-bg-muted);
}

.payment-fin-panel__pending-card.is-highlighted,
.payment-fin-panel__history-item.is-highlighted {
  border-color: var(--jg-color-brand);
}

.payment-fin-panel__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.payment-fin-panel__card-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.payment-fin-panel__amount-main {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.payment-fin-panel__card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.payment-fin-panel__meta-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-fin-panel__reason {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.payment-fin-panel__meta-muted {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-fin-panel__hints {
  display: grid;
  gap: var(--jg-space-xs);
}

.payment-fin-panel__fee-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-fin-panel__blocked-note {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.payment-fin-panel__dialog-body {
  display: grid;
  gap: var(--jg-space-md);
}

.payment-fin-panel__dialog-facts {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.payment-fin-panel__dialog-facts > div {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.payment-fin-panel__dialog-facts dt {
  margin: 0;
  color: var(--jg-color-text-secondary);
  flex-shrink: 0;
}

.payment-fin-panel__dialog-facts dd {
  margin: 0;
  min-width: 0;
  color: var(--jg-color-text-primary);
  text-align: right;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.payment-fin-panel__form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.payment-fin-panel__field {
  display: grid;
  gap: var(--jg-space-xs);
}

.payment-fin-panel__field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.payment-fin-panel__field b {
  color: var(--jg-color-danger);
}

@media (max-width: 767px) {
  .payment-fin-panel__form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
