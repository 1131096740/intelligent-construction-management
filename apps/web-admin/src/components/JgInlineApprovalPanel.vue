<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../stores/reactive-store";
import { routeLocationKey } from "vue-router";
import { toastWarning } from "../lib/feedback-toast";
import { registerApprovalDraftHandler } from "../lib/use-unsaved-changes-guard";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";
import { DEFAULT_SELF_REVIEW_QUICK_REASONS } from "./ApprovalSelfReviewFields.vue";
import JgActionButton from "./JgActionButton.vue";
import JgApprovalDecisionSheet, {
  type ApprovalDecisionSheetIntent,
  type JgApprovalDecisionSummary
} from "./JgApprovalDecisionSheet.vue";
import JgSelfReviewConfirmDialog, {
  type SelfReviewConfirmIntent
} from "./JgSelfReviewConfirmDialog.vue";
import JgStatusTag from "./JgStatusTag.vue";
import { buildApprovalSelfReviewPayload } from "./approval-self-review.config";

export type InlineApprovalReturnTarget = "applicant" | "previous";

export type InlineApprovalDecisionOutcome = "succeeded" | "stolen";

export interface JgInlineApprovalActionPayload {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
  returnTarget?: InlineApprovalReturnTarget;
}

let panelInstanceSeq = 0;

function resolveRouteBusinessPath(
  route: { path?: string; fullPath?: string } | null | undefined
): string {
  if (!route) return "";
  if (typeof route.path === "string" && route.path.length > 0) {
    return route.path;
  }
  if (typeof route.fullPath === "string") {
    const queryIdx = route.fullPath.indexOf("?");
    const hashIdx = route.fullPath.indexOf("#");
    let end = route.fullPath.length;
    if (queryIdx >= 0) end = Math.min(end, queryIdx);
    if (hashIdx >= 0) end = Math.min(end, hashIdx);
    return route.fullPath.slice(0, end);
  }
  return "";
}

function formatSelfReviewActionLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "自审并提交";
  return trimmed.startsWith("自审") ? trimmed : `自审并${trimmed}`;
}

function truncateSummarySnippet(text: string, maxChars = 36): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join("");
  return `${chars.slice(0, maxChars).join("")}…`;
}

const props = withDefaults(
  defineProps<{
    title?: string;
    nodeLabel?: string;
    approvalNodeName?: string;
    nextStepHint?: string;
    busy?: boolean;
    error?: string;
    errorCode?: string | null;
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
    selfReviewMessage?: string;
    selfReviewQuickReasons?: readonly string[];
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
    errorCode: null,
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
    selfReviewMessage: undefined,
    selfReviewQuickReasons: () => DEFAULT_SELF_REVIEW_QUICK_REASONS,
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
  "clear-error": [];
}>();

const commentInputId = `jg-inline-approval-comment-${++panelInstanceSeq}`;

type InlineApprovalErrorField =
  | "comment"
  | "selfReviewReason"
  | "confirmationPassword"
  | "extra"
  | null;

const internalComment = ref("");
const internalSelfReviewReason = ref("");
const internalConfirmationPassword = ref("");
const validationError = ref("");
const dismissedServerError = ref(false);
const commentFieldError = ref("");
const selfReviewReasonError = ref("");
const confirmationPasswordError = ref("");
const approveConfirmVisible = ref(false);
const rejectConfirmVisible = ref(false);
const sheetRejectConfirmVisible = ref(false);
const selectedReturnTarget = ref<InlineApprovalReturnTarget>("applicant");
const decisionSheetVisible = ref(false);
const decisionSheetIntent = ref<ApprovalDecisionSheetIntent>("approve");
const decisionSheetPasswordInputKey = ref(0);
const selfReviewDialogVisible = ref(false);
const selfReviewDialogIntent = ref<SelfReviewConfirmIntent>("approve");
const selfReviewPasswordInputKey = ref(0);
const submittedInModal = ref(false);

const topAlertWrapRef = ref<HTMLElement | null>(null);
const extraSlotRef = ref<HTMLElement | null>(null);
const commentFieldRef = ref<HTMLElement | null>(null);
const commentTextareaRef = ref<{
  focus?: (options?: { preventScroll?: boolean }) => void;
  $el?: HTMLElement;
} | null>(null);
const selfReviewDialogRef = ref<{
  focusField?: (field: "reason" | "password") => void;
} | null>(null);
const decisionSheetRef = ref<{
  focusField?: (field: "comment" | "selfReviewReason" | "confirmationPassword") => void;
} | null>(null);

let lastNotifiedInTickKey = "";

const injectedRoute = inject(routeLocationKey, null);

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

function clearFieldErrors() {
  commentFieldError.value = "";
  selfReviewReasonError.value = "";
  confirmationPasswordError.value = "";
}

function dismissServerError() {
  if (props.error.trim() && !dismissedServerError.value) {
    dismissedServerError.value = true;
    emit("clear-error");
  }
}

function clearConfirmationPassword() {
  const hadValue =
    props.confirmationPassword !== undefined
      ? props.confirmationPassword !== ""
      : internalConfirmationPassword.value !== "";
  internalConfirmationPassword.value = "";
  confirmationPasswordError.value = "";
  if (hadValue) {
    emit("update:confirmationPassword", "");
  }
}

function reset() {
  const hadComment =
    props.comment !== undefined ? props.comment !== "" : internalComment.value !== "";
  const hadReason =
    props.selfReviewReason !== undefined
      ? props.selfReviewReason !== ""
      : internalSelfReviewReason.value !== "";
  const hadServerError = Boolean(props.error.trim());

  internalComment.value = "";
  internalSelfReviewReason.value = "";
  validationError.value = "";
  dismissedServerError.value = false;
  clearFieldErrors();
  lastNotifiedInTickKey = "";
  approveConfirmVisible.value = false;
  rejectConfirmVisible.value = false;
  sheetRejectConfirmVisible.value = false;
  selectedReturnTarget.value = "applicant";
  decisionSheetVisible.value = false;
  decisionSheetIntent.value = "approve";
  selfReviewDialogVisible.value = false;
  selfReviewDialogIntent.value = "approve";
  submittedInModal.value = false;
  releaseContinuousCountdownHold();

  clearConfirmationPassword();
  if (hadComment) {
    emit("update:comment", "");
  }
  if (hadReason) {
    emit("update:selfReviewReason", "");
  }
  if (hadServerError) {
    emit("clear-error");
  }
}

function completeDecision(outcome: InlineApprovalDecisionOutcome = "succeeded") {
  void outcome;
  submittedInModal.value = false;
  selfReviewDialogVisible.value = false;
  decisionSheetVisible.value = false;
  reset();
}

function openDecisionSheet(intent: ApprovalDecisionSheetIntent = "approve") {
  validationError.value = "";
  clearFieldErrors();
  dismissServerError();
  approveConfirmVisible.value = false;
  rejectConfirmVisible.value = false;
  sheetRejectConfirmVisible.value = false;
  selfReviewDialogVisible.value = false;
  submittedInModal.value = false;
  clearConfirmationPassword();
  decisionSheetPasswordInputKey.value += 1;
  acquireContinuousCountdownHold("正在办理审批确认");
  decisionSheetIntent.value = intent;
  decisionSheetVisible.value = true;
}

watch(
  () => resolveRouteBusinessPath(injectedRoute),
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
  releaseContinuousCountdownHold();
  clearConfirmationPassword();
  unregisterDraftHandler?.();
  unregisterDraftHandler = null;
});

defineExpose({
  reset,
  openDecisionSheet,
  completeDecision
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

const approveButtonLabel = computed(() =>
  props.requiresSelfReview ? formatSelfReviewActionLabel(props.approveLabel) : props.approveLabel
);

const returnButtonLabel = computed(() =>
  props.requiresSelfReview
    ? formatSelfReviewActionLabel(effectiveReturnLabel.value)
    : effectiveReturnLabel.value
);

const rejectButtonLabel = computed(() =>
  props.requiresSelfReview
    ? formatSelfReviewActionLabel(effectiveRejectLabel.value)
    : effectiveRejectLabel.value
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
    if (props.comment === undefined) {
      internalComment.value = value;
    }
    emit("update:comment", value);
    commentFieldError.value = "";
    validationError.value = "";
    dismissServerError();
  }
});

const selfReviewReasonModel = computed<string>({
  get: () =>
    props.selfReviewReason !== undefined
      ? props.selfReviewReason
      : internalSelfReviewReason.value,
  set: (value: string) => {
    if (props.selfReviewReason === undefined) {
      internalSelfReviewReason.value = value;
    }
    emit("update:selfReviewReason", value);
    selfReviewReasonError.value = "";
    validationError.value = "";
    dismissServerError();
  }
});

const confirmationPasswordModel = computed<string>({
  get: () =>
    props.confirmationPassword !== undefined
      ? props.confirmationPassword
      : internalConfirmationPassword.value,
  set: (value: string) => {
    if (props.confirmationPassword === undefined) {
      internalConfirmationPassword.value = value;
    }
    emit("update:confirmationPassword", value);
    confirmationPasswordError.value = "";
    validationError.value = "";
    dismissServerError();
  }
});

watch([() => props.error, () => props.errorCode], () => {
  dismissedServerError.value = false;
});

watch(
  () => props.comment,
  () => {
    commentFieldError.value = "";
    validationError.value = "";
  }
);

watch(
  () => props.selfReviewReason,
  () => {
    selfReviewReasonError.value = "";
    validationError.value = "";
  }
);

watch(
  () => props.confirmationPassword,
  () => {
    confirmationPasswordError.value = "";
    validationError.value = "";
  }
);

watch(
  [() => props.extraValidationError, () => props.requiresSelfReview],
  ([, nextSelfReview], [, prevSelfReview]) => {
    validationError.value = "";
    if (!nextSelfReview) {
      selfReviewReasonError.value = "";
      confirmationPasswordError.value = "";
      if (prevSelfReview) {
        selfReviewDialogVisible.value = false;
        submittedInModal.value = false;
        clearConfirmationPassword();
      }
    }
  }
);

const visibleServerError = computed(() =>
  dismissedServerError.value ? "" : props.error.trim()
);
const activeErrorMessage = computed(() => validationError.value || visibleServerError.value);

watch(
  [
    () => props.busy,
    () => props.approveDisabled,
    () => props.rejectDisabled,
    () => props.rejectRequireConfirm
  ],
  ([nextBusy], [prevBusy]) => {
    approveConfirmVisible.value = false;
    rejectConfirmVisible.value = false;
    sheetRejectConfirmVisible.value = false;
    if (prevBusy && !nextBusy) {
      if (props.error.trim()) {
        dismissedServerError.value = false;
      }
      const wasModalSubmit = submittedInModal.value;
      submittedInModal.value = false;
      if (wasModalSubmit && !activeErrorMessage.value && !props.error.trim()) {
        selfReviewDialogVisible.value = false;
        decisionSheetVisible.value = false;
        clearConfirmationPassword();
      }
    }
  }
);

watch(decisionSheetVisible, (visible, prevVisible) => {
  if (!visible) {
    sheetRejectConfirmVisible.value = false;
    if (prevVisible) {
      submittedInModal.value = false;
      clearConfirmationPassword();
    }
  }
});

watch(selfReviewDialogVisible, (visible, prevVisible) => {
  if (!visible && prevVisible) {
    submittedInModal.value = false;
    selfReviewReasonError.value = "";
    validationError.value = "";
    clearConfirmationPassword();
  }
});

watch(
  () => selfReviewDialogVisible.value || decisionSheetVisible.value,
  (anyModalOpen) => {
    if (!anyModalOpen) {
      releaseContinuousCountdownHold();
    }
  }
);

const normalizedNodeLabel = computed(() => props.nodeLabel.trim());
const normalizedNextStepHint = computed(() => props.nextStepHint.trim());

const commentFieldLabel = computed(() => {
  if (props.showReturn && props.showReject) return "审批意见（退回或驳回时必填）";
  if (props.showReturn) return "审批意见（退回时必填）";
  if (props.showReject) return "审批意见（驳回时必填）";
  return "审批意见（选填）";
});

const selfReviewActionLabel = computed(() => {
  if (selfReviewDialogIntent.value === "approve") return props.approveLabel;
  if (selfReviewDialogIntent.value === "return") return effectiveReturnLabel.value;
  return effectiveRejectLabel.value;
});

const selfReviewActionSummary = computed(() => {
  const label = selfReviewActionLabel.value.trim();
  const trimmedComment = commentModel.value.trim();
  if (!trimmedComment) return label;
  const snippet = truncateSummarySnippet(trimmedComment);
  const prefix = selfReviewDialogIntent.value === "approve" ? "审批意见" : "原因";
  return `${label}｜${prefix}：${snippet}`;
});

function scrollAndFocusComment() {
  const scrollTarget = commentFieldRef.value ?? commentTextareaRef.value?.$el ?? null;
  if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
    scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const textareaRef = commentTextareaRef.value;
  if (textareaRef && typeof textareaRef.focus === "function") {
    textareaRef.focus({ preventScroll: true });
    return;
  }
  const hostEl = textareaRef?.$el ?? commentFieldRef.value;
  if (hostEl && typeof hostEl.querySelector === "function") {
    const nativeTextarea = hostEl.querySelector<HTMLTextAreaElement>("textarea");
    if (nativeTextarea && typeof nativeTextarea.focus === "function") {
      nativeTextarea.focus({ preventScroll: true });
    }
  }
}

function focusInvalidField(field: InlineApprovalErrorField) {
  if (!field) return;
  if (decisionSheetVisible.value) {
    if (field === "comment" || field === "selfReviewReason" || field === "confirmationPassword") {
      decisionSheetRef.value?.focusField?.(field);
    }
    return;
  }
  if (selfReviewDialogVisible.value) {
    if (field === "selfReviewReason") {
      selfReviewDialogRef.value?.focusField?.("reason");
      return;
    }
    if (field === "confirmationPassword") {
      selfReviewDialogRef.value?.focusField?.("password");
      return;
    }
  }
  if (field === "comment") {
    scrollAndFocusComment();
    return;
  }
  const extraTarget = extraSlotRef.value ?? topAlertWrapRef.value;
  if (extraTarget && typeof extraTarget.scrollIntoView === "function") {
    extraTarget.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function notifyValidationFailure(message: string, field: InlineApprovalErrorField) {
  const key = `${field ?? ""}:${message}`;
  if (lastNotifiedInTickKey === key) return;
  lastNotifiedInTickKey = key;
  Promise.resolve().then(() => {
    if (lastNotifiedInTickKey === key) {
      lastNotifiedInTickKey = "";
    }
  });
  toastWarning(message);
  focusInvalidField(field);
}

function validateInlinePreconditions(requiredCommentMessage?: string): boolean {
  clearFieldErrors();
  const trimmedComment = commentModel.value.trim();
  if (requiredCommentMessage && !trimmedComment) {
    commentFieldError.value = requiredCommentMessage;
    validationError.value = requiredCommentMessage;
    notifyValidationFailure(requiredCommentMessage, "comment");
    return false;
  }

  const externalGuard = props.extraValidationError.trim();
  if (externalGuard) {
    validationError.value = externalGuard;
    notifyValidationFailure(externalGuard, "extra");
    return false;
  }

  validationError.value = "";
  return true;
}

function buildValidatedPayload(
  requiredCommentMessage?: string,
  includeReturnTarget = true
): JgInlineApprovalActionPayload | null {
  if (!validateInlinePreconditions(requiredCommentMessage)) {
    return null;
  }

  const trimmedComment = commentModel.value.trim();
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
      const message = err instanceof Error ? err.message : "请完善自审确认信息";
      validationError.value = message;
      const reasonMissingOrInvalid =
        !selfReviewReasonModel.value.trim() || message.includes("自审原因");
      const passwordMissingOrInvalid =
        !confirmationPasswordModel.value.trim() || message.includes("密码");
      if (reasonMissingOrInvalid) {
        selfReviewReasonError.value = message.includes("自审原因") ? message : "请填写自审原因";
      }
      if (passwordMissingOrInvalid) {
        confirmationPasswordError.value = message.includes("密码") ? message : "请输入当前密码";
      }
      const focusTarget: InlineApprovalErrorField = reasonMissingOrInvalid
        ? "selfReviewReason"
        : passwordMissingOrInvalid
          ? "confirmationPassword"
          : null;
      notifyValidationFailure(message, focusTarget);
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

function openSelfReviewDialog(intent: SelfReviewConfirmIntent) {
  const requiredCommentMessage =
    intent === "return"
      ? "请填写退回原因"
      : intent === "reject"
        ? "请填写驳回原因"
        : undefined;
  if (!validateInlinePreconditions(requiredCommentMessage)) {
    return;
  }
  approveConfirmVisible.value = false;
  rejectConfirmVisible.value = false;
  sheetRejectConfirmVisible.value = false;
  decisionSheetVisible.value = false;
  submittedInModal.value = false;
  dismissServerError();
  clearConfirmationPassword();
  selfReviewPasswordInputKey.value += 1;
  acquireContinuousCountdownHold("正在办理自审确认");
  selfReviewDialogIntent.value = intent;
  selfReviewDialogVisible.value = true;
}

function handleSelfReviewDialogConfirm() {
  if (props.busy) return;
  const intent = selfReviewDialogIntent.value;
  if (intent === "approve" && props.approveDisabled) return;
  if (intent === "return" && props.returnDisabled) return;
  if (intent === "reject" && props.rejectDisabled) return;

  const requiredCommentMessage =
    intent === "return"
      ? "请填写退回原因"
      : intent === "reject"
        ? "请填写驳回原因"
        : undefined;
  const includeReturnTarget =
    intent === "return" ? true : intent === "reject" ? rejectFollowsReturnTarget.value : false;

  const payload = buildValidatedPayload(requiredCommentMessage, includeReturnTarget);
  if (!payload) return;

  submittedInModal.value = true;
  if (intent === "approve") {
    emit("approve", payload);
    return;
  }
  if (intent === "return") {
    emit("return", payload);
    return;
  }
  emit("reject", payload);
}

function handleSelfReviewDialogCancel() {
  if (props.busy) return;
  if (selfReviewDialogVisible.value) {
    selfReviewDialogVisible.value = false;
  }
}

function handleApprovePopconfirmVisibleChange(nextVisible: boolean) {
  if (!nextVisible) {
    approveConfirmVisible.value = false;
    return;
  }
  if (props.busy || props.approveDisabled) {
    approveConfirmVisible.value = false;
    return;
  }
  const payload = buildValidatedPayload(undefined, false);
  approveConfirmVisible.value = Boolean(payload);
}

function handleApproveConfirm() {
  approveConfirmVisible.value = false;
  if (props.busy || props.approveDisabled) return;
  const payload = buildValidatedPayload(undefined, false);
  if (!payload) return;
  emit("approve", payload);
}

function handleSelfReviewApproveClick() {
  if (props.busy || props.approveDisabled) return;
  openSelfReviewDialog("approve");
}

function handleReturnClick() {
  if (props.busy || props.returnDisabled) return;
  if (props.requiresSelfReview) {
    openSelfReviewDialog("return");
    return;
  }
  const payload = buildValidatedPayload("请填写退回原因", true);
  if (!payload) return;
  emit("return", payload);
}

function handleRejectClick() {
  if (props.busy || props.rejectDisabled) return;
  if (props.requiresSelfReview) {
    openSelfReviewDialog("reject");
    return;
  }
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) return;
  emit("reject", payload);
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

function handleDecisionSheetApprove() {
  if (props.busy || props.approveDisabled) return;
  const payload = buildValidatedPayload(undefined, false);
  if (!payload) return;
  submittedInModal.value = true;
  emit("approve", payload);
}

function handleDecisionSheetReturn() {
  if (props.busy || props.returnDisabled) return;
  const payload = buildValidatedPayload("请填写退回原因", true);
  if (!payload) return;
  submittedInModal.value = true;
  emit("return", payload);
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
  submittedInModal.value = true;
  emit("reject", payload);
}

function handleDecisionSheetRejectConfirm() {
  sheetRejectConfirmVisible.value = false;
  if (props.busy || props.rejectDisabled) return;
  const payload = buildValidatedPayload("请填写驳回原因", rejectFollowsReturnTarget.value);
  if (!payload) return;
  submittedInModal.value = true;
  emit("reject", payload);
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

    <div
      ref="topAlertWrapRef"
      class="jg-inline-approval__body"
    >
      <t-alert
        v-if="activeErrorMessage"
        theme="error"
        :message="activeErrorMessage"
        class="jg-inline-approval__alert"
        data-testid="jg-inline-approval-error"
      />

      <div
        v-if="$slots.extra"
        ref="extraSlotRef"
        class="jg-inline-approval__extra"
      >
        <slot name="extra" />
      </div>

      <div
        ref="commentFieldRef"
        class="jg-inline-approval__field"
      >
        <label
          :for="commentInputId"
          class="jg-inline-approval__label"
        >
          {{ commentFieldLabel }}
        </label>
        <t-textarea
          :id="commentInputId"
          ref="commentTextareaRef"
          v-model="commentModel"
          :placeholder="commentPlaceholder"
          :disabled="busy"
          :status="commentFieldError ? 'error' : 'default'"
          :autosize="{ minRows: 2, maxRows: 5 }"
          data-testid="jg-inline-approval-comment"
        />
        <p
          v-if="commentFieldError"
          class="jg-inline-approval__field-error"
          role="alert"
          data-testid="jg-inline-approval-comment-error"
        >
          {{ commentFieldError }}
        </p>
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

      <p
        v-if="requiresSelfReview"
        class="jg-inline-approval__self-review-hint"
        data-testid="jg-inline-approval-self-review-hint"
      >
        本单涉及本人自审，点击下方按钮后将核验登录密码
      </p>
    </div>

    <footer class="jg-inline-approval__actions">
      <p
        v-if="activeErrorMessage"
        class="jg-inline-approval__actions-error"
        role="alert"
        data-testid="jg-inline-approval-actions-error"
      >
        {{ activeErrorMessage }}
      </p>
      <div class="jg-inline-approval__actions-row">
        <div class="jg-inline-approval__primary-actions">
          <template v-if="showApprove">
            <JgActionButton
              v-if="requiresSelfReview"
              class="jg-inline-approval__btn"
              theme="primary"
              :loading="busy"
              :disabled="approveDisabled || busy"
              :disabled-reason="busy ? '正在提交审批，请稍候' : approveDisabledReason"
              data-action="approve"
              @click="handleSelfReviewApproveClick"
            >
              {{ approveButtonLabel }}
            </JgActionButton>
            <t-popconfirm
              v-else-if="!approveDisabled && !busy"
              :visible="approveConfirmVisible"
              theme="default"
              placement="top"
              :content="approveConfirmText"
              :confirm-btn="approveConfirmBtn"
              cancel-btn="取消"
              data-popconfirm-action="approve"
              @visible-change="handleApprovePopconfirmVisibleChange"
              @confirm="handleApproveConfirm"
              @cancel="approveConfirmVisible = false"
            >
              <t-button
                class="jg-inline-approval__btn"
                theme="primary"
                :loading="busy"
                data-action="approve"
              >
                {{ approveButtonLabel }}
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
              {{ approveButtonLabel }}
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
            {{ returnButtonLabel }}
          </JgActionButton>

          <template v-if="showReject">
            <JgActionButton
              v-if="requiresSelfReview"
              class="jg-inline-approval__btn"
              theme="danger"
              variant="outline"
              :loading="busy"
              :disabled="rejectDisabled || busy"
              :disabled-reason="busy ? '正在提交审批，请稍候' : rejectDisabledReason"
              data-action="reject"
              @click="handleRejectClick"
            >
              {{ rejectButtonLabel }}
            </JgActionButton>
            <t-popconfirm
              v-else-if="rejectRequireConfirm && !rejectDisabled && !busy"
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
              >
                {{ rejectButtonLabel }}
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
              {{ rejectButtonLabel }}
            </JgActionButton>
          </template>
        </div>

        <div
          v-if="$slots['actions-extra']"
          class="jg-inline-approval__actions-extra"
        >
          <slot name="actions-extra" />
        </div>
      </div>
    </footer>

    <JgSelfReviewConfirmDialog
      ref="selfReviewDialogRef"
      v-model:visible="selfReviewDialogVisible"
      v-model:self-review-reason="selfReviewReasonModel"
      v-model:confirmation-password="confirmationPasswordModel"
      :intent="selfReviewDialogIntent"
      :action-label="selfReviewActionLabel"
      :action-summary="selfReviewActionSummary"
      :message="selfReviewMessage"
      :quick-reasons="selfReviewQuickReasons"
      :password-input-key="selfReviewPasswordInputKey"
      :busy="busy"
      :error="visibleServerError"
      :error-code="errorCode"
      :reason-error="selfReviewReasonError"
      :password-error="confirmationPasswordError"
      @confirm="handleSelfReviewDialogConfirm"
      @cancel="handleSelfReviewDialogCancel"
    />

    <JgApprovalDecisionSheet
      ref="decisionSheetRef"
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
      :error-code="errorCode"
      :comment-error="commentFieldError"
      :self-review-reason-error="selfReviewReasonError"
      :confirmation-password-error="confirmationPasswordError"
      :show-approve="showApprove"
      :approve-label="approveLabel"
      :approve-disabled="approveDisabled"
      :approve-disabled-reason="approveDisabledReason"
      :show-return="showReturn"
      :return-label="returnLabel"
      :return-disabled="returnDisabled"
      :return-disabled-reason="returnDisabledReason"
      :show-reject="showReject"
      :reject-label="rejectLabel"
      :reject-disabled="rejectDisabled"
      :reject-disabled-reason="rejectDisabledReason"
      :reject-require-confirm="rejectRequireConfirm"
      :reject-confirm-text="effectiveRejectConfirmText"
      :reject-confirm-btn="effectiveRejectConfirmBtn"
      :can-return-to-previous="canReturnToPrevious"
      :return-to-applicant-label="returnToApplicantLabel"
      :return-to-previous-label="returnToPreviousLabel"
      :requires-self-review="requiresSelfReview"
      :self-review-message="selfReviewMessage"
      :self-review-quick-reasons="selfReviewQuickReasons"
      :password-input-key="decisionSheetPasswordInputKey"
      @approve="handleDecisionSheetApprove"
      @return="handleDecisionSheetReturn"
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
  gap: var(--jg-space-xs);
  min-width: 0;
  scroll-margin-top: var(--jg-layout-header-height);
}

.jg-inline-approval__label {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-inline-approval__field-error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-inline-approval__self-review-hint {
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

.jg-inline-approval__actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-inline-approval__actions-error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-inline-approval__actions-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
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

  .jg-inline-approval__actions-row {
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
