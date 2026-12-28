<script lang="ts">
export type ApprovalDecisionSheetIntent = "approve" | "return" | "reject";

export type ApprovalDecisionReturnTarget = "applicant" | "previous";

export interface JgApprovalDecisionSummary {
  title?: string;
  nodeName?: string;
  handlerName?: string;
  payerName?: string;
  payerLabel?: string;
  payeeName?: string;
  payeeLabel?: string;
  payeeBankAccount?: string;
  payeeBankTail4?: string;
  amountText?: string;
  amountCents?: string | number | bigint | null;
  amountLabel?: string;
}

export const DEFAULT_APPROVAL_QUICK_COMMENTS = [
  "同意",
  "请补发票",
  "金额请核实",
  "收款人不对",
  "附件看不清"
] as const;

const APPROVAL_NODE_KEYWORD_RE =
  /(?:审批|复核|核对|确认|归档|用印|签认|会签|终审|初审|节点|岗位|主管|经理|总监|董事长|总经理|副总|财务|出纳|会计|合同|预算|材料|工程|综合|经办)/u;

export function appendApprovalQuickComment(current: string, chip: string): string {
  const trimmedChip = chip.trim();
  if (!trimmedChip) return current;
  const trimmedCurrent = current.trim();
  if (!trimmedCurrent) return trimmedChip;
  const parts = trimmedCurrent
    .split(/[；;]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.includes(trimmedChip)) {
    return trimmedCurrent;
  }
  const separator = /[；;，,。！!？?\s]$/u.test(trimmedCurrent) ? " " : "；";
  return `${trimmedCurrent}${separator}${trimmedChip}`;
}

export function resolveDecisionSheetHeaderNode(options: {
  nodeName?: string | null;
  nodeLabel?: string | null;
  handlerName?: string | null;
  panelTitle?: string | null;
}): { nodeBadge: string; handlerHint: string } {
  const explicitNode = (options.nodeName ?? "").trim();
  const rawLabel = (options.nodeLabel ?? "").trim();
  const explicitHandler = (options.handlerName ?? "").trim();
  const fallbackPanel = (options.panelTitle ?? "").trim();

  if (explicitNode) {
    const inferredHandler =
      explicitHandler ||
      (rawLabel && rawLabel !== explicitNode && !APPROVAL_NODE_KEYWORD_RE.test(rawLabel) ? rawLabel : "");
    return {
      nodeBadge: explicitNode,
      handlerHint: inferredHandler
    };
  }

  if (rawLabel) {
    if (APPROVAL_NODE_KEYWORD_RE.test(rawLabel)) {
      return {
        nodeBadge: rawLabel,
        handlerHint: explicitHandler && explicitHandler !== rawLabel ? explicitHandler : ""
      };
    }
    return {
      nodeBadge: fallbackPanel || "审批办理",
      handlerHint: explicitHandler || rawLabel
    };
  }

  return {
    nodeBadge: "",
    handlerHint: explicitHandler
  };
}

export function extractBankAccountTail4(
  payeeBankAccount?: string | null,
  explicitTail4?: string | null
): string {
  const direct = (explicitTail4 ?? "").replace(/\s+/gu, "").trim();
  if (direct) {
    return direct.slice(-4);
  }
  const raw = (payeeBankAccount ?? "").trim();
  if (!raw) return "";
  const digits = raw.replace(/\D+/gu, "");
  if (digits.length >= 4) {
    return digits.slice(-4);
  }
  const compact = raw.replace(/\s+/gu, "");
  return compact.length >= 4 ? compact.slice(-4) : compact;
}

export function isValidExplicitCents(value?: string | number | bigint | null): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "bigint") return true;
  if (typeof value === "number") return Number.isSafeInteger(value);
  const normalized = value.trim().replace(/\u2212/gu, "-");
  return /^[+-]?\d+$/u.test(normalized);
}

export function extractNumericYuanText(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/\u2212/gu, "-")
    .replace(/[¥￥,\s]/gu, "")
    .replace(/元$/u, "");
  if (!cleaned) return null;
  if (!/^[+-]?\d+(?:\.\d{1,4})?$/u.test(cleaned)) return null;
  return cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
}
</script>

<script setup lang="ts">
import { isPasswordFieldErrorCode } from "@jiangkong/shared-domain";
import { computed, nextTick, ref, watch } from "vue";
import {
  formatRmbUppercase,
  formatRmbUppercaseFromCents
} from "../lib/rmb-uppercase";
import ApprovalSelfReviewFields, {
  DEFAULT_SELF_REVIEW_QUICK_REASONS
} from "./ApprovalSelfReviewFields.vue";
import JgActionButton from "./JgActionButton.vue";
import JgAmount from "./JgAmount.vue";
import JgStatusTag from "./JgStatusTag.vue";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title?: string;
    panelTitle?: string;
    nodeName?: string;
    nodeLabel?: string;
    handlerName?: string;
    payerName?: string;
    payerLabel?: string;
    payeeName?: string;
    payeeLabel?: string;
    payeeBankAccount?: string;
    payeeBankTail4?: string;
    amountText?: string;
    amountCents?: string | number | bigint | null;
    amountLabel?: string;
    initialIntent?: ApprovalDecisionSheetIntent;
    comment?: string;
    commentPlaceholder?: string;
    quickComments?: readonly string[];
    busy?: boolean;
    error?: string;
    errorCode?: string | null;
    showApprove?: boolean;
    approveLabel?: string;
    approveDisabled?: boolean;
    approveDisabledReason?: string;
    showReturn?: boolean;
    returnLabel?: string;
    returnDisabled?: boolean;
    returnDisabledReason?: string;
    returnConsequenceHint?: string;
    showReject?: boolean;
    rejectLabel?: string;
    rejectDisabled?: boolean;
    rejectDisabledReason?: string;
    rejectConsequenceHint?: string;
    rejectRequireConfirm?: boolean;
    rejectConfirmVisible?: boolean;
    rejectConfirmText?: string;
    rejectConfirmBtn?: string;
    canReturnToPrevious?: boolean;
    returnTarget?: ApprovalDecisionReturnTarget;
    returnToApplicantLabel?: string;
    returnToPreviousLabel?: string;
    requiresSelfReview?: boolean;
    selfReviewMessage?: string;
    selfReviewQuickReasons?: readonly string[];
    passwordInputKey?: number;
    selfReviewReason?: string;
    confirmationPassword?: string;
    commentError?: string;
    selfReviewReasonError?: string;
    confirmationPasswordError?: string;
  }>(),
  {
    title: "审批确认",
    panelTitle: "",
    nodeName: "",
    nodeLabel: "",
    handlerName: "",
    payerName: "",
    payerLabel: "付款方 / 付款单位",
    payeeName: "",
    payeeLabel: "收款户名 / 收款方",
    payeeBankAccount: "",
    payeeBankTail4: "",
    amountText: "",
    amountCents: null,
    amountLabel: "本次审批金额",
    initialIntent: "approve",
    comment: "",
    commentPlaceholder: "可点选快捷意见，或输入审批意见（退回/否决时必填）",
    quickComments: () => DEFAULT_APPROVAL_QUICK_COMMENTS,
    busy: false,
    error: "",
    errorCode: null,
    showApprove: true,
    approveLabel: "确认同意",
    approveDisabled: false,
    approveDisabledReason: "",
    showReturn: false,
    returnLabel: "退回修改",
    returnDisabled: false,
    returnDisabledReason: "",
    returnConsequenceHint: "回到发起人手上，修改后可重提",
    showReject: false,
    rejectLabel: "否决作废",
    rejectDisabled: false,
    rejectDisabledReason: "",
    rejectConsequenceHint: "整单作废，不可重提",
    rejectRequireConfirm: false,
    rejectConfirmVisible: undefined,
    rejectConfirmText: "否决作废后本轮审批将终止，确认继续？",
    rejectConfirmBtn: "确认否决作废",
    canReturnToPrevious: false,
    returnTarget: "applicant",
    returnToApplicantLabel: "退回原发起人修改重提",
    returnToPreviousLabel: "退回上一审批节点重审",
    requiresSelfReview: false,
    selfReviewMessage: undefined,
    selfReviewQuickReasons: () => DEFAULT_SELF_REVIEW_QUICK_REASONS,
    passwordInputKey: undefined,
    selfReviewReason: "",
    confirmationPassword: "",
    commentError: "",
    selfReviewReasonError: "",
    confirmationPasswordError: ""
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  "update:comment": [value: string];
  "update:returnTarget": [value: ApprovalDecisionReturnTarget];
  "update:selfReviewReason": [value: string];
  "update:confirmationPassword": [value: string];
  "update:rejectConfirmVisible": [value: boolean];
  approve: [];
  return: [];
  reject: [];
  "reject-confirm": [];
  close: [];
}>();

const commentTextareaRef = ref<{
  focus?: (options?: { preventScroll?: boolean }) => void;
  $el?: HTMLElement;
} | null>(null);
const selfReviewFieldsRef = ref<{ focusField?: (field: "reason" | "password") => void } | null>(null);
const internalRejectConfirmVisible = ref(false);
const internalPasswordKey = ref(0);

const resolvedTitle = computed(() => props.title.trim() || "审批确认");
const headerNodeDisplay = computed(() =>
  resolveDecisionSheetHeaderNode({
    nodeName: props.nodeName,
    nodeLabel: props.nodeLabel,
    handlerName: props.handlerName,
    panelTitle: props.panelTitle
  })
);
const normalizedError = computed(() => props.error.trim());
const normalizedCommentError = computed(() => props.commentError.trim());
const isServerPasswordError = computed(() =>
  Boolean(
    props.requiresSelfReview &&
      normalizedError.value &&
      (isPasswordFieldErrorCode(props.errorCode) || normalizedError.value.includes("密码"))
  )
);
const effectiveConfirmationPasswordError = computed(() => {
  if (props.confirmationPasswordError.trim()) return props.confirmationPasswordError.trim();
  if (isServerPasswordError.value) return normalizedError.value;
  return "";
});
const resolvedPasswordInputKey = computed(() =>
  props.passwordInputKey !== undefined ? props.passwordInputKey : internalPasswordKey.value
);

const resolvedPayerName = computed(() => props.payerName.trim());
const resolvedPayerLabel = computed(() => props.payerLabel.trim() || "付款方 / 付款单位");
const resolvedPayeeName = computed(() => props.payeeName.trim());
const resolvedPayeeLabel = computed(() => props.payeeLabel.trim() || "收款户名 / 收款方");
const bankTail4 = computed(() =>
  extractBankAccountTail4(props.payeeBankAccount, props.payeeBankTail4)
);

const hasExplicitCents = computed(() => isValidExplicitCents(props.amountCents));

const parsedAmountYuan = computed(() =>
  hasExplicitCents.value ? null : extractNumericYuanText(props.amountText)
);

const hasNumericAmount = computed(() =>
  hasExplicitCents.value || parsedAmountYuan.value !== null
);

const hasAmountDisplay = computed(() =>
  hasNumericAmount.value || Boolean(props.amountText.trim() && props.amountText.trim() !== "-")
);

const hasSummaryRecitation = computed(() =>
  Boolean(resolvedPayerName.value || resolvedPayeeName.value || bankTail4.value || hasAmountDisplay.value)
);

const rmbUppercaseText = computed(() => {
  if (hasExplicitCents.value && props.amountCents !== null && props.amountCents !== undefined) {
    return formatRmbUppercaseFromCents(props.amountCents);
  }
  if (parsedAmountYuan.value) {
    return formatRmbUppercase(parsedAmountYuan.value);
  }
  return null;
});

const commentModel = computed<string>({
  get: () => props.comment,
  set: (value: string) => emit("update:comment", value)
});

const returnTargetModel = computed<ApprovalDecisionReturnTarget>({
  get: () => props.returnTarget,
  set: (value: ApprovalDecisionReturnTarget) => emit("update:returnTarget", value)
});

const selfReviewReasonModel = computed<string>({
  get: () => props.selfReviewReason,
  set: (value: string) => emit("update:selfReviewReason", value)
});

const confirmationPasswordModel = computed<string>({
  get: () => props.confirmationPassword,
  set: (value: string) => emit("update:confirmationPassword", value)
});

const showReturnTargetSelector = computed(
  () => Boolean(props.canReturnToPrevious && (props.showReturn || props.showReject))
);

const effectiveReturnTarget = computed<ApprovalDecisionReturnTarget>(() =>
  showReturnTargetSelector.value ? returnTargetModel.value : "applicant"
);

const rejectFollowsReturnTarget = computed(
  () => !props.showReturn && effectiveReturnTarget.value === "previous"
);

const effectiveReturnLabel = computed(() =>
  effectiveReturnTarget.value === "previous" ? props.returnToPreviousLabel : props.returnLabel
);

const effectiveReturnConsequenceHint = computed(() =>
  effectiveReturnTarget.value === "previous"
    ? "退回上一节点重新审核，单据内容保持锁定"
    : props.returnConsequenceHint
);

const effectiveRejectLabel = computed(() =>
  rejectFollowsReturnTarget.value ? props.returnToPreviousLabel : props.rejectLabel
);

const effectiveRejectConsequenceHint = computed(() =>
  rejectFollowsReturnTarget.value
    ? "退回上一节点重新审核，单据内容保持锁定"
    : props.rejectConsequenceHint
);

const effectiveRejectConfirmText = computed(() =>
  rejectFollowsReturnTarget.value
    ? "确认退回上一审批节点重审？上一节点处理人将收到重审待办，单据内容保持锁定。"
    : props.rejectConfirmText
);

const effectiveRejectConfirmBtn = computed(() =>
  rejectFollowsReturnTarget.value ? "确认退回上一节点" : props.rejectConfirmBtn
);

const rejectConfirmOpen = computed<boolean>({
  get: () =>
    props.rejectConfirmVisible !== undefined
      ? props.rejectConfirmVisible
      : internalRejectConfirmVisible.value,
  set: (value: boolean) => {
    internalRejectConfirmVisible.value = value;
    emit("update:rejectConfirmVisible", value);
  }
});

function isDesktopViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return !window.matchMedia("(max-width: 767px)").matches;
}

function clearPlaintextPasswordIfPresent() {
  if (props.confirmationPassword !== "") {
    emit("update:confirmationPassword", "");
  }
}

function focusCommentInput() {
  const target = commentTextareaRef.value;
  if (!target) return;
  const rootEl = target.$el;
  if (rootEl && typeof rootEl.scrollIntoView === "function") {
    rootEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  if (typeof target.focus === "function") {
    target.focus();
    return;
  }
  if (rootEl && typeof rootEl.querySelector === "function") {
    rootEl.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }
}

function focusField(field: "comment" | "selfReviewReason" | "confirmationPassword") {
  if (field === "comment") {
    focusCommentInput();
    return;
  }
  if (field === "selfReviewReason") {
    selfReviewFieldsRef.value?.focusField?.("reason");
    return;
  }
  selfReviewFieldsRef.value?.focusField?.("password");
}

defineExpose({
  focusField
});

watch(
  [() => props.visible, () => props.initialIntent],
  async ([nextVisible, nextIntent], [prevVisible]) => {
    if (!nextVisible) {
      rejectConfirmOpen.value = false;
      if (prevVisible) {
        clearPlaintextPasswordIfPresent();
      }
      return;
    }
    if (!prevVisible) {
      internalPasswordKey.value += 1;
    }
    if (isDesktopViewport() && (nextIntent === "return" || nextIntent === "reject")) {
      await nextTick();
      if (props.visible) {
        focusCommentInput();
      }
    }
  },
  { immediate: true }
);

watch(
  [() => props.visible, isServerPasswordError, normalizedError, () => props.busy],
  async ([visible, pwdErr, , busy], [, prevPwdErr, prevErr, prevBusy]) => {
    if (!visible || busy || !pwdErr) return;
    const errorArrived = !prevPwdErr || normalizedError.value !== prevErr || prevBusy;
    if (!errorArrived) return;
    await nextTick();
    if (props.visible && !props.busy) {
      focusField("confirmationPassword");
    }
  }
);

function handleSelfReviewQuickReasonSelected() {
  if (!isDesktopViewport()) return;
  void nextTick(() => {
    if (props.visible && !props.busy) {
      focusField("confirmationPassword");
    }
  });
}

function handleSelfReviewEnterSubmit() {
  if (props.busy) return;
  if (props.initialIntent === "return" && props.showReturn && !props.returnDisabled) {
    emit("return");
    return;
  }
  if (props.initialIntent === "reject" && props.showReject && !props.rejectDisabled) {
    handleRejectTrigger();
    return;
  }
  if (props.showApprove && !props.approveDisabled) {
    emit("approve");
  }
}

function applyQuickComment(text: string) {
  if (props.busy) return;
  commentModel.value = appendApprovalQuickComment(commentModel.value, text);
}

function handleRejectTrigger() {
  if (props.busy || props.rejectDisabled) return;
  if (props.rejectConfirmVisible === undefined && props.rejectRequireConfirm) {
    rejectConfirmOpen.value = true;
    return;
  }
  emit("reject");
}

function handleRejectConfirmSubmit() {
  if (props.busy || props.rejectDisabled) return;
  rejectConfirmOpen.value = false;
  if (props.rejectConfirmVisible === undefined) {
    emit("reject");
  } else {
    emit("reject-confirm");
  }
}

function handleRejectConfirmCancel() {
  if (props.busy) return;
  rejectConfirmOpen.value = false;
}

function handleVisibleChange(nextVisible: boolean) {
  if (!nextVisible && props.busy) return;
  if (!nextVisible) {
    rejectConfirmOpen.value = false;
    clearPlaintextPasswordIfPresent();
  }
  emit("update:visible", nextVisible);
  if (!nextVisible) {
    emit("close");
  }
}
</script>

<template>
  <t-dialog
    :visible="visible"
    attach="body"
    placement="center"
    width="min(var(--jg-dialog-width-sm), 94vw)"
    class="jg-approval-decision-sheet-ctx"
    dialog-class-name="jg-approval-decision-sheet"
    :footer="showApprove || showReturn"
    :destroy-on-close="true"
    :close-btn="!busy"
    :close-on-overlay-click="!busy"
    :close-on-esc-keydown="!busy"
    :z-index="2555"
    :aria-label="resolvedTitle"
    @update:visible="handleVisibleChange"
  >
    <template #header>
      <div class="jg-decision-sheet__header">
        <div class="jg-decision-sheet__header-main">
          <h2 class="jg-decision-sheet__title">
            {{ resolvedTitle }}
          </h2>
          <JgStatusTag
            v-if="headerNodeDisplay.nodeBadge"
            :label="headerNodeDisplay.nodeBadge"
            tone="primary"
            variant="dot"
            size="small"
            data-testid="decision-sheet-node-badge"
          />
        </div>
        <span
          v-if="headerNodeDisplay.handlerHint"
          class="jg-decision-sheet__handler-hint"
          data-testid="decision-sheet-handler-hint"
        >
          待办人：{{ headerNodeDisplay.handlerHint }}
        </span>
      </div>
    </template>

    <div
      class="jg-decision-sheet"
      :data-intent="initialIntent"
      data-testid="jg-approval-decision-sheet"
    >
      <t-alert
        v-if="normalizedError"
        theme="error"
        :message="normalizedError"
        data-testid="decision-sheet-error"
      />

      <section
        v-if="hasSummaryRecitation"
        class="jg-decision-sheet__summary"
        aria-label="核心付款方、收款方与金额复核"
        data-testid="decision-sheet-summary"
      >
        <div
          v-if="resolvedPayerName"
          class="jg-decision-sheet__summary-block"
        >
          <span class="jg-decision-sheet__summary-label">{{ resolvedPayerLabel }}</span>
          <span
            class="jg-decision-sheet__payer-name"
            data-testid="decision-sheet-payer"
          >{{ resolvedPayerName }}</span>
        </div>

        <div
          v-if="resolvedPayeeName || bankTail4"
          class="jg-decision-sheet__summary-block"
        >
          <span class="jg-decision-sheet__summary-label">{{ resolvedPayeeLabel }}</span>
          <div class="jg-decision-sheet__payee-row">
            <span
              class="jg-decision-sheet__payee-name"
              data-testid="decision-sheet-payee"
            >{{ resolvedPayeeName || "未登记" }}</span>
            <span
              v-if="bankTail4"
              class="jg-decision-sheet__bank-tail jg-mono-code"
              data-testid="decision-sheet-bank-tail"
            >银行尾号 {{ bankTail4 }}</span>
          </div>
        </div>

        <div
          v-if="hasAmountDisplay"
          class="jg-decision-sheet__summary-block"
        >
          <span class="jg-decision-sheet__summary-label">{{ amountLabel }}</span>
          <JgAmount
            v-if="hasNumericAmount"
            :cents="hasExplicitCents ? amountCents : undefined"
            :value="hasExplicitCents ? undefined : parsedAmountYuan"
            size="summary"
            align="left"
            data-testid="decision-sheet-amount"
          />
          <span
            v-else
            class="jg-decision-sheet__amount-fallback"
            data-testid="decision-sheet-amount"
          >{{ amountText }}</span>
          <p
            v-if="rmbUppercaseText"
            class="jg-decision-sheet__rmb-uppercase"
            data-testid="decision-sheet-rmb-uppercase"
          >
            人民币大写：{{ rmbUppercaseText }}
          </p>
        </div>
      </section>

      <div class="jg-decision-sheet__opinion">
        <span class="jg-decision-sheet__field-label">快捷意见（点选即追加，可继续修改）</span>
        <div
          class="jg-decision-sheet__quick-list"
          role="group"
          aria-label="快捷审批意见"
        >
          <t-button
            v-for="chip in quickComments"
            :key="chip"
            size="small"
            variant="outline"
            theme="default"
            class="jg-decision-sheet__quick-chip"
            :disabled="busy"
            :data-quick-comment="chip"
            @click="applyQuickComment(chip)"
          >
            {{ chip }}
          </t-button>
        </div>
        <t-textarea
          ref="commentTextareaRef"
          v-model="commentModel"
          :placeholder="commentPlaceholder"
          :disabled="busy"
          :status="normalizedCommentError ? 'error' : 'default'"
          :autosize="{ minRows: 2, maxRows: 4 }"
          data-testid="decision-sheet-comment"
        />
        <p
          v-if="normalizedCommentError"
          class="jg-decision-sheet__field-error"
          role="alert"
          data-testid="decision-sheet-comment-error"
        >
          {{ normalizedCommentError }}
        </p>
      </div>

      <div
        v-if="showReturnTargetSelector"
        class="jg-decision-sheet__return-target"
        data-testid="decision-sheet-return-target"
      >
        <span class="jg-decision-sheet__field-label">退回 / 驳回方式</span>
        <t-radio-group
          v-model="returnTargetModel"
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

      <div
        v-if="requiresSelfReview"
        class="jg-decision-sheet__self-review"
        data-testid="decision-sheet-self-review"
      >
        <ApprovalSelfReviewFields
          ref="selfReviewFieldsRef"
          :required="requiresSelfReview"
          :compact="true"
          :disabled="busy"
          :message="selfReviewMessage"
          :quick-reasons="selfReviewQuickReasons"
          :password-input-key="resolvedPasswordInputKey"
          :reason-error="selfReviewReasonError"
          :password-error="effectiveConfirmationPasswordError"
          :self-review-reason="selfReviewReasonModel"
          :confirmation-password="confirmationPasswordModel"
          @update:self-review-reason="(value: string) => { selfReviewReasonModel = value; }"
          @update:confirmation-password="(value: string) => { confirmationPasswordModel = value; }"
          @quick-reason-selected="handleSelfReviewQuickReasonSelected"
          @enter-submit="handleSelfReviewEnterSubmit"
        />
      </div>

      <div
        v-if="showReject"
        class="jg-decision-sheet__danger-zone"
        data-testid="decision-sheet-danger-zone"
      >
        <JgActionButton
          class="jg-decision-sheet__reject-link"
          theme="danger"
          variant="text"
          :loading="busy"
          :disabled="rejectDisabled || busy"
          :disabled-reason="busy ? '正在提交审批，请稍候' : rejectDisabledReason"
          data-sheet-action="reject"
          @click="handleRejectTrigger"
        >
          {{ effectiveRejectLabel }}
        </JgActionButton>
        <span
          class="jg-decision-sheet__consequence"
          data-testid="decision-sheet-reject-hint"
        >
          {{ effectiveRejectConsequenceHint }}
        </span>
      </div>
    </div>

    <template
      v-if="showApprove || showReturn"
      #footer
    >
      <div
        class="jg-decision-sheet__actions"
        data-testid="decision-sheet-primary-actions"
      >
        <div
          v-if="showReturn"
          class="jg-decision-sheet__secondary-item"
          data-testid="decision-sheet-secondary-actions"
        >
          <JgActionButton
            class="jg-decision-sheet__secondary-btn"
            theme="default"
            variant="outline"
            :loading="busy"
            :disabled="returnDisabled || busy"
            :disabled-reason="busy ? '正在提交审批，请稍候' : returnDisabledReason"
            data-sheet-action="return"
            @click="emit('return')"
          >
            {{ effectiveReturnLabel }}
          </JgActionButton>
          <span
            class="jg-decision-sheet__consequence"
            data-testid="decision-sheet-return-hint"
          >
            {{ effectiveReturnConsequenceHint }}
          </span>
        </div>

        <div
          v-if="showApprove"
          class="jg-decision-sheet__primary-wrap"
        >
          <JgActionButton
            class="jg-decision-sheet__primary-btn"
            theme="primary"
            :loading="busy"
            :disabled="approveDisabled || busy"
            :disabled-reason="busy ? '正在提交审批，请稍候' : approveDisabledReason"
            data-sheet-action="approve"
            @click="emit('approve')"
          >
            {{ approveLabel }}
          </JgActionButton>
        </div>
      </div>
    </template>
  </t-dialog>

  <t-dialog
    :visible="rejectConfirmOpen"
    attach="body"
    placement="center"
    width="min(400px, 90vw)"
    class="jg-approval-reject-confirm-ctx"
    :footer="false"
    :destroy-on-close="true"
    :close-btn="!busy"
    :close-on-overlay-click="!busy"
    :close-on-esc-keydown="!busy"
    :z-index="2560"
    :aria-label="effectiveRejectLabel"
    data-testid="decision-sheet-reject-confirm-dialog"
    @update:visible="(next: boolean) => { if (!next) handleRejectConfirmCancel(); }"
  >
    <template #header>
      <h3 class="jg-decision-sheet__confirm-title">
        {{ effectiveRejectLabel }}确认
      </h3>
    </template>
    <div class="jg-decision-sheet__confirm-body">
      <p class="jg-decision-sheet__confirm-text">
        {{ effectiveRejectConfirmText }}
      </p>
      <div class="jg-decision-sheet__confirm-actions">
        <t-button
          variant="outline"
          theme="default"
          class="jg-decision-sheet__confirm-btn"
          :disabled="busy"
          data-testid="decision-sheet-reject-confirm-cancel"
          @click="handleRejectConfirmCancel"
        >
          取消
        </t-button>
        <t-button
          theme="danger"
          class="jg-decision-sheet__confirm-btn"
          :loading="busy"
          :disabled="busy"
          data-testid="decision-sheet-reject-confirm-submit"
          @click="handleRejectConfirmSubmit"
        >
          {{ effectiveRejectConfirmBtn }}
        </t-button>
      </div>
    </div>
  </t-dialog>
</template>

<style scoped>
.jg-decision-sheet__header {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding-right: var(--jg-space-xl);
}

.jg-decision-sheet__header-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-decision-sheet__handler-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-decision-sheet__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-card-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  overflow-wrap: break-word;
}

.jg-decision-sheet {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-decision-sheet__summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.jg-decision-sheet__summary-block {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-decision-sheet__summary-label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-compact);
}

.jg-decision-sheet__payee-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-md);
  min-width: 0;
}

.jg-decision-sheet__payer-name,
.jg-decision-sheet__payee-name {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-decision-sheet__bank-tail {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-decision-sheet__amount-fallback {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-decision-sheet__rmb-uppercase {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-body);
  overflow-wrap: break-word;
}

.jg-decision-sheet__opinion,
.jg-decision-sheet__return-target,
.jg-decision-sheet__self-review {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-decision-sheet__field-label {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-decision-sheet__field-error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-decision-sheet__quick-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.jg-decision-sheet__quick-chip {
  flex: 0 0 auto;
}

.jg-decision-sheet__danger-zone {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) dashed var(--jg-color-border);
}

.jg-decision-sheet__reject-link {
  min-height: 44px;
  padding-inline: var(--jg-space-xs);
}

.jg-decision-sheet__actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  width: 100%;
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-decision-sheet__secondary-item {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-decision-sheet__secondary-item :deep(.jg-disabled-btn-wrap),
.jg-decision-sheet__secondary-btn {
  width: 100%;
  min-height: 44px;
}

.jg-decision-sheet__consequence {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  text-align: center;
}

.jg-decision-sheet__primary-wrap :deep(.jg-disabled-btn-wrap),
.jg-decision-sheet__primary-btn {
  width: 100%;
  min-height: 44px;
}

.jg-decision-sheet__confirm-title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-decision-sheet__confirm-body {
  display: grid;
  gap: var(--jg-space-lg);
}

.jg-decision-sheet__confirm-text {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-decision-sheet__confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.jg-decision-sheet__confirm-btn {
  min-height: 44px;
}

@media (max-width: 767px) {
  .jg-decision-sheet__header {
    padding-right: var(--jg-space-lg);
  }

  .jg-decision-sheet__confirm-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .jg-decision-sheet__confirm-btn {
    width: 100%;
  }

  :global(.t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog__position) {
    align-items: flex-end;
    padding: 0;
  }

  :global(.t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet) {
    display: flex;
    flex-direction: column;
    width: 100% !important;
    max-width: 100%;
    max-height: var(--jg-visible-height, 100dvh);
    margin: 0;
    padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom));
    border-radius: var(--jg-radius-overlay) var(--jg-radius-overlay) 0 0;
  }

  :global(.t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet .t-dialog__body) {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  :global(.t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet .t-dialog__footer) {
    flex-shrink: 0;
    padding-top: var(--jg-space-xs);
    padding-bottom: 0;
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet) {
    max-height: var(--jg-visible-height, 100dvh);
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet .t-dialog__header) {
    padding-bottom: var(--jg-space-xs);
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-approval-decision-sheet-ctx .t-dialog.jg-approval-decision-sheet .t-dialog__body) {
    padding-top: var(--jg-space-xs);
    padding-bottom: var(--jg-space-xs);
  }

  html[data-keyboard="open"] .jg-decision-sheet__actions {
    gap: var(--jg-space-sm);
    padding-top: var(--jg-space-xs);
  }

  html[data-keyboard="open"] .jg-decision-sheet__handler-hint,
  html[data-keyboard="open"] .jg-decision-sheet__consequence {
    display: none;
  }
}
</style>
