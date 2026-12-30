<script setup lang="ts">
import { chinaDateOnly, GENERAL_PROCUREMENT_CATEGORIES, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { fetchFundAccounts, type FundAccount } from "../../api/fund-account.api";
import {
  eligibleOperationalFundingSources,
  isCrossCompanyOperationalProxy,
  operationalFundingSourceLabel,
  planOperationalAutoAllocations
} from "../../lib/registered-operational-funding";
import {
  resolveOperationalPaymentOpeningPolicy,
  validateOperationalPaymentOpeningSelection,
  type OperationalPaymentOpeningTreatment
} from "../../lib/operational-payment-opening";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import { registerApprovalDraftHandler } from "../../lib/use-unsaved-changes-guard";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { isContinuousApprovalQuery } from "../../lib/approval-queue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import JgVoidRemainingAfterPayField from "../../components/JgVoidRemainingAfterPayField.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import type { UploadFile } from "tdesign-vue-next";
import { toastError, toastSuccess, toastWarning } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { normalizeDateOnlyInput } from "../../lib/business-entry-adapters";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import {
  abandonExpenseClaim,
  adjustExpenseClaimPaymentSubject,
  appendExpenseClaimAttachment,
  attachExpenseClaimAttachment,
  fetchExpenseClaimActionCapability,
  fetchExpenseClaimDetail,
  fetchExpenseClaimSelectableProcurements,
  generateExpenseClaimFinalPaymentPdf,
  recordExpenseClaimPayment,
  voidExpenseClaimRemaining,
  removeExpenseClaimAttachment,
  reverseExpenseClaimPaymentExecution,
  reviewExpenseClaim,
  submitExpenseClaim,
  deleteExpenseClaimDraft,
  editReturnedExpenseClaimDraft,
  withdrawExpenseClaim,
  uploadExpenseClaimAppendAttachmentFile,
  uploadExpenseClaimDraftAttachmentFile,
  uploadExpenseClaimPaymentVoucherFile,
  type EditReturnedExpenseClaimDraftInput,
  type ExpenseClaimDetailReadModel,
  type ExpenseClaimPaymentInput,
  type ExpensePaymentSubjectKind,
  type ExpenseRegisteredFundingInput,
  type SelectableAdvanceProcurement
} from "../../api/expense-claim.api";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import JgResultState from "../../components/JgResultState.vue";
import LinkedProcurementsSummaryCard from "./components/LinkedProcurementsSummaryCard.vue";
import {
  computeExpenseClaimFundsSummary,
  displayExpenseAmount,
  parseExpenseAmountYuan,
  resolveExpenseClaimHeaderCurrentNode,
  resolveExpenseClaimHeaderNextStep,
  validateExpenseQuantity
} from "./expense-claim-money";
import type { ExpenseClaimLineDraft } from "./components/ExpenseClaimLineEditor.vue";
import ExpenseClaimLinesCards from "./components/ExpenseClaimLinesCards.vue";
import ExpenseClaimNonLoanFundsCard from "./components/ExpenseClaimNonLoanFundsCard.vue";
import ExpenseClaimAttachmentGallery from "./components/ExpenseClaimAttachmentGallery.vue";
import ExpenseClaimApprovalPayeeSummary from "./components/ExpenseClaimApprovalPayeeSummary.vue";
import ExpenseClaimAttachmentUploader from "./components/ExpenseClaimAttachmentUploader.vue";
import ExpenseClaimLoanFundsPanel from "./components/ExpenseClaimLoanFundsPanel.vue";
import ExpenseClaimPaymentExecutionForm from "./components/ExpenseClaimPaymentExecutionForm.vue";
import ExpenseClaimDraftEditView, { type ExpenseClaimReturnedDraftForm } from "./components/ExpenseClaimDraftEditView.vue";
import ExpenseClaimPaymentSubjectView from "./components/ExpenseClaimPaymentSubjectView.vue";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import {
  formatExpenseOwnerDisplay,
  formatExpensePaymentMethodLabel,
  isExpenseProxySubmission,
  normalizeExpensePaymentMethod,
  resolveExpensePayeeDisplay
} from "../../lib/expense-payee-display";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import {
  canExecuteFundAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";

const props = defineProps<{
  workbenchAction?: "register" | "record";
  actionPage?: "edit-draft" | "adjust-payment-subject" | "record-payment";
}>();
const route = useRoute();
const auth = useAuthStore();
const router = useRouter();
const latestApprovalFlow = ref<ApprovalProgress | null>(null);

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyExpenseClaimContinuousApprovalCompleted(action: string, claimId: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "expense_claim",
      businessId: claimId,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkExpenseClaimStolenError(error: unknown, action: string, claimId: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, "费用审批办理失败")
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    action,
    businessType: "expense_claim",
    businessId: claimId,
    routeFullPath: route.fullPath
  });
}
const expenseWorkbenchPath = "/费用与报销工作台";
const approvalCenterPath = "/审批中心";
const previousPage = router.options.history.state.back;
const previousPath = typeof previousPage === "string" ? router.resolve(previousPage).path : undefined;
const returnPath = expenseWorkbenchPath;
const postReturnPath =
  route.query.from === "approval-center" || previousPath === approvalCenterPath
    ? approvalCenterPath
    : returnPath;
const paymentWorkbenchReturn = computed(() => ({
  path: "/付款工作台",
  query: {
    ...(props.workbenchAction === "record" ? { view: "paid" } : {}),
    project: route.query.project,
    kind: route.query.kind,
    search: route.query.search
  }
}));

function returnToPaymentWorkbench() {
  void router.push(paymentWorkbenchReturn.value);
}

function returnToLedger() {
  if (previousPath === returnPath) router.back();
  else void router.push(returnPath);
}

const loading = ref(false);
const loadError = ref("");
const actionError = ref("");
const submitting = ref(false);
const resubmittingAfterDraftSave = ref(false);
const abandonVisible = ref(false);
const abandonError = ref("");
const abandonTarget = ref<{ claimId: string; actorId: string; expectedUpdatedAt: string } | null>(null);
const draftEditorVisible = ref(false);
const draftWriteError = ref("");
const draftEditViewRef = ref<{ commitActiveEdit?: () => Promise<void> } | null>(null);
const withdrawDialogVisible = ref(false);
const withdrawReason = ref("");
const withdrawDialogError = ref("");
const withdrawalTarget = ref<{ claimId: string; actorId: string; approvalInstanceId: string } | null>(null);
const draftEditTarget = ref<{ claimId: string; actorId: string; expectedUpdatedAt: string; originalLines: string; originalLinkedKeys: string[] } | null>(null);
const draftSelectableProcurements = ref<SelectableAdvanceProcurement[]>([]);
const draftSelectableProcurementsLoading = ref(false);
const draftSelectableProcurementsError = ref("");
const draftForm = ref<ExpenseClaimReturnedDraftForm>({
  reason: "",
  paymentSubjectChoice: "",
  costBearingCompany: "organization",
  amountYuan: "",
  incidentalExpenseCategory: "",
  loanFundingChannel: "company",
  loanExpectedClearanceOn: "",
  paymentMethod: "bank_transfer",
  payeeName: "",
  payeeAccountName: "",
  payeeBankName: "",
  payeeBankAccount: "",
  linkedProcurementKeys: [],
  lines: []
});
const standaloneIncidentalCategoryOptions = [
  { label: "非材料临时服务", value: "temporary_service" },
  { label: "临时机械台班", value: "temporary_machinery_shift" },
  { label: "零星用工", value: "sporadic_labor" },
  { label: "其他非材料临时费用", value: "other_incidental" }
];
const returnedBearingOptions = computed(() => {
  const row = detail.value;
  const choices = (row?.bearingCompanyOptions ?? []).map(option => ({ label: option.companyNameSnapshot, value: option.companyEntityId }));
  if (row?.costBearingCompanyEntityId && !choices.some(option => option.value === row.costBearingCompanyEntityId)) {
    choices.push({ label: row.costBearingCompanyName ?? "原承担公司（待核对）", value: row.costBearingCompanyEntityId });
  }
  return [
    { label: "归属本项目", value: "pending" },
    ...(!row?.costBearingCompanySpecified && row?.companyEntityNameSnapshot ? [{ label: `沿用原使用单位（${row.companyEntityNameSnapshot}）`, value: "organization" }] : []),
    ...choices
  ];
});
const paymentSubjectAdjustOptions = computed(() => {
  const companies = (detail.value?.paymentSubjectCompanyEntities ?? []).map((company) => ({
    label: company.name,
    value: `company:${company.id}`
  }));
  const currentCompanyId = detail.value?.paymentSubjectCompanyEntityId;
  if (currentCompanyId && !companies.some((item) => item.value === `company:${currentCompanyId}`)) {
    companies.unshift({
      label: detail.value?.paymentSubjectNameSnapshot ?? detail.value?.companyEntityNameSnapshot ?? "原付款公司",
      value: `company:${currentCompanyId}`
    });
  }
  if (detail.value?.projectId) {
    return [
      { label: "公共现金（现金账户）", value: "public_cash" },
      { label: "待付款时确定", value: "pending" },
      ...companies
    ];
  }
  return [
    ...companies,
    { label: "公共现金（现金账户）", value: "public_cash" }
  ];
});
const displayPaymentSubjectName = computed(() =>
  detail.value?.paymentSubjectNameSnapshot ?? detail.value?.companyEntityNameSnapshot ?? "待付款时确定"
);
const isProjectBorneClaim = computed(() => Boolean(
  detail.value?.projectId && detail.value.costBearingCompanySpecified && !detail.value.costBearingCompanyEntityId
));
const displayCostBearingLabel = computed(() => {
  const row = detail.value;
  if (!row) return "—";
  if (row.projectId) {
    if (row.costBearingCompanySpecified) {
      return row.costBearingCompanyEntityId ? (row.costBearingCompanyName ?? "待归属") : "归属本项目";
    }
    return row.companyEntityNameSnapshot ?? "归属本项目";
  }
  return row.companyEntityNameSnapshot ?? displayPaymentSubjectName.value;
});
function paymentSubjectChoiceFromDetail(row: ExpenseClaimDetailReadModel) {
  if (row.paymentSubject === "public_cash") return "public_cash";
  if (row.paymentSubject === "pending") return "pending";
  const companyId = row.paymentSubjectCompanyEntityId;
  if (companyId) return `company:${companyId}`;
  return row.projectId ? "pending" : "public_cash";
}
function parsePaymentSubjectChoice(choice: string): { paymentSubjectKind: ExpensePaymentSubjectKind; companyEntityId: string | null } | null {
  if (choice === "public_cash") return { paymentSubjectKind: "public_cash", companyEntityId: null };
  if (choice === "pending") return { paymentSubjectKind: "pending", companyEntityId: null };
  if (choice.startsWith("company:")) {
    const id = choice.slice("company:".length);
    return id ? { paymentSubjectKind: "company", companyEntityId: id } : null;
  }
  return null;
}
const reviewVisible = ref(false);
const reviewError = ref("");
const reviewErrorCode = ref<string | null>(null);
const reviewing = ref(false);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);

function readStructuredErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

function clearInlineReviewError() {
  reviewError.value = "";
  reviewErrorCode.value = null;
}

function completeInlineApprovalDecision(outcome: InlineApprovalDecisionOutcome) {
  inlineApprovalPanelRef.value?.completeDecision?.(outcome);
}

function resetInlineApprovalPanel() {
  inlineApprovalPanelRef.value?.reset?.();
}

const paymentSubjectVisible = ref(false);
const paymentSubjectAdjusting = ref(false);
const paymentSubjectConfirmVisible = ref(false);
const paymentSubjectDialogError = ref("");
const paymentVisible = ref(false);
const paymentSubmitting = ref(false);
const paymentConfirmVisible = ref(false);
const paymentDialogError = ref("");
const finalPdfGenerating = ref(false);
const paymentVoucherFiles = ref<UploadFile[]>([]);
const paymentForm = ref({ amountCents: "", paidAt: chinaDateOnly(new Date()), paymentMethod: "银行转账", note: "" });
const paymentDirectorProxyReason = ref("");
const paymentBankFeeYuan = ref("");
const paymentSubjectForm = ref({ choice: "", costBearingToProject: false, reason: "" });
const reversePaymentTarget = ref<ExpenseClaimDetailReadModel["paymentExecutions"][number] | null>(null);
const reversePaymentSubmitting = ref(false);
const reversePaymentError = ref("");
const reversePaymentForm = ref({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});
watch(
  () => paymentSubjectForm.value.choice,
  (choice) => {
    if ((choice === "public_cash" || choice === "pending") && detail.value?.projectId && !isProjectBorneClaim.value) {
      paymentSubjectForm.value.costBearingToProject = true;
    }
  }
);
const leaveActionConfirmVisible = ref(false);
const pendingActionLeaveTarget = ref<RouteLocationRaw | null>(null);
let bypassActionLeaveGuard = false;
let initialActionDigest = "";
let initializedActionContextKey = "";
let loadRequestSeq = 0;
let attachmentUploadSeq = 0;
let lastProgressSyncKey = "";
const detailPagePath = computed(() => `/费用与报销/${encodeURIComponent(String(route.params.claimId ?? detail.value?.id ?? ""))}`);
const attachmentFiles = ref<UploadFile[]>([]);
const attachmentUploading = ref(false);
const attachmentCompressing = ref(false);
const attachmentUploadProgress = ref("");
const failedAttachmentFiles = ref<File[]>([]);
const attachmentCategory = ref<"invoice" | "receipt_or_other" | "other">("receipt_or_other");
const attachmentExpenseCategory = ref("");
const reviewForm = ref({ decision: "approve" as "approve" | "reject" | "return_to_previous", comment: "", selfReviewReason: "", confirmationPassword: "" });
const detail = ref<ExpenseClaimDetailReadModel | null>(null);
watch([() => route.params.claimId, () => auth.user?.id], () => {
  attachmentUploadSeq += 1;
  lastProgressSyncKey = "";
  abandonVisible.value = false;
  abandonError.value = "";
  abandonTarget.value = null;
  reviewVisible.value = false;
  reviewTarget.value = null;
  reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
  selectedApprovalDutyIndex.value = undefined;
  reviewError.value = "";
  reviewErrorCode.value = null;
  resetInlineApprovalPanel();
  appendUploaderExpanded.value = false;
  attachmentUploading.value = false;
  attachmentCompressing.value = false;
  tab.value = "business";
  latestApprovalFlow.value = null;
  paymentSubjectVisible.value = false;
  paymentSubjectConfirmVisible.value = false;
  paymentSubjectDialogError.value = "";
  paymentVisible.value = false;
  paymentConfirmVisible.value = false;
  paymentDialogError.value = "";
  reversePaymentTarget.value = null;
  reversePaymentSubmitting.value = false;
  reversePaymentError.value = "";
  reversePaymentForm.value = { reason: "", confirmationPassword: "", idempotencyKey: "" };
  leaveActionConfirmVisible.value = false;
  pendingActionLeaveTarget.value = null;
  draftEditorVisible.value = false;
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  withdrawalTarget.value = null;
  draftEditTarget.value = null;
  draftSelectableProcurements.value = [];
  draftSelectableProcurementsError.value = "";
  draftForm.value = {
    reason: "",
    paymentSubjectChoice: "",
    costBearingCompany: "organization",
    amountYuan: "",
    incidentalExpenseCategory: "",
    loanFundingChannel: "company",
    loanExpectedClearanceOn: "",
    paymentMethod: "bank_transfer",
    payeeName: "",
    payeeAccountName: "",
    payeeBankName: "",
    payeeBankAccount: "",
    linkedProcurementKeys: [],
    lines: []
  };
  draftWriteError.value = "";
  failedAttachmentFiles.value = [];
  attachmentUploadProgress.value = "";
});
const reviewTarget = ref<{ claimId: string; actorId?: string; parallel: boolean; approvalInstanceId?: string; currentNodeName?: string } | null>(null);
const selectedApprovalDutyIndex = ref<number>();
const approvalDuties = computed(() => detail.value?.approval?.actionableDuties);
const selectedApprovalDuty = computed(() => approvalDuties.value?.find(duty => duty.index === selectedApprovalDutyIndex.value));
const canSubmitReview = computed(() => {
  const approval = detail.value?.approval;
  const target = reviewTarget.value;
  if (!approval?.canReview || !target || detail.value?.id !== target.claimId) return false;
  if (!target.parallel) return approval.actionableDuties === undefined;
  return Boolean(target.approvalInstanceId && target.approvalInstanceId === approval.approvalInstanceId && selectedApprovalDuty.value);
});
const reviewSubmitDisabledReason = computed(() => {
  const approval = detail.value?.approval;
  const target = reviewTarget.value;
  if (!approval?.canReview) return "当前审批节点已办理或无办理权限";
  if (!target || detail.value?.id !== target.claimId) return "审批上下文正在同步，请稍候";
  if (target.parallel && !selectedApprovalDuty.value) return "请先选择当前需要办理的审批职责";
  if (!canSubmitReview.value) return "当前审批状态已变化，请重新打开办理页面";
  return "";
});
const inlineApprovalNodeLabel = computed(() => {
  if (reviewTarget.value?.parallel) {
    return selectedApprovalDuty.value?.name ?? detail.value?.approval?.currentNodeName ?? "并行审批";
  }
  return detail.value?.approval?.currentNodeName ?? "";
});
const inlineApprovalNextStepHint = computed(() => {
  if (reviewTarget.value?.parallel) {
    return selectedApprovalDuty.value
      ? `本次将办理「${selectedApprovalDuty.value.name}」职责；驳回将退回给报销人修改。`
      : "请先选择本次需要办理的审批职责，再同意或驳回。";
  }
  return "核对费用事由、明细与凭证后直接完成本次审批；驳回时须填写驳回原因。";
});
const inlineApproveConfirmText = computed(() =>
  selectedApprovalDuty.value
    ? `确认同意通过「${selectedApprovalDuty.value.name}」职责审批？`
    : "确认同意通过当前费用申请审批？"
);
const inlineReviewExtraValidationError = computed(() => {
  if (attachmentUploading.value || attachmentCompressing.value) {
    return "追加资料正在处理或上传中，请等待完成后再办理审批";
  }
  if (failedAttachmentFiles.value.length > 0) {
    return "仍有未上传成功的追加资料，请先重试上传或清除失败记录后再办理审批";
  }
  if (reviewTarget.value?.parallel && (!canSubmitReview.value || selectedApprovalDutyIndex.value === undefined)) {
    return "请选择当前可办理的审批职责";
  }
  return "";
});
const inlineApprovalResetKey = computed(() =>
  [
    String(route.params.claimId ?? detail.value?.id ?? ""),
    detail.value?.approval?.approvalInstanceId ?? "",
    detail.value?.approval?.currentNodeName ?? ""
  ].join(":")
);
const fundingAccounts = ref<FundAccount[]>([]);
const fundingLoading = ref(false);
const fundingError = ref("");
const fundingScopeKey = ref("");
const fundingOpeningTreatment = ref<OperationalPaymentOpeningTreatment>("not_included");
const fundingOpeningReason = ref("");
const fundingOpeningEvidence = ref("");
const fundingAllocations = ref<Record<string, string>>({});
const fundingManualSourceMode = ref(false);
const cashCostAllocations = ref<Record<string, string>>({});
type FrozenPayment = Omit<ExpenseClaimPaymentInput, "confirmationPassword"> & { registeredFunding: ExpenseRegisteredFundingInput };
const frozenPayment = ref<FrozenPayment | null>(null);
const paymentScope = computed(() => auth.user?.id && route.params.claimId
  ? `jiangkong-expense-registered-payment:${auth.user.id}:${String(route.params.claimId)}` : "");
const canReadFunding = computed(() => Boolean(detail.value && auth.user?.globalRoleKeys.some(role =>
  role === "finance_staff" || role === "finance_director" || role === "comprehensive_director"
)));
const cashOnly = computed(() =>
  Boolean(detail.value?.fundsPermissions?.canRecordPublicCashPayment && !detail.value.fundsPermissions.canRecordPayment)
);
const isPublicCashPaymentSubject = computed(() => detail.value?.paymentSubject === "public_cash");
const isPublicCashPaymentContext = computed(() => Boolean(cashOnly.value || isPublicCashPaymentSubject.value));
const preferPublicCashPayment = computed(() => Boolean(
  cashOnly.value ||
  (detail.value?.paymentSubject === "public_cash" && detail.value.fundsPermissions?.canRecordPublicCashPayment)
));
const canOpenPayment = computed(() => Boolean(
  frozenPayment.value || detail.value?.fundsPermissions?.canRecordPublicCashPayment ||
  detail.value?.fundsPermissions?.canRecordReimbursementPayment ||
  (canReadFunding.value && detail.value?.claimType === "incidental_expense" && detail.value.fundsPermissions?.canRecordPayment)
));
const paymentActionLabel = computed(() => frozenPayment.value ? "核对原实际付款"
  : detail.value?.claimType === "incidental_expense" ? "登记实际付款" : isPublicCashPaymentContext.value ? "登记公共现金实付" : "登记公司补付");
const workbenchFundsSummary = computed(() => {
  const claim = detail.value;
  if (!claim) return null;
  return computeExpenseClaimFundsSummary(claim);
});
const workbenchRemaining = computed(() => workbenchFundsSummary.value?.remainingPayableCents ?? "0");
const workbenchHasRefund = computed(() => {
  const refunded = workbenchFundsSummary.value?.refundedCents;
  if (!refunded) return false;
  try {
    return BigInt(refunded) > 0n;
  } catch {
    return false;
  }
});
const workbenchPaymentRecords = computed(() => {
  const claim = detail.value;
  if (!claim || !props.workbenchAction) return [];
  if (claim.claimType === "loan") {
    return claim.loanDisbursements.map(row => ({
      ...row,
      paidAt: row.occurredAt,
      payerName: null as string | null,
      status: "confirmed" as string,
      reversedAt: null as string | null,
      paymentBatch: undefined as ExpenseClaimDetailReadModel["paymentExecutions"][number]["paymentBatch"]
    }));
  }
  return claim.paymentExecutions.map(row => ({
    ...row,
    voucherFileId: row.effectiveVoucherFileId ?? row.voucherFileId ?? row.paymentBatch?.voucherFileId ?? null,
    payerName: row.registeredFunding?.actualPayerName ?? null,
    status: row.status ?? "confirmed",
    reversedAt: row.reversedAt ?? null
  }));
});
function eligibleFundingSources(account: FundAccount) {
  return eligibleOperationalFundingSources(account, {
    projectId: detail.value?.projectId,
    originalDebtorCompanyId: detail.value?.originalDebtorCompanyId
  });
}
const isCrossCompanyPaymentProxy = computed(() =>
  Boolean(payer.value && isCrossCompanyOperationalProxy(payer.value, detail.value?.originalDebtorCompanyId))
);
watch(fundingScopeKey, () => {
  fundingManualSourceMode.value = false;
});
function fundingSourceLabel(source: FundAccount["sources"][number]) {
  return operationalFundingSourceLabel(source, "原登记来源");
}
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const payerAccounts = computed(() => fundingAccounts.value.filter(account => {
  const permission = canExecuteFundAccount(account, effectiveRoles.value, {
    backendAllowsPublicCash: detail.value?.fundsPermissions?.canRecordPublicCashPayment,
    backendAllowsCompany: detail.value?.fundsPermissions?.canRecordPayment
  });
  return permission && account.active && account.currentRegistrationId && Boolean(account.asOfDate);
}));
const payer = computed(() => payerAccounts.value.find(account => account.scopeKey === fundingScopeKey.value));
const isDirectorProxyPayment = computed(() => {
  if (frozenPayment.value) return Boolean(frozenPayment.value.directorProxyReason);
  if (payer.value) {
    return requiresDirectorProxyReason(payer.value.kind, effectiveRoles.value);
  }
  return detail.value?.paymentSubject !== "public_cash" && requiresDirectorProxyReason("company", effectiveRoles.value);
});
const paymentSubmitButtonLabel = computed(() =>
  frozenPayment.value
    ? "继续核对原付款"
    : resolvePaymentSubmitLabel("确认登记", isDirectorProxyPayment.value)
);
const paymentConfirmButtonLabel = computed(() =>
  resolvePaymentSubmitLabel("确认写入", isDirectorProxyPayment.value)
);
const fundingSources = computed(() => payer.value ? eligibleFundingSources(payer.value) : []);
const fundingOpeningPolicy = computed(() =>
  payer.value
    ? resolveOperationalPaymentOpeningPolicy({
        asOfDate: payer.value.asOfDate,
        balanceYuan: payer.value.balanceYuan,
        paidAt: paymentForm.value.paidAt,
        hasEligibleSources: fundingSources.value.length > 0,
        actionLabel: "付款"
      })
    : null
);
const emptyFundingAccountsHint = computed(() => {
  const scoped = fundingAccounts.value.filter(account =>
    canExecuteFundAccount(account, effectiveRoles.value, {
      backendAllowsPublicCash: detail.value?.fundsPermissions?.canRecordPublicCashPayment,
      backendAllowsCompany: detail.value?.fundsPermissions?.canRecordPayment
    })
  );
  if (!scoped.some(account => account.active && account.currentRegistrationId && Boolean(account.asOfDate))) {
    return "当前尚未在「资金账户」完成公司或公共现金余额核对登记；请先登记期初核对。";
  }
  return "当前暂无可用的已核对资金账户；请前往「资金账户」核对账户状态。";
});
function formatPayerAccountOptionLabel(account: FundAccount) {
  const asOf = formatBeijingDate(account.asOfDate, "未核对");
  const bal = account.balanceYuan !== null ? `余额 ¥${account.balanceYuan}` : "余额待核对";
  return `${account.name}（核对日 ${asOf} · ${bal}）`;
}
watch(payerAccounts, (accounts) => {
  const wasClean = Boolean(
    props.actionPage === "record-payment" &&
    !props.workbenchAction &&
    initialActionDigest &&
    currentActionDigest() === initialActionDigest
  );
  if (fundingScopeKey.value && !accounts.some(account => account.scopeKey === fundingScopeKey.value)) {
    fundingScopeKey.value = "";
  }
  if (!fundingScopeKey.value && !frozenPayment.value) {
    if (preferPublicCashPayment.value && accounts.some(account => account.scopeKey === "public_cash")) {
      fundingScopeKey.value = "public_cash";
    } else if (accounts.length === 1) {
      fundingScopeKey.value = accounts[0]!.scopeKey;
    }
  }
  if (wasClean) {
    initialActionDigest = currentActionDigest();
  }
});
watch(fundingScopeKey, () => { fundingAllocations.value = {}; cashCostAllocations.value = {}; });
watch(
  () => fundingOpeningPolicy.value?.forcedTreatment,
  (forced) => {
    if (forced) fundingOpeningTreatment.value = forced;
  },
  { immediate: true }
);
watch(fundingOpeningTreatment, (treatment) => {
  if (treatment === "included_in_opening") {
    fundingAllocations.value = {};
    cashCostAllocations.value = {};
  }
});
watch(paymentScope, (scope) => {
  frozenPayment.value = null;
  paymentVisible.value = false;
  paymentConfirmVisible.value = false;
  paymentDialogError.value = "";
  fundingAccounts.value = [];
  if (!scope) return;
  try {
    const saved = sessionStorage.getItem(scope);
    if (saved) frozenPayment.value = JSON.parse(saved) as FrozenPayment;
  } catch {
    fundingError.value = "本机无法读取原付款登记，请先核对付款记录";
  }
}, { immediate: true });
const tab = ref("business");
const inlineApprovalViewportEnabled = computed(() =>
  Boolean(detail.value?.approval?.canReview && !props.workbenchAction && !props.actionPage)
);
const inlineApprovalViewportResetKey = computed(
  () => `${String(route.params.claimId ?? "")}:${tab.value}:${detail.value?.approval?.approvalInstanceId ?? ""}`
);
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: inlineApprovalViewportEnabled,
  resetKey: inlineApprovalViewportResetKey
});
const activeAttachmentCount = computed(() =>
  (detail.value?.attachments ?? []).filter((attachment) => !attachment.removedAt).length
);
const canManageAttachments = computed(() => Boolean(
  detail.value &&
  (detail.value.status === "draft" || detail.value.attachmentPermissions?.canAppendEvidence)
));
const appendUploaderExpanded = ref(false);
const shouldCollapseAppendUploader = computed(() => Boolean(
  canManageAttachments.value &&
  detail.value &&
  detail.value.status !== "draft" &&
  detail.value.approval?.canReview
));
const showAttachmentUploader = computed(() => Boolean(
  canManageAttachments.value &&
  (
    !shouldCollapseAppendUploader.value ||
    appendUploaderExpanded.value ||
    attachmentUploading.value ||
    attachmentCompressing.value ||
    failedAttachmentFiles.value.length > 0
  )
));
const isMobile = useCompactViewport();
const tabs = computed(() =>
  isMobile.value
    ? [
        { value: "business", label: "业务" },
        { value: "funds", label: "资金" }
      ]
    : [
        { value: "business", label: "业务信息" },
        { value: "funds", label: "资金结果" }
      ]
);
const title = computed(() =>
  detail.value?.linkedProcurementKind === "general" || detail.value?.generalProcurement
    ? detail.value.claimType === "reimbursement"
      ? "综合采购垫付报销"
      : "综合采购付款"
    : detail.value?.linkedProcurementKind === "spot_material" || detail.value?.spotProcurement
      ? "零星材料垫付报销"
      : detail.value
        ? ({ reimbursement: "费用报销", loan: "暂支备用金", incidental_expense: "零星费用" } as const)[detail.value.claimType]
        : "费用申请"
);
usePageTitle(
  () =>
    detail.value
      ? buildRecordPageTitle({
          code: detail.value.code,
          name: detail.value.reason || title.value,
          fallback: "费用与报销详情"
        })
      : "费用与报销详情",
  { fallback: "费用与报销详情" }
);
function formatPaymentMethodLabel(value: string | null | undefined) {
  return formatExpensePaymentMethodLabel(value);
}
function normalizeExpensePersonName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ");
}

function isSameExpensePerson(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  const normalizedLeft = normalizeExpensePersonName(left);
  const normalizedRight = normalizeExpensePersonName(right);
  return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
}

const resolvedPayeeDisplay = computed(() => resolveExpensePayeeDisplay(detail.value, ""));
const detailHeaderOwner = computed(() => {
  const applicant = detail.value?.applicantNameSnapshot;
  const handler = detail.value?.handledByNameSnapshot;
  if (isSameExpensePerson(applicant, handler)) {
    return (applicant ?? handler ?? "").trim();
  }
  return formatExpenseOwnerDisplay(applicant, handler);
});
const isProxySubmission = computed(() => {
  const applicant = detail.value?.applicantNameSnapshot;
  const handler = detail.value?.handledByNameSnapshot;
  if (isSameExpensePerson(applicant, handler)) return false;
  return isExpenseProxySubmission(applicant, handler);
});
const PROXY_SELF_REVIEW_MESSAGE =
  "本单由经办人代您提交，但报销人为您本人且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";
const HANDLER_PROXY_SELF_REVIEW_MESSAGE =
  "本单由您作为经办人代员工提交，且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";
const PROXY_SELF_REVIEW_QUICK_REASONS = [
  "经办人代录，本人复核金额与收款无误",
  "本人因公支出，票据与事由属实",
  "本人兼任审批岗位，复核无误"
] as const;
const OWN_SELF_REVIEW_QUICK_REASONS = [
  "本人因公支出，票据与事由属实",
  "本人兼任审批岗位，复核无误"
] as const;
const HANDLER_PROXY_SELF_REVIEW_QUICK_REASONS = [
  "本人代员工提交，已核实票据与事由属实",
  "本人兼任审批岗位，复核无误"
] as const;

const currentClaimHandledByUserId = computed(
  () =>
    (detail.value as (ExpenseClaimDetailReadModel & { handledByUserId?: string | null }) | null)
      ?.handledByUserId ?? null
);
const isHandlerProxySelfReview = computed(() => {
  const userId = auth.user?.id;
  const row = detail.value;
  if (!userId || !row) return false;
  const handlerId = currentClaimHandledByUserId.value;
  return Boolean(handlerId && handlerId === userId && row.applicantUserId !== userId);
});
const isApplicantProxySelfReview = computed(() => {
  const row = detail.value;
  if (!row || isHandlerProxySelfReview.value) return false;
  const userId = auth.user?.id;
  const handlerId = currentClaimHandledByUserId.value;
  if (userId && row.applicantUserId && row.applicantUserId === userId) {
    if (handlerId) return handlerId !== userId;
    return isProxySubmission.value;
  }
  return isProxySubmission.value;
});
const inlineSelfReviewMessage = computed<string | undefined>(() => {
  if (!detail.value) return undefined;
  if (isHandlerProxySelfReview.value) return HANDLER_PROXY_SELF_REVIEW_MESSAGE;
  if (isApplicantProxySelfReview.value) return PROXY_SELF_REVIEW_MESSAGE;
  return undefined;
});
const inlineSelfReviewQuickReasons = computed<readonly string[]>(() => {
  if (isHandlerProxySelfReview.value) return HANDLER_PROXY_SELF_REVIEW_QUICK_REASONS;
  if (isApplicantProxySelfReview.value) return PROXY_SELF_REVIEW_QUICK_REASONS;
  return OWN_SELF_REVIEW_QUICK_REASONS;
});

async function copyBankAccount(accountNumber: string | null | undefined) {
  const text = accountNumber?.trim();
  if (!text) return;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (typeof document !== "undefined") {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    toastSuccess("收款银行账号已复制");
  } catch {
    toastError("复制失败，请长按或手动选中账号复制");
  }
}

async function downloadExpenseFileWithCapability(fileId: string, downloadReason: string) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权下载该费用凭证或归档文件");
  return downloadPrivateFileByTicket(fileId, { downloadReason });
}

async function downloadExpenseFile(fileId: string, downloadReason: string) {
  try {
    await downloadExpenseFileWithCapability(fileId, downloadReason);
  } catch (cause) {
    toastError(formatUnknownApiError(cause, "下载文件失败"));
  }
}

function loanChannelLabel(channel: string | null | undefined) {
  return channel === "public_cash" ? "现金（综合部主管放款）" : "公司（财务/出纳放款）";
}
function incidentalExpenseCategoryLabel(value: ExpenseClaimDetailReadModel["incidentalExpenseCategory"]) {
  if (value?.startsWith("procurement_")) return GENERAL_PROCUREMENT_CATEGORIES.find((item) => `procurement_${item.key}` === value)?.label ?? "综合采购";
  return value ? ({ temporary_service: "非材料临时服务", temporary_machinery_shift: "临时机械台班", sporadic_labor: "零星用工", other_incidental: "其他非材料临时费用" } as Record<string, string>)[value] ?? "其他临时费用" : "未填写";
}
function amount(value: string) { return `¥${centsTextToYuanText(value)}`; }
function statusLabel(value: string, hasRejection = false) {
  if (value === "draft" && hasRejection) return "已驳回（待修改）";
  if (
    value === "voided" &&
    (Boolean(detail.value?.closedShortAt) ||
      BigInt(detail.value?.voidedRemainingAmountCents || "0") > 0n)
  ) {
    return "已整单作废（未付）";
  }
  if (isPublicCashPaymentSubject.value) {
    if (value === "approved_pending_payment") return "待公共现金付款";
    if (value === "partially_paid") return "部分公共现金付款";
    if (value === "paid") return "公共现金付款完成";
  }
  return ({ draft: "草稿", approval_pending: "审批中", approved_pending_payment: "待公司付款", partially_paid: "部分公司付款", paid: "公司补付完成", approved_pending_disbursement: "待放款", partially_disbursed: "部分放款", disbursed: "已放款", offset_completed: "借款冲销完成", rejected: "已驳回", voided: "已放弃", withdrawn: "已放弃" } as Record<string, string>)[value] ?? "处理中";
}
function tone(value: string, hasRejection = false) { return ["offset_completed", "disbursed", "paid"].includes(value) ? "success" as const : value === "rejected" || (value === "draft" && hasRejection) ? "danger" as const : ["draft", "voided", "withdrawn"].includes(value) ? "default" as const : "warning" as const; }
function date(value: string | null) { return value ? formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" }) : "未记录"; }
function matchesRecordedCashPayment(
  detail: ExpenseClaimDetailReadModel,
  payment: Omit<ExpenseClaimPaymentInput, "confirmationPassword">,
  actorId: string | undefined
) {
  return detail.paymentExecutions.some(execution =>
    execution.voucherFileId === payment.voucherFileId &&
    execution.recordedByUserId === actorId &&
    execution.registeredFunding?.actualPayerKind === "public_cash" &&
    execution.amountCents === payment.amountCents &&
    chinaDateOnly(new Date(execution.paidAt)) === payment.paidAt &&
    execution.paymentMethod === payment.paymentMethod.trim() &&
    execution.note === (payment.note?.trim() || null)
  );
}
const approvalProgressRefreshCount = ref(0);
const removableAttachmentIds = ref<string[]>([]);
function hasActivePostSubmitAppendedAttachments(current: ExpenseClaimDetailReadModel): boolean {
  if (["draft", "rejected", "voided"].includes(current.status)) {
    return false;
  }
  return (current.attachments ?? []).some(
    (item) => !item.removedAt && item.stage === "post_submit_append"
  );
}
async function loadDetail() {
  const requestSeq = ++loadRequestSeq;
  const scope = paymentScope.value;
  const claimId = String(route.params.claimId ?? "");
  if (!claimId) {
    loading.value = false;
    return;
  }
  const isCurrentRequest = () =>
    requestSeq === loadRequestSeq &&
    claimId === String(route.params.claimId ?? "") &&
    scope === paymentScope.value;
  loading.value = true;
  loadError.value = "";
  try {
    const current = await fetchExpenseClaimDetail(claimId);
    if (!isCurrentRequest()) return;
    detail.value = current;
    if (hasActivePostSubmitAppendedAttachments(current)) {
      const capability = await fetchExpenseClaimActionCapability(claimId).catch(() => null);
      if (!isCurrentRequest()) return;
      removableAttachmentIds.value = Array.isArray(capability?.removableAttachmentIds)
        ? capability.removableAttachmentIds
        : [];
    } else {
      removableAttachmentIds.value = [];
    }
    approvalProgressRefreshCount.value += 1;
    syncInlineReviewState();
    const pending = frozenPayment.value;
    const recorded = pending && (pending.registeredFunding?.scopeKey === "public_cash"
      ? current.id === route.params.claimId && matchesRecordedCashPayment(current, pending, auth.user?.id)
      : current.paymentExecutions.some(row => row.voucherFileId === pending.voucherFileId && row.registeredFunding));
    if (recorded) {
      sessionStorage.removeItem(scope);
      frozenPayment.value = null;
    }
  }
  catch (error) {
    if (!isCurrentRequest()) return;
    loadError.value = formatUnknownApiError(error, "费用详情读取失败");
  }
  finally {
    if (isCurrentRequest()) loading.value = false;
  }
}

function isApprovalFlowActive(flow: ApprovalProgress): boolean {
  return flow.status === "in_progress" || flow.status === "approval_pending";
}

function handleApprovalProgressLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow || !detail.value?.approval?.canReview || loading.value || reviewing.value || submitting.value) {
    return;
  }
  const expectedApprovalInstanceId = detail.value.approval.approvalInstanceId ?? "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  const flowStaleForReview = !isApprovalFlowActive(flow) || !flow.canHandle;
  if (!flowStaleForReview) return;
  const syncKey = `${detail.value.id}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.canHandle}:${flow.updatedAt ?? ""}`;
  if (lastProgressSyncKey === syncKey) return;
  lastProgressSyncKey = syncKey;
  void loadDetail();
}
async function submitExpenseClaimWithCapability(claimId: string, actorId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("submit_expense_claim");
  if (!operationAllowed) throw new Error("当前费用申请不可提交");
  const currentActor = auth.user;
  const currentClaimId = route.params.claimId;
  if (!currentActor || currentClaimId !== claimId) {
    throw new Error("费用申请或当前用户已变化，请重新提交");
  }
  const currentActorId = currentActor.id;
  if (currentActorId !== actorId) {
    throw new Error("费用申请或当前用户已变化，请重新提交");
  }
  return submitExpenseClaim(claimId);
}
async function withdrawExpenseClaimWithCapability(
  claimId: string,
  approvalInstanceId: string,
  target: NonNullable<typeof withdrawalTarget.value>,
  reason?: string
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后核对");
  const operationAllowed = capability.availableActions.includes("withdraw_expense_claim");
  if (!operationAllowed) throw new Error("当前费用审批不能撤回，请刷新后核对");
  const currentActor = auth.user;
  const currentTarget = withdrawalTarget.value;
  const currentClaimId = route.params.claimId;
  if (currentTarget !== target || currentClaimId !== claimId || !currentActor) {
    throw new Error("费用申请或当前用户已变化，请重新发起撤回");
  }
  const currentActorId = currentActor.id;
  const expectedActorId = target.actorId;
  if (currentActorId !== expectedActorId) {
    throw new Error("费用申请或当前用户已变化，请重新发起撤回");
  }
  return withdrawExpenseClaim(claimId, approvalInstanceId, reason);
}
async function editReturnedExpenseClaimWithCapability(
  claimId: string,
  body: EditReturnedExpenseClaimDraftInput,
  target: NonNullable<typeof draftEditTarget.value>
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用草稿已变化，请刷新后核对");
  const operationAllowed = capability.availableActions.includes("edit_returned_expense_claim");
  if (!operationAllowed) throw new Error("当前费用草稿不能修改，请刷新后核对");
  const currentActor = auth.user;
  const currentTarget = draftEditTarget.value;
  const currentClaimId = route.params.claimId;
  const dialogOpen = draftEditorVisible.value;
  if (!dialogOpen || currentTarget !== target || currentClaimId !== claimId || !currentActor) {
    throw new Error("费用草稿或当前用户已变化，请重新打开修改");
  }
  const currentActorId = currentActor.id;
  const expectedActorId = target.actorId;
  if (currentActorId !== expectedActorId) {
    throw new Error("费用草稿或当前用户已变化，请重新打开修改");
  }
  return editReturnedExpenseClaimDraft(claimId, body);
}
async function reviewExpenseClaimWithCapability(
  claimId: string,
  body: Parameters<typeof reviewExpenseClaim>[1],
  target: NonNullable<typeof reviewTarget.value>
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("review_expense_claim");
  if (!operationAllowed) throw new Error("当前用户不能审批该费用申请");
  const currentActor = auth.user;
  const currentTarget = reviewTarget.value;
  const currentClaimId = route.params.claimId;
  const dialogOpen = reviewVisible.value;
  if (!dialogOpen || currentTarget !== target || currentClaimId !== claimId || !currentActor) {
    throw new Error("费用申请或当前用户已变化，请重新打开审批");
  }
  const currentActorId = currentActor.id;
  const expectedActorId = target.actorId;
  if (currentActorId !== expectedActorId) throw new Error("当前用户已变化，请重新打开审批");
  return reviewExpenseClaim(claimId, body);
}
async function attachExpenseClaimAttachmentWithCapability(
  claimId: string,
  body: Parameters<typeof attachExpenseClaimAttachment>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能维护该草稿附件");
  return attachExpenseClaimAttachment(claimId, body);
}
async function appendExpenseClaimAttachmentWithCapability(
  claimId: string,
  body: Parameters<typeof appendExpenseClaimAttachment>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("append_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能追加该费用资料");
  return appendExpenseClaimAttachment(claimId, body);
}
async function removeExpenseClaimAttachmentWithCapability(
  claimId: string,
  attachmentId: string,
  reason?: string
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("remove_expense_claim_attachment");
  const matchesRequestedAttachment = capability.removableAttachmentIds.includes(attachmentId);
  if (!operationAllowed || !matchesRequestedAttachment) {
    throw new Error("当前费用附件不可移除");
  }
  return removeExpenseClaimAttachment(claimId, attachmentId, reason);
}
async function adjustExpenseClaimPaymentSubjectWithCapability(
  claimId: string,
  body: Parameters<typeof adjustExpenseClaimPaymentSubject>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("adjust_expense_claim_payment_subject");
  if (!operationAllowed) throw new Error("当前费用申请不能调整实际付款主体");
  return adjustExpenseClaimPaymentSubject(claimId, body);
}
async function recordExpenseClaimPaymentWithCapability(
  claimId: string,
  body: Parameters<typeof recordExpenseClaimPayment>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId, body.registeredFunding);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_payment");
  if (!operationAllowed) throw new Error("当前费用申请不能登记该笔付款");
  return recordExpenseClaimPayment(claimId, body);
}
async function generateExpenseClaimFinalPaymentPdfWithCapability(claimId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("generate_expense_claim_final_payment_pdf");
  if (!operationAllowed) throw new Error("当前费用申请不能生成付讫凭证 PDF");
  return generateExpenseClaimFinalPaymentPdf(claimId);
}
async function uploadExpenseClaimDraftAttachmentWithCapability(claimId: string, file: File) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能上传该草稿附件");
  return uploadExpenseClaimDraftAttachmentFile(claimId, file, file.name);
}
async function uploadExpenseClaimAppendAttachmentWithCapability(claimId: string, file: File) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("append_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能上传该追加资料");
  return uploadExpenseClaimAppendAttachmentFile(claimId, file, file.name);
}
async function uploadExpenseClaimPaymentVoucherWithCapability(claimId: string, file: File, scopeKey?: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId, { scopeKey });
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_payment");
  if (!operationAllowed) throw new Error("当前费用申请不能上传付款凭证");
  return uploadExpenseClaimPaymentVoucherFile(claimId, file, file.name, undefined, scopeKey);
}
async function deleteExpenseClaimDraftWithCapability(claimId: string, updatedAt: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("当前草稿已变化，请刷新后核对");
  const operationAllowed = capability.availableActions.includes("delete_expense_claim_draft");
  if (!operationAllowed) throw new Error("当前草稿不能删除，请刷新后核对");
  return deleteExpenseClaimDraft(claimId, updatedAt);
}
async function abandonExpenseClaimWithCapability(
  claimId: string,
  body: { expectedUpdatedAt: string; reason: string }
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("当前费用申请已变化，请刷新后核对");
  const operationAllowed = capability.availableActions.includes("abandon_expense_claim");
  if (!operationAllowed) throw new Error("当前费用申请不可放弃，请刷新后核对");
  return abandonExpenseClaim(claimId, body);
}

async function reverseExpenseClaimPaymentExecutionWithCapability(
  claimId: string,
  executionId: string,
  body: Parameters<typeof reverseExpenseClaimPaymentExecution>[2]
) {
  const capability = await fetchExpenseClaimDetail(claimId);
  const operationAllowed = capability.fundsPermissions.canReversePaymentExecution;
  if (!operationAllowed) {
    throw new Error("当前账号或报销实付状态不支持冲销，请刷新后核对");
  }
  return reverseExpenseClaimPaymentExecution(claimId, executionId, body);
}

function openReversePaymentExecutionDialog(
  payment: ExpenseClaimDetailReadModel["paymentExecutions"][number]
) {
  reversePaymentError.value = "";
  reversePaymentForm.value = {
    reason: "",
    confirmationPassword: "",
    idempotencyKey: crypto.randomUUID()
  };
  reversePaymentTarget.value = payment;
}

function closeReversePaymentExecutionDialog() {
  if (reversePaymentSubmitting.value) return;
  reversePaymentTarget.value = null;
  reversePaymentForm.value.confirmationPassword = "";
  reversePaymentError.value = "";
}

async function submitReversePaymentExecution() {
  if (!detail.value || !reversePaymentTarget.value || reversePaymentSubmitting.value) return;
  if (!detail.value.paymentExecutions.some((item) => item.id === reversePaymentTarget.value?.id)) {
    reversePaymentTarget.value = null;
    reversePaymentError.value = "";
    return;
  }
  const reason = reversePaymentForm.value.reason.trim();
  const confirmationPassword = reversePaymentForm.value.confirmationPassword.trim();
  if (!reason) {
    reversePaymentError.value = "请填写冲销实付原因";
    return;
  }
  if (!confirmationPassword) {
    reversePaymentError.value = "请输入当前登录密码确认冲销";
    return;
  }
  reversePaymentSubmitting.value = true;
  reversePaymentError.value = "";
  try {
    await reverseExpenseClaimPaymentExecutionWithCapability(
      detail.value.id,
      reversePaymentTarget.value.id,
      {
        reason,
        confirmationPassword,
        ...(reversePaymentTarget.value.currentAccountRegistrationId
          ? { expectedRegistrationId: reversePaymentTarget.value.currentAccountRegistrationId }
          : {}),
        idempotencyKey: reversePaymentForm.value.idempotencyKey
      }
    );
    reversePaymentTarget.value = null;
    reversePaymentForm.value.confirmationPassword = "";
    toastSuccess("已冲销该笔报销实付记录，报销单可重新办理实付");
    await loadDetail();
  } catch (failure) {
    reversePaymentError.value = formatUnknownApiError(failure, "冲销报销实付失败，请刷新核对");
  } finally {
    reversePaymentSubmitting.value = false;
  }
}
const abandonConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "业务类型", value: title.value },
    { label: "报销人 / 借款人", value: row.applicantNameSnapshot },
    { label: "申请金额", value: displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents), emphasis: true }
  ];
});
function openAbandonDialog() {
  const row = detail.value;
  const actorId = auth.user?.id;
  if (!row || !actorId || !row.canAbandonReturnedDraft || submitting.value || !matchesExpenseActor(row.id, actorId)) return;
  abandonTarget.value = { claimId: row.id, actorId, expectedUpdatedAt: row.updatedAt };
  abandonError.value = "";
  abandonVisible.value = true;
}
async function confirmAbandonClaim(rawReason: string) {
  const target = abandonTarget.value;
  if (!target || submitting.value || !matchesExpenseActor(target.claimId, target.actorId)) return;
  const reason = rawReason.trim();
  if (!reason) {
    abandonError.value = "请填写放弃申请的原因";
    return;
  }
  submitting.value = true;
  abandonError.value = "";
  try {
    await abandonExpenseClaimWithCapability(target.claimId, {
      expectedUpdatedAt: target.expectedUpdatedAt,
      reason
    });
    if (abandonTarget.value === target) abandonVisible.value = false;
    toastSuccess("费用申请已放弃，原记录已移至台账「已放弃」视图保留留痕");
    await router.replace(returnPath);
  } catch (cause) {
    if (abandonTarget.value === target) {
      abandonError.value = formatUnknownApiError(cause, "放弃费用申请失败，请刷新后重试");
    }
  } finally {
    submitting.value = false;
  }
}
async function deleteDraft() {
  if (!detail.value || submitting.value) return;
  const row = detail.value;
  submitting.value = true; actionError.value = "";
  try {
    await deleteExpenseClaimDraftWithCapability(row.id, row.updatedAt);
    await router.replace("/费用与报销工作台");
  } catch (cause) { actionError.value = formatUnknownApiError(cause, "删除草稿失败，请刷新后重试"); }
  finally { submitting.value = false; }
}

async function submit() {
  const claimId = detail.value?.id;
  const actorId = auth.user?.id;
  if (!claimId || !actorId || submitting.value || !matchesExpenseActor(claimId, actorId)) return;
  if (attachmentUploading.value) {
    actionError.value = "附件正在上传中，请等待上传完成后再提交审批";
    return;
  }
  if (attachmentCompressing.value) {
    actionError.value = "附件正在压缩处理中，请等待上传完成后再提交审批";
    return;
  }
  if (failedAttachmentFiles.value.length > 0) {
    actionError.value = "仍有未上传成功的附件，请先重试上传或清除失败记录后再提交审批";
    return;
  }
  submitting.value = true;
  actionError.value = "";
  try {
    await submitExpenseClaimWithCapability(claimId, actorId);
    if (matchesExpenseActor(claimId, actorId)) await loadDetail();
  } catch (error) {
    if (matchesExpenseActor(claimId, actorId)) actionError.value = formatUnknownApiError(error, "提交费用申请失败");
  } finally { submitting.value = false; }
}
function matchesExpenseActor(claimId: string, actorId: string) {
  return route.params.claimId === claimId && detail.value?.id === claimId && auth.user?.id === actorId;
}
const withdrawApprovalInstanceId = computed(
  () => detail.value?.approval?.approvalInstanceId ?? detail.value?.approvalInstanceId ?? null
);
const withdrawConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "业务类型", value: title.value },
    { label: "申请金额", value: displayExpenseAmount(row.requestedAmountYuan, row.requestedAmountCents), emphasis: true }
  ];
});
function openWithdrawDialog() {
  const row = detail.value;
  const actorId = auth.user?.id;
  const approvalInstanceId = withdrawApprovalInstanceId.value;
  if (!actorId || !row?.canWithdrawApproval || !approvalInstanceId || submitting.value || !matchesExpenseActor(row.id, actorId)) return;
  withdrawalTarget.value = { claimId: row.id, actorId, approvalInstanceId };
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}
function closeWithdrawDialog() {
  if (submitting.value) return;
  withdrawDialogVisible.value = false;
  withdrawDialogError.value = "";
  withdrawReason.value = "";
}
async function withdrawApproval() {
  const row = detail.value;
  const actorId = auth.user?.id;
  const approvalInstanceId = withdrawApprovalInstanceId.value;
  if (!actorId || !row?.canWithdrawApproval || !approvalInstanceId || submitting.value || !matchesExpenseActor(row.id, actorId)) return;
  const target = withdrawalTarget.value ?? { claimId: row.id, actorId, approvalInstanceId };
  withdrawalTarget.value = target;
  submitting.value = true;
  actionError.value = "";
  withdrawDialogError.value = "";
  try {
    await withdrawExpenseClaimWithCapability(target.claimId, target.approvalInstanceId, target, withdrawReason.value);
    if (withdrawalTarget.value === target) {
      withdrawDialogVisible.value = false;
      withdrawReason.value = "";
    }
    reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
    clearInlineReviewError();
    resetInlineApprovalPanel();
    if (matchesExpenseActor(target.claimId, target.actorId)) {
      await loadDetail();
      if (detail.value?.canEditReturnedDraft) {
        toastSuccess("审批已撤回，单据已退回草稿状态，可点击「修改草稿」重新编辑");
      } else {
        toastSuccess("已撤回为草稿，请通知原经办人修改重提");
      }
    }
  } catch (error) {
    if (withdrawalTarget.value === target) {
      const msg = formatUnknownApiError(error, "撤回费用审批失败");
      withdrawDialogError.value = msg;
      actionError.value = msg;
    }
  } finally { submitting.value = false; }
}
const draftProcurementLinksChanged = computed(() => {
  const original = draftEditTarget.value?.originalLinkedKeys ?? [];
  const current = draftForm.value.linkedProcurementKeys;
  if (original.length !== current.length) return true;
  return original.some((key, index) => current[index] !== key);
});
const showDraftCostBearingField = computed(() => Boolean(
  detail.value &&
  detail.value.claimType !== "loan" &&
  detail.value.projectId &&
  (detail.value.claimType === "reimbursement"
    ? draftForm.value.linkedProcurementKeys.length === 0
    : !detail.value.generalProcurement && !detail.value.spotProcurement)
));

async function loadDraftSelectableProcurements(row: ExpenseClaimDetailReadModel) {
  draftSelectableProcurementsLoading.value = true;
  draftSelectableProcurementsError.value = "";
  try {
    const result = await fetchExpenseClaimSelectableProcurements({
      excludeClaimId: row.id,
      ...(row.linkedProcurementKind ? { kind: row.linkedProcurementKind } : {}),
      ...(row.projectId ? { projectId: row.projectId } : { scope: "company_daily" })
    });
    if (detail.value?.id !== row.id) return;
    const merged = [...result.items];
    const seenKeys = new Set(merged.map((item) => `${item.kind}:${item.id}`));
    for (const linked of row.linkedProcurements ?? []) {
      const key = `${linked.procurementKind}:${linked.procurementId}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        merged.unshift({
          kind: linked.procurementKind,
          id: linked.procurementId,
          code: linked.code,
          scope: linked.scope === "company_daily" ? "company_daily" : "project",
          projectId: linked.projectId,
          projectName: row.project ? row.project.name : "公司日常",
          category: linked.category ?? "",
          categoryLabel: linked.categoryLabel ?? "采购申请",
          reason: linked.reason,
          estimatedAmount: linked.estimatedAmount,
          applicantName: linked.applicantName,
          updatedAt: row.updatedAt
        });
      }
    }
    draftSelectableProcurements.value = merged;
  } catch (cause) {
    if (detail.value?.id === row.id) {
      draftSelectableProcurementsError.value = formatUnknownApiError(cause, "读取可关联采购单失败");
    }
  } finally {
    if (detail.value?.id === row.id) {
      draftSelectableProcurementsLoading.value = false;
    }
  }
}

function initReturnedDraftEditor() {
  const row = detail.value;
  const actorId = auth.user?.id;
  if (!actorId || !row?.canEditReturnedDraft || !matchesExpenseActor(row.id, actorId)) return false;
  const lines = row.lines.map((line): ExpenseClaimLineDraft => ({
    expenseCategory: line.expenseCategory,
    occurredOn: formatBeijingDate(line.occurredOn, ""),
    purpose: line.purpose,
    quantity: line.quantity ?? "",
    receiptCount: String(line.receiptCount),
    amountYuan: line.amountYuan ?? centsTextToYuanText(line.amountCents).replaceAll(",", ""),
    evidenceType: line.evidenceType === "none" || line.evidenceType === "receipt_or_other" ? line.evidenceType : "invoice",
    noEvidenceReason: line.noEvidenceReason ?? "",
    remark: line.remark ?? ""
  }));
  const initialLinkedKeys = (row.linkedProcurements ?? []).length > 0
    ? (row.linkedProcurements ?? []).map((item) => `${item.procurementKind}:${item.procurementId}`)
    : row.generalProcurement
      ? [`general:${row.generalProcurement.id}`]
      : row.spotProcurement
        ? [`spot_material:${row.spotProcurement.id}`]
        : [];
  draftEditTarget.value = {
    claimId: row.id,
    actorId,
    expectedUpdatedAt: row.updatedAt,
    originalLines: JSON.stringify(lines),
    originalLinkedKeys: [...initialLinkedKeys]
  };
  draftForm.value = {
    reason: row.reason,
    paymentSubjectChoice: paymentSubjectChoiceFromDetail(row),
    costBearingCompany: row.costBearingCompanySpecified ? (row.costBearingCompanyEntityId ?? "pending") : "organization",
    amountYuan: row.requestedAmountYuan ?? centsTextToYuanText(row.requestedAmountCents).replaceAll(",", ""),
    incidentalExpenseCategory: row.incidentalExpenseCategory ?? "",
    loanFundingChannel: row.loanFundingChannel === "public_cash" ? "public_cash" : "company",
    loanExpectedClearanceOn: formatBeijingDate(row.loanExpectedClearanceAt, ""),
    paymentMethod: normalizeExpensePaymentMethod(row.paymentMethod, "bank_transfer"),
    payeeName: row.payeeNameSnapshot ?? "",
    payeeAccountName: row.payeeAccountNameSnapshot ?? "",
    payeeBankName: row.payeeBankNameSnapshot ?? "",
    payeeBankAccount: row.payeeBankAccountSnapshot ?? "",
    linkedProcurementKeys: [...initialLinkedKeys],
    lines
  };
  draftWriteError.value = "";
  draftEditorVisible.value = true;
  if (row.claimType === "reimbursement") {
    void loadDraftSelectableProcurements(row);
  }
  return true;
}
function openReturnedDraftEditor() {
  if (!detail.value || !detail.value.canEditReturnedDraft) return;
  void router.push(`${detailPagePath.value}/修改草稿`);
}
async function saveReturnedDraft(resubmitAfterSave = false) {
  const shouldResubmit = resubmitAfterSave === true;
  const target = draftEditTarget.value;
  const row = detail.value;
  if (!target || !row || submitting.value || !matchesExpenseActor(target.claimId, target.actorId)) return;
  await draftEditViewRef.value?.commitActiveEdit?.();
  await nextTick();
  if (shouldResubmit && (attachmentUploading.value || attachmentCompressing.value)) {
    draftWriteError.value = "附件正在处理或上传中，请等待上传完成后再保存并提交审批";
    return;
  }
  if (shouldResubmit && failedAttachmentFiles.value.length > 0) {
    draftWriteError.value = "仍有未上传成功的附件，请先重试上传或清除失败记录后再保存并提交审批";
    return;
  }
  submitting.value = true;
  resubmittingAfterDraftSave.value = shouldResubmit;
  draftWriteError.value = "";
  try {
    const {
      reason,
      paymentSubjectChoice,
      costBearingCompany,
      amountYuan,
      incidentalExpenseCategory,
      loanFundingChannel,
      loanExpectedClearanceOn,
      paymentMethod,
      payeeName,
      payeeAccountName,
      payeeBankName,
      payeeBankAccount,
      lines
    } = draftForm.value;
    if (!reason.trim()) throw new Error("请填写费用事由");
    if (row.claimType === "incidental_expense" && !payeeName.trim()) {
      throw new Error("请填写收款对象");
    }
    const payload: EditReturnedExpenseClaimDraftInput = {
      expectedUpdatedAt: target.expectedUpdatedAt,
      reason: reason.trim(),
      paymentMethod: paymentMethod.trim() || null,
      payeeName: payeeName.trim() || null,
      payeeAccountName: payeeAccountName.trim() || null,
      payeeBankName: payeeBankName.trim() || null,
      payeeBankAccount: payeeBankAccount.trim() || null
    };
    if (
      row.claimType === "incidental_expense" &&
      !row.generalProcurement &&
      incidentalExpenseCategory &&
      incidentalExpenseCategory !== row.incidentalExpenseCategory
    ) {
      payload.incidentalExpenseCategory = incidentalExpenseCategory;
    }
    if (row.claimType !== "loan") {
      const parsedSubject = parsePaymentSubjectChoice(paymentSubjectChoice);
      if (parsedSubject) {
        payload.paymentSubjectKind = parsedSubject.paymentSubjectKind;
        payload.companyEntityId = parsedSubject.companyEntityId;
      }
    }
    if (row.claimType !== "loan" && row.projectId) {
      if (row.claimType === "reimbursement") {
        if (draftForm.value.linkedProcurementKeys.length > 0) {
          payload.costBearingCompanyEntityId = null;
        } else if (costBearingCompany !== "organization") {
          payload.costBearingCompanyEntityId = costBearingCompany === "pending" ? null : costBearingCompany;
        }
      } else if (!row.generalProcurement && !row.spotProcurement && costBearingCompany !== "organization") {
        payload.costBearingCompanyEntityId = costBearingCompany === "pending" ? null : costBearingCompany;
      }
    }
    if (row.claimType === "reimbursement" && draftProcurementLinksChanged.value) {
      const keys = draftForm.value.linkedProcurementKeys;
      if (keys.length > 0) {
        const firstKind = keys[0]!.startsWith("spot_material:") ? "spot_material" : "general";
        const ids = keys.map((key) => key.slice(key.indexOf(":") + 1)).filter(Boolean);
        if (firstKind === "general") payload.generalProcurementIds = ids;
        else payload.spotProcurementIds = ids;
      } else if (row.linkedProcurementKind === "spot_material" || row.spotProcurement) {
        payload.spotProcurementIds = [];
      } else {
        payload.generalProcurementIds = [];
      }
    }
    if (row.claimType === "incidental_expense" || row.claimType === "loan") {
      const amountCents = yuanTextToCentsText(amountYuan.trim());
      if (BigInt(amountCents) <= 0n) throw new Error("申请金额必须大于 0");
      if (amountCents !== row.requestedAmountCents) payload.requestedAmountCents = amountCents;
    }
    if (row.claimType === "loan") {
      const currentChannel = row.loanFundingChannel === "public_cash" ? "public_cash" : "company";
      if (loanFundingChannel !== currentChannel) {
        payload.loanFundingChannel = loanFundingChannel;
      }
      const currentClearance = formatBeijingDate(row.loanExpectedClearanceAt, "");
      const normalizedClearance = loanExpectedClearanceOn.trim()
        ? normalizeDateOnlyInput(loanExpectedClearanceOn)
        : "";
      if (normalizedClearance === null) {
        throw new Error("预计清账日期格式不正确，请填写有效日期（如 2026-09-22）");
      }
      if (normalizedClearance !== currentClearance) {
        payload.loanExpectedClearanceOn = normalizedClearance || null;
      }
    }
    if (row.claimType === "reimbursement" && JSON.stringify(lines) !== target.originalLines) {
      payload.lines = lines.map((line, index) => {
        const position = `第 ${index + 1} 行`;
        if (!line.expenseCategory.trim() || !line.occurredOn.trim() || !line.purpose.trim()) throw new Error(`${position}请补全费用类别、发生日期和用途`);
        const normalizedOccurredOn = normalizeDateOnlyInput(line.occurredOn);
        if (!normalizedOccurredOn) throw new Error(`${position}发生日期格式不正确，请填写有效日期（如 2026-09-22）`);
        const receiptCount = Number(line.receiptCount);
        if (!/^\d+$/u.test(line.receiptCount) || receiptCount > 10000) throw new Error(`${position}单据张数须为 0 到 10000 的整数`);
        validateExpenseQuantity(line.quantity, position);
        const amountYuan = parseExpenseAmountYuan(line.amountYuan, `${position}费用金额`);
        if (line.evidenceType === "none" && !line.noEvidenceReason.trim()) throw new Error(`${position}无凭证费用须填写原因`);
        return {
          expenseCategory: line.expenseCategory.trim(), occurredOn: normalizedOccurredOn,
          purpose: line.purpose.trim(), quantity: line.quantity.trim() || undefined,
          receiptCount, amountYuan, evidenceType: line.evidenceType,
          noEvidenceReason: line.evidenceType === "none" ? line.noEvidenceReason.trim() : undefined,
          remark: line.remark.trim() || undefined
        };
      });
    }
    await editReturnedExpenseClaimWithCapability(target.claimId, payload, target);
    if (shouldResubmit) {
      try {
        await submitExpenseClaimWithCapability(target.claimId, target.actorId);
        toastSuccess("修改已保存并已重新提交审批");
      } catch (submitError) {
        toastWarning(
          `修改已保存，但重新提交审批未完成：${formatUnknownApiError(submitError, "请在详情页核对后点击提交审批")}`
        );
      }
    }
    if (draftEditTarget.value === target) draftEditorVisible.value = false;
    if (props.actionPage === "edit-draft") {
      bypassActionLeaveGuard = true;
      initialActionDigest = "";
      await router.replace(detailPagePath.value);
    } else if (matchesExpenseActor(target.claimId, target.actorId)) {
      await loadDetail();
    }
  } catch (error) {
    if (draftEditTarget.value === target) draftWriteError.value = formatUnknownApiError(error, "修改费用草稿失败");
  } finally {
    submitting.value = false;
    resubmittingAfterDraftSave.value = false;
  }
}
function isReviewTargetCurrent(target: NonNullable<typeof reviewTarget.value>) {
  return reviewVisible.value && reviewTarget.value === target &&
    String(route.params.claimId) === target.claimId && auth.user?.id === target.actorId;
}
function initReview(options?: { preserveDuty?: boolean }) {
  if (!detail.value?.approval?.canReview) return false;
  const approval = detail.value.approval;
  const duties = approval.actionableDuties;
  const keepExistingDuty =
    Boolean(options?.preserveDuty) &&
    selectedApprovalDutyIndex.value !== undefined &&
    Boolean(duties?.some((duty) => duty.index === selectedApprovalDutyIndex.value));
  reviewTarget.value = {
    claimId: detail.value.id,
    actorId: auth.user?.id,
    parallel: duties !== undefined,
    approvalInstanceId: approval.approvalInstanceId,
    currentNodeName: approval.currentNodeName
  };
  if (!keepExistingDuty) {
    selectedApprovalDutyIndex.value = duties?.length === 1 ? duties[0].index : undefined;
  }
  reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
  actionError.value = "";
  clearInlineReviewError();
  reviewVisible.value = true;
  return true;
}
function syncInlineReviewState(options?: { preserveDuty?: boolean }) {
  if (props.workbenchAction || props.actionPage) {
    reviewVisible.value = false;
    reviewTarget.value = null;
    selectedApprovalDutyIndex.value = undefined;
    return false;
  }
  const row = detail.value;
  const approval = row?.approval;
  if (!row || row.id !== String(route.params.claimId) || !approval?.canReview) {
    reviewVisible.value = false;
    reviewTarget.value = null;
    selectedApprovalDutyIndex.value = undefined;
    return false;
  }
  const isParallel = approval.actionableDuties !== undefined;
  const sameTarget =
    reviewVisible.value &&
    reviewTarget.value !== null &&
    reviewTarget.value.claimId === row.id &&
    reviewTarget.value.actorId === auth.user?.id &&
    reviewTarget.value.parallel === isParallel &&
    reviewTarget.value.approvalInstanceId === approval.approvalInstanceId &&
    reviewTarget.value.currentNodeName === approval.currentNodeName;
  if (!sameTarget) {
    return initReview(options);
  }
  if (isParallel) {
    const duties = approval.actionableDuties ?? [];
    if (duties.length === 1) {
      selectedApprovalDutyIndex.value = duties[0]!.index;
    } else if (
      selectedApprovalDutyIndex.value !== undefined &&
      !duties.some((duty) => duty.index === selectedApprovalDutyIndex.value)
    ) {
      selectedApprovalDutyIndex.value = undefined;
    }
  }
  return true;
}
async function scrollToInlineApproval() {
  if (!detail.value?.approval?.canReview) return;
  if (!props.actionPage && !props.workbenchAction && tab.value !== "business") {
    tab.value = "business";
  }
  await nextTick();
  const container = inlineApprovalSectionRef.value;
  if (!container) return;
  container.scrollIntoView?.({ behavior: "smooth", block: "start" });
  container.focus?.({ preventScroll: true });
}
function openReview() {
  void scrollToInlineApproval();
}
function initPaymentSubjectAdjustment() {
  if (!detail.value || !detail.value.paymentSubjectPermissions.canAdjust) return false;
  paymentSubjectForm.value = {
    choice: paymentSubjectChoiceFromDetail(detail.value),
    costBearingToProject: false,
    reason: ""
  };
  actionError.value = "";
  paymentSubjectVisible.value = true;
  return true;
}
function openPaymentSubjectAdjustment() {
  if (!detail.value || !detail.value.paymentSubjectPermissions.canAdjust) return;
  void router.push(`${detailPagePath.value}/调整付款主体`);
}
function initPayment() {
  if (!detail.value) return false;
  const pending = frozenPayment.value;
  const preferPublicCash = Boolean(
    cashOnly.value ||
    (detail.value.paymentSubject === "public_cash" && detail.value.fundsPermissions?.canRecordPublicCashPayment)
  );
  const remainingPayableCents = computeExpenseClaimFundsSummary(detail.value).remainingPayableCents;
  paymentForm.value = {
    amountCents: pending?.amountCents ?? (props.workbenchAction ? workbenchRemaining.value === "0" ? "" : workbenchRemaining.value
      : remainingPayableCents === "0" ? "" : remainingPayableCents),
    paidAt: pending?.paidAt ?? chinaDateOnly(new Date()),
    paymentMethod: pending?.paymentMethod ?? (preferPublicCash ? "现金" : "银行转账"),
    note: pending?.note ?? ""
  };
  paymentDialogError.value = "";
  paymentDirectorProxyReason.value = pending?.directorProxyReason ?? "";
  paymentBankFeeYuan.value = pending?.bankFeeCents ? centsTextToYuanText(pending.bankFeeCents).replaceAll(",", "") : "";
  paymentVoidRemainingAfterPay.value = Boolean(pending?.voidRemainingAfterPayment);
  paymentVoidRemainingReason.value = pending?.voidRemainingReason ?? "";
  paymentVoucherFiles.value = [];
  fundingScopeKey.value = "";
  fundingOpeningTreatment.value = "not_included";
  fundingOpeningReason.value = "";
  fundingOpeningEvidence.value = "";
  fundingAllocations.value = {};
  cashCostAllocations.value = {};
  actionError.value = "";
  paymentVisible.value = true;
  if (!pending) void loadFundingAccounts();
  return true;
}
function openPayment() {
  if (!detail.value) return;
  if (props.workbenchAction === "register") {
    initPayment();
    return;
  }
  void router.push(`${detailPagePath.value}/登记付款`);
}
async function loadFundingAccounts() {
  const scope = paymentScope.value;
  if (!canReadFunding.value || fundingLoading.value) return;
  fundingError.value = "";
  fundingLoading.value = true;
  try {
    const result = await fetchFundAccounts(() => scope === paymentScope.value, { includeSourceOwnership: true });
    if (scope === paymentScope.value) fundingAccounts.value = result.accounts;
  } catch (failure) {
    if (scope === paymentScope.value) fundingError.value = formatUnknownApiError(failure, "付款账户读取失败");
  } finally {
    fundingLoading.value = false;
  }
}

function selectedFunding(): ExpenseRegisteredFundingInput {
  if (!canReadFunding.value || !payer.value?.currentRegistrationId) throw new Error("请选择有权使用的已登记付款账户");
  const policy = fundingOpeningPolicy.value;
  if (!policy) throw new Error("所选付款账户尚未完成余额核对登记");
  const effectiveTreatment = policy.forcedTreatment ?? fundingOpeningTreatment.value;
  const policyError = validateOperationalPaymentOpeningSelection(
    policy,
    effectiveTreatment,
    fundingOpeningReason.value
  );
  if (policyError) throw new Error(policyError);
  if (effectiveTreatment === "included_in_opening") {
    return {
      scopeKey: payer.value.scopeKey,
      expectedRegistrationId: payer.value.currentRegistrationId,
      openingTreatment: "included_in_opening",
      openingReason: fundingOpeningReason.value.trim(),
      ...(fundingOpeningEvidence.value.trim() ? { openingEvidence: fundingOpeningEvidence.value.trim() } : {}),
      sourceAllocations: []
    };
  }
  const paymentAmountCents = BigInt(paymentForm.value.amountCents);
  const costAllocations = payer.value.kind === "public_cash" ? (detail.value?.cashCostAllocationOptions ?? []).flatMap(line => {
    const amountCents = cashCostAllocations.value[line.costImpactId];
    if (!amountCents || BigInt(amountCents) === 0n) return [];
    if (BigInt(amountCents) > BigInt(line.availableAmountCents)) throw new Error("分摊金额超过原费用明细可分摊余额");
    return [{ costImpactId: line.costImpactId, amountCents }];
  }) : [];
  if (costAllocations.reduce((sum, line) => sum + BigInt(line.amountCents), 0n) > paymentAmountCents) {
    throw new Error("费用分摊合计不能超过本次公共现金实付");
  }
  if (!fundingManualSourceMode.value) {
    // Validate auto-allocation feasibility against current account snapshot before opening confirmation
    planOperationalAutoAllocations({
      account: payer.value,
      amountCents: paymentAmountCents,
      projectId: detail.value?.projectId,
      originalDebtorCompanyId: detail.value?.originalDebtorCompanyId
    });
    return {
      scopeKey: payer.value.scopeKey,
      expectedRegistrationId: payer.value.currentRegistrationId,
      openingTreatment: "not_included",
      autoAllocateSources: true,
      ...(costAllocations.length ? { costAllocations } : {})
    };
  }
  const sourceAllocations = fundingSources.value.flatMap(source => {
    const input = fundingAllocations.value[source.id!] ?? "";
    if (!input || BigInt(input) === 0n) return [];
    if (BigInt(input) * 100n > BigInt(normalizeBusinessAmount(source.amountYuan)!.replace(".", ""))) {
      throw new Error("本次使用金额不能超过来源可用余额");
    }
    return [{ sourceBatchId: source.id!, amountCents: input }];
  });
  const total = sourceAllocations.reduce((sum, allocation) => sum + BigInt(allocation.amountCents), 0n);
  if (total <= 0n || total !== paymentAmountCents) throw new Error("各来源使用金额的合计必须等于本次实付款");
  return {
    scopeKey: payer.value.scopeKey,
    expectedRegistrationId: payer.value.currentRegistrationId,
    openingTreatment: "not_included",
    sourceAllocations,
    ...(costAllocations.length ? { costAllocations } : {})
  };
}

const paymentRemainingHint = computed(() => {
  if (!detail.value) return "";
  const remainingCents = computeExpenseClaimFundsSummary(detail.value).remainingPayableCents;
  return `${isPublicCashPaymentContext.value ? "仅登记本次真实公共现金实付" : "仅登记本次真实公司补付"}；当前剩余待付 ${amount(remainingCents)}`;
});

const paymentConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const activeAmount = frozenPayment.value?.amountCents ?? paymentForm.value.amountCents;
  const activePaidAt = frozenPayment.value?.paidAt ?? paymentForm.value.paidAt;
  const activeMethod = frozenPayment.value?.paymentMethod ?? paymentForm.value.paymentMethod;
  const activePayerLabel = frozenPayment.value
    ? (frozenPayment.value.registeredFunding.scopeKey === "public_cash"
        ? "公共现金（现金账户）"
        : fundingAccounts.value.find(
            (account) => account.scopeKey === frozenPayment.value?.registeredFunding.scopeKey
          )?.name ||
          payer.value?.name ||
          displayPaymentSubjectName.value ||
          "已选公司账户")
    : payer.value
      ? payer.value.name
      : displayPaymentSubjectName.value;
  const resolvedPayee = resolveExpensePayeeDisplay(row);
  const isBankTransfer =
    activeMethod === "银行转账" ||
    activeMethod === "bank_transfer" ||
    (!activeMethod && row.paymentMethod === "bank_transfer");
  const bankDetails: SensitiveActionFact[] = [];
  if (isBankTransfer) {
    if (row.payeeAccountNameSnapshot?.trim()) {
      bankDetails.push({ label: "收款户名", value: row.payeeAccountNameSnapshot.trim() });
    }
    if (row.payeeBankNameSnapshot?.trim()) {
      bankDetails.push({ label: "开户银行", value: row.payeeBankNameSnapshot.trim() });
    }
    if (row.payeeBankAccountSnapshot?.trim()) {
      bankDetails.push({ label: "收款银行账号", value: row.payeeBankAccountSnapshot.trim() });
    }
  } else if (row.payeeBankAccountSnapshot?.trim()) {
    bankDetails.push({ label: "收款银行账号", value: row.payeeBankAccountSnapshot.trim() });
  }
  const activeVoidRemaining = Boolean(
    frozenPayment.value?.voidRemainingAfterPayment ||
      (paymentVoidRemainingAfterPay.value && paymentRemainingAfterEnterCents.value > 0n)
  );
  const activeVoidReason =
    frozenPayment.value?.voidRemainingReason ?? paymentVoidRemainingReason.value.trim();
  const activeVoidRemainingCents = (() => {
    if (!activeVoidRemaining) return "0";
    if (frozenPayment.value) {
      const rem = claimRemainingCentsForVoid.value;
      const entered = BigInt(frozenPayment.value.amountCents || "0");
      return (rem > entered ? rem - entered : 0n).toString();
    }
    return paymentRemainingAfterEnterCents.value.toString();
  })();
  return [
    { label: "单据编号", value: row.code },
    { label: "本次实付金额", value: activeAmount ? amount(activeAmount) : "—", emphasis: true },
    { label: "收款对象", value: resolvedPayee },
    ...bankDetails,
    { label: "实际付款账户 / 主体", value: activePayerLabel },
    { label: "付款日期", value: activePaidAt || "—" },
    { label: "付款方式", value: activeMethod ? formatPaymentMethodLabel(activeMethod) : "—" },
    ...(isDirectorProxyPayment.value && (frozenPayment.value?.directorProxyReason || paymentDirectorProxyReason.value.trim())
      ? [{ label: "财务主管代办原因", value: frozenPayment.value?.directorProxyReason ?? paymentDirectorProxyReason.value.trim() }]
      : []),
    ...(activeVoidRemaining
      ? [{
          label: "结清处理",
          value: `同步永久作废剩余未付 ${amount(activeVoidRemainingCents)}（原因：${activeVoidReason}）`,
          emphasis: true
        }]
      : [])
  ];
});

const paymentSubjectConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const targetOption = paymentSubjectAdjustOptions.value.find(
    (option) => option.value === paymentSubjectForm.value.choice
  );
  return [
    { label: "单据编号", value: row.code },
    { label: "调整前主体", value: displayPaymentSubjectName.value },
    { label: "调整后主体", value: targetOption?.label ?? "未选择", emphasis: true },
    ...(row.projectId && !isProjectBorneClaim.value && paymentSubjectForm.value.costBearingToProject
      ? [{ label: "成本归属修正", value: "同步调整为「归属本项目」" }]
      : []),
    { label: "调整原因", value: paymentSubjectForm.value.reason.trim() }
  ];
});

const headerPrimaryAction = computed<"payment" | "review" | "submit" | "final-pdf" | null>(() => {
  const row = detail.value;
  if (!row) return null;
  if (canOpenPayment.value) return "payment";
  if (row.approval?.canReview) return "review";
  if (row.status === "draft" && (!row.submittedAt || row.canEditReturnedDraft)) return "submit";
  if (row.claimType === "reimbursement" && row.fundsPermissions?.canGenerateFinalPaymentPdf && !row.finalPaymentPdf) {
    return "final-pdf";
  }
  return null;
});

function validatePayment(confirmationPassword?: string) {
  if (confirmationPassword !== undefined && !confirmationPassword) throw new Error("请填写当前登录密码");
  if (frozenPayment.value) return;
  if (!paymentForm.value.amountCents.trim()) throw new Error("请填写本次补付金额（元）");
  if (!paymentForm.value.paidAt) throw new Error("请填写付款日期");
  if (!paymentForm.value.paymentMethod.trim()) throw new Error("请填写付款方式");
  if (!paymentVoucherFiles.value.some(file => file.raw instanceof File)) throw new Error("请上传本次付款凭证");
  selectedFunding();
  const proxyError = validateDirectorProxyReason(
    paymentDirectorProxyReason.value,
    isDirectorProxyPayment.value
  );
  if (proxyError) throw new Error(proxyError);
  parseOptionalBankFeeYuanToCentsString(
    paymentBankFeeYuan.value,
    payer.value?.kind === "company"
  );
  const shouldVoidRemaining =
    paymentVoidRemainingAfterPay.value && paymentRemainingAfterEnterCents.value > 0n;
  const voidReasonText = paymentVoidRemainingReason.value.trim();
  if (shouldVoidRemaining && (voidReasonText.length < 2 || voidReasonText.length > 500)) {
    throw new Error("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
  }
}

async function recordPayment(confirmationPassword: string) {
  if (!detail.value || paymentSubmitting.value) return;
  const claimId = detail.value.id;
  const scope = paymentScope.value;
  paymentSubmitting.value = true;
  actionError.value = "";
  paymentDialogError.value = "";
  const replaying = Boolean(frozenPayment.value);
  try {
    validatePayment(confirmationPassword);
    const { note, ...payment } = paymentForm.value;
    let request: Omit<ExpenseClaimPaymentInput, "confirmationPassword">;
    if (frozenPayment.value) {
      request = frozenPayment.value;
    } else {
      const registeredFunding = selectedFunding();
      const voucher = paymentVoucherFiles.value.map(file => file.raw).find((file): file is File => file instanceof File)!;
      const uploaded = await uploadExpenseClaimPaymentVoucherWithCapability(claimId, voucher, registeredFunding?.scopeKey);
      if (scope !== paymentScope.value) return;
      const normalizedProxyReason = normalizeDirectorProxyReason(
        paymentDirectorProxyReason.value,
        isDirectorProxyPayment.value
      );
      const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
        paymentBankFeeYuan.value,
        Boolean(registeredFunding && registeredFunding.scopeKey !== "public_cash")
      );
      const shouldVoidRemaining =
        paymentVoidRemainingAfterPay.value && paymentRemainingAfterEnterCents.value > 0n;
      const voidReasonText = paymentVoidRemainingReason.value.trim();
      if (shouldVoidRemaining && (voidReasonText.length < 2 || voidReasonText.length > 500)) {
        throw new Error("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
      }
      request = {
        ...payment,
        voucherFileId: uploaded.id,
        ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
        ...(bankFeeCents ? { bankFeeCents } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(shouldVoidRemaining
          ? { voidRemainingAfterPayment: true, voidRemainingReason: voidReasonText }
          : {}),
        registeredFunding
      };
      if (registeredFunding) {
        const frozen = { ...request, registeredFunding };
        sessionStorage.setItem(scope, JSON.stringify(frozen));
        frozenPayment.value = frozen;
      }
    }
    let existingCashPayment = false;
    if (replaying && request.registeredFunding?.scopeKey === "public_cash") {
      const current = await fetchExpenseClaimDetail(claimId);
      if (scope !== paymentScope.value) return;
      existingCashPayment = current.id === claimId && matchesRecordedCashPayment(current, request, auth.user?.id);
    }
    if (!existingCashPayment) {
      await recordExpenseClaimPaymentWithCapability(claimId, { ...request, confirmationPassword });
    }
    if (scope !== paymentScope.value) return;
    if (frozenPayment.value) sessionStorage.removeItem(scope);
    frozenPayment.value = null;
    paymentConfirmVisible.value = false;
    paymentVisible.value = false;
    paymentVoidRemainingAfterPay.value = false;
    paymentVoidRemainingReason.value = "";
    if (props.actionPage === "record-payment") {
      bypassActionLeaveGuard = true;
      initialActionDigest = "";
      await router.replace(detailPagePath.value);
    } else {
      await loadDetail();
    }
  } catch (failure) {
    if (scope !== paymentScope.value) return;
    if (frozenPayment.value) {
      const status = (failure as { status?: number })?.status;
      if (!replaying && (status === 400 || status === 403 || status === 409)) {
        sessionStorage.removeItem(scope);
        frozenPayment.value = null;
      } else {
        await loadDetail();
        if (!frozenPayment.value) {
          paymentConfirmVisible.value = false;
          paymentVisible.value = false;
          return;
        }
      }
    }
    const message = formatUnknownApiError(failure, isPublicCashPaymentContext.value ? "登记公共现金实付失败" : "登记公司补付失败");
    actionError.value = message;
    paymentDialogError.value = message;
  } finally {
    paymentSubmitting.value = false;
  }
}
const paymentVoidRemainingAfterPay = ref(false);
const paymentVoidRemainingReason = ref("");
const voidRemainingDialogVisible = ref(false);
const voidRemainingLoading = ref(false);
const voidRemainingError = ref<string | null>(null);

const canVoidClaimRemaining = computed(() =>
  Boolean(detail.value?.fundsPermissions?.canVoidRemaining)
);

const claimApprovedCentsForVoid = computed(() => {
  if (!detail.value) return 0n;
  if (detail.value.claimType === "loan") return BigInt(detail.value.requestedAmountCents || "0");
  return BigInt(computeExpenseClaimFundsSummary(detail.value).payableCents || "0");
});

const claimPaidCentsForVoid = computed(() => {
  if (!detail.value) return 0n;
  return BigInt(computeExpenseClaimFundsSummary(detail.value).netPaidCents || "0");
});

const claimRemainingCentsForVoid = computed(() => {
  if (!detail.value) return 0n;
  return BigInt(computeExpenseClaimFundsSummary(detail.value).remainingPayableCents || "0");
});

const isFullVoidForClaim = computed(() => {
  if (!detail.value) return false;
  if (claimPaidCentsForVoid.value !== 0n) return false;
  if (detail.value.claimType === "loan") return true;
  return BigInt(detail.value.loanOffsetAmountCents || "0") === 0n;
});

const claimVoidedRemainingNotice = computed(() => {
  const row = detail.value;
  if (!row) return null;
  let voidedCents = 0n;
  try {
    voidedCents = BigInt(row.voidedRemainingAmountCents || "0");
  } catch {
    voidedCents = 0n;
  }
  if (voidedCents <= 0n && !row.closedShortAt) return null;
  const parts: string[] = [];
  if (voidedCents > 0n) {
    parts.push(`已作废余款 ${amount(voidedCents.toString())}`);
  }
  if (row.closedShortReason?.trim()) {
    parts.push(`原因：${row.closedShortReason.trim()}`);
  }
  if (row.closedShortAt) {
    parts.push(`时间：${date(row.closedShortAt)}`);
  }
  return {
    title: row.status === "voided" ? "本费用申请已整单作废" : "本费用申请已按实结清（余款已作废）",
    message: parts.join(" · ") || "已完成剩余未付金额作废处理。"
  };
});

const paymentRemainingAfterEnterCents = computed(() => {
  if (!detail.value || detail.value.claimType === "loan") return 0n;
  const totalRem = claimRemainingCentsForVoid.value;
  try {
    const entered = BigInt(paymentForm.value.amountCents || "0");
    if (entered <= 0n || entered >= totalRem) return 0n;
    return totalRem - entered;
  } catch {
    return 0n;
  }
});

watch(paymentRemainingAfterEnterCents, (rem) => {
  if (frozenPayment.value) return;
  if (rem <= 0n) {
    paymentVoidRemainingAfterPay.value = false;
    paymentVoidRemainingReason.value = "";
  }
});

function formatPlainYuanFromCentsBig(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  return `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function openVoidRemainingDialog() {
  voidRemainingError.value = null;
  voidRemainingDialogVisible.value = true;
}

async function voidExpenseClaimRemainingWithCapability(
  claimId: string,
  payload: Parameters<typeof voidExpenseClaimRemaining>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const operationAllowed = capability.availableActions.includes("void_expense_claim_remaining");
  if (!operationAllowed) throw new Error("当前申请单不可作废未付金额或权限已变化，请刷新页面");
  return voidExpenseClaimRemaining(claimId, payload);
}

async function confirmVoidClaimRemaining(payload: { reason: string; confirmationPassword: string }) {
  if (!detail.value || voidRemainingLoading.value) return;
  voidRemainingLoading.value = true;
  voidRemainingError.value = null;
  try {
    await voidExpenseClaimRemainingWithCapability(detail.value.id, payload);
    voidRemainingDialogVisible.value = false;
    toastSuccess(isFullVoidForClaim.value ? "已整单作废该待付申请单" : "已按实结清并作废剩余未付金额");
    await loadDetail();
  } catch (err) {
    voidRemainingError.value = formatUnknownApiError(err, "作废剩余未付金额失败");
  } finally {
    voidRemainingLoading.value = false;
  }
}

function requestPaymentRecord() {
  actionError.value = "";
  paymentDialogError.value = "";
  try {
    validatePayment();
    paymentConfirmVisible.value = true;
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "请核对实际付款后继续");
  }
}
async function generateFinalPdf() {
  if (detail.value?.claimType !== "reimbursement" || finalPdfGenerating.value) return;
  finalPdfGenerating.value = true;
  actionError.value = "";
  try {
    await generateExpenseClaimFinalPaymentPdfWithCapability(detail.value.id);
    await loadDetail();
  }
  catch (error) { actionError.value = formatUnknownApiError(error, "生成付讫凭证 PDF 失败"); }
  finally { finalPdfGenerating.value = false; }
}
async function adjustPaymentSubject() {
  if (!detail.value || paymentSubjectAdjusting.value) return;
  const parsed = parsePaymentSubjectChoice(paymentSubjectForm.value.choice);
  if (!parsed) {
    actionError.value = "请选择拟付款主体";
    paymentSubjectDialogError.value = actionError.value;
    return;
  }
  if (!paymentSubjectForm.value.reason.trim()) {
    actionError.value = "请填写调整原因";
    paymentSubjectDialogError.value = actionError.value;
    return;
  }
  paymentSubjectAdjusting.value = true;
  actionError.value = "";
  paymentSubjectDialogError.value = "";
  try {
    await adjustExpenseClaimPaymentSubjectWithCapability(detail.value.id, {
      paymentSubjectKind: parsed.paymentSubjectKind,
      ...(parsed.paymentSubjectKind === "company" ? { companyEntityId: parsed.companyEntityId } : {}),
      ...(detail.value.projectId && !isProjectBorneClaim.value && paymentSubjectForm.value.costBearingToProject
        ? { costBearingScope: "project" as const }
        : {}),
      reason: paymentSubjectForm.value.reason.trim()
    });
    paymentSubjectConfirmVisible.value = false;
    paymentSubjectVisible.value = false;
    if (props.actionPage === "adjust-payment-subject") {
      bypassActionLeaveGuard = true;
      initialActionDigest = "";
      await router.replace(detailPagePath.value);
    } else {
      await loadDetail();
    }
  } catch (error) {
    const message = formatUnknownApiError(error, "调整拟付款主体失败");
    actionError.value = message;
    paymentSubjectDialogError.value = message;
  }
  finally { paymentSubjectAdjusting.value = false; }
}
function requestPaymentSubjectAdjustment() {
  actionError.value = "";
  paymentSubjectDialogError.value = "";
  if (!parsePaymentSubjectChoice(paymentSubjectForm.value.choice)) { actionError.value = "请选择拟付款主体"; return; }
  if (!paymentSubjectForm.value.reason.trim()) { actionError.value = "请填写调整原因"; return; }
  paymentSubjectConfirmVisible.value = true;
}
async function handleInlineReview(
  decision: "approve" | "reject",
  payload: JgInlineApprovalActionPayload
) {
  if (!reviewVisible.value || !reviewTarget.value) {
    syncInlineReviewState({ preserveDuty: true });
  }
  const effectiveDecision =
    decision === "reject" && payload.returnTarget === "previous"
      ? "return_to_previous"
      : decision;
  reviewForm.value = {
    decision: effectiveDecision,
    comment: payload.comment,
    selfReviewReason: payload.selfReviewReason,
    confirmationPassword: payload.confirmationPassword
  };
  await review();
}
async function review() {
  const target = reviewTarget.value;
  if (!detail.value || !target || reviewing.value || !isReviewTargetCurrent(target)) return;
  const form = { ...reviewForm.value, comment: reviewForm.value.comment.trim() };
  actionError.value = "";
  clearInlineReviewError();

  if (attachmentUploading.value || attachmentCompressing.value) {
    reviewError.value = "追加资料正在处理或上传中，请等待完成后再办理审批";
    return;
  }
  if (failedAttachmentFiles.value.length > 0) {
    reviewError.value = "仍有未上传成功的追加资料，请先重试上传或清除失败记录后再办理审批";
    return;
  }

  let reviewResult: Awaited<ReturnType<typeof reviewExpenseClaimWithCapability>>;
  try {
    if (form.decision !== "approve" && !form.comment) throw new Error("驳回或退回必须填写驳回意见");
    const dutyIndex = selectedApprovalDutyIndex.value;
    if (target.parallel && (!canSubmitReview.value || dutyIndex === undefined)) {
      throw new Error("请选择当前可办理的审批职责");
    }

    reviewing.value = true;
    let approval = detail.value.approval;
    if (target.parallel) {
      const current = await fetchExpenseClaimDetail(target.claimId);
      if (current.id !== target.claimId || !isReviewTargetCurrent(target)) {
        throw new Error("费用申请或当前用户已变化，请重新打开审批");
      }
      detail.value = current;
      approvalProgressRefreshCount.value += 1;
      approval = current.approval;
      if (!approval?.canReview || approval.approvalInstanceId !== target.approvalInstanceId) {
        selectedApprovalDutyIndex.value = undefined;
        throw new Error("审批轮次或办理权限已变化，请重新打开审批");
      }
      if (!approval.actionableDuties?.some(duty => duty.index === dutyIndex)) {
        selectedApprovalDutyIndex.value = undefined;
        throw new Error("所选审批职责已变化，请重新选择");
      }
    }

    const selfReview = buildApprovalSelfReviewPayload(approval?.requiresSelfReviewConfirmation === true, form);
    reviewResult = await reviewExpenseClaimWithCapability(target.claimId, {
      decision: form.decision,
      comment: form.comment || undefined,
      ...(target.parallel && { approvalInstanceId: target.approvalInstanceId, approvalDutyIndex: dutyIndex }),
      ...selfReview
    }, target);
  } catch (error) {
    const stolenCheck = await checkExpenseClaimStolenError(error, form.decision, target.claimId);
    if (stolenCheck.handledAsStolen) {
      reviewVisible.value = false;
      reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
      clearInlineReviewError();
      completeInlineApprovalDecision("stolen");
      return;
    }
    reviewError.value = stolenCheck.errorMessage;
    reviewErrorCode.value = readStructuredErrorCode(error);
    return;
  } finally {
    reviewing.value = false;
  }

  // 审批 POST 已成功落库，立即完成弹窗关闭、清空表单与释放提交锁，再独立执行页面刷新与连审推进
  reviewVisible.value = false;
  reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
  clearInlineReviewError();
  completeInlineApprovalDecision("succeeded");
  const inContinuousQueue = isContinuousApprovalQuery(route.query as Record<string, unknown>);
  if (form.decision === "reject" && (target.parallel || reviewResult?.status === "draft")) {
    toastSuccess("已退回给报销人修改");
    try {
      if (inContinuousQueue) {
        await loadDetail();
      } else {
        await router.replace(postReturnPath);
      }
    } catch (refreshError) {
      toastWarning(formatUnknownApiError(refreshError, "审批已提交成功，但页面跳转或刷新失败，请手动刷新核对"));
    }
    try {
      await notifyExpenseClaimContinuousApprovalCompleted(form.decision, target.claimId);
    } catch {
      // 审批已成功落库，连续审批队列通知失败不覆盖为假失败报错
    }
    return;
  }

  toastSuccess(form.decision === "approve" ? "审批已通过" : "已驳回该费用申请");
  try {
    await loadDetail();
  } catch (refreshError) {
    toastWarning(formatUnknownApiError(refreshError, "审批已通过提交，但页面刷新失败，请手动刷新核对"));
  }

  try {
    await notifyExpenseClaimContinuousApprovalCompleted(form.decision, target.claimId);
  } catch {
    // 审批已成功落库，连续审批队列通知失败不覆盖为假失败报错
  }
}
function selectedAttachmentFiles() {
  return attachmentFiles.value.map((file) => file.raw).filter((file): file is File => file instanceof File);
}
async function uploadAttachments(incomingFiles?: File[], expectedClaimId?: string) {
  if (!detail.value || attachmentUploading.value) return;
  const claimId = expectedClaimId ?? detail.value.id;
  if (!claimId || claimId !== String(route.params.claimId ?? "") || detail.value.id !== claimId) {
    return;
  }
  if (detail.value.status !== "draft" && !detail.value.attachmentPermissions?.canAppendEvidence) {
    actionError.value = "当前岗位不能在此阶段追加费用资料";
    return;
  }
  const files = incomingFiles?.length ? incomingFiles : selectedAttachmentFiles();
  if (!files.length) { actionError.value = "请先选择需要上传的费用附件"; return; }
  const uploadSeq = ++attachmentUploadSeq;
  const isCurrentClaimUpload = () =>
    uploadSeq === attachmentUploadSeq &&
    claimId === String(route.params.claimId ?? "") &&
    detail.value?.id === claimId;
  const isDraft = detail.value.status === "draft";
  attachmentUploading.value = true;
  actionError.value = "";
  const nextFailed: File[] = [];
  let succeeded = 0;
  let lastError: unknown = null;
  try {
    for (const [index, file] of files.entries()) {
      if (!isCurrentClaimUpload()) return;
      attachmentUploadProgress.value = `正在自动上传并绑定第 ${index + 1} / ${files.length} 份：${file.name}`;
      try {
        const uploaded = isDraft
          ? await uploadExpenseClaimDraftAttachmentWithCapability(claimId, file)
          : await uploadExpenseClaimAppendAttachmentWithCapability(claimId, file);
        if (!isCurrentClaimUpload()) return;
        const attach = isDraft ? attachExpenseClaimAttachmentWithCapability : appendExpenseClaimAttachmentWithCapability;
        await attach(claimId, {
          fileId: uploaded.id,
          category: attachmentCategory.value,
          ...(attachmentExpenseCategory.value.trim() ? { expenseCategory: attachmentExpenseCategory.value.trim() } : {})
        });
        succeeded += 1;
      } catch (failure) {
        if (!isCurrentClaimUpload()) return;
        nextFailed.push(file);
        lastError = failure;
      }
    }
    if (!isCurrentClaimUpload()) return;
    attachmentFiles.value = [];
    failedAttachmentFiles.value = nextFailed;
    if (succeeded > 0) {
      attachmentExpenseCategory.value = "";
      await loadDetail();
    }
    if (isCurrentClaimUpload() && nextFailed.length > 0) {
      actionError.value = formatUnknownApiError(lastError, "部分费用附件上传失败，请点击重试");
    }
  } finally {
    if (uploadSeq === attachmentUploadSeq) {
      attachmentUploading.value = false;
      attachmentUploadProgress.value = "";
    }
  }
}
function retryFailedAttachments() {
  if (!failedAttachmentFiles.value.length || attachmentUploading.value || attachmentCompressing.value) return;
  const retryBatch = [...failedAttachmentFiles.value];
  const targetClaimId = detail.value?.id;
  failedAttachmentFiles.value = [];
  void uploadAttachments(retryBatch, targetClaimId);
}
function clearFailedAttachments() {
  failedAttachmentFiles.value = [];
}
async function removeAttachment(attachmentId: string) {
  if (!detail.value || attachmentUploading.value) return;
  attachmentUploading.value = true;
  actionError.value = "";
  try { await removeExpenseClaimAttachmentWithCapability(detail.value.id, attachmentId); await loadDetail(); }
  catch (error) { actionError.value = formatUnknownApiError(error, "移除费用附件失败"); }
  finally { attachmentUploading.value = false; }
}
const actionPageBusy = computed(() => submitting.value || reviewing.value || paymentSubjectAdjusting.value || paymentSubmitting.value);
const actionPageHeader = computed(() => {
  if (props.actionPage === "edit-draft") return { title: "修改费用草稿", subtitle: "修改退回或撤回的费用草稿并重新核对金额与明细。" };
  if (props.actionPage === "adjust-payment-subject") return { title: "调整实际付款主体", subtitle: "仅在已批待公司付款阶段调整；系统会冻结调整前后主体、原因、岗位与时间。" };
  if (props.actionPage === "record-payment") {
    return {
      title: frozenPayment.value
        ? "核对原实际付款"
        : detail.value?.claimType === "incidental_expense"
          ? "登记实际付款"
          : isPublicCashPaymentContext.value
            ? "登记费用报销公共现金实付"
            : "登记费用报销公司补付",
      subtitle: isPublicCashPaymentContext.value
        ? "真实登记本次公共现金实付金额、资金来源与付款凭证。"
        : "真实登记本次公司付款金额、资金来源与付款凭证。"
    };
  }
  return { title: "", subtitle: "" };
});

function currentActionDigest() {
  if (props.actionPage === "edit-draft") return JSON.stringify(draftForm.value);
  if (props.actionPage === "adjust-payment-subject") return JSON.stringify(paymentSubjectForm.value);
  if (props.actionPage === "record-payment") {
    return JSON.stringify({
      ...paymentForm.value,
      voucherCount: paymentVoucherFiles.value.length,
      fundingScopeKey: fundingScopeKey.value,
      fundingAllocations: fundingAllocations.value,
      cashCostAllocations: cashCostAllocations.value
    });
  }
  return "";
}

const hasUnsavedActionChanges = computed(() => Boolean(
  props.actionPage && !props.workbenchAction && initialActionDigest && currentActionDigest() !== initialActionDigest
));

function returnToDetail() {
  void router.push(detailPagePath.value);
}

async function confirmLeaveActionPage() {
  const target = pendingActionLeaveTarget.value ?? detailPagePath.value;
  leaveActionConfirmVisible.value = false;
  pendingActionLeaveTarget.value = null;
  bypassActionLeaveGuard = true;
  initialActionDigest = "";
  initializedActionContextKey = "";
  resetInlineApprovalPanel();
  try {
    await router.push(target);
  } finally {
    bypassActionLeaveGuard = false;
  }
}

function cancelLeaveActionPage() {
  leaveActionConfirmVisible.value = false;
  pendingActionLeaveTarget.value = null;
}

const ACTION_LEAVE_AUTH_BYPASS_PATHS = new Set(["/login", "/change-password"]);

function shouldBypassActionLeaveGuardForAuth(to?: { path?: string } | null): boolean {
  if (to?.path && ACTION_LEAVE_AUTH_BYPASS_PATHS.has(to.path)) return true;
  const authState = auth as { isAuthenticated?: boolean; user?: unknown };
  if (typeof authState.isAuthenticated === "boolean") {
    return !authState.isAuthenticated;
  }
  return !authState.user;
}

function guardActionPageNavigation(to: { path?: string; fullPath?: string }) {
  if (shouldBypassActionLeaveGuardForAuth(to)) {
    bypassActionLeaveGuard = false;
    leaveActionConfirmVisible.value = false;
    pendingActionLeaveTarget.value = null;
    return true;
  }
  if (bypassActionLeaveGuard) {
    bypassActionLeaveGuard = false;
    return true;
  }
  if (!props.actionPage || props.workbenchAction) return true;
  if (actionPageBusy.value) return false;
  if (!hasUnsavedActionChanges.value) return true;
  pendingActionLeaveTarget.value = to.fullPath ?? detailPagePath.value;
  leaveActionConfirmVisible.value = true;
  return false;
}

onBeforeRouteLeave(guardActionPageNavigation);
if (getCurrentInstance() && typeof onBeforeRouteUpdate === "function") {
  try {
    onBeforeRouteUpdate(guardActionPageNavigation);
  } catch {
    // 脱离活跃 router 上下文（如单测直接调用 setup）时安全忽略
  }
}

function handleActionBeforeUnload(event: BeforeUnloadEvent) {
  if (!props.actionPage || props.workbenchAction) return;
  if (!actionPageBusy.value && !hasUnsavedActionChanges.value) return;
  event.preventDefault();
  event.returnValue = "";
}

let unregisterContinuousDraftHandler: (() => void) | null = null;

onMounted(() => {
  unregisterContinuousDraftHandler = registerApprovalDraftHandler({
    isDirty: () =>
      Boolean(
        hasUnsavedActionChanges.value ||
          reviewForm.value.comment.trim() ||
          reviewForm.value.selfReviewReason.trim() ||
          reviewForm.value.confirmationPassword.trim()
      ),
    discard: () => {
      bypassActionLeaveGuard = true;
      initialActionDigest = "";
      initializedActionContextKey = "";
      leaveActionConfirmVisible.value = false;
      pendingActionLeaveTarget.value = null;
      reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
      resetInlineApprovalPanel();
    },
    releaseBypass: () => {
      bypassActionLeaveGuard = false;
    }
  });
  window.addEventListener("beforeunload", handleActionBeforeUnload);
  void loadDetail();
});

onBeforeUnmount(() => {
  loadRequestSeq += 1;
  attachmentUploadSeq += 1;
  unregisterContinuousDraftHandler?.();
  unregisterContinuousDraftHandler = null;
  window.removeEventListener("beforeunload", handleActionBeforeUnload);
});

watch([() => route.params.claimId, () => props.actionPage, () => auth.user?.id], ([claimId, actionPage, userId], [prevClaimId, prevActionPage, prevUserId]) => {
  if (userId !== prevUserId) {
    paymentVoidRemainingAfterPay.value = false;
    paymentVoidRemainingReason.value = "";
    voidRemainingDialogVisible.value = false;
    voidRemainingError.value = null;
  }
  if (claimId !== prevClaimId || actionPage !== prevActionPage) {
    initialActionDigest = "";
    initializedActionContextKey = "";
    bypassActionLeaveGuard = false;
    paymentVoidRemainingAfterPay.value = false;
    paymentVoidRemainingReason.value = "";
    voidRemainingDialogVisible.value = false;
    voidRemainingError.value = null;
    if (claimId !== prevClaimId) {
      loadRequestSeq += 1;
      detail.value = null;
      removableAttachmentIds.value = [];
      loadError.value = "";
    }
    if (claimId !== prevClaimId || !actionPage) {
      actionError.value = "";
      draftWriteError.value = "";
      void loadDetail();
    }
  }
});

watch(
  [
    () => props.actionPage,
    () => detail.value?.id,
    () => detail.value?.approval?.canReview,
    () => detail.value?.approval?.approvalInstanceId,
    () => detail.value?.approval?.actionableDuties?.length,
    () => auth.user?.id,
    canOpenPayment
  ],
  ([action]) => {
    if (props.workbenchAction) return;
    if (!action) {
      draftEditorVisible.value = false;
      paymentSubjectVisible.value = false;
      paymentVisible.value = false;
      initialActionDigest = "";
      initializedActionContextKey = "";
      syncInlineReviewState();
      return;
    }
    if (!detail.value || detail.value.id !== route.params.claimId) return;
    const contextKey = `${String(route.params.claimId ?? "")}:${action}:${auth.user?.id ?? ""}`;
    if (initializedActionContextKey === contextKey) return;
    let ready = false;
    if (action === "edit-draft") {
      reviewVisible.value = false;
      reviewTarget.value = null;
      ready = initReturnedDraftEditor();
    } else if (action === "adjust-payment-subject") {
      reviewVisible.value = false;
      reviewTarget.value = null;
      ready = initPaymentSubjectAdjustment();
    } else if (action === "record-payment") {
      reviewVisible.value = false;
      reviewTarget.value = null;
      ready = canOpenPayment.value ? initPayment() : false;
    }
    if (ready) {
      initializedActionContextKey = contextKey;
      initialActionDigest = currentActionDigest();
    }
  },
  { immediate: true, flush: "post" }
);

watch([() => route.params.claimId, () => auth.user?.id], () => {
  if (!props.workbenchAction || !route.params.claimId) return;
  detail.value = null;
  removableAttachmentIds.value = [];
  actionError.value = "";
  paymentVoidRemainingAfterPay.value = false;
  paymentVoidRemainingReason.value = "";
  voidRemainingDialogVisible.value = false;
  voidRemainingError.value = null;
  void loadDetail();
});
let openedWorkbenchPaymentScope = "";
watch([() => props.workbenchAction, paymentScope, () => detail.value?.id, canOpenPayment], ([action, scope, loadedClaimId, allowed]) => {
  if (action !== "register") {
    openedWorkbenchPaymentScope = "";
    if (action === "record") {
      paymentVisible.value = false;
      paymentConfirmVisible.value = false;
    }
    return;
  }
  if (!scope || scope === openedWorkbenchPaymentScope || loadedClaimId !== route.params.claimId || !allowed) return;
  openedWorkbenchPaymentScope = scope;
  initPayment();
}, { flush: "post" });
let openedQueryPaymentClaimId = "";
watch(
  [() => route.query.openPayment, () => detail.value?.id, canOpenPayment, () => detail.value?.claimType],
  ([openFlag, loadedClaimId, allowed, claimType]) => {
    if (props.workbenchAction || props.actionPage) return;
    if (openFlag !== "1") {
      openedQueryPaymentClaimId = "";
      return;
    }
    if (!loadedClaimId || loadedClaimId !== route.params.claimId || claimType === "loan") return;
    if (!allowed || openedQueryPaymentClaimId === loadedClaimId) return;
    openedQueryPaymentClaimId = loadedClaimId;
    openPayment();
  },
  { flush: "post" }
);
</script>

<template>
  <JgApprovalDetailShell
    class="expense-claim-detail jg-responsive-detail"
    :class="{
      'jg-responsive-flow': workbenchAction === 'register' || Boolean(actionPage),
      'jg-responsive-review': workbenchAction === 'record'
    }"
  >
    <div
      v-if="!actionPage && (!workbenchAction || !detail)"
      class="jg-responsive-actions"
    >
      <t-button
        v-if="workbenchAction"
        theme="primary"
        variant="text"
        @click="returnToPaymentWorkbench"
      >
        返回付款工作台
      </t-button>
      <t-button
        v-else
        theme="primary"
        variant="text"
        @click="returnToLedger"
      >
        返回费用与报销工作台
      </t-button>
    </div>
    <JgResultState
      :loading="loading"
      :has-results="Boolean(detail)"
      :error="loadError"
      empty-title="费用申请不存在"
      empty-description="该记录可能不属于当前申请人或经办人。"
      @retry="loadDetail"
    >
      <template v-if="detail">
        <JgActionPageShell
          v-if="workbenchAction"
          :title="workbenchAction === 'record' ? '付款记录' : '登记实际付款'"
          :business-code="`${title} · ${detail.code}`"
          :status-label="statusLabel(detail.status)"
          :status-tone="detail.status === 'voided' || detail.status === 'withdrawn' ? 'default' : detail.status === 'rejected' ? 'danger' : workbenchRemaining === '0' ? 'success' : 'warning'"
          back-label="返回付款工作台"
          :busy="paymentSubmitting"
          wide
          @back="returnToPaymentWorkbench"
        >
          <template #header-actions>
            <JgBusinessRecordLink
              class="expense-payment-workbench__link"
              business-type="expense_claim"
              :record-id="detail.id"
              label="查看业务原单"
              :new-tab="true"
            />
            <t-button
              v-if="workbenchAction === 'register' && canOpenPayment && !paymentVisible"
              theme="primary"
              @click="openPayment"
            >
              {{ paymentActionLabel }}
            </t-button>
          </template>

          <section class="expense-payment-workbench expense-payment-workbench__banner jg-surface-panel">
            <div class="expense-payment-workbench__overview">
              <dl class="expense-payment-workbench__meta-list">
                <div>
                  <dt>项目</dt>
                  <dd>{{ detail.project?.name ?? '—' }}</dd>
                </div>
                <div>
                  <dt>收款对象</dt>
                  <dd>{{ resolveExpensePayeeDisplay(detail, '待核对') }}</dd>
                </div>
                <div v-if="workbenchAction === 'register' && detail.claimType !== 'loan'">
                  <dt>拟付款主体</dt>
                  <dd>{{ displayPaymentSubjectName }}</dd>
                </div>
                <div v-else-if="workbenchAction === 'register' && detail.claimType === 'loan'">
                  <dt>放款渠道</dt>
                  <dd>{{ loanChannelLabel(detail.loanFundingChannel) }}</dd>
                </div>
                <div v-if="detail.payeeAccountNameSnapshot || detail.payeeBankNameSnapshot || detail.payeeBankAccountSnapshot">
                  <dt>收款账户</dt>
                  <dd class="expense-claim-detail__bank-row">
                    <span>{{ [detail.payeeAccountNameSnapshot, detail.payeeBankNameSnapshot].filter(Boolean).join(' · ') }}</span>
                    <span
                      v-if="detail.payeeBankAccountSnapshot"
                      class="jg-mono-code"
                    >{{ detail.payeeBankAccountSnapshot }}</span>
                    <t-button
                      v-if="detail.payeeBankAccountSnapshot"
                      size="small"
                      theme="primary"
                      variant="text"
                      @click="copyBankAccount(detail.payeeBankAccountSnapshot)"
                    >
                      复制账号
                    </t-button>
                  </dd>
                </div>
              </dl>
              <div class="expense-payment-workbench__hero-amounts">
                <div class="expense-payment-workbench__hero-metric">
                  <span>{{ workbenchAction === 'record' ? (workbenchHasRefund ? '净实付' : '累计实付') : '剩余待付' }}</span>
                  <strong class="jg-money">{{ amount(workbenchAction === 'record' ? (workbenchHasRefund ? (workbenchFundsSummary?.netPaidCents ?? detail.fundedAmountCents) : detail.fundedAmountCents) : workbenchRemaining) }}</strong>
                </div>
                <div
                  v-if="workbenchHasRefund"
                  class="expense-payment-workbench__hero-sub"
                >
                  <span>累计实付</span>
                  <span class="jg-money">{{ amount(detail.fundedAmountCents) }}</span>
                </div>
                <div
                  v-if="workbenchHasRefund"
                  class="expense-payment-workbench__hero-sub"
                >
                  <span>累计退款</span>
                  <span class="jg-money">{{ amount(workbenchFundsSummary?.refundedCents ?? '0') }}</span>
                </div>
                <div
                  v-if="workbenchHasRefund && workbenchAction !== 'record'"
                  class="expense-payment-workbench__hero-sub"
                >
                  <span>净实付</span>
                  <span class="jg-money">{{ amount(workbenchFundsSummary?.netPaidCents ?? detail.fundedAmountCents) }}</span>
                </div>
                <div
                  v-if="!workbenchHasRefund || workbenchAction === 'record'"
                  class="expense-payment-workbench__hero-sub"
                >
                  <span>{{ workbenchAction === 'record' ? '剩余待付' : '累计实付' }}</span>
                  <span class="jg-money">{{ amount(workbenchAction === 'record' ? workbenchRemaining : detail.fundedAmountCents) }}</span>
                </div>
              </div>
            </div>
          </section>

          <section
            v-if="workbenchAction === 'register' && detail.claimType === 'loan'"
            class="expense-payment-workbench jg-surface-panel"
          >
            <ExpenseClaimLoanFundsPanel
              :detail="detail"
              mode="ledger"
              @updated="loadDetail"
              @download-file="downloadExpenseFile"
            />
          </section>

          <section
            v-if="workbenchAction === 'register' && detail.claimType !== 'loan' && paymentVisible"
            class="expense-payment-workbench__form jg-surface-panel"
            aria-labelledby="expense-payment-form-title"
          >
            <h2 id="expense-payment-form-title">
              {{ frozenPayment ? '核对原实际付款' : '填写付款信息' }}
            </h2>
            <ExpenseClaimPaymentExecutionForm
              v-model:amount-cents="paymentForm.amountCents"
              v-model:paid-at="paymentForm.paidAt"
              v-model:payment-method="paymentForm.paymentMethod"
              v-model:note="paymentForm.note"
              v-model:voucher-files="paymentVoucherFiles"
              v-model:funding-scope-key="fundingScopeKey"
              v-model:funding-opening-treatment="fundingOpeningTreatment"
              v-model:funding-opening-reason="fundingOpeningReason"
              v-model:funding-opening-evidence="fundingOpeningEvidence"
              v-model:funding-allocations="fundingAllocations"
              v-model:manual-source-mode="fundingManualSourceMode"
              v-model:cash-cost-allocations="cashCostAllocations"
              :is-cross-company-proxy="isCrossCompanyPaymentProxy"
              v-model:director-proxy-reason="paymentDirectorProxyReason"
              v-model:bank-fee-yuan="paymentBankFeeYuan"
              :is-director-proxy="isDirectorProxyPayment"
              :detail="detail"
              :frozen-payment="Boolean(frozenPayment)"
              :action-error="actionError"
              amount-label="本次实际付款金额（元）"
              :payer-accounts="payerAccounts"
              :payer="payer"
              :funding-sources="fundingSources"
              :funding-loading="fundingLoading"
              :funding-error="fundingError"
              :empty-funding-accounts-hint="emptyFundingAccountsHint"
              :format-payment-method-label="formatPaymentMethodLabel"
              :format-payer-account-option-label="formatPayerAccountOptionLabel"
              :funding-source-label="fundingSourceLabel"
              @clear-action-error="actionError = ''"
              @copy-bank-account="copyBankAccount"
            />
            <JgVoidRemainingAfterPayField
              v-if="!frozenPayment && paymentRemainingAfterEnterCents > 0n"
              v-model:checked="paymentVoidRemainingAfterPay"
              v-model:reason="paymentVoidRemainingReason"
              :remaining-after-pay-yuan-text="formatPlainYuanFromCentsBig(paymentRemainingAfterEnterCents)"
              :disabled="paymentSubmitting"
            />
            <div class="expense-payment-workbench__form-actions">
              <t-button
                variant="outline"
                :disabled="paymentSubmitting"
                @click="paymentVisible = false"
              >
                取消
              </t-button>
              <t-button
                theme="primary"
                :loading="paymentSubmitting"
                @click="requestPaymentRecord"
              >
                {{ paymentSubmitButtonLabel }}
              </t-button>
            </div>
          </section>

          <section class="expense-payment-workbench expense-payment-workbench__history jg-surface-panel">
            <t-alert
              v-if="actionError && !paymentVisible"
              theme="error"
              :message="actionError"
              close
              @close="actionError = ''"
            />
            <section aria-labelledby="expense-payment-records-title">
              <h2 id="expense-payment-records-title">
                实际付款明细
              </h2>
              <ul
                v-if="workbenchPaymentRecords.length"
                class="expense-payment-workbench__records"
              >
                <li
                  v-for="record in workbenchPaymentRecords"
                  :key="record.id"
                >
                  <dl class="expense-payment-workbench__facts">
                    <div>
                      <dt>实付金额</dt>
                      <dd class="jg-money expense-claim-detail__bank-row">
                        <strong>{{ amount(record.amountCents) }}</strong>
                        <JgStatusTag
                          v-if="record.status === 'reversed' || record.reversedAt"
                          label="已冲销"
                          tone="default"
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>付款日期</dt>
                      <dd class="jg-mono-code">
                        {{ chinaDateOnly(record.paidAt) }}
                      </dd>
                    </div>
                    <div>
                      <dt>付款凭证</dt>
                      <dd>
                        <t-button
                          v-if="record.voucherFileId"
                          size="small"
                          theme="primary"
                          variant="text"
                          @click="downloadExpenseFile(record.voucherFileId, record.paymentBatch ? '下载合并实付共同回单' : '下载费用付款凭证')"
                        >
                          {{ record.paymentBatch ? "下载共同回单" : "下载凭证" }}
                        </t-button>
                        <span v-else>凭证待核对</span>
                      </dd>
                    </div>
                    <div v-if="record.paymentBatch">
                      <dt>合并实付批次</dt>
                      <dd>
                        {{
                          record.paymentBatch.totalAmountCents != null
                            ? `合并实付（${record.paymentBatch.code}，共 ${record.paymentBatch.claimCount} 张合计 ${amount(record.paymentBatch.totalAmountCents)}）`
                            : `合并实付（${record.paymentBatch.code}，共 ${record.paymentBatch.claimCount} 张）`
                        }}
                      </dd>
                    </div>
                    <div v-if="record.paymentBatch?.siblingClaims?.some((s) => s.id !== detail?.id)">
                      <dt>同批合并报销单</dt>
                      <dd class="expense-claim-detail__bank-row">
                        <JgBusinessRecordLink
                          v-for="sibling in record.paymentBatch.siblingClaims.filter((s) => s.id !== detail?.id)"
                          :key="sibling.id"
                          :to="`/费用与报销/${encodeURIComponent(sibling.id)}`"
                          :label="`${sibling.code}（${amount(sibling.amountCents)}）`"
                          mono
                          :new-tab="true"
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>付款方式</dt>
                      <dd>{{ formatPaymentMethodLabel(record.paymentMethod) }}</dd>
                    </div>
                    <div v-if="record.payerName">
                      <dt>实际付款方</dt>
                      <dd>{{ record.payerName }}</dd>
                    </div>
                  </dl>
                </li>
              </ul>
              <p
                v-else
                class="expense-payment-workbench__empty"
              >
                暂无实际付款记录
              </p>
            </section>
          </section>
        </JgActionPageShell>

        <JgActionPageShell
          v-if="actionPage && !workbenchAction"
          :title="actionPageHeader.title"
          :subtitle="actionPageHeader.subtitle"
          :business-code="detail.code"
          :status-label="statusLabel(detail.status)"
          :status-tone="tone(detail.status)"
          back-label="返回费用详情"
          :busy="actionPageBusy"
          :wide="actionPage === 'edit-draft'"
          @back="returnToDetail"
        >
          <section
            v-if="actionPage !== 'edit-draft'"
            class="expense-action-context jg-surface-panel"
          >
            <dl class="expense-payment-workbench__meta-list">
              <div>
                <dt>业务类型</dt>
                <dd>{{ title }}</dd>
              </div>
              <div>
                <dt>报销人 / 借款人</dt>
                <dd class="expense-claim-detail__applicant-row">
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
                    class="expense-claim-detail__field-note"
                  >（{{ detail.applicantPhoneSnapshot }}）</small>
                </dd>
              </div>
              <div>
                <dt>经办人</dt>
                <dd>
                  {{ detail.handledByNameSnapshot }}
                  <span
                    v-if="isProxySubmission"
                    class="expense-claim-detail__field-note"
                  >（代办）</span>
                </dd>
              </div>
              <div>
                <dt>项目</dt>
                <dd>{{ detail.project ? `${detail.project.code} · ${detail.project.name}` : "非项目费用" }}</dd>
              </div>
              <div>
                <dt>申请金额</dt>
                <dd class="jg-money">
                  {{ displayExpenseAmount(detail.requestedAmountYuan, detail.requestedAmountCents) }}
                </dd>
              </div>
            </dl>
          </section>

          <ExpenseClaimDraftEditView
            v-if="actionPage === 'edit-draft'"
            ref="draftEditViewRef"
            v-model="draftForm"
            :detail="detail"
            :submitting="submitting"
            :draft-write-error="draftWriteError"
            :draft-selectable-procurements="draftSelectableProcurements"
            :draft-selectable-procurements-loading="draftSelectableProcurementsLoading"
            :draft-selectable-procurements-error="draftSelectableProcurementsError"
            :draft-procurement-links-changed="draftProcurementLinksChanged"
            :payment-subject-adjust-options="paymentSubjectAdjustOptions"
            :show-draft-cost-bearing-field="showDraftCostBearingField"
            :returned-bearing-options="returnedBearingOptions"
            :standalone-incidental-category-options="standaloneIncidentalCategoryOptions"
          />

          <ExpenseClaimPaymentSubjectView
            v-else-if="actionPage === 'adjust-payment-subject'"
            v-model="paymentSubjectForm"
            :detail="detail"
            :is-project-borne-claim="isProjectBorneClaim"
            :payment-subject-adjust-options="paymentSubjectAdjustOptions"
            :action-error="actionError"
          />

          <section
            v-else-if="actionPage === 'record-payment'"
            class="expense-action-form jg-surface-panel"
          >
            <t-alert
              v-if="!canOpenPayment"
              theme="warning"
              message="当前费用申请不可登记实际付款或您暂无办理权限，请返回费用详情核对。"
            />
            <ExpenseClaimPaymentExecutionForm
              v-else
              v-model:amount-cents="paymentForm.amountCents"
              v-model:paid-at="paymentForm.paidAt"
              v-model:payment-method="paymentForm.paymentMethod"
              v-model:note="paymentForm.note"
              v-model:voucher-files="paymentVoucherFiles"
              v-model:funding-scope-key="fundingScopeKey"
              v-model:funding-opening-treatment="fundingOpeningTreatment"
              v-model:funding-opening-reason="fundingOpeningReason"
              v-model:funding-opening-evidence="fundingOpeningEvidence"
              v-model:funding-allocations="fundingAllocations"
              v-model:manual-source-mode="fundingManualSourceMode"
              v-model:cash-cost-allocations="cashCostAllocations"
              :is-cross-company-proxy="isCrossCompanyPaymentProxy"
              v-model:director-proxy-reason="paymentDirectorProxyReason"
              v-model:bank-fee-yuan="paymentBankFeeYuan"
              :is-director-proxy="isDirectorProxyPayment"
              :detail="detail"
              :frozen-payment="Boolean(frozenPayment)"
              :action-error="actionError"
              :remaining-hint="paymentRemainingHint"
              amount-label="本次补付金额（元）"
              :payer-accounts="payerAccounts"
              :payer="payer"
              :funding-sources="fundingSources"
              :funding-loading="fundingLoading"
              :funding-error="fundingError"
              :empty-funding-accounts-hint="emptyFundingAccountsHint"
              :format-payment-method-label="formatPaymentMethodLabel"
              :format-payer-account-option-label="formatPayerAccountOptionLabel"
              :funding-source-label="fundingSourceLabel"
              @clear-action-error="actionError = ''"
              @copy-bank-account="copyBankAccount"
            />
            <JgVoidRemainingAfterPayField
              v-if="canOpenPayment && !frozenPayment && paymentRemainingAfterEnterCents > 0n"
              v-model:checked="paymentVoidRemainingAfterPay"
              v-model:reason="paymentVoidRemainingReason"
              :remaining-after-pay-yuan-text="formatPlainYuanFromCentsBig(paymentRemainingAfterEnterCents)"
              :disabled="paymentSubmitting"
            />
          </section>

          <template #footer>
            <JgActionButton
              variant="outline"
              :disabled="actionPageBusy"
              :disabled-reason="actionPageBusy ? '正在提交中，请等待当前操作完成' : ''"
              @click="returnToDetail"
            >
              取消并返回
            </JgActionButton>
            <template v-if="actionPage === 'edit-draft' && detail.canEditReturnedDraft">
              <t-button
                variant="outline"
                :loading="submitting && !resubmittingAfterDraftSave"
                :disabled="submitting"
                @click="saveReturnedDraft(false)"
              >
                保存修改
              </t-button>
              <t-button
                theme="primary"
                :loading="submitting && resubmittingAfterDraftSave"
                :disabled="submitting || attachmentUploading"
                @click="saveReturnedDraft(true)"
              >
                保存并重新提交审批
              </t-button>
            </template>
            <t-button
              v-else-if="actionPage === 'adjust-payment-subject' && detail.paymentSubjectPermissions.canAdjust"
              theme="primary"
              :loading="paymentSubjectAdjusting"
              @click="requestPaymentSubjectAdjustment"
            >
              确认调整
            </t-button>
            <t-button
              v-else-if="actionPage === 'record-payment' && canOpenPayment"
              theme="primary"
              :loading="paymentSubmitting"
              @click="requestPaymentRecord"
            >
              {{ paymentSubmitButtonLabel }}
            </t-button>
          </template>
        </JgActionPageShell>

        <p
          v-if="!workbenchAction && !actionPage && detail.generalProcurement"
          class="expense-claim-detail__source-link"
        >
          <JgBusinessRecordLink
            :new-tab="true"
            business-type="general_procurement"
            :record-id="detail.generalProcurement.id"
            :label="`查看关联综合采购申请 ${detail.generalProcurement.code}`"
          />
        </p>
        <p
          v-if="!workbenchAction && !actionPage && detail.spotProcurement"
          class="expense-claim-detail__source-link"
        >
          <JgBusinessRecordLink
            :new-tab="true"
            business-type="spot_procurement"
            :record-id="detail.spotProcurement.id"
            :label="`查看关联零星材料采购 ${detail.spotProcurement.code}`"
          />
        </p>
        <JgDetailHeader
          v-if="!workbenchAction && !actionPage"
          class="expense-claim-detail__header"
          :business-code="detail.code"
          :title="title"
          :status="detail.status === 'offset_completed' && detail.requestedAmountYuan && detail.requestedAmountCents === '0' ? '审批通过，无需付款' : statusLabel(detail.status, Boolean(detail.latestRejection))"
          :status-tone="tone(detail.status, Boolean(detail.latestRejection))"
          :owner="detailHeaderOwner"
          :current-node="resolveExpenseClaimHeaderCurrentNode(detail)"
          :next-step="resolveExpenseClaimHeaderNextStep(detail)"
          :requested-amount="displayExpenseAmount(detail.requestedAmountYuan, detail.requestedAmountCents)"
        >
          <template #actions>
            <t-button
              v-if="canOpenPayment"
              :theme="headerPrimaryAction === 'payment' ? 'primary' : 'default'"
              :variant="headerPrimaryAction === 'payment' ? 'base' : 'outline'"
              @click="openPayment"
            >
              {{ paymentActionLabel }}
            </t-button>
            <t-button
              v-if="canVoidClaimRemaining"
              theme="danger"
              variant="outline"
              :disabled="submitting || voidRemainingLoading"
              @click="openVoidRemainingDialog"
            >
              {{ isFullVoidForClaim ? '作废待付单' : '作废剩余未付' }}
            </t-button>
            <ExpenseClaimLoanFundsPanel
              v-if="detail.claimType === 'loan'"
              :detail="detail"
              mode="actions"
              :auto-open-disburse="route.query.openPayment === '1'"
              @updated="loadDetail"
            />
            <t-button
              v-if="detail.canWithdrawApproval && withdrawApprovalInstanceId"
              variant="outline"
              :loading="submitting"
              :disabled="submitting"
              @click="openWithdrawDialog"
            >
              撤回审批
            </t-button>
            <t-button
              v-if="detail.canEditReturnedDraft"
              variant="outline"
              :disabled="submitting"
              @click="openReturnedDraftEditor"
            >
              {{ detail.submittedAt ? "修改草稿" : "编辑草稿" }}
            </t-button>
            <t-popconfirm
              v-if="detail.canDeleteDraft"
              content="彻底删除此未提交草稿及其明细、附件关联？删除后无法恢复。"
              confirm-btn="确认删除"
              cancel-btn="保留草稿"
              @confirm="deleteDraft"
            >
              <t-button
                theme="danger"
                variant="outline"
                :disabled="submitting"
              >
                删除草稿
              </t-button>
            </t-popconfirm>
            <t-button
              v-if="detail.canAbandonReturnedDraft"
              theme="danger"
              variant="outline"
              :disabled="submitting"
              @click="openAbandonDialog"
            >
              放弃申请
            </t-button>
            <t-popconfirm
              v-if="detail.status === 'draft' && (!detail.submittedAt || detail.canEditReturnedDraft)"
              :content="detail.submittedAt
                ? '重新提交后将开启新审批轮次，所有岗位都需要重新办理。'
                : '提交后将按当前有效岗位冻结审批候选，草稿不能再按原方式修改。'"
              confirm-btn="确认提交"
              cancel-btn="继续核对"
              @confirm="submit"
            >
              <t-button
                :theme="headerPrimaryAction === 'submit' ? 'primary' : 'default'"
                :variant="headerPrimaryAction === 'submit' ? 'base' : 'outline'"
                :loading="submitting"
                :disabled="attachmentUploading"
              >
                {{ detail.submittedAt ? "重新提交审批" : "提交审批" }}
              </t-button>
            </t-popconfirm>
            <t-button
              v-if="detail.approval?.canReview"
              :theme="headerPrimaryAction === 'review' ? 'primary' : 'default'"
              :variant="headerPrimaryAction === 'review' ? 'base' : 'outline'"
              @click="openReview"
            >
              办理审批
            </t-button>
            <t-button
              v-if="detail.claimType === 'reimbursement' && detail.fundsPermissions?.canGenerateFinalPaymentPdf && !detail.finalPaymentPdf"
              :theme="headerPrimaryAction === 'final-pdf' ? 'primary' : 'default'"
              :variant="headerPrimaryAction === 'final-pdf' ? 'base' : 'outline'"
              :loading="finalPdfGenerating"
              @click="generateFinalPdf"
            >
              生成付讫凭证 PDF
            </t-button>
          </template>
        </JgDetailHeader>
        <JgApprovalRiskSummaryCard
          v-if="!workbenchAction && !actionPage"
          business-type="expense_claim"
          :business-id="detail.id"
          :refresh-key="`${detail.status}:${detail.updatedAt}`"
        />
        <PublicCashCustodianSetupAlert
          :visible="!workbenchAction && !actionPage && Boolean(detail.fundsPermissions?.needsPublicCashCustodianSetup)"
          :action-context="detail.claimType === 'loan' ? '登记公共现金放款' : '登记公共现金实付'"
        />
        <t-alert
          v-if="!workbenchAction && !actionPage && claimVoidedRemainingNotice"
          theme="info"
          :title="claimVoidedRemainingNotice.title"
          :message="claimVoidedRemainingNotice.message"
        />
        <t-alert
          v-else-if="!workbenchAction && !actionPage && (detail.status === 'voided' || detail.status === 'withdrawn')"
          theme="info"
          message="本费用申请已放弃并移出主台账，历史填写与审批记录仅作留痕查看。"
        />
        <t-alert
          v-if="!workbenchAction && !actionPage && detail.approval?.reviewBlockedReason"
          theme="warning"
          :message="detail.approval.reviewBlockedReason"
        />
        <t-alert
          v-if="!workbenchAction && !actionPage && actionError"
          theme="error"
          :message="actionError"
          close
          @close="actionError = ''"
        />

        <t-dialog
          v-if="!workbenchAction && !actionPage"
          v-model:visible="withdrawDialogVisible"
          attach="body"
          header="确认撤回审批"
          width="520px"
          :close-btn="!submitting"
          :close-on-overlay-click="false"
          :close-on-esc-keydown="!submitting"
          @close="closeWithdrawDialog"
        >
          <div class="expense-claim-detail__withdraw-dialog">
            <dl
              v-if="withdrawConfirmFacts.length"
              class="expense-claim-detail__withdraw-facts"
            >
              <div
                v-for="fact in withdrawConfirmFacts"
                :key="`${fact.label}:${fact.value}`"
                class="expense-claim-detail__withdraw-fact-row"
              >
                <dt>{{ fact.label }}</dt>
                <dd :class="{ 'is-emphasis': fact.emphasis }">
                  {{ fact.value }}
                </dd>
              </div>
            </dl>
            <t-alert
              theme="warning"
              title="请确认撤回影响"
              message="仅在第一位审批人同意前可撤回。撤回后单据将变回草稿状态，原关联的采购单和暂支冲账预留将立即释放（如需关联请在草稿中重新勾选），确认撤回？"
            />
            <t-form label-align="top">
              <t-form-item label="撤回原因（选填）">
                <t-textarea
                  v-model="withdrawReason"
                  :maxlength="500"
                  :disabled="submitting"
                  :autosize="{ minRows: 3, maxRows: 5 }"
                  placeholder="选填：可说明本次撤回原因（非强制，最多 500 字）"
                />
              </t-form-item>
            </t-form>
            <t-alert
              v-if="withdrawDialogError"
              theme="error"
              :message="withdrawDialogError"
            />
          </div>
          <template #footer>
            <t-button
              variant="outline"
              :disabled="submitting"
              @click="closeWithdrawDialog"
            >
              继续审批
            </t-button>
            <t-button
              theme="warning"
              :loading="submitting"
              :disabled="submitting"
              @click="withdrawApproval"
            >
              确认撤回
            </t-button>
          </template>
        </t-dialog>

        <SensitiveActionDialog
          v-if="!workbenchAction && !actionPage"
          v-model="abandonVisible"
          title="放弃费用申请（移出主台账）"
          description="放弃后，本单据将移出主台账与首页待办，原审批留痕仍可在台账「已放弃」视图按权限查看。"
          :facts="abandonConfirmFacts"
          confirm-text="确认放弃"
          confirm-theme="danger"
          :require-reason="true"
          reason-label="放弃原因"
          :loading="submitting"
          :error="abandonError"
          @confirm="({ reason }) => confirmAbandonClaim(reason)"
        />
        <SensitiveActionDialog
          v-if="!workbenchAction"
          v-model="paymentSubjectConfirmVisible"
          title="确认写入实际付款主体调整"
          description="调整将写入调整前后主体、原因、岗位与时间审计记录，但不会执行实际付款。确认继续？"
          :facts="paymentSubjectConfirmFacts"
          confirm-text="确认写入"
          confirm-theme="primary"
          :loading="paymentSubjectAdjusting"
          :error="paymentSubjectDialogError"
          @confirm="adjustPaymentSubject"
        />
        <SensitiveActionDialog
          v-if="workbenchAction !== 'record'"
          v-model="paymentConfirmVisible"
          :title="frozenPayment ? '确认核对原付款' : detail.claimType === 'reimbursement' ? (isPublicCashPaymentContext ? '确认登记公共现金实付' : '确认登记公司补付') : '确认登记实际付款'"
          description="登记将写入实际付款金额、日期、方式和凭证审计事实；请确认已核对付款主体、金额与凭证。"
          :facts="paymentConfirmFacts"
          :confirm-text="paymentConfirmButtonLabel"
          confirm-theme="primary"
          :require-password="true"
          :loading="paymentSubmitting"
          :error="paymentDialogError"
          @confirm="({ password }) => recordPayment(password)"
        />

        <ApprovalRejectionBanner
          v-if="!workbenchAction && !actionPage"
          business-type="expense_claim"
          :business-id="detail.id"
          :active="detail.status === 'draft' || detail.status === 'rejected'"
          :rejection="detail.latestRejection ?? null"
        >
          <template
            v-if="detail.canEditReturnedDraft"
            #actions
          >
            <t-button
              theme="primary"
              :disabled="submitting"
              @click="openReturnedDraftEditor"
            >
              立即修改草稿并重提
            </t-button>
          </template>
        </ApprovalRejectionBanner>
        <JgDetailTabs
          v-if="!workbenchAction && !actionPage"
          v-model="tab"
          class="expense-claim-detail__tabs"
          :tabs="tabs"
        />
        <div
          v-if="!workbenchAction && !actionPage && tab === 'business'"
          class="expense-claim-detail__overview-stack"
        >
          <t-card
            title="费用信息"
            :bordered="true"
          >
            <dl class="expense-claim-detail__business-fields">
              <div>
                <dt>项目</dt>
                <dd>{{ detail.project ? `${detail.project.code} · ${detail.project.name}` : (detail.claimType === 'loan' ? '无项目（公司日常）' : '非项目费用（公司日常）') }}</dd>
              </div>
              <div v-if="detail.claimType !== 'loan'">
                <dt>成本归属</dt>
                <dd>{{ displayCostBearingLabel }}</dd>
              </div>
              <div v-if="detail.claimType !== 'loan'">
                <dt>拟付款主体</dt>
                <dd>
                  <div class="expense-claim-detail__payment-subject">
                    <span>{{ displayPaymentSubjectName }}</span>
                    <t-button
                      v-if="detail.paymentSubjectPermissions.canAdjust"
                      variant="text"
                      theme="primary"
                      @click="openPaymentSubjectAdjustment"
                    >
                      调整
                    </t-button>
                  </div>
                  <small v-if="detail.paymentSubjectAdjustmentReason">已调整：{{ detail.paymentSubjectAdjustmentReason }}（{{ date(detail.paymentSubjectAdjustedAt) }}）</small>
                </dd>
              </div>
              <div v-if="(!detail.projectId || detail.claimType === 'loan') && detail.companyEntityNameSnapshot">
                <dt>使用单位</dt>
                <dd>{{ detail.companyEntityNameSnapshot }}</dd>
              </div>
              <div v-if="detail.claimType === 'loan'">
                <dt>放款渠道</dt>
                <dd>
                  <span>{{ loanChannelLabel(detail.loanFundingChannel) }}</span>
                  <small v-if="detail.loanFundingChannelAdjustmentReason">
                    已改换：{{ detail.loanFundingChannelAdjustmentReason }}（{{ date(detail.loanFundingChannelAdjustedAt ?? null) }}）
                  </small>
                </dd>
              </div>
              <div v-if="detail.claimType === 'loan'">
                <dt>预计清账日期</dt>
                <dd>{{ formatBeijingDate(detail.loanExpectedClearanceAt, "未填写") }}</dd>
              </div>
              <div v-if="detail.claimType === 'incidental_expense'">
                <dt>零星费用分类</dt>
                <dd>{{ incidentalExpenseCategoryLabel(detail.incidentalExpenseCategory) }}</dd>
              </div>
              <div>
                <dt>报销人 / 借款人</dt>
                <dd class="expense-claim-detail__applicant-row">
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
                    class="expense-claim-detail__field-note"
                  >（{{ detail.applicantPhoneSnapshot }}）</small>
                </dd>
              </div>
              <div>
                <dt>经办人</dt>
                <dd>
                  {{ detail.handledByNameSnapshot }}
                  <small
                    v-if="detail.proxyReason"
                    class="expense-claim-detail__field-note"
                  >（{{ detail.proxyReason }}）</small>
                </dd>
              </div>
              <div v-if="detail.factWitnessNameSnapshot">
                <dt>历史事实证明人</dt>
                <dd>{{ detail.factWitnessNameSnapshot }}</dd>
              </div>
              <div>
                <dt>提交时间</dt>
                <dd>{{ date(detail.submittedAt) }}</dd>
              </div>
              <div>
                <dt>收款方式</dt>
                <dd>{{ formatPaymentMethodLabel(detail.paymentMethod) }}</dd>
              </div>
              <div v-if="resolvedPayeeDisplay">
                <dt>收款对象</dt>
                <dd>{{ resolvedPayeeDisplay }}</dd>
              </div>
              <div v-if="detail.payeeAccountNameSnapshot">
                <dt>收款户名</dt>
                <dd>{{ detail.payeeAccountNameSnapshot }}</dd>
              </div>
              <div v-if="detail.payeeBankNameSnapshot">
                <dt>开户行</dt>
                <dd>{{ detail.payeeBankNameSnapshot }}</dd>
              </div>
              <div
                v-if="detail.payeeBankAccountSnapshot"
                class="expense-claim-detail__wide-field"
              >
                <dt>收款银行账号</dt>
                <dd class="expense-claim-detail__bank-row">
                  <span class="jg-mono-code">{{ detail.payeeBankAccountSnapshot }}</span>
                  <t-button
                    size="small"
                    theme="primary"
                    variant="text"
                    @click="copyBankAccount(detail.payeeBankAccountSnapshot)"
                  >
                    复制账号
                  </t-button>
                </dd>
              </div>
              <div class="expense-claim-detail__wide-field">
                <dt>事由</dt>
                <dd class="expense-claim-detail__reason">
                  {{ detail.reason }}
                </dd>
              </div>
            </dl>
          </t-card>

          <LinkedProcurementsSummaryCard
            v-if="detail.linkedProcurements?.length"
            :items="detail.linkedProcurements"
          />

          <t-card
            v-if="detail.lines.length"
            :title="`费用明细（${detail.lines.length} 项）`"
            class="jg-table-region jg-table-region--wide"
            :bordered="true"
          >
            <ExpenseClaimLinesCards
              :lines="detail.lines"
              mobile-aria-label="费用明细"
              :detailed-mobile="true"
            />
          </t-card>

          <t-card
            :title="`附件与凭证（${activeAttachmentCount} 份）`"
            class="expense-claim-detail__attachment-panel"
            :bordered="true"
          >
            <div class="expense-claim-detail__attachments">
              <t-space
                v-if="shouldCollapseAppendUploader"
                size="small"
                align="center"
                break-line
              >
                <t-button
                  size="small"
                  variant="outline"
                  data-testid="toggle-append-uploader"
                  :aria-expanded="showAttachmentUploader"
                  :disabled="showAttachmentUploader && (attachmentUploading || attachmentCompressing || failedAttachmentFiles.length > 0)"
                  @click="appendUploaderExpanded = !appendUploaderExpanded"
                >
                  {{ showAttachmentUploader ? "收起追加资料" : "补充追加资料" }}
                </t-button>
                <span
                  v-if="!showAttachmentUploader"
                  class="expense-claim-detail__field-note"
                >
                  审批中如需补充佐证材料，可展开上传
                </span>
              </t-space>
              <ExpenseClaimAttachmentUploader
                v-if="showAttachmentUploader"
                v-model:category="attachmentCategory"
                v-model:expense-category="attachmentExpenseCategory"
                :claim-id="detail.id"
                :uploading="attachmentUploading"
                :upload-progress="attachmentUploadProgress"
                :failed-files="failedAttachmentFiles"
                :is-draft="detail.status === 'draft'"
                @update:compressing="attachmentCompressing = $event"
                @select-files="(files) => uploadAttachments(files, detail?.id)"
                @retry-failed="retryFailedAttachments"
                @clear-failed="clearFailedAttachments"
              />
              <ExpenseClaimAttachmentGallery
                :attachments="detail.attachments"
                :can-remove-draft="detail.status === 'draft'"
                :removable-attachment-ids="removableAttachmentIds"
                :busy="attachmentUploading"
                :empty-message="canManageAttachments ? (shouldCollapseAppendUploader && !showAttachmentUploader ? '暂未上传附件，点击上方「补充追加资料」按钮可上传照片或 PDF。' : '暂未上传附件，点击上方按钮选择照片或 PDF 后将自动上传并直接展示在此处。') : '当前费用申请未上传附件凭证。'"
                @remove="removeAttachment"
              />
            </div>
          </t-card>

          <div
            v-if="detail.approval?.canReview"
            id="expense-claim-inline-approval"
            ref="inlineApprovalSectionRef"
            tabindex="-1"
            class="expense-claim-detail__inline-approval"
          >
            <JgInlineApprovalPanel
              ref="inlineApprovalPanelRef"
              :key="String(route.params.claimId ?? detail.id)"
              :reset-key="inlineApprovalResetKey"
              title="审批办理"
              :node-label="inlineApprovalNodeLabel"
              :next-step-hint="inlineApprovalNextStepHint"
              :comment="reviewForm.comment"
              :self-review-reason="reviewForm.selfReviewReason"
              :confirmation-password="reviewForm.confirmationPassword"
              :requires-self-review="detail.approval?.requiresSelfReviewConfirmation === true"
              :self-review-message="inlineSelfReviewMessage"
              :self-review-quick-reasons="inlineSelfReviewQuickReasons"
              :busy="reviewing"
              :error="reviewError"
              :error-code="reviewErrorCode"
              :extra-validation-error="inlineReviewExtraValidationError"
              :show-approve="true"
              approve-label="同意通过"
              :approve-confirm-text="inlineApproveConfirmText"
              approve-confirm-btn="确认通过"
              :approve-disabled="!canSubmitReview"
              :approve-disabled-reason="reviewSubmitDisabledReason"
              :show-reject="true"
              :reject-label="reviewTarget?.parallel ? '驳回（退回修改）' : '驳回'"
              :reject-disabled="!canSubmitReview"
              :reject-disabled-reason="reviewSubmitDisabledReason"
              :reject-require-confirm="true"
              :reject-confirm-text="reviewTarget?.parallel ? '确认驳回（退回修改）并将单据退回草稿供经办人修改？' : '确认驳回当前费用申请审批？'"
              reject-confirm-btn="确认驳回"
              :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
              comment-placeholder="请填写审批意见（驳回时必填）"
              @update:comment="(value: string) => { reviewForm.comment = value; clearInlineReviewError(); }"
              @update:self-review-reason="(value: string) => { reviewForm.selfReviewReason = value; clearInlineReviewError(); }"
              @update:confirmation-password="(value: string) => { reviewForm.confirmationPassword = value; clearInlineReviewError(); }"
              @clear-error="clearInlineReviewError"
              @approve="(payload) => handleInlineReview('approve', payload)"
              @reject="(payload) => handleInlineReview('reject', payload)"
            >
              <template #extra>
                <ExpenseClaimApprovalPayeeSummary
                  :detail="detail"
                  compact
                />
                <div
                  v-if="reviewTarget?.parallel"
                  class="expense-claim-detail__duty-field"
                >
                  <label
                    for="expense-claim-inline-duty"
                    class="expense-claim-detail__duty-label"
                  >
                    审批职责
                  </label>
                  <t-select
                    id="expense-claim-inline-duty"
                    :model-value="selectedApprovalDutyIndex"
                    aria-label="审批职责"
                    placeholder="请选择本次办理的职责"
                    :options="(approvalDuties ?? []).map(duty => ({ value: duty.index, label: duty.name }))"
                    :disabled="reviewing || !detail.approval?.canReview || detail.approval.approvalInstanceId !== reviewTarget.approvalInstanceId"
                    @update:model-value="(value: unknown) => { selectedApprovalDutyIndex = typeof value === 'number' ? value : undefined; clearInlineReviewError(); }"
                  />
                </div>
              </template>
            </JgInlineApprovalPanel>
          </div>
        </div>
        <t-card
          v-else-if="!workbenchAction && !actionPage"
          :bordered="true"
        >
          <ExpenseClaimLoanFundsPanel
            v-if="detail.claimType === 'loan'"
            :detail="detail"
            mode="ledger"
            @updated="loadDetail"
            @download-file="downloadExpenseFile"
          />
          <ExpenseClaimNonLoanFundsCard
            v-else
            :detail="detail"
            @download-file="downloadExpenseFile"
            @reverse-payment="openReversePaymentExecutionDialog"
          />
        </t-card>
      </template>
    </JgResultState>
    <JgVoidRemainingPaymentDialog
      v-if="detail"
      v-model:visible="voidRemainingDialogVisible"
      :loading="voidRemainingLoading"
      :code="detail.code"
      :title-label="detail.claimType === 'loan' ? '备用金暂支单' : '费用申请单'"
      :approved-yuan-text="formatPlainYuanFromCentsBig(claimApprovedCentsForVoid)"
      :paid-yuan-text="formatPlainYuanFromCentsBig(claimPaidCentsForVoid)"
      :remaining-yuan-text="formatPlainYuanFromCentsBig(claimRemainingCentsForVoid)"
      :is-zero-paid="isFullVoidForClaim"
      :error-message="voidRemainingError"
      @confirm="confirmVoidClaimRemaining"
    />
    <DutySmsStatusPanel
      v-if="!workbenchAction && !actionPage && detail?.id && (
        (detail.claimType !== 'loan' && detail.fundsPermissions?.canRecordPayment) ||
        (detail.claimType === 'loan' && (detail.fundsPermissions?.canRecordLoanDisbursement || detail.fundsPermissions?.canRecordLoanPublicCashDisbursement))
      )"
      domain="expense-claims"
      :label="detail.claimType === 'loan' ? '暂支放款待办短信' : '费用付款待办短信'"
      :business-id="detail.id"
    />
    <ApprovalProgressPanel
      v-if="!workbenchAction"
      id="expense-claim-progress"
      business-type="expense_claim"
      :business-id="detail?.id"
      :refresh-key="`${detail?.id ?? ''}:${detail?.updatedAt ?? ''}:${detail?.status ?? ''}:${detail?.approval?.approvalInstanceId ?? ''}:${detail?.approval?.currentNodeName ?? ''}:${approvalProgressRefreshCount}`"
      @loaded="handleApprovalProgressLoaded"
    />
    <t-dialog
      attach="body"
      v-model:visible="leaveActionConfirmVisible"
      :z-index="2560"
      header="离开当前办理页面"
      body="当前表单有尚未提交的填写内容，离开后将丢失本次输入。确定离开吗？"
      :confirm-btn="{ content: '确认离开', theme: 'primary' }"
      cancel-btn="继续办理"
      :close-on-overlay-click="false"
      @confirm="confirmLeaveActionPage"
      @cancel="cancelLeaveActionPage"
      @close="cancelLeaveActionPage"
    />
    <t-dialog
      attach="body"
      :visible="Boolean(reversePaymentTarget)"
      header="冲销报销实付记录"
      :confirm-btn="{ content: '确认冲销实付', theme: 'danger', loading: reversePaymentSubmitting }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      @confirm="submitReversePaymentExecution"
      @cancel="closeReversePaymentExecutionDialog"
      @close="closeReversePaymentExecutionDialog"
    >
      <t-alert
        v-if="reversePaymentError"
        theme="error"
        :message="reversePaymentError"
      />
      <p
        v-if="reversePaymentTarget"
        class="expense-claim-detail__reverse-hint"
      >
        将冲销金额 {{ displayExpenseAmount(null, reversePaymentTarget.amountCents) }} 的报销实付记录。
        <template v-if="reversePaymentTarget.registeredFunding?.openingTreatment === 'included_in_opening'">
          该笔为已含在核对余额内的历史实付，冲销仅回退报销单已付额与状态，不改动资金账户实时余额。
        </template>
        <template v-else>
          冲销后将同步回补原付款资金账户余额与来源批次，并恢复报销单待付金额以便重新办理实付。
        </template>
      </p>
      <t-form
        v-if="reversePaymentTarget"
        label-align="top"
        @submit="submitReversePaymentExecution"
      >
        <t-form-item
          label="冲销原因"
          required-mark
        >
          <t-textarea
            v-model="reversePaymentForm.reason"
            placeholder="请填写冲销实付的原因（如录错付款账户、金额录错等）"
            :maxlength="500"
          />
        </t-form-item>
        <t-form-item
          label="本人登录密码二次确认"
          required-mark
        >
          <t-input
            v-model="reversePaymentForm.confirmationPassword"
            type="password"
            placeholder="请输入本人当前登录密码"
            autocomplete="off"
          />
        </t-form-item>
      </t-form>
    </t-dialog>
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(detail?.approval?.canReview && !workbenchAction && !actionPage)"
        :hidden-by-target="inlineApprovalInView"
        summary-label="费用与报销审批办理"
        primary-label="办理审批"
        :show-secondary="false"
        @primary="scrollToInlineApproval"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<style scoped>
.expense-payment-workbench,
.expense-claim-detail__attachments {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.expense-claim-detail__reverse-hint {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.expense-payment-workbench__banner {
  padding: var(--jg-space-lg-plus);
}

.expense-payment-workbench__overview {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-lg);
}

.expense-payment-workbench__meta-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md) var(--jg-space-xl);
  margin: 0;
  min-width: 0;
}

.expense-payment-workbench__meta-list > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-payment-workbench__meta-list dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-payment-workbench__meta-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.expense-payment-workbench__hero-amounts {
  display: grid;
  justify-items: end;
  gap: var(--jg-space-xs);
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
}

.expense-payment-workbench__hero-metric {
  display: grid;
  justify-items: end;
  gap: var(--jg-space-xs);
}

.expense-payment-workbench__hero-metric span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-payment-workbench__hero-metric strong {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-hero-amount);
  line-height: var(--jg-line-height-tight);
  font-weight: var(--jg-font-weight-bold);
}

.expense-payment-workbench__hero-sub {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-payment-workbench__empty {
  margin: 0;
  padding: var(--jg-space-xl) 0 var(--jg-space-md);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-table-secondary);
}

.expense-payment-workbench h2,
.expense-payment-workbench__form h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
}

.expense-payment-workbench__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(132px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-payment-workbench__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-payment-workbench__facts dd {
  margin: 0;
}

.expense-payment-workbench__form,
.expense-payment-workbench__history {
  min-width: 0;
  padding: var(--jg-space-lg-plus);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.expense-payment-workbench__form {
  display: grid;
  gap: var(--jg-space-lg);
}

.expense-payment-workbench__form-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.expense-payment-workbench__records {
  margin: 0;
  padding: 0;
  list-style: none;
}

.expense-payment-workbench__records li {
  padding: var(--jg-space-md) 0;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.expense-claim-detail__source-link {
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-claim-detail__business-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-claim-detail__business-fields > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-claim-detail__business-fields dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-detail__business-fields dd {
  margin: 0;
  color: var(--jg-color-text-primary);
}

.expense-claim-detail__wide-field {
  grid-column: 1 / -1;
}

.expense-claim-detail__reason {
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  white-space: pre-wrap;
}

.expense-claim-detail__overview-stack {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}

.expense-claim-detail__inline-approval {
  min-width: 0;
  outline: none;
  scroll-margin-top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset) + var(--jg-layout-continuous-bar-height) + var(--jg-space-lg));
}

.expense-claim-detail__duty-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-claim-detail__duty-label {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-body);
}

.expense-action-context,
.expense-action-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
}

.expense-claim-detail__field-note {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-detail__source-purchase {
  display: grid;
  gap: var(--jg-space-xs);
}

.expense-claim-detail__source-purchase small {
  color: var(--jg-color-text-tertiary);
}

.expense-claim-detail__payment-subject {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-claim-detail__bank-row,
.expense-claim-detail__applicant-row {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-claim-detail__withdraw-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.expense-claim-detail__withdraw-facts {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.expense-claim-detail__withdraw-fact-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.expense-claim-detail__withdraw-fact-row dt {
  margin: 0;
  color: var(--jg-color-text-secondary);
  flex-shrink: 0;
}

.expense-claim-detail__withdraw-fact-row dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.expense-claim-detail__withdraw-fact-row dd.is-emphasis {
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-brand);
}

@container jg-page (max-width: 840px) {
  .expense-claim-detail__business-fields,
  .expense-claim-detail__header :deep(.jg-detail-header__facts) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .expense-claim-detail__header :deep(.jg-detail-header__main) {
    width: 100%;
  }

  .expense-claim-detail__header :deep(.jg-detail-header__facts) {
    display: grid;
    gap: var(--jg-space-md);
  }

  .expense-claim-detail__header :deep(.jg-detail-header__facts div) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}

@container jg-page (max-width: 640px) {
  .expense-payment-workbench__hero-amounts,
  .expense-payment-workbench__hero-metric {
    justify-items: start;
  }
}

@media (max-width: 767px) {
  .expense-claim-detail__business-fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .expense-claim-detail__header :deep(.jg-detail-header__main) {
    width: 100%;
  }

  .expense-claim-detail__header :deep(.jg-detail-header__facts) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md);
  }

  .expense-claim-detail__header :deep(.jg-detail-header__facts div) {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .expense-payment-workbench__hero-amounts,
  .expense-payment-workbench__hero-metric {
    justify-items: start;
  }

  .expense-action-context,
  .expense-action-form {
    padding: var(--jg-space-lg);
  }

  .expense-claim-detail__inline-approval {
    scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg));
  }

  .expense-claim-detail__tabs {
    padding-inline: var(--jg-space-xs);
  }

  .expense-claim-detail__tabs :deep(.t-tabs__nav-wrap) {
    width: 100%;
  }

  .expense-claim-detail__tabs :deep(.t-tabs__nav-item) {
    flex: 1 1 0;
    justify-content: center;
    padding-inline: var(--jg-space-xs);
    font-size: var(--jg-font-size-meta);
  }
}
</style>
