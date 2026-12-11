<script setup lang="ts">
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import { chinaDateOnly, GENERAL_PROCUREMENT_CATEGORIES, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import YuanMoneyInput from "../../components/YuanMoneyInput.vue";
import { computed, h, onBeforeUnmount, onMounted, ref, watch, type FunctionalComponent } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { fetchFundAccounts, type FundAccount } from "../../api/fund-account.api";
import {
  eligibleOperationalFundingSources,
  operationalFundingSourceLabel
} from "../../lib/registered-operational-funding";
import {
  resolveOperationalPaymentOpeningPolicy,
  validateOperationalPaymentOpeningSelection,
  type OperationalPaymentOpeningTreatment
} from "../../lib/operational-payment-opening";
import OperationalPaymentOpeningFieldset from "../../components/OperationalPaymentOpeningFieldset.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import JgContinuousApprovalBar from "../../components/JgContinuousApprovalBar.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { isContinuousApprovalQuery } from "../../lib/approval-queue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import { MessagePlugin, type UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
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
  removeExpenseClaimAttachment,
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
import ApprovalSelfReviewFields from "../../components/ApprovalSelfReviewFields.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import LinkedProcurementMultiSelect from "./components/LinkedProcurementMultiSelect.vue";
import LinkedProcurementsSummaryCard from "./components/LinkedProcurementsSummaryCard.vue";
import { displayExpenseAmount, parseExpenseAmountYuan, validateExpenseQuantity } from "./expense-claim-money";
import ExpenseClaimSubmissionHistory from "./components/ExpenseClaimSubmissionHistory.vue";
import ExpenseClaimLineEditor, { type ExpenseClaimLineDraft } from "./components/ExpenseClaimLineEditor.vue";
import ExpenseClaimLinesCards from "./components/ExpenseClaimLinesCards.vue";
import ExpenseClaimNonLoanFundsCard from "./components/ExpenseClaimNonLoanFundsCard.vue";
import ExpenseClaimAttachmentGallery from "./components/ExpenseClaimAttachmentGallery.vue";
import ExpenseClaimAttachmentUploader from "./components/ExpenseClaimAttachmentUploader.vue";
import ExpenseClaimLoanFundsPanel from "./components/ExpenseClaimLoanFundsPanel.vue";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";

const props = defineProps<{
  workbenchAction?: "register" | "record";
  actionPage?: "edit-draft" | "review" | "adjust-payment-subject" | "record-payment";
}>();
const InlinePaymentForm: FunctionalComponent = (_, { slots }) => h("section", {
  class: "expense-payment-workbench__form jg-surface-panel",
  "aria-labelledby": "expense-payment-form-title"
}, [
  slots.header?.(),
  slots.default?.(),
  h("div", { class: "expense-payment-workbench__form-actions" }, slots.footer?.())
]);
const route = useRoute();
const auth = useAuthStore();
const router = useRouter();
const continuousApprovalSignal = ref(0);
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

function returnToLedger() {
  if (previousPath === returnPath) router.back();
  else void router.push(returnPath);
}

const loading = ref(false);
const loadError = ref("");
const actionError = ref("");
const submitting = ref(false);
const withdrawalVisible = ref(false);
const abandonVisible = ref(false);
const abandonReason = ref("");
const abandonError = ref("");
const abandonTarget = ref<{ claimId: string; actorId: string; expectedUpdatedAt: string } | null>(null);
const draftEditorVisible = ref(false);
const draftWriteError = ref("");
const withdrawalTarget = ref<{ claimId: string; actorId: string; approvalInstanceId: string } | null>(null);
const draftEditTarget = ref<{ claimId: string; actorId: string; expectedUpdatedAt: string; originalLines: string; originalLinkedKeys: string[] } | null>(null);
const draftSelectableProcurements = ref<SelectableAdvanceProcurement[]>([]);
const draftSelectableProcurementsLoading = ref(false);
const draftSelectableProcurementsError = ref("");
const draftForm = ref<{
  reason: string;
  paymentSubjectChoice: string;
  costBearingCompany: string;
  amountYuan: string;
  incidentalExpenseCategory: string;
  loanFundingChannel: "public_cash" | "company";
  loanExpectedClearanceOn: string;
  paymentMethod: string;
  payeeName: string;
  payeeAccountName: string;
  payeeBankName: string;
  payeeBankAccount: string;
  linkedProcurementKeys: string[];
  lines: ExpenseClaimLineDraft[];
}>({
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
const reviewConfirmVisible = ref(false);
const reviewing = ref(false);
const paymentSubjectVisible = ref(false);
const paymentSubjectAdjusting = ref(false);
const paymentSubjectConfirmVisible = ref(false);
const paymentVisible = ref(false);
const paymentSubmitting = ref(false);
const paymentConfirmVisible = ref(false);
const finalPdfGenerating = ref(false);
const paymentVoucherFiles = ref<UploadFile[]>([]);
const paymentForm = ref({ amountCents: "", paidAt: chinaDateOnly(new Date()), paymentMethod: "银行转账", confirmationPassword: "", note: "" });
const paymentSubjectForm = ref({ choice: "", costBearingToProject: false, reason: "" });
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
const detailPagePath = computed(() => `/费用与报销/${encodeURIComponent(String(route.params.claimId ?? detail.value?.id ?? ""))}`);
const attachmentFiles = ref<UploadFile[]>([]);
const attachmentUploading = ref(false);
const attachmentUploadProgress = ref("");
const failedAttachmentFiles = ref<File[]>([]);
const attachmentCategory = ref<"invoice" | "receipt_or_other" | "other">("receipt_or_other");
const attachmentExpenseCategory = ref("");
const reviewForm = ref({ decision: "approve" as "approve" | "reject", comment: "", selfReviewReason: "", confirmationPassword: "" });
const detail = ref<ExpenseClaimDetailReadModel | null>(null);
watch([() => route.params.claimId, () => auth.user?.id], () => {
  withdrawalVisible.value = false;
  abandonVisible.value = false;
  abandonReason.value = "";
  abandonError.value = "";
  abandonTarget.value = null;
  draftEditorVisible.value = false;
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
const reviewTarget = ref<{ claimId: string; actorId?: string; parallel: boolean; approvalInstanceId?: string } | null>(null);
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
const registeredFundingMode = ref(false);
const fundingAccounts = ref<FundAccount[]>([]);
const fundingLoading = ref(false);
const fundingError = ref("");
const fundingScopeKey = ref("");
const fundingOpeningTreatment = ref<OperationalPaymentOpeningTreatment>("not_included");
const fundingOpeningReason = ref("");
const fundingOpeningEvidence = ref("");
const fundingAllocations = ref<Record<string, string>>({});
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
const workbenchRemaining = computed(() => {
  const claim = detail.value;
  if (!claim) return "0";
  return String(BigInt(claim.claimType === "loan" ? claim.requestedAmountCents : claim.companyPayableAmountCents) - BigInt(claim.fundedAmountCents));
});
const workbenchPaymentRecords = computed(() => {
  const claim = detail.value;
  if (!claim || !props.workbenchAction) return [];
  if (claim.claimType === "loan") {
    return claim.loanDisbursements.map(row => ({
      ...row,
      paidAt: row.occurredAt,
      payerName: null as string | null,
      paymentBatch: undefined as ExpenseClaimDetailReadModel["paymentExecutions"][number]["paymentBatch"]
    }));
  }
  return claim.paymentExecutions.map(row => ({
    ...row,
    voucherFileId: row.effectiveVoucherFileId ?? row.voucherFileId ?? row.paymentBatch?.voucherFileId ?? null,
    payerName: row.registeredFunding?.actualPayerName ?? null
  }));
});
function eligibleFundingSources(account: FundAccount) {
  return eligibleOperationalFundingSources(account, {
    projectId: detail.value?.projectId,
    originalDebtorCompanyId: detail.value?.originalDebtorCompanyId
  });
}
function fundingSourceLabel(source: FundAccount["sources"][number]) {
  return operationalFundingSourceLabel(source, "原登记来源");
}
const payerAccounts = computed(() => fundingAccounts.value.filter(account => {
  const permission = account.kind === "public_cash"
    ? detail.value?.fundsPermissions?.canRecordPublicCashPayment
    : account.kind === "company" && account.companyEntityId && detail.value?.fundsPermissions?.canRecordPayment;
  return permission && account.active && account.currentRegistrationId && Boolean(account.asOfDate);
}));
const payer = computed(() => payerAccounts.value.find(account => account.scopeKey === fundingScopeKey.value));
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
    account.kind === "public_cash"
      ? detail.value?.fundsPermissions?.canRecordPublicCashPayment
      : account.kind === "company" && account.companyEntityId && detail.value?.fundsPermissions?.canRecordPayment
  );
  const fallbackSuffix = cashOnly.value ? "。" : "，或取消勾选改用项目收款/垫资额度付款。";
  if (!scoped.some(account => account.active && account.currentRegistrationId && Boolean(account.asOfDate))) {
    return `当前尚未在「资金账户」完成公司或公共现金余额核对登记；请先登记期初核对${fallbackSuffix}`;
  }
  return `当前暂无可用的已核对资金账户；请前往「资金账户」核对账户状态${fallbackSuffix}`;
});
function formatPayerAccountOptionLabel(account: FundAccount) {
  const asOf = account.asOfDate?.slice(0, 10) || "未核对";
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
  if (!fundingScopeKey.value && registeredFundingMode.value && !frozenPayment.value) {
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
  paymentForm.value.confirmationPassword = "";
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
const activeAttachmentCount = computed(() =>
  (detail.value?.attachments ?? []).filter((attachment) => !attachment.removedAt).length
);
const canManageAttachments = computed(() => Boolean(
  detail.value &&
  (detail.value.status === "draft" || detail.value.attachmentPermissions?.canAppendEvidence)
));
const tabs = computed(() => [
  { value: "business", label: "业务信息" },
  { value: "lines", label: "费用明细" },
  { value: "attachments", label: activeAttachmentCount.value > 0 ? `附件与证据 (${activeAttachmentCount.value})` : "附件与证据" },
  { value: "history", label: "提交记录" },
  { value: "funds", label: "资金结果" }
]);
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
  if (!value) return "未填写";
  if (value === "bank_transfer") return "银行转账";
  if (value === "cash") return "现金";
  if (value === "wechat") return "微信";
  if (value === "alipay") return "支付宝";
  return value;
}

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
    void MessagePlugin.success("收款银行账号已复制");
  } catch {
    void MessagePlugin.error("复制失败，请长按或手动选中账号复制");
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
    void MessagePlugin.error(formatUnknownApiError(cause, "下载文件失败"));
  }
}

function loanChannelLabel(channel: string | null | undefined) {
  return channel === "public_cash" ? "现金（综合部主管放款）" : "公司（财务/出纳放款）";
}
function incidentalExpenseCategoryLabel(value: ExpenseClaimDetailReadModel["incidentalExpenseCategory"]) {
  if (value?.startsWith("procurement_")) return GENERAL_PROCUREMENT_CATEGORIES.find((item) => `procurement_${item.key}` === value)?.label ?? "综合采购";
  return value ? ({ temporary_service: "非材料临时服务", temporary_machinery_shift: "临时机械台班", sporadic_labor: "零星用工", other_incidental: "其他非材料临时费用" } as Record<string, string>)[value] : "未填写";
}
function amount(value: string) { return `¥${centsTextToYuanText(value)}`; }
function statusLabel(value: string, hasRejection = false) {
  if (value === "draft" && hasRejection) return "已驳回（待修改）";
  if (isPublicCashPaymentSubject.value) {
    if (value === "approved_pending_payment") return "待公共现金付款";
    if (value === "partially_paid") return "部分公共现金付款";
    if (value === "paid") return "公共现金付款完成";
  }
  return ({ draft: "草稿", approval_pending: "审批中", approved_pending_payment: "待公司付款", partially_paid: "部分公司付款", paid: "公司补付完成", approved_pending_disbursement: "待放款", partially_disbursed: "部分放款", disbursed: "已放款", offset_completed: "借款冲销完成", rejected: "已驳回", voided: "已放弃", withdrawn: "已放弃" } as Record<string, string>)[value] ?? value;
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
async function loadDetail() {
  loading.value = true; loadError.value = "";
  const scope = paymentScope.value;
  const claimId = String(route.params.claimId);
  const currentWorkbenchRequest = () => scope === paymentScope.value && claimId === route.params.claimId;
  try {
    const current = await fetchExpenseClaimDetail(claimId);
    if (scope !== paymentScope.value || (props.workbenchAction && !currentWorkbenchRequest())) return;
    detail.value = current;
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
    if (!props.workbenchAction || currentWorkbenchRequest()) loadError.value = formatUnknownApiError(error, "费用详情读取失败");
  }
  finally {
    if (!props.workbenchAction || currentWorkbenchRequest()) loading.value = false;
  }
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
  target: NonNullable<typeof withdrawalTarget.value>
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后核对");
  const operationAllowed = capability.availableActions.includes("withdraw_expense_claim");
  if (!operationAllowed) throw new Error("当前费用审批不能撤回，请刷新后核对");
  const currentActor = auth.user;
  const currentTarget = withdrawalTarget.value;
  const currentClaimId = route.params.claimId;
  const dialogOpen = withdrawalVisible.value;
  if (!dialogOpen || currentTarget !== target || currentClaimId !== claimId || !currentActor) {
    throw new Error("费用申请或当前用户已变化，请重新发起撤回");
  }
  const currentActorId = currentActor.id;
  const expectedActorId = target.actorId;
  if (currentActorId !== expectedActorId) {
    throw new Error("费用申请或当前用户已变化，请重新发起撤回");
  }
  return withdrawExpenseClaim(claimId, approvalInstanceId);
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
  if (!operationAllowed) throw new Error("当前费用申请不能生成付讫归档 PDF");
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
function openAbandonDialog() {
  const row = detail.value;
  const actorId = auth.user?.id;
  if (!row || !actorId || !row.canAbandonReturnedDraft || submitting.value || !matchesExpenseActor(row.id, actorId)) return;
  abandonTarget.value = { claimId: row.id, actorId, expectedUpdatedAt: row.updatedAt };
  abandonReason.value = "";
  abandonError.value = "";
  abandonVisible.value = true;
}
async function confirmAbandonClaim() {
  const target = abandonTarget.value;
  if (!target || submitting.value || !matchesExpenseActor(target.claimId, target.actorId)) return;
  const reason = abandonReason.value.trim();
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
    MessagePlugin.success("费用申请已放弃，原记录已移至台账「已结束」视图保留留痕");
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
function openWithdrawal() {
  const row = detail.value;
  const actorId = auth.user?.id;
  const approvalInstanceId = row?.approval?.approvalInstanceId;
  if (!actorId || !row?.canWithdrawApproval || !approvalInstanceId || !matchesExpenseActor(row.id, actorId)) return;
  withdrawalTarget.value = { claimId: row.id, actorId, approvalInstanceId };
  draftWriteError.value = "";
  withdrawalVisible.value = true;
}
async function withdrawApproval() {
  const target = withdrawalTarget.value;
  if (!target || submitting.value || !matchesExpenseActor(target.claimId, target.actorId)) return;
  submitting.value = true;
  draftWriteError.value = "";
  try {
    await withdrawExpenseClaimWithCapability(target.claimId, target.approvalInstanceId, target);
    if (withdrawalTarget.value === target) withdrawalVisible.value = false;
    if (matchesExpenseActor(target.claimId, target.actorId)) await loadDetail();
  } catch (error) {
    if (withdrawalTarget.value === target) draftWriteError.value = formatUnknownApiError(error, "撤回费用审批失败");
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
  !detail.value.actualPurchaseBatchId &&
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
    occurredOn: line.occurredOn.slice(0, 10),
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
    loanExpectedClearanceOn: row.loanExpectedClearanceAt ? row.loanExpectedClearanceAt.slice(0, 10) : "",
    paymentMethod: row.paymentMethod ?? "bank_transfer",
    payeeName: row.payeeNameSnapshot ?? "",
    payeeAccountName: row.payeeAccountNameSnapshot ?? "",
    payeeBankName: row.payeeBankNameSnapshot ?? "",
    payeeBankAccount: row.payeeBankAccountSnapshot ?? "",
    linkedProcurementKeys: [...initialLinkedKeys],
    lines
  };
  draftWriteError.value = "";
  draftEditorVisible.value = true;
  if (row.claimType === "reimbursement" && !row.actualPurchaseBatchId) {
    void loadDraftSelectableProcurements(row);
  }
  return true;
}
function openReturnedDraftEditor() {
  if (!detail.value || !detail.value.canEditReturnedDraft) return;
  void router.push(`${detailPagePath.value}/修改草稿`);
}
async function saveReturnedDraft() {
  const target = draftEditTarget.value;
  const row = detail.value;
  if (!target || !row || submitting.value || !matchesExpenseActor(target.claimId, target.actorId)) return;
  submitting.value = true;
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
      !row.actualPurchaseBatchId &&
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
    if (row.claimType !== "loan" && row.projectId && !row.actualPurchaseBatchId) {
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
    if (row.claimType === "reimbursement" && !row.actualPurchaseBatchId && draftProcurementLinksChanged.value) {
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
      const currentClearance = row.loanExpectedClearanceAt ? row.loanExpectedClearanceAt.slice(0, 10) : "";
      if (loanExpectedClearanceOn.trim() !== currentClearance) {
        payload.loanExpectedClearanceOn = loanExpectedClearanceOn.trim() || null;
      }
    }
    if (row.claimType === "reimbursement" && JSON.stringify(lines) !== target.originalLines) {
      payload.lines = lines.map((line, index) => {
        const position = `第 ${index + 1} 行`;
        if (!line.expenseCategory.trim() || !line.occurredOn || !line.purpose.trim()) throw new Error(`${position}请补全费用类别、发生日期和用途`);
        const receiptCount = Number(line.receiptCount);
        if (!/^\d+$/u.test(line.receiptCount) || receiptCount > 10000) throw new Error(`${position}单据张数须为 0 到 10000 的整数`);
        validateExpenseQuantity(line.quantity, position);
        const amountYuan = parseExpenseAmountYuan(line.amountYuan, `${position}费用金额`);
        if (line.evidenceType === "none" && !line.noEvidenceReason.trim()) throw new Error(`${position}无凭证费用须填写原因`);
        return {
          expenseCategory: line.expenseCategory.trim(), occurredOn: line.occurredOn,
          purpose: line.purpose.trim(), quantity: line.quantity.trim() || undefined,
          receiptCount, amountYuan, evidenceType: line.evidenceType,
          noEvidenceReason: line.evidenceType === "none" ? line.noEvidenceReason.trim() : undefined,
          remark: line.remark.trim() || undefined
        };
      });
    }
    await editReturnedExpenseClaimWithCapability(target.claimId, payload, target);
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
  } finally { submitting.value = false; }
}
function isReviewTargetCurrent(target: NonNullable<typeof reviewTarget.value>) {
  return reviewVisible.value && reviewTarget.value === target &&
    String(route.params.claimId) === target.claimId && auth.user?.id === target.actorId;
}
function initReview() {
  if (!detail.value?.approval?.canReview) return false;
  const approval = detail.value.approval;
  reviewTarget.value = {
    claimId: detail.value.id,
    actorId: auth.user?.id,
    parallel: approval.actionableDuties !== undefined,
    approvalInstanceId: approval.approvalInstanceId
  };
  selectedApprovalDutyIndex.value = approval.actionableDuties?.length === 1 ? approval.actionableDuties[0].index : undefined;
  reviewConfirmVisible.value = false;
  reviewForm.value = { decision: "approve", comment: "", selfReviewReason: "", confirmationPassword: "" };
  actionError.value = "";
  reviewVisible.value = true;
  return true;
}
function openReview() {
  if (!detail.value?.approval?.canReview) return;
  void router.push(
    previousPath === approvalCenterPath
      ? { path: `${detailPagePath.value}/办理审批`, query: { from: "approval-center" } }
      : `${detailPagePath.value}/办理审批`
  );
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
  paymentForm.value = {
    amountCents: pending?.amountCents ?? (props.workbenchAction ? workbenchRemaining.value === "0" ? "" : workbenchRemaining.value
      : detail.value.companyPayableAmountCents === detail.value.fundedAmountCents ? "" :
        String(BigInt(detail.value.companyPayableAmountCents) - BigInt(detail.value.fundedAmountCents))),
    paidAt: pending?.paidAt ?? chinaDateOnly(new Date()),
    paymentMethod: pending?.paymentMethod ?? (preferPublicCash ? "现金" : "银行转账"),
    confirmationPassword: "",
    note: pending?.note ?? "",
  };
  paymentVoucherFiles.value = [];
  fundingScopeKey.value = "";
  fundingOpeningTreatment.value = "not_included";
  fundingOpeningReason.value = "";
  fundingOpeningEvidence.value = "";
  fundingAllocations.value = {};
  cashCostAllocations.value = {};
  registeredFundingMode.value = Boolean(pending) || preferPublicCash || !detail.value.projectId;
  actionError.value = "";
  paymentVisible.value = true;
  if (!pending && registeredFundingMode.value) void loadFundingAccounts();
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

function selectedFunding(): ExpenseRegisteredFundingInput | undefined {
  if (!registeredFundingMode.value) return undefined;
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
  const sourceAllocations = fundingSources.value.flatMap(source => {
    const input = fundingAllocations.value[source.id!] ?? "";
    if (!input || BigInt(input) === 0n) return [];
    if (BigInt(input) * 100n > BigInt(normalizeBusinessAmount(source.amountYuan)!.replace(".", ""))) {
      throw new Error("本次使用金额不能超过来源可用余额");
    }
    return [{ sourceBatchId: source.id!, amountCents: input }];
  });
  const total = sourceAllocations.reduce((sum, allocation) => sum + BigInt(allocation.amountCents), 0n);
  if (total <= 0n || total !== BigInt(paymentForm.value.amountCents)) throw new Error("各来源使用金额的合计必须等于本次实付款");
  const costAllocations = payer.value.kind === "public_cash" ? (detail.value?.cashCostAllocationOptions ?? []).flatMap(line => {
    const amountCents = cashCostAllocations.value[line.costImpactId];
    if (!amountCents || BigInt(amountCents) === 0n) return [];
    if (BigInt(amountCents) > BigInt(line.availableAmountCents)) throw new Error("分摊金额超过原费用明细可分摊余额");
    return [{ costImpactId: line.costImpactId, amountCents }];
  }) : [];
  if (costAllocations.reduce((sum, line) => sum + BigInt(line.amountCents), 0n) > total) {
    throw new Error("费用分摊合计不能超过本次公共现金实付");
  }
  return {
    scopeKey: payer.value.scopeKey,
    expectedRegistrationId: payer.value.currentRegistrationId,
    openingTreatment: "not_included",
    sourceAllocations,
    ...(costAllocations.length ? { costAllocations } : {})
  };
}

function validatePayment() {
  if (!paymentForm.value.confirmationPassword) throw new Error("请填写当前登录密码");
  if (frozenPayment.value) return;
  if (!paymentForm.value.amountCents.trim()) throw new Error("请填写本次补付金额（元）");
  if (!paymentForm.value.paidAt) throw new Error("请填写付款日期");
  if (!paymentForm.value.paymentMethod.trim()) throw new Error("请填写付款方式");
  if (!paymentVoucherFiles.value.some(file => file.raw instanceof File)) throw new Error("请上传本次付款凭证");
  selectedFunding();
}

async function recordPayment() {
  if (!detail.value || paymentSubmitting.value) return;
  const claimId = detail.value.id;
  const scope = paymentScope.value;
  paymentSubmitting.value = true;
  actionError.value = "";
  const replaying = Boolean(frozenPayment.value);
  try {
    validatePayment();
    const { note, confirmationPassword, ...payment } = paymentForm.value;
    let request: Omit<ExpenseClaimPaymentInput, "confirmationPassword">;
    if (frozenPayment.value) {
      request = frozenPayment.value;
    } else {
      const registeredFunding = selectedFunding();
      const voucher = paymentVoucherFiles.value.map(file => file.raw).find((file): file is File => file instanceof File)!;
      const uploaded = await uploadExpenseClaimPaymentVoucherWithCapability(claimId, voucher, registeredFunding?.scopeKey);
      if (scope !== paymentScope.value) return;
      request = { ...payment, voucherFileId: uploaded.id, ...(note.trim() ? { note: note.trim() } : {}), registeredFunding };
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
    actionError.value = formatUnknownApiError(failure, isPublicCashPaymentContext.value ? "登记公共现金实付失败" : "登记公司补付失败");
  } finally {
    paymentSubmitting.value = false;
  }
}
function requestPaymentRecord() {
  actionError.value = "";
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
  catch (error) { actionError.value = formatUnknownApiError(error, "生成付讫归档 PDF 失败"); }
  finally { finalPdfGenerating.value = false; }
}
async function adjustPaymentSubject() {
  if (!detail.value || paymentSubjectAdjusting.value) return;
  const parsed = parsePaymentSubjectChoice(paymentSubjectForm.value.choice);
  if (!parsed) { actionError.value = "请选择拟付款主体"; return; }
  if (!paymentSubjectForm.value.reason.trim()) { actionError.value = "请填写调整原因"; return; }
  paymentSubjectAdjusting.value = true;
  actionError.value = "";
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
  } catch (error) { actionError.value = formatUnknownApiError(error, "调整拟付款主体失败"); }
  finally { paymentSubjectAdjusting.value = false; }
}
function requestPaymentSubjectAdjustment() {
  if (!parsePaymentSubjectChoice(paymentSubjectForm.value.choice)) { actionError.value = "请选择拟付款主体"; return; }
  if (!paymentSubjectForm.value.reason.trim()) { actionError.value = "请填写调整原因"; return; }
  paymentSubjectConfirmVisible.value = true;
}
async function review() {
  const target = reviewTarget.value;
  if (!detail.value || !target || reviewing.value || !isReviewTargetCurrent(target)) return;
  const form = { ...reviewForm.value, comment: reviewForm.value.comment.trim() };
  actionError.value = "";
  try {
    if (form.decision === "reject" && !form.comment) throw new Error("驳回必须填写驳回意见");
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
    const reviewResult = await reviewExpenseClaimWithCapability(target.claimId, {
      decision: form.decision,
      comment: form.comment || undefined,
      ...(target.parallel && { approvalInstanceId: target.approvalInstanceId, approvalDutyIndex: dutyIndex }),
      ...selfReview
    }, target);
    reviewVisible.value = false;
    const inContinuousQueue = isContinuousApprovalQuery(route.query as Record<string, unknown>);
    if (props.actionPage === "review") {
      bypassActionLeaveGuard = true;
      initialActionDigest = "";
    }
    if (form.decision === "reject" && (target.parallel || reviewResult?.status === "draft")) {
      void MessagePlugin.success("已退回给报销人修改");
      continuousApprovalSignal.value += 1;
      if (inContinuousQueue) {
        await loadDetail();
        if (props.actionPage === "review") {
          bypassActionLeaveGuard = true;
          initialActionDigest = "";
        }
        return;
      }
      await router.replace(postReturnPath);
      return;
    }
    void MessagePlugin.success(form.decision === "approve" ? "审批已通过" : "已驳回该费用申请");
    continuousApprovalSignal.value += 1;
    if (inContinuousQueue) {
      await loadDetail();
      if (props.actionPage === "review") {
        bypassActionLeaveGuard = true;
        initialActionDigest = "";
      }
    } else if (props.actionPage === "review") {
      await router.replace(detailPagePath.value);
    } else {
      await loadDetail();
    }
  } catch (error) { actionError.value = formatUnknownApiError(error, "费用审批办理失败"); }
  finally {
    reviewing.value = false;
    reviewConfirmVisible.value = false;
  }
}
function selectedAttachmentFiles() {
  return attachmentFiles.value.map((file) => file.raw).filter((file): file is File => file instanceof File);
}
async function uploadAttachments(incomingFiles?: File[]) {
  if (!detail.value || attachmentUploading.value) return;
  if (detail.value.status !== "draft" && !detail.value.attachmentPermissions?.canAppendEvidence) {
    actionError.value = "当前岗位不能在此阶段追加费用资料";
    return;
  }
  const files = incomingFiles?.length ? incomingFiles : selectedAttachmentFiles();
  if (!files.length) { actionError.value = "请先选择需要上传的费用附件"; return; }
  const claimId = detail.value.id;
  const isDraft = detail.value.status === "draft";
  attachmentUploading.value = true;
  actionError.value = "";
  const nextFailed: File[] = [];
  let succeeded = 0;
  let lastError: unknown = null;
  try {
    for (const [index, file] of files.entries()) {
      attachmentUploadProgress.value = `正在自动上传并绑定第 ${index + 1} / ${files.length} 份：${file.name}`;
      try {
        const uploaded = isDraft
          ? await uploadExpenseClaimDraftAttachmentWithCapability(claimId, file)
          : await uploadExpenseClaimAppendAttachmentWithCapability(claimId, file);
        const attach = isDraft ? attachExpenseClaimAttachmentWithCapability : appendExpenseClaimAttachmentWithCapability;
        await attach(claimId, {
          fileId: uploaded.id,
          category: attachmentCategory.value,
          ...(attachmentExpenseCategory.value.trim() ? { expenseCategory: attachmentExpenseCategory.value.trim() } : {})
        });
        succeeded += 1;
      } catch (failure) {
        nextFailed.push(file);
        lastError = failure;
      }
    }
    attachmentFiles.value = [];
    failedAttachmentFiles.value = nextFailed;
    if (succeeded > 0) {
      attachmentExpenseCategory.value = "";
      await loadDetail();
    }
    if (nextFailed.length > 0) {
      actionError.value = formatUnknownApiError(lastError, "部分费用附件上传失败，请点击重试");
    }
  } finally {
    attachmentUploading.value = false;
    attachmentUploadProgress.value = "";
  }
}
function retryFailedAttachments() {
  if (!failedAttachmentFiles.value.length || attachmentUploading.value) return;
  const retryBatch = [...failedAttachmentFiles.value];
  failedAttachmentFiles.value = [];
  void uploadAttachments(retryBatch);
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
  if (props.actionPage === "review") return { title: "办理费用审批", subtitle: "核对报销事由、金额与凭证后完成当前审批职责办理。" };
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
  if (props.actionPage === "review") return JSON.stringify({ ...reviewForm.value, duty: selectedApprovalDutyIndex.value });
  if (props.actionPage === "adjust-payment-subject") return JSON.stringify(paymentSubjectForm.value);
  if (props.actionPage === "record-payment") {
    return JSON.stringify({
      ...paymentForm.value,
      voucherCount: paymentVoucherFiles.value.length,
      registeredFundingMode: registeredFundingMode.value,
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

function confirmLeaveActionPage() {
  const target = pendingActionLeaveTarget.value ?? detailPagePath.value;
  leaveActionConfirmVisible.value = false;
  pendingActionLeaveTarget.value = null;
  bypassActionLeaveGuard = true;
  initialActionDigest = "";
  void router.push(target);
}

function cancelLeaveActionPage() {
  leaveActionConfirmVisible.value = false;
  pendingActionLeaveTarget.value = null;
}

onBeforeRouteLeave((to) => {
  if (bypassActionLeaveGuard) {
    bypassActionLeaveGuard = false;
    return true;
  }
  if (!props.actionPage || props.workbenchAction) return true;
  if (actionPageBusy.value) return false;
  if (!hasUnsavedActionChanges.value) return true;
  pendingActionLeaveTarget.value = to.fullPath;
  leaveActionConfirmVisible.value = true;
  return false;
});

function handleActionBeforeUnload(event: BeforeUnloadEvent) {
  if (!props.actionPage || props.workbenchAction) return;
  if (!actionPageBusy.value && !hasUnsavedActionChanges.value) return;
  event.preventDefault();
  event.returnValue = "";
}

onMounted(() => {
  window.addEventListener("beforeunload", handleActionBeforeUnload);
  void loadDetail();
});

onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", handleActionBeforeUnload);
});

watch([() => route.params.claimId, () => props.actionPage, () => auth.user?.id], ([claimId, actionPage], [prevClaimId, prevActionPage]) => {
  if (claimId !== prevClaimId || actionPage !== prevActionPage) {
    initialActionDigest = "";
    bypassActionLeaveGuard = false;
    if (claimId !== prevClaimId || !actionPage) {
      actionError.value = "";
      draftWriteError.value = "";
      void loadDetail();
    }
  }
});

watch([() => props.actionPage, () => detail.value?.id, () => detail.value?.updatedAt, () => auth.user?.id, canOpenPayment], ([action]) => {
  if (props.workbenchAction) return;
  if (!action) {
    draftEditorVisible.value = false;
    reviewVisible.value = false;
    paymentSubjectVisible.value = false;
    paymentVisible.value = false;
    initialActionDigest = "";
    return;
  }
  if (!detail.value || detail.value.id !== route.params.claimId) return;
  let ready = false;
  if (action === "edit-draft") ready = initReturnedDraftEditor();
  else if (action === "review") ready = initReview();
  else if (action === "adjust-payment-subject") ready = initPaymentSubjectAdjustment();
  else if (action === "record-payment") ready = canOpenPayment.value ? initPayment() : false;
  initialActionDigest = ready ? currentActionDigest() : "";
}, { flush: "post" });

watch([() => route.params.claimId, () => auth.user?.id], () => {
  if (!props.workbenchAction || !route.params.claimId) return;
  detail.value = null;
  actionError.value = "";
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
      v-if="!actionPage || workbenchAction"
      class="jg-responsive-actions"
    >
      <router-link v-if="workbenchAction" :to="paymentWorkbenchReturn">返回付款工作台</router-link>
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
        <div
          v-if="workbenchAction"
          class="expense-payment-workbench__shell jg-responsive-flow__content"
        >
          <div class="expense-payment-workbench__main">
            <section class="expense-payment-workbench expense-payment-workbench__banner jg-surface-panel">
              <header class="expense-payment-workbench__header">
                <div class="expense-payment-workbench__title-block">
                  <p class="jg-mono-code">{{ title }} · {{ detail.code }}</p>
                  <div class="expense-payment-workbench__title-row">
                    <h1>{{ workbenchAction === 'record' ? '付款记录' : '登记实际付款' }}</h1>
                    <t-tag
                      size="small"
                      variant="light"
                      :theme="workbenchRemaining === '0' ? 'success' : 'warning'"
                    >
                      {{ statusLabel(detail.status) }}
                    </t-tag>
                  </div>
                </div>
                <div class="jg-responsive-actions">
                  <JgBusinessRecordLink
                    class="expense-payment-workbench__link"
                    business-type="expense_claim"
                    :record-id="detail.id"
                    label="查看业务原单"
                    :new-tab="true"
                  />
                  <t-button v-if="workbenchAction === 'register' && canOpenPayment && !paymentVisible" theme="primary" @click="openPayment">
                    {{ paymentActionLabel }}
                  </t-button>
                </div>
              </header>
              <div class="expense-payment-workbench__overview">
                <dl class="expense-payment-workbench__meta-list">
                  <div><dt>项目</dt><dd>{{ detail.project?.name ?? '—' }}</dd></div>
                  <div><dt>收款对象</dt><dd>{{ detail.payeeNameSnapshot ?? '待核对' }}</dd></div>
                  <div v-if="workbenchAction === 'register' && detail.claimType !== 'loan'">
                    <dt>拟付款主体</dt><dd>{{ displayPaymentSubjectName }}</dd>
                  </div>
                  <div v-else-if="workbenchAction === 'register' && detail.claimType === 'loan'">
                    <dt>放款渠道</dt><dd>{{ loanChannelLabel(detail.loanFundingChannel) }}</dd>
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
                    <span>{{ workbenchAction === 'record' ? '累计实付' : '剩余待付' }}</span>
                    <strong>{{ amount(workbenchAction === 'record' ? detail.fundedAmountCents : workbenchRemaining) }}</strong>
                  </div>
                  <div class="expense-payment-workbench__hero-sub">
                    <span>{{ workbenchAction === 'record' ? '剩余待付' : '累计实付' }}</span>
                    <span>{{ amount(workbenchAction === 'record' ? workbenchRemaining : detail.fundedAmountCents) }}</span>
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
            <component
              :is="InlinePaymentForm"
              v-if="workbenchAction === 'register' && detail.claimType !== 'loan' && paymentVisible"
              class="jg-surface-panel"
              @update:visible="paymentVisible = $event"
            >
              <template #header>
                <h2 id="expense-payment-form-title">{{ frozenPayment ? '核对原实际付款' : '填写付款信息' }}</h2>
              </template>
              <t-form
                label-align="top"
                :colon="false"
                class="expense-claim-detail__review-form expense-payment-workbench__form-body"
              >
                <t-alert v-if="actionError" theme="error" :message="actionError" />
                <t-alert
                  v-if="frozenPayment"
                  theme="warning"
                  message="原款项尚未确认。请核对后使用原付款凭证继续，不会重新上传或另起一笔。"
                />
                <div
                v-if="detail.payeeNameSnapshot || detail.payeeAccountNameSnapshot || detail.payeeBankNameSnapshot || detail.payeeBankAccountSnapshot"
                class="expense-claim-detail__payee-strip"
              >
                <dl class="expense-payment-workbench__meta-list">
                  <div><dt>收款方式</dt><dd>{{ formatPaymentMethodLabel(detail.paymentMethod) }}</dd></div>
                  <div><dt>收款对象</dt><dd>{{ detail.payeeNameSnapshot ?? "未填写" }}</dd></div>
                  <div v-if="detail.payeeAccountNameSnapshot"><dt>收款户名</dt><dd>{{ detail.payeeAccountNameSnapshot }}</dd></div>
                  <div v-if="detail.payeeBankNameSnapshot"><dt>开户行</dt><dd>{{ detail.payeeBankNameSnapshot }}</dd></div>
                  <div v-if="detail.payeeBankAccountSnapshot">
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
                </dl>
              </div>
              <div class="expense-payment-workbench__form-fields">
                  <t-form-item label="本次实际付款金额（元）" :required-mark="true">
                    <YuanMoneyInput
                      v-model="paymentForm.amountCents"
                      :disabled="!!frozenPayment"
                      placeholder="例如 1250"
                    />
                  </t-form-item>
                  <t-form-item label="付款日期" :required-mark="true">
                    <t-input
                      v-model="paymentForm.paidAt"
                      :disabled="!!frozenPayment"
                      placeholder="YYYY-MM-DD"
                    />
                  </t-form-item>
                  <t-form-item label="付款方式" :required-mark="true">
                    <t-input
                      v-model="paymentForm.paymentMethod"
                      :disabled="!!frozenPayment"
                      placeholder="例如：银行转账"
                    />
                  </t-form-item>
                </div>
                <t-checkbox
                  v-if="canReadFunding && (detail.claimType === 'reimbursement' || detail.claimType === 'incidental_expense') && !frozenPayment && !cashOnly"
                  v-model="registeredFundingMode"
                  @change="registeredFundingMode && loadFundingAccounts()"
                >
                  {{ detail.fundsPermissions?.canRecordPublicCashPayment ? "确认使用已登记账户和资金来源" : "确认使用已登记公司账户和资金来源" }}
                </t-checkbox>
                <div v-if="registeredFundingMode && !frozenPayment" class="expense-payment-workbench__section">
                  <t-alert v-if="fundingError" theme="error" :message="fundingError" />
                  <div class="expense-payment-workbench__form-row jg-form-grid--2">
                    <t-form-item label="实际付款账户" :required-mark="true">
                      <t-select
                        v-model="fundingScopeKey"
                        :loading="fundingLoading"
                        :options="payerAccounts.map(account => ({ value: account.scopeKey, label: formatPayerAccountOptionLabel(account) }))"
                        placeholder="请选择实际付款的已登记账户"
                        aria-label="实际付款账户"
                      />
                    </t-form-item>
                    <template v-if="payer && fundingOpeningTreatment === 'not_included'">
                      <label
                        v-for="source in fundingSources"
                        :key="source.id"
                        class="expense-payment-workbench__field"
                      >
                        <span class="jg-field-label">{{ fundingSourceLabel(source) }} · 可用 ¥{{ source.amountYuan }}</span>
                        <YuanMoneyInput v-model="fundingAllocations[source.id!]" />
                      </label>
                    </template>
                  </div>
                  <OperationalPaymentOpeningFieldset
                    v-if="payer"
                    v-model:opening-treatment="fundingOpeningTreatment"
                    v-model:opening-reason="fundingOpeningReason"
                    v-model:opening-evidence="fundingOpeningEvidence"
                    :as-of-date="payer.asOfDate"
                    :balance-yuan="payer.balanceYuan"
                    :paid-at="paymentForm.paidAt"
                    :has-eligible-sources="fundingSources.length > 0"
                    action-label="付款"
                  />
                  <t-alert
                    v-if="!fundingLoading && !payerAccounts.length"
                    theme="warning"
                    :message="emptyFundingAccountsHint"
                  />
                  <template v-if="payer?.kind === 'public_cash' && fundingOpeningTreatment === 'not_included' && detail.cashCostAllocationOptions?.length">
                    <p class="expense-payment-workbench__muted-note">可填写本次实际支付对应的原费用，有待核对的金额可以留空。</p>
                    <div class="expense-payment-workbench__form-row jg-form-grid--2">
                      <label v-for="line in detail.cashCostAllocationOptions" :key="line.costImpactId" class="expense-payment-workbench__field">
                        <span class="jg-field-label">{{ line.lineNumber ? `第 ${line.lineNumber} 行 · ` : '' }}{{ line.description || '原确认费用' }} · 可分摊 ¥{{ centsTextToYuanText(line.availableAmountCents) }}</span>
                        <YuanMoneyInput v-model="cashCostAllocations[line.costImpactId]" />
                      </label>
                    </div>
                  </template>
                </div>
                <div class="expense-payment-workbench__section expense-payment-workbench__form-row expense-payment-workbench__form-row--top jg-form-grid--2">
                  <t-form-item v-if="!frozenPayment" label="付款凭证">
                    <div class="expense-payment-workbench__upload-well">
                      <t-upload
                        v-model="paymentVoucherFiles"
                        theme="file"
                        :auto-upload="false"
                        :max="1"
                        :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
                        tips="支持 Word、Excel、PDF 或图片"
                      />
                    </div>
                  </t-form-item>
                  <div class="expense-payment-workbench__confirm-column">
                    <t-form-item label="备注（可选）">
                      <t-textarea
                        v-model="paymentForm.note"
                        :disabled="!!frozenPayment"
                        placeholder="可补充转账说明或回单编号"
                      />
                    </t-form-item>
                    <t-form-item label="当前登录密码" :required-mark="true">
                      <t-input
                        v-model="paymentForm.confirmationPassword"
                        type="password"
                        placeholder="用于确认本次实际付款"
                      />
                    </t-form-item>
                  </div>
                </div>
              </t-form>
              <template #footer>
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
                  {{ frozenPayment ? '继续核对原付款' : '确认登记' }}
                </t-button>
              </template>
            </component>
            <section class="expense-payment-workbench expense-payment-workbench__history jg-surface-panel">
              <t-alert v-if="actionError && !paymentVisible" theme="error" :message="actionError" close @close="actionError = ''" />
              <section aria-labelledby="expense-payment-records-title">
                <h2 id="expense-payment-records-title">实际付款明细</h2>
                <ul v-if="workbenchPaymentRecords.length" class="expense-payment-workbench__records">
                  <li
                    v-for="record in workbenchPaymentRecords"
                    :key="record.id"
                  >
                    <dl class="expense-payment-workbench__facts">
                      <div><dt>实付金额</dt><dd><strong>{{ amount(record.amountCents) }}</strong></dd></div>
                      <div><dt>付款日期</dt><dd class="jg-mono-code">{{ chinaDateOnly(record.paidAt) }}</dd></div>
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
                      <div><dt>付款方式</dt><dd>{{ formatPaymentMethodLabel(record.paymentMethod) }}</dd></div>
                      <div v-if="record.payerName"><dt>实际付款方</dt><dd>{{ record.payerName }}</dd></div>
                    </dl>
                  </li>
                </ul>
                <p v-else class="expense-payment-workbench__empty">暂无实际付款记录</p>
              </section>
            </section>
          </div>
        </div>
        <JgActionPageShell
          v-if="actionPage && !workbenchAction"
          :title="actionPageHeader.title"
          :subtitle="actionPageHeader.subtitle"
          :business-code="detail.code"
          :status-label="statusLabel(detail.status)"
          :status-tone="tone(detail.status)"
          back-label="返回费用详情"
          :busy="actionPageBusy"
          :wide="actionPage === 'edit-draft' || actionPage === 'review'"
          @back="returnToDetail"
        >
          <JgContinuousApprovalBar
            v-if="actionPage === 'review'"
            :completed-signal="continuousApprovalSignal"
          />
          <JgApprovalRiskSummaryCard
            v-if="actionPage === 'review'"
            business-type="expense_claim"
            :business-id="detail.id"
            :refresh-key="`${detail.status}:${detail.updatedAt}`"
          />
          <section class="expense-action-context jg-surface-panel">
            <dl class="expense-payment-workbench__meta-list">
              <div><dt>业务类型</dt><dd>{{ title }}</dd></div>
              <div><dt>报销人 / 借款人</dt><dd>{{ detail.applicantNameSnapshot }}</dd></div>
              <div><dt>经办人</dt><dd>{{ detail.handledByNameSnapshot }}</dd></div>
              <div><dt>项目</dt><dd>{{ detail.project ? `${detail.project.code} · ${detail.project.name}` : "非项目费用" }}</dd></div>
              <div><dt>申请金额</dt><dd class="jg-money">{{ displayExpenseAmount(detail.requestedAmountYuan, detail.requestedAmountCents) }}</dd></div>
            </dl>
          </section>

          <section
            v-if="actionPage === 'review'"
            class="expense-review-evidence jg-surface-panel"
            aria-label="审批核对资料"
          >
            <div class="expense-review-evidence__block">
              <h2 class="expense-review-evidence__heading">
                费用事由与主体核对
              </h2>
              <dl class="expense-claim-detail__business-fields">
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
                  <dd>{{ detail.loanExpectedClearanceAt ? detail.loanExpectedClearanceAt.slice(0, 10) : "未填写" }}</dd>
                </div>
                <div v-if="detail.claimType === 'incidental_expense'">
                  <dt>零星费用分类</dt>
                  <dd>{{ incidentalExpenseCategoryLabel(detail.incidentalExpenseCategory) }}</dd>
                </div>
                <div class="expense-claim-detail__wide-field">
                  <dt>事由</dt>
                  <dd class="expense-claim-detail__reason">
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

          <section
            v-if="actionPage === 'edit-draft'"
            class="expense-action-form jg-surface-panel"
          >
            <t-alert
              v-if="!detail.canEditReturnedDraft"
              theme="warning"
              message="当前费用申请状态已变化或无权修改草稿，请返回费用详情核对。"
            />
            <div
              v-else
              class="expense-claim-detail__review-form"
            >
              <ApprovalRejectionBanner
                business-type="expense_claim"
                :business-id="detail.id"
                :active="detail.status === 'draft' || detail.status === 'rejected'"
                :rejection="detail.latestRejection ?? null"
              />
              <t-alert
                v-if="draftWriteError"
                theme="error"
                :message="draftWriteError"
              />
              <t-form label-align="top">
                <t-form-item
                  label="费用事由"
                  required-mark
                >
                  <t-textarea
                    v-model="draftForm.reason"
                    placeholder="请填写费用事由"
                    :disabled="submitting"
                  />
                </t-form-item>
                <t-form-item
                  v-if="detail.claimType === 'reimbursement' && !detail.actualPurchaseBatchId"
                  label="关联原采购申请（同项目同类型内增删）"
                >
                  <LinkedProcurementMultiSelect
                    v-model="draftForm.linkedProcurementKeys"
                    :options="draftSelectableProcurements"
                    :loading="draftSelectableProcurementsLoading"
                    :disabled="submitting"
                    :locked-kind="detail.linkedProcurementKind ?? null"
                    :locked-scope="detail.projectId ? 'project' : 'company_daily'"
                    :locked-project-id="detail.projectId ?? null"
                    placeholder="可在本项目同类型范围内增删关联采购单；移除后该采购单将立即可供其他报销单关联"
                  />
                  <t-alert
                    v-if="draftSelectableProcurementsError"
                    theme="warning"
                    :message="draftSelectableProcurementsError"
                  />
                  <t-alert
                    v-else-if="draftProcurementLinksChanged"
                    theme="info"
                    message="关联采购单已变更：移除的采购单将在保存后自动释放；重新提交审批时将按变更后的关联范围确认审批流。"
                  />
                </t-form-item>
                <div class="jg-form-grid--2">
                  <t-form-item
                    v-if="detail.claimType !== 'loan'"
                    :label="detail.projectId ? '拟付款主体' : '承担与付款主体'"
                  >
                    <t-select
                      v-model="draftForm.paymentSubjectChoice"
                      :options="paymentSubjectAdjustOptions"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item
                    v-if="showDraftCostBearingField"
                    label="成本归属"
                  >
                    <t-select
                      v-model="draftForm.costBearingCompany"
                      :options="returnedBearingOptions"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item
                    v-if="detail.claimType === 'incidental_expense' || detail.claimType === 'loan'"
                    label="申请金额"
                    required-mark
                  >
                    <t-input
                      v-model="draftForm.amountYuan"
                      inputmode="decimal"
                      placeholder="请填写申请金额"
                      suffix="元"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item
                    v-if="detail.claimType === 'loan'"
                    label="放款渠道"
                    required-mark
                  >
                    <t-radio-group
                      v-model="draftForm.loanFundingChannel"
                      :disabled="submitting"
                    >
                      <t-radio value="public_cash">
                        现金（综合部主管现金放款）
                      </t-radio>
                      <t-radio value="company">
                        公司（财务/出纳公司放款）
                      </t-radio>
                    </t-radio-group>
                  </t-form-item>
                  <t-form-item
                    v-if="detail.claimType === 'incidental_expense' && !detail.generalProcurement && !detail.actualPurchaseBatchId"
                    label="费用分类"
                    required-mark
                  >
                    <t-select
                      v-model="draftForm.incidentalExpenseCategory"
                      :options="standaloneIncidentalCategoryOptions"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item
                    v-if="detail.claimType === 'loan'"
                    label="预计清账日期（选填）"
                  >
                    <t-input
                      v-model="draftForm.loanExpectedClearanceOn"
                      type="date"
                      :disabled="submitting"
                    />
                  </t-form-item>
                </div>
                <div class="jg-form-grid--2">
                  <t-form-item label="收款方式">
                    <t-select
                      v-model="draftForm.paymentMethod"
                      :options="[{ label: '银行转账', value: 'bank_transfer' }, { label: '现金', value: 'cash' }]"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item
                    label="收款对象"
                    :required-mark="detail.claimType === 'incidental_expense'"
                  >
                    <t-input
                      v-model="draftForm.payeeName"
                      placeholder="填写收款个人或单位名称"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item label="收款户名">
                    <t-input
                      v-model="draftForm.payeeAccountName"
                      placeholder="银行卡户名或对公户名"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item label="开户行">
                    <t-input
                      v-model="draftForm.payeeBankName"
                      placeholder="例如：中国工商银行贵阳某支行"
                      :disabled="submitting"
                    />
                  </t-form-item>
                  <t-form-item label="收款银行账号">
                    <t-input
                      v-model="draftForm.payeeBankAccount"
                      placeholder="填写完整银行卡号或对公账号"
                      :disabled="submitting"
                    />
                  </t-form-item>
                </div>
              </t-form>
              <ExpenseClaimLineEditor
                v-if="detail.claimType === 'reimbursement' && detail.returnedDraftEntryDefinition"
                v-model="draftForm.lines"
                :definition="detail.returnedDraftEntryDefinition"
                :readonly="submitting"
                amount-derived-from-lines
              />
            </div>
          </section>

          <section
            v-else-if="actionPage === 'review'"
            class="expense-action-form jg-surface-panel"
          >
            <t-alert
              v-if="!detail.approval?.canReview"
              theme="warning"
              :message="detail.approval?.reviewBlockedReason || '当前费用申请审批状态已变化或您暂无待办理职责，请返回费用详情核对。'"
            />
            <div
              v-else
              class="expense-claim-detail__review-form"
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
                    v-model="selectedApprovalDutyIndex"
                    aria-label="审批职责"
                    placeholder="请选择本次办理的职责"
                    :options="(approvalDuties ?? []).map(duty => ({ value: duty.index, label: duty.name }))"
                    :disabled="reviewing || !detail.approval?.canReview || detail.approval.approvalInstanceId !== reviewTarget.approvalInstanceId"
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
                    v-model="reviewForm.decision"
                    :disabled="reviewing"
                  >
                    <t-radio value="approve">
                      批准
                    </t-radio>
                    <t-radio value="reject">
                      {{ reviewTarget?.parallel ? "驳回（退回修改）" : "驳回" }}
                    </t-radio>
                  </t-radio-group>
                </t-form-item>
                <t-form-item :label="reviewForm.decision === 'reject' ? '驳回意见' : '审批意见（选填）'">
                  <t-textarea
                    v-model="reviewForm.comment"
                    :placeholder="reviewForm.decision === 'reject' ? '请填写驳回意见' : '审批意见（选填）'"
                  />
                </t-form-item>
              </t-form>
              <ApprovalSelfReviewFields
                v-model:self-review-reason="reviewForm.selfReviewReason"
                v-model:confirmation-password="reviewForm.confirmationPassword"
                :required="detail.approval?.requiresSelfReviewConfirmation === true"
              />
            </div>
          </section>

          <section
            v-else-if="actionPage === 'adjust-payment-subject'"
            class="expense-action-form jg-surface-panel"
          >
            <t-alert
              v-if="!detail.paymentSubjectPermissions.canAdjust"
              theme="warning"
              message="当前费用申请不可调整实际付款主体或您暂无权限，请返回费用详情核对。"
            />
            <div
              v-else
              class="expense-claim-detail__review-form"
            >
              <t-alert
                v-if="actionError"
                theme="error"
                :message="actionError"
              />
              <t-alert
                theme="warning"
                message="仅在已批待付款且尚未实际出款前调整；支持改为主体公司、公共现金或待付款时确定，系统会冻结调整前后主体、原因、岗位与时间。"
              />
              <t-form label-align="top">
                <t-form-item
                  label="拟付款主体"
                  required-mark
                >
                  <t-select
                    v-model="paymentSubjectForm.choice"
                    placeholder="请选择主体公司、公共现金或待付款时确定"
                    :options="paymentSubjectAdjustOptions"
                  />
                </t-form-item>
                <t-form-item
                  v-if="detail.projectId && !isProjectBorneClaim"
                  label="项目成本归属修正"
                >
                  <t-checkbox v-model="paymentSubjectForm.costBearingToProject">
                    同步将成本归属调整为「归属本项目」（不再挂在原单一公司账下）
                  </t-checkbox>
                </t-form-item>
                <t-form-item
                  label="调整原因"
                  required-mark
                >
                  <t-textarea
                    v-model="paymentSubjectForm.reason"
                    placeholder="请说明调整付款主体或成本归属的原因"
                  />
                </t-form-item>
              </t-form>
            </div>
          </section>

          <section
            v-else-if="actionPage === 'record-payment'"
            class="expense-action-form jg-surface-panel"
          >
            <t-alert
              v-if="!canOpenPayment"
              theme="warning"
              message="当前费用申请不可登记实际付款或您暂无办理权限，请返回费用详情核对。"
            />
            <t-form
              v-else
              label-align="top"
              :colon="false"
              class="expense-claim-detail__review-form expense-payment-workbench__form-body"
            >
              <t-alert
                v-if="actionError"
                theme="error"
                :message="actionError"
                close
                @close="actionError = ''"
              />
              <t-alert
                theme="warning"
                :message="`${isPublicCashPaymentContext ? '仅登记本次真实公共现金实付' : '仅登记本次真实公司补付'}；当前剩余待付 ${amount(String(BigInt(detail.companyPayableAmountCents) - BigInt(detail.fundedAmountCents)))}`"
              />
              <t-alert
                v-if="frozenPayment"
                theme="warning"
                message="原款项尚未确认。请核对后使用原付款凭证继续，不会重新上传或另起一笔。"
              />
              <div
                v-if="detail.payeeNameSnapshot || detail.payeeAccountNameSnapshot || detail.payeeBankNameSnapshot || detail.payeeBankAccountSnapshot"
                class="expense-claim-detail__payee-strip"
              >
                <dl class="expense-payment-workbench__meta-list">
                  <div><dt>收款方式</dt><dd>{{ formatPaymentMethodLabel(detail.paymentMethod) }}</dd></div>
                  <div><dt>收款对象</dt><dd>{{ detail.payeeNameSnapshot ?? "未填写" }}</dd></div>
                  <div v-if="detail.payeeAccountNameSnapshot"><dt>收款户名</dt><dd>{{ detail.payeeAccountNameSnapshot }}</dd></div>
                  <div v-if="detail.payeeBankNameSnapshot"><dt>开户行</dt><dd>{{ detail.payeeBankNameSnapshot }}</dd></div>
                  <div v-if="detail.payeeBankAccountSnapshot">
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
                </dl>
              </div>
              <div class="expense-payment-workbench__form-fields">
                <t-form-item
                  label="本次补付金额（元）"
                  required-mark
                >
                  <YuanMoneyInput
                    v-model="paymentForm.amountCents"
                    :disabled="!!frozenPayment"
                    placeholder="例如 1250"
                  />
                </t-form-item>
                <t-form-item
                  label="付款日期"
                  required-mark
                >
                  <t-input
                    v-model="paymentForm.paidAt"
                    :disabled="!!frozenPayment"
                    placeholder="YYYY-MM-DD"
                  />
                </t-form-item>
                <t-form-item
                  label="付款方式"
                  required-mark
                >
                  <t-input
                    v-model="paymentForm.paymentMethod"
                    :disabled="!!frozenPayment"
                    placeholder="例如：银行转账"
                  />
                </t-form-item>
              </div>
              <t-checkbox
                v-if="canReadFunding && (detail.claimType === 'reimbursement' || detail.claimType === 'incidental_expense') && !frozenPayment && !cashOnly"
                v-model="registeredFundingMode"
                @change="registeredFundingMode && loadFundingAccounts()"
              >
                {{ detail.fundsPermissions?.canRecordPublicCashPayment ? "确认使用已登记账户和资金来源" : "确认使用已登记公司账户和资金来源" }}
              </t-checkbox>
              <div
                v-if="registeredFundingMode && !frozenPayment"
                class="expense-payment-workbench__section"
              >
                <t-alert
                  v-if="fundingError"
                  theme="error"
                  :message="fundingError"
                />
                <div class="expense-payment-workbench__form-row jg-form-grid--2">
                  <t-form-item
                    label="实际付款账户"
                    required-mark
                  >
                    <t-select
                      v-model="fundingScopeKey"
                      :loading="fundingLoading"
                      :options="payerAccounts.map(account => ({ value: account.scopeKey, label: formatPayerAccountOptionLabel(account) }))"
                      placeholder="请选择实际付款的已登记账户"
                      aria-label="实际付款账户"
                    />
                  </t-form-item>
                  <template v-if="payer && fundingOpeningTreatment === 'not_included'">
                    <label
                      v-for="source in fundingSources"
                      :key="source.id"
                      class="expense-payment-workbench__field"
                    >
                      <span class="jg-field-label">{{ fundingSourceLabel(source) }} · 可用 ¥{{ source.amountYuan }}</span>
                      <YuanMoneyInput v-model="fundingAllocations[source.id!]" />
                    </label>
                  </template>
                </div>
                <OperationalPaymentOpeningFieldset
                  v-if="payer"
                  v-model:opening-treatment="fundingOpeningTreatment"
                  v-model:opening-reason="fundingOpeningReason"
                  v-model:opening-evidence="fundingOpeningEvidence"
                  :as-of-date="payer.asOfDate"
                  :balance-yuan="payer.balanceYuan"
                  :paid-at="paymentForm.paidAt"
                  :has-eligible-sources="fundingSources.length > 0"
                  action-label="付款"
                />
                <t-alert
                  v-if="!fundingLoading && !payerAccounts.length"
                  theme="warning"
                  :message="emptyFundingAccountsHint"
                />
                <template v-if="payer?.kind === 'public_cash' && fundingOpeningTreatment === 'not_included' && detail.cashCostAllocationOptions?.length">
                  <p class="expense-payment-workbench__muted-note">可填写本次实际支付对应的原费用，有待核对的金额可以留空。</p>
                  <div class="expense-payment-workbench__form-row jg-form-grid--2">
                    <label
                      v-for="line in detail.cashCostAllocationOptions"
                      :key="line.costImpactId"
                      class="expense-payment-workbench__field"
                    >
                      <span class="jg-field-label">{{ line.lineNumber ? `第 ${line.lineNumber} 行 · ` : '' }}{{ line.description || '原确认费用' }} · 可分摊 ¥{{ centsTextToYuanText(line.availableAmountCents) }}</span>
                      <YuanMoneyInput v-model="cashCostAllocations[line.costImpactId]" />
                    </label>
                  </div>
                </template>
              </div>
              <div class="expense-payment-workbench__section expense-payment-workbench__form-row expense-payment-workbench__form-row--top jg-form-grid--2">
                <t-form-item
                  v-if="!frozenPayment"
                  label="付款凭证"
                  required-mark
                >
                  <div class="expense-payment-workbench__upload-well">
                    <t-upload
                      v-model="paymentVoucherFiles"
                      theme="file"
                      :auto-upload="false"
                      :max="1"
                      :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
                      :tips="`付款凭证：${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptText}`"
                    />
                  </div>
                </t-form-item>
                <div class="expense-payment-workbench__confirm-column">
                  <t-form-item label="备注（可选）">
                    <t-textarea
                      v-model="paymentForm.note"
                      :disabled="!!frozenPayment"
                      placeholder="可补充转账说明或回单编号"
                    />
                  </t-form-item>
                  <t-form-item
                    label="当前登录密码"
                    required-mark
                  >
                    <t-input
                      v-model="paymentForm.confirmationPassword"
                      type="password"
                      placeholder="用于确认本次实际付款"
                    />
                  </t-form-item>
                </div>
              </div>
            </t-form>
          </section>

          <template #footer>
            <t-button
              variant="outline"
              :disabled="actionPageBusy"
              @click="returnToDetail"
            >
              取消并返回
            </t-button>
            <t-button
              v-if="actionPage === 'edit-draft' && detail.canEditReturnedDraft"
              theme="primary"
              :loading="submitting"
              @click="saveReturnedDraft"
            >
              保存修改
            </t-button>
            <template v-else-if="actionPage === 'review' && detail.approval?.canReview">
              <t-button
                v-if="reviewTarget?.parallel"
                theme="primary"
                :disabled="!canSubmitReview"
                :loading="reviewing"
                @click="reviewConfirmVisible = true"
              >
                提交办理
              </t-button>
              <t-popconfirm
                v-else
                content="确认办理当前审批？"
                confirm-btn="确认办理"
                :disabled="!canSubmitReview || reviewing"
                @confirm="review"
              >
                <t-button
                  theme="primary"
                  :disabled="!canSubmitReview"
                  :loading="reviewing"
                >
                  提交办理
                </t-button>
              </t-popconfirm>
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
              {{ frozenPayment ? "继续核对原付款" : "确认登记" }}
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
          :owner="detail.handledByNameSnapshot"
          :current-node="detail.approval?.currentNodeName ?? (detail.latestRejection ? `${detail.latestRejection.nodeName}·${detail.latestRejection.actorName}已驳回` : detail.status === 'draft' ? '待提交' : '流程已结束')"
          :next-step="detail.status === 'draft' ? (detail.latestRejection ? '修改并重新提交' : '经办人提交') : ''"
          :requested-amount="displayExpenseAmount(detail.requestedAmountYuan, detail.requestedAmountCents)"
        >
          <template #actions>
            <t-button
              v-if="canOpenPayment"
              theme="primary"
              @click="openPayment"
            >
              {{ paymentActionLabel }}
            </t-button>
            <ExpenseClaimLoanFundsPanel
              v-if="detail.claimType === 'loan'"
              :detail="detail"
              mode="actions"
              :auto-open-disburse="route.query.openPayment === '1'"
              @updated="loadDetail"
            />
            <ApprovalDocumentDownload
              business-type="expense_claim"
              :business-id="detail.id"
              :approval-instance-id="detail.approvalInstanceId ?? detail.approval?.approvalInstanceId"
              :refresh-key="detail.status"
            />
            <t-button
              v-if="detail.canWithdrawApproval && detail.approval?.approvalInstanceId"
              variant="outline"
              :disabled="submitting"
              @click="openWithdrawal"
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
                theme="primary"
                :loading="submitting"
                :disabled="attachmentUploading"
              >
                {{ detail.submittedAt ? "重新提交审批" : "提交审批" }}
              </t-button>
            </t-popconfirm>
            <t-button
              v-if="detail.approval?.canReview"
              theme="primary"
              @click="openReview"
            >
              办理审批
            </t-button>
            <t-button
              v-if="detail.claimType === 'reimbursement' && detail.fundsPermissions?.canGenerateFinalPaymentPdf && !detail.finalPaymentPdf"
              theme="primary"
              variant="outline"
              :loading="finalPdfGenerating"
              @click="generateFinalPdf"
            >
              生成付讫归档 PDF
            </t-button>
          </template>
        </JgDetailHeader>
        <JgContinuousApprovalBar
          v-if="!workbenchAction && !actionPage"
          :completed-signal="continuousApprovalSignal"
        />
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
          v-if="!workbenchAction && !actionPage && (detail.status === 'voided' || detail.status === 'withdrawn')"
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
          v-model:visible="withdrawalVisible"
          header="撤回费用审批"
          :confirm-btn="{ content: '确认撤回', loading: submitting }"
          :cancel-btn="{ content: '继续审批', disabled: submitting }"
          :close-btn="!submitting"
          :close-on-overlay-click="false"
          :close-on-esc-keydown="!submitting"
          @confirm="withdrawApproval"
        >
          <p>撤回后申请返回草稿。再次提交时，所有岗位都需要重新办理。</p>
          <t-alert
            v-if="draftWriteError"
            theme="error"
            :message="draftWriteError"
          />
        </t-dialog>
        <t-dialog
          v-if="!workbenchAction && !actionPage"
          v-model:visible="abandonVisible"
          header="放弃费用申请（移出主台账）"
          :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: submitting }"
          :cancel-btn="{ content: '暂不放弃', disabled: submitting }"
          :close-btn="!submitting"
          :close-on-overlay-click="false"
          :close-on-esc-keydown="!submitting"
          @confirm="confirmAbandonClaim"
        >
          <p>放弃后，本单据将移出主台账与首页待办，原审批留痕仍可在台账「已结束」视图按权限查看。</p>
          <t-textarea
            v-model="abandonReason"
            placeholder="请填写放弃原因（必填）"
            :maxlength="500"
            :autosize="{ minRows: 3, maxRows: 5 }"
          />
          <t-alert
            v-if="abandonError"
            theme="error"
            :message="abandonError"
          />
        </t-dialog>
        <t-dialog
          v-if="!workbenchAction"
          v-model:visible="reviewConfirmVisible"
          header="确认费用审批"
          :body="selectedApprovalDuty
            ? reviewForm.decision === 'reject' ? '确认驳回并退回草稿供经办人修改？' : `确认办理“${selectedApprovalDuty.name}”职责？`
            : '所选审批职责已变化，请重新选择'"
          :confirm-btn="{ content: '确认办理', disabled: !canSubmitReview, loading: reviewing }"
          :close-btn="!reviewing"
          :close-on-overlay-click="false"
          :close-on-esc-keydown="!reviewing"
          @confirm="review"
        />
        <t-dialog
          v-if="!workbenchAction"
          v-model:visible="paymentSubjectConfirmVisible"
          header="确认写入实际付款主体调整"
          :close-on-overlay-click="false"
          :confirm-btn="{ content: '确认写入', loading: paymentSubjectAdjusting }"
          @confirm="adjustPaymentSubject"
        >
          调整将写入调整前后主体、原因、岗位与时间审计记录，但不会执行实际付款。确认继续？
        </t-dialog>
        <t-dialog
          v-if="workbenchAction !== 'record'"
          v-model:visible="paymentConfirmVisible"
          :header="frozenPayment ? '确认核对原付款' : detail.claimType === 'reimbursement' ? (isPublicCashPaymentContext ? '确认登记公共现金实付' : '确认登记公司补付') : '确认登记实际付款'"
          :close-on-overlay-click="false"
          :confirm-btn="{ content: '确认写入', loading: paymentSubmitting }"
          @confirm="recordPayment"
        >
          <t-alert
            v-if="workbenchAction && actionError"
            theme="error"
            :message="actionError"
          />
          登记将写入实际付款金额、日期、方式和凭证审计事实；请确认已核对付款主体与凭证。
        </t-dialog>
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
              theme="danger"
              size="small"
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
                <dd>{{ detail.loanExpectedClearanceAt ? detail.loanExpectedClearanceAt.slice(0, 10) : "未填写" }}</dd>
              </div>
              <div v-if="detail.claimType === 'incidental_expense'">
                <dt>零星费用分类</dt>
                <dd>{{ incidentalExpenseCategoryLabel(detail.incidentalExpenseCategory) }}</dd>
              </div>
              <div>
                <dt>报销人 / 借款人</dt>
                <dd>
                  {{ detail.applicantNameSnapshot }}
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
              <div
                v-if="detail.sourcePurchase"
                class="expense-claim-detail__wide-field"
              >
                <dt>原采购来源</dt>
                <dd class="expense-claim-detail__source-purchase">
                  <JgBusinessRecordLink
                    v-if="detail.sourcePurchase.procurementCode"
                    :business-type="detail.sourcePurchase.kind === 'general' ? 'general_procurement' : 'spot_procurement'"
                    :record-id="detail.sourcePurchase.procurementId"
                    :label="detail.sourcePurchase.procurementCode"
                    mono
                    :new-tab="true"
                  />
                  <span v-else>原采购编号待核对</span>
                  <span>供应商：{{ detail.sourcePurchase.supplierName }}</span>
                  <span>原采购类别：{{ detail.sourcePurchase.categoryLabel ?? '待核对' }}</span>
                  <span>批次金额：{{ amount(detail.sourcePurchase.effectiveTotalAmountCents) }}</span>
                  <span>批次成本：{{ detail.sourcePurchase.costConfirmed ? '已确认（只计一次）' : '尚未确认' }}</span>
                  <span v-if="detail.sourcePurchase.attachments.length">
                    原采购附件：
                    <template
                      v-for="attachment in detail.sourcePurchase.attachments"
                      :key="attachment.fileId"
                    >
                      {{ attachment.fileName }}（{{ attachment.fileStatus === 'active' ? '可查阅' : '文件待核对' }}）
                    </template>
                  </span>
                  <span v-else>原采购附件：未上传</span>
                  <small>垫付报销只清偿员工垫付部分，不重复计采购成本。</small>
                </dd>
              </div>
              <div>
                <dt>收款方式</dt>
                <dd>{{ formatPaymentMethodLabel(detail.paymentMethod) }}</dd>
              </div>
              <div v-if="detail.payeeNameSnapshot">
                <dt>收款对象</dt>
                <dd>{{ detail.payeeNameSnapshot }}</dd>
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
                <dd class="expense-claim-detail__reason">{{ detail.reason }}</dd>
              </div>
            </dl>
          </t-card>

          <LinkedProcurementsSummaryCard
            v-if="detail.linkedProcurements?.length"
            :items="detail.linkedProcurements"
          />

          <t-card
            v-if="detail.claimType === 'reimbursement' && detail.lines.length"
            :title="`费用明细（${detail.lines.length} 项）`"
            class="jg-table-region jg-table-region--wide"
            :bordered="true"
          >
            <ExpenseClaimLinesCards
              :lines="detail.lines"
              mobile-aria-label="费用明细概览"
            />
          </t-card>

          <t-card
            :title="`附件与凭证（${activeAttachmentCount} 份）`"
            class="expense-claim-detail__attachment-panel"
            :bordered="true"
          >
            <div class="expense-claim-detail__attachments">
              <ExpenseClaimAttachmentUploader
                v-if="canManageAttachments"
                v-model:category="attachmentCategory"
                v-model:expense-category="attachmentExpenseCategory"
                :uploading="attachmentUploading"
                :upload-progress="attachmentUploadProgress"
                :failed-files="failedAttachmentFiles"
                :is-draft="detail.status === 'draft'"
                @select-files="(files) => uploadAttachments(files)"
                @retry-failed="retryFailedAttachments"
                @clear-failed="clearFailedAttachments"
              />
              <ExpenseClaimAttachmentGallery
                :attachments="detail.attachments"
                :can-remove-draft="detail.status === 'draft'"
                :busy="attachmentUploading"
                :empty-message="canManageAttachments ? '暂未上传附件，点击上方按钮选择照片或 PDF 后将自动上传并直接展示在此处。' : '当前费用申请未上传附件凭证。'"
                @remove="removeAttachment"
              />
            </div>
          </t-card>
        </div>
        <t-card
          v-else-if="!workbenchAction && !actionPage && tab === 'lines'"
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
          v-else-if="!workbenchAction && !actionPage && tab === 'attachments'"
          class="expense-claim-detail__attachment-panel"
          :bordered="true"
        >
          <div class="expense-claim-detail__attachments">
            <t-alert
              theme="info"
              message="附件属于整张费用申请。选完文件即自动上传并直接展示；草稿阶段可移除，提交后审批稿冻结，后续追加将以新版本留痕。"
            />
            <ExpenseClaimAttachmentUploader
              v-if="canManageAttachments"
              v-model:category="attachmentCategory"
              v-model:expense-category="attachmentExpenseCategory"
              :uploading="attachmentUploading"
              :upload-progress="attachmentUploadProgress"
              :failed-files="failedAttachmentFiles"
              :is-draft="detail.status === 'draft'"
              @select-files="(files) => uploadAttachments(files)"
              @retry-failed="retryFailedAttachments"
              @clear-failed="clearFailedAttachments"
            />
            <ExpenseClaimAttachmentGallery
              :attachments="detail.attachments"
              :can-remove-draft="detail.status === 'draft'"
              :busy="attachmentUploading"
              :empty-message="canManageAttachments ? '暂未上传附件，点击上方按钮选择照片或 PDF 后将自动上传并直接展示在此处。' : '当前费用申请未上传附件凭证。'"
              @remove="removeAttachment"
            />
          </div>
        </t-card>
        <ExpenseClaimSubmissionHistory
          v-else-if="!workbenchAction && !actionPage && tab === 'history'"
          :snapshots="detail.entrySnapshots ?? []"
        />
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
          />
        </t-card>
      </template>
    </JgResultState>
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
      v-if="!workbenchAction && !actionPage"
      id="expense-claim-progress"
      business-type="expense_claim"
      :business-id="detail?.id"
      :refresh-key="JSON.stringify(detail)"
    />
    <t-dialog
      v-model:visible="leaveActionConfirmVisible"
      header="离开当前办理页面"
      body="当前表单有尚未提交的填写内容，离开后将丢失本次输入。确定离开吗？"
      :confirm-btn="{ content: '确认离开', theme: 'primary' }"
      cancel-btn="继续办理"
      :close-on-overlay-click="false"
      @confirm="confirmLeaveActionPage"
      @cancel="cancelLeaveActionPage"
      @close="cancelLeaveActionPage"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail?.approval?.canReview && !workbenchAction && actionPage !== 'review')"
      summary-label="费用与报销审批办理"
      primary-label="办理审批"
      :show-secondary="false"
      @primary="openReview"
    />
  </JgApprovalDetailShell>
</template>

<style scoped>
.expense-payment-workbench__shell,
.expense-payment-workbench__main {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}
.expense-payment-workbench {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}
.expense-payment-workbench__banner {
  padding: var(--jg-space-lg-plus);
}
.expense-payment-workbench__title-block {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}
.expense-payment-workbench__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm-plus);
}
.expense-payment-workbench__overview {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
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
  gap: 2px;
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
  gap: 2px;
}
.expense-payment-workbench__hero-metric span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.expense-payment-workbench__hero-metric strong {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-hero-amount);
  line-height: 1.2;
  font-weight: var(--jg-font-weight-bold);
}
.expense-payment-workbench__hero-sub {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.expense-payment-workbench__section {
  display: grid;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.expense-payment-workbench__field {
  display: grid;
  gap: 0;
  align-content: start;
  min-width: 0;
}
.expense-payment-workbench__form-body :deep(.t-form__item) {
  margin-bottom: 0;
}
.expense-payment-workbench__form-body :deep(.t-form__label) {
  padding-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: 13px;
  font-weight: var(--jg-font-weight-medium);
}
.expense-payment-workbench__upload-well {
  width: 100%;
  box-sizing: border-box;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.expense-payment-workbench__muted-note {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.expense-payment-workbench__empty {
  margin: 0;
  padding: var(--jg-space-xl) 0 var(--jg-space-md);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-table-secondary);
}
.expense-payment-workbench__confirm-column {
  display: grid;
  gap: var(--jg-space-md);
  align-content: start;
  min-width: 0;
}
.expense-payment-workbench__document {
  padding: var(--jg-space-lg);
}
.expense-payment-workbench__records li.is-active {
  padding-inline: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-brand-soft);
}
@container jg-page (max-width: 640px) {
  .expense-payment-workbench__hero-amounts,
  .expense-payment-workbench__hero-metric {
    justify-items: start;
  }
}
.expense-payment-workbench__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}
.expense-payment-workbench__header p,
.expense-payment-workbench__header h1 { margin: 0; }
.expense-payment-workbench h2,
.expense-payment-workbench__form h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.expense-payment-workbench__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(132px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  overflow-wrap: anywhere;
}
.expense-payment-workbench__facts dt,
.expense-payment-workbench__voucher > span,
.expense-payment-workbench__header p {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.expense-payment-workbench__facts dd { margin: 0; }
.expense-payment-workbench__summary > div,
.expense-payment-workbench__form,
.expense-payment-workbench__history {
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}
.expense-payment-workbench__summary dd {
  margin-top: var(--jg-space-xs);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.expense-payment-workbench__form {
  display: grid;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg-plus);
  min-width: 0;
}
.expense-payment-workbench__history {
  padding: var(--jg-space-lg-plus);
}
.expense-payment-workbench__form-body,
.expense-payment-workbench__voucher { display: grid; gap: var(--jg-space-md); min-width: 0; }
.expense-payment-workbench__form-fields { display: contents; }
.expense-payment-workbench__form-body .expense-payment-workbench__form-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-md);
}
.expense-payment-workbench__form-row {
  align-items: start;
}
.expense-payment-workbench__form-row--top {
  align-items: start;
}
.expense-payment-workbench__form-body :deep(.t-select),
.expense-payment-workbench__form-body :deep(.t-input__wrap),
.expense-payment-workbench__form-body :deep(.t-upload) { width: 100%; min-width: 0; }
.expense-payment-workbench__form-body > p { margin: 0; }
:deep(.expense-payment-workbench__form-actions) {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.expense-payment-workbench__header a, .expense-claim-detail > .jg-responsive-actions > a { color: var(--jg-color-brand); }
.expense-payment-workbench__preview { min-width: 0; scroll-margin-block-start: var(--jg-space-md); }
.expense-payment-workbench__records { margin: 0; padding: 0; list-style: none; }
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

@container jg-page (max-width: 840px) {
  .expense-claim-detail__business-fields,
  .expense-claim-detail__header :deep(.business-detail-header__facts) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .expense-claim-detail__header :deep(.business-detail-header__main) {
    width: 100%;
  }

  .expense-claim-detail__header :deep(.business-detail-header__facts) {
    display: grid;
    gap: var(--jg-space-md);
  }

  .expense-claim-detail__header :deep(.business-detail-header__facts div) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}
.expense-claim-detail__attachments { display: grid; gap: var(--jg-space-md); min-width: 0; }
.expense-claim-detail__overview-stack { display: grid; gap: var(--jg-space-lg); min-width: 0; }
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
.expense-claim-detail__review-form { display: grid; gap: var(--jg-space-md); }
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
@media (max-width: 720px) {
  .expense-action-context,
  .expense-action-form,
  .expense-review-evidence {
    padding: var(--jg-space-lg);
  }
}
.expense-claim-detail__source-purchase { display: grid; gap: var(--jg-space-xs); }
.expense-claim-detail__source-purchase small { color: var(--jg-color-text-tertiary); }
.expense-claim-detail__payment-subject { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
.expense-claim-detail__repayment-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
.expense-claim-detail__bank-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
.expense-claim-detail__payee-strip {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-md);
  background: var(--jg-color-bg-muted);
}
</style>
