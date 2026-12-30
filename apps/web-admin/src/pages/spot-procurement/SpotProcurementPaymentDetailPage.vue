<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import { toastWarning } from "../../lib/feedback-toast";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { resolveInlineApprovalReturnDecision } from "../../lib/approval-return-decision";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import { formatBeijingDate } from "../../lib/date-display";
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
import OperationalPaymentOpeningFieldset from "../../components/OperationalPaymentOpeningFieldset.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import JgVoidRemainingAfterPayField from "../../components/JgVoidRemainingAfterPayField.vue";
import {
  abandonSpotProcurementPaymentDraft,
  executeSpotProcurementInvoiceAppend,
  executeSpotProcurementPaymentReviewAction,
  fetchSpotProcurementPaymentDetail,
  fetchSpotProcurementPayments,
  invalidateSpotProcurementPaymentInvoice,
  prepareSpotProcurementPaymentReviewAction,
  recordSpotProcurementPaymentExecution,
  voidSpotProcurementPaymentRemaining,
  submitSpotProcurementPayment,
  recordSpotProcurementRefundForPayment,
  uploadSpotPaymentInvoiceFile,
  uploadSpotProcurementRefundVoucherForPayment,
  uploadSpotProcurementExecutionVoucherFile,
  uploadSpotProcurementPaymentDraftFile,
  updateSpotProcurementPaymentDraft,
  updateSpotProcurementPaymentPayer,
  voidSpotProcurementPayment,
  withdrawSpotProcurementPayment,
  SpotProcurementApiError,
  type SpotPaymentPayerAccountKind,
  type SpotProcurementPaymentDetailReadModel,
  type SpotProcurementPaymentExecutionReadModel,
  type SpotRegisteredFundingInput,
  type SpotProcurementPaymentMethod,
  type PrepareSpotProcurementPaymentReviewActionResult,
  type SpotProcurementPaymentReviewActionContext,
} from "../../api/spot-procurement.api";
import {
  fetchActiveCompanyEntities,
  type CompanyEntityModel
} from "../../api/company-entity.api";
import { fetchFundAccounts, type FundAccount } from "../../api/fund-account.api";
import {
  downloadApprovalForm,
  downloadPrivateFileByTicket as downloadInlinePreviewBlob
} from "../../api/core-flow-read.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import { useAuthStore } from "../../auth/auth.store";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../components/jg-status-tag.config";
import EvidenceFileCards from "../../components/EvidenceFileCards.vue";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { centsTextToInputYuanText, centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../lib/money";
import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";
import PaymentCompositionCard from "./components/PaymentCompositionCard.vue";
import PaymentApplicationStepper, {
  type PaymentApplicationDraft
} from "./components/PaymentApplicationStepper.vue";
import PaymentExecutionDrawer, {
  type PaymentExecutionLockedAttempt,
  type PaymentExecutionSubmitPayload
} from "./components/PaymentExecutionDrawer.vue";
import {
  firstIncompletePaymentStep,
  resolveSpotPaymentMerchantPayee,
  resolveSpotPaymentDetailTab,
  spotPaymentApprovalStatusSemantic,
  spotPaymentDetailTabs,
  type SpotPaymentDetailTab
} from "./spot-payment-detail.config";
import { spotPaymentStatusSemantic } from "./spot-payment-workbench.config";
import {
  prepareSpotPaymentDraft,
  prepareSpotRefundWithUpload,
  prepareSpotExecutionWithUploads,
  prepareSpotPaymentDraftWithUploads
} from "./spot-procurement-write-validation";
import {
  clearSpotPaymentLocalDraft,
  readSpotPaymentLocalDraft,
  writeSpotPaymentLocalDraft
} from "./spot-payment-local-draft";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import FundSourceAutoPoolFieldset from "../../components/FundSourceAutoPoolFieldset.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import {
  canActorExecuteCompanyAccount,
  canExecuteFundAccount,
  isFinanceAccountantOnly,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";

type ConfirmationKind = "withdraw" | "void" | "download" | "abandon_payment_draft";
interface ExecutionAttempt {
  amountYuan: string;
  paidAtInput: string;
  idempotencyKey: string;
  amountCents: string;
  paidAt: string;
  paymentMethod: SpotProcurementPaymentMethod;
  paymentChannelId: string;
  voucherFileIds: string[];
  registeredFunding?: SpotRegisteredFundingInput;
  directorProxyReason?: string;
  bankFeeCents?: string;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
  actualPayerName?: string;
}

class StaleApplicationOperationError extends Error {}

const props = defineProps<{ workbenchAction?: "register" | "record" }>();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isMobile = useCompactViewport();

const paymentWorkbenchReturn = computed(() => ({
  path: "/付款工作台",
  query: {
    ...(props.workbenchAction === "record" ? { view: "paid" } : {}),
    project: route.query.project,
    kind: route.query.kind,
    search: route.query.search
  }
}));
const spotProcurementPaymentCapability = ref<SpotProcurementPaymentDetailReadModel | null>(null);
const detail = ref<SpotProcurementPaymentDetailReadModel | null>(null);
const loading = ref(false);
const actionBusy = ref(false);
const loadError = ref("");
const actionMessage = ref("");
const actionState = ref<"success" | "error">("success");
const activeTab = ref<SpotPaymentDetailTab>(resolveSpotPaymentDetailTab(route.query.tab));
const applicationVisible = ref(false);
const directDraftEditVisible = ref(false);
const applicationInitialStep = ref<0 | 1 | 2 | 3>(0);
const payerVisible = ref(false);
const executionVisible = ref(false);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const progressReloadNonce = ref(0);

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifySpotPaymentContinuousApprovalCompleted(
  action: string,
  targetPaymentId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "spot_procurement_payment",
      businessId: targetPaymentId,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkSpotPaymentStolenError(
  error: unknown,
  action: string,
  targetPaymentId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, "付款审批提交失败")
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    action,
    businessType: "spot_procurement_payment",
    businessId: targetPaymentId,
    routeFullPath: route.fullPath
  });
}
const applicationError = ref("");
const applicationLocalDraftNotice = ref("");
const payerError = ref("");
const approvalError = ref("");
const approvalErrorCode = ref<string | null>(null);
const inlineApprovalComment = ref("");
const inlineSelfReviewReason = ref("");
const inlineConfirmationPassword = ref("");
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);
let lastProgressSyncKey = "";

function readStructuredErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

function clearApprovalError() {
  approvalError.value = "";
  approvalErrorCode.value = null;
}

function isApprovalFlowActive(flow: ApprovalProgress): boolean {
  return flow.status === "in_progress" || flow.status === "approval_pending";
}

function handleApprovalProgressLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (
    !flow ||
    props.workbenchAction ||
    !payment.value ||
    !paymentReviewActionEnabled("review_approval") ||
    loading.value ||
    actionBusy.value
  ) {
    return;
  }
  const flowStaleForReview = !isApprovalFlowActive(flow) || !flow.canHandle;
  if (!flowStaleForReview) return;
  const syncKey = `${payment.value.id}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.canHandle}:${flow.updatedAt ?? ""}`;
  if (lastProgressSyncKey === syncKey) return;
  lastProgressSyncKey = syncKey;
  void loadDetail();
}
const executionError = ref("");
const companies = ref<CompanyEntityModel[]>([]);
const historicalMerchants = ref<string[]>([]);
const attachmentFiles = ref<JgUploaderFileItem[]>([]);
const executionAttempt = ref<ExecutionAttempt | null>(null);
const fundingAccounts = ref<FundAccount[]>([]);
const fundingLoading = ref(false);
const fundingError = ref("");
const fundingScopeKey = ref("");
let latestFundingRequest = 0;
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const isAccountantReadonly = computed(() => isFinanceAccountantOnly(effectiveRoles.value));
const canRecordCompanyPayment = computed(() =>
  canActorExecuteCompanyAccount(effectiveRoles.value) &&
  (detail.value?.canRecordCompanyPayment ?? true)
);
const canRecordPublicCashPayment = computed(() =>
  effectiveRoles.value.includes("comprehensive_director") &&
  Boolean(detail.value?.canRecordPublicCashPayment)
);
const cashOnlyExecution = computed(() =>
  canRecordPublicCashPayment.value && !canRecordCompanyPayment.value
);
const canChooseRegisteredFunding = computed(() => Boolean(
  detail.value &&
  (canRecordPublicCashPayment.value || canRecordCompanyPayment.value)
));
const fundingAmounts = ref<Record<string, string>>({});
const fundingManualSourceMode = ref(false);
const fundingOpeningTreatment = ref<OperationalPaymentOpeningTreatment>("not_included");
const fundingOpeningReason = ref("");
const fundingOpeningEvidence = ref("");
const directorProxyReason = ref("");
const bankFeeYuan = ref("");
const fundingAccount = computed(() => fundingAccounts.value.find(account => account.scopeKey === fundingScopeKey.value));
const isDirectorProxyExecution = computed(() => {
  if (executionAttempt.value?.directorProxyReason) return true;
  if (fundingAccount.value) {
    return requiresDirectorProxyReason(fundingAccount.value.kind, effectiveRoles.value);
  }
  return detail.value?.payment.payerAccountKind !== "public_cash" && requiresDirectorProxyReason("company", effectiveRoles.value);
});
const executionConfirmLabel = computed(() =>
  resolvePaymentSubmitLabel("确认登记", isDirectorProxyExecution.value)
);
watch(fundingScopeKey, () => { fundingAmounts.value = {}; });
watch(fundingOpeningTreatment, (treatment) => {
  if (treatment === "included_in_opening") fundingAmounts.value = {};
});

const refundFiles = ref<JgUploaderFileItem[]>([]);
const refundAttempt = ref<{
  paymentId: string;
  procurementId: string;
  payload: Parameters<typeof recordSpotProcurementRefundForPayment>[2];
} | null>(null);
const refundCompletedReceipt = ref<{ amountCents: string; receivedAt: string; status: string } | null>(null);
const refundDetailRefreshed = ref(false);
let refundOperationSequence = 0;
const refundForm = reactive({
  receivedAt: chinaDateOnly(),
  refundMethod: "bank_transfer" as "bank_transfer" | "cash"
});
const retainedAttachmentIds = ref<string[]>([]);
const editForm = reactive<PaymentApplicationDraft>({
  paymentType: "company_direct" as "company_direct" | "handler_reimbursement",
  merchantName: "",
  payeeDiffersFromMerchant: false,
  payeeName: "",
  merchantPayeeMismatchNote: "",
  paymentMethods: [] as SpotProcurementPaymentMethod[],
  lines: [],
  channels: [],
  attachmentCategory: "merchant_quote" as "merchant_receipt" | "merchant_quote" | "merchant_invoice" | "other"
});
const payerForm = reactive({
  payerChoice: "",
  paymentMethods: [] as SpotProcurementPaymentMethod[],
  changeReason: "",
  confirmed: false
});
watch(() => payerForm.payerChoice, (choice) => {
  if (choice === "public_cash" && !payerForm.paymentMethods.length) {
    payerForm.paymentMethods = ["cash"];
  }
});
const confirmation = reactive({
  visible: false,
  kind: "withdraw" as ConfirmationKind,
  title: "",
  description: "",
  confirmText: "确认",
  confirmTheme: "primary" as "primary" | "danger",
  requireReason: false,
  requirePassword: false,
  reasonLabel: "操作说明"
});
const confirmationError = ref("");
const paymentReviewConfirmation = reactive({
  dialogGeneration: -1,
  paymentId: "",
  paymentForm: "legacy" as "real_payment" | "legacy",
  requiresSelfReviewConfirmation: false
});
let latestDetailRequestId = 0;
let historicalMerchantRequestId = 0;
let applicationTriggerElement: HTMLElement | null = null;
let payerTriggerElement: HTMLElement | null = null;
let payerOpenedPaymentId: string | null = null;
let paymentReviewRouteGeneration = 0;
let paymentReviewDetailEpoch = 0;
let paymentReviewDialogGeneration = 0;
let paymentReviewOperationSequence = 0;
let paymentReviewBusyOwnerId = 0;
let paymentReviewComponentActive = true;
const paymentReviewOwnerScope = globalThis.crypto.randomUUID();
let applicationOpenedPaymentId: string | null = null;
let applicationOperationToken = 0;
let executionOpenedPaymentId: string | null = null;
let executionTriggerElement: HTMLElement | null = null;
let executionFocusObserver: MutationObserver | null = null;
let executionFocusTimeout: number | null = null;

const paymentId = computed(() => typeof route.params.paymentId === "string" ? route.params.paymentId : "");
const payment = computed(() => detail.value?.payment ?? null);
usePageTitle(
  () =>
    payment.value
      ? buildRecordPageTitle({
          code: payment.value.code,
          name: payment.value.payee?.name ?? payment.value.payeeName,
          fallback: "零星材料付款详情"
        })
      : "零星材料付款详情",
  { fallback: "零星材料付款详情" }
);
const isRealPayment = computed(() => payment.value?.form === "real_payment");
const hasMainCardRefund = computed(() => {
  const raw = payment.value?.refundAmountCents;
  if (!raw) return false;
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
});
const hasMainCardCanceled = computed(() => {
  const raw = payment.value?.canceledCompanyPaymentAmountCents;
  if (!raw) return false;
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
});
const canRegisterInWorkbench = computed(() => isRealPayment.value && actionEnabled("record_execution"));
const reviewRequiresSelfReviewConfirmation = computed(() =>
  spotProcurementPaymentCapability.value?.availableActions.some(
    (action) =>
      action.key === "review_approval" &&
      action.enabled &&
      action.requiresSelfReviewConfirmation === true
  ) === true
);
const payerManagement = computed(() =>
  isAccountantReadonly.value ? null : payment.value?.payerManagement ?? null
);
const approvalApproveDestination = computed(() => {
  const node = detail.value?.approval.currentNodeName ?? "";
  if (node.includes("、")) {
    return "历史多岗均审批完成后进入待付款";
  }
  if (/项目经理/u.test(node)) return "物资部主管审批";
  if (/物资/u.test(node)) return "综合部主管审批";
  if (/综合部/u.test(node)) return "财务主管审批";
  if (/财务主管/u.test(node)) return "董事长/总经理（任一人审批）";
  if (/(董事长|总经理)/u.test(node)) return "审批完成，进入待付款";
  return "下一审批节点";
});
const approvalReturnDestination = "退回申请人修改，并生成新的付款草稿";
const nextStepLabel = computed(() => {
  if (!payment.value || !detail.value) return "—";
  if (payment.value.status === "approved_pending_payment") {
    return payment.value.payerAccountKind === "public_cash" ? "综合部主管（现金保管人）登记实际付款" : "财务 / 综合部登记实际付款";
  }
  if (payment.value.status === "partially_paid") return "继续登记实际付款或补传发票";
  if (payment.value.status === "paid") return "已付清，可按需补传发票资料";
  return detail.value.approval.currentNodeName;
});
const invoiceUploadFiles = ref<JgUploaderFileItem[]>([]);
const invoiceBusy = ref(false);
const invoiceError = ref("");
const invoiceInvalidateTarget = ref<{ id: string; fileName: string } | null>(null);
const invoiceInvalidateError = ref("");
const activeInvoiceGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (detail.value?.invoice?.invoices ?? [])
    .filter((inv) => inv.status === "active")
    .map((inv) => ({
      id: `spot-payment-invoice-${inv.id}`,
      fileId: inv.fileId,
      fileName: inv.file?.originalName ?? "发票附件",
      mimeType: inv.file?.mimeType ?? undefined,
      sizeBytes: inv.file?.sizeBytes ?? undefined,
      metaItems: inv.createdAt ? [`上传时间：${dateTime(inv.createdAt)}`] : undefined,
      onDownload: () => downloadInvoiceFile(inv.fileId)
    }))
);

async function uploadSpotPaymentInvoiceFileWithCapability(
  paymentIdCoordinate: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.canAppendInvoice;
  if (!operationAllowed) throw new Error("当前付款单不可上传发票资料，请刷新后重试");
  return uploadSpotPaymentInvoiceFile(paymentIdCoordinate, file, fileName, idempotencyKey);
}

async function appendSpotPaymentInvoiceWithCapability(
  paymentIdCoordinate: string,
  procurementIdCoordinate: string,
  file: File
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.canAppendInvoice;
  if (!operationAllowed) throw new Error("当前付款单不可关联发票资料，请刷新后重试");
  return executeSpotProcurementInvoiceAppend({
    preflightMode: "payment",
    capture: () => ({
      procurementId: procurementIdCoordinate,
      paymentId: paymentIdCoordinate,
      file,
      fileName: file.name,
      uploadIdempotencyKey: crypto.randomUUID()
    }),
    upload: (blob, fileName, idempotencyKey) =>
      uploadSpotPaymentInvoiceFileWithCapability(
        paymentIdCoordinate,
        blob,
        fileName,
        idempotencyKey
      ),
    current: () => detail.value?.payment.id === paymentIdCoordinate,
    stale: () => {
      invoiceError.value = "付款详情已切换，本次发票上传已停止";
    },
    complete: async () => {
      invoiceUploadFiles.value = [];
      showSuccess(`发票资料「${file.name}」已上传留存。`);
      await loadDetail();
    },
    completionFail: (_context, error) => {
      invoiceError.value = formatUnknownApiError(error, "发票已上传，刷新列表失败");
    },
    fail: (_context, error) => {
      invoiceError.value = formatUnknownApiError(error, "补传发票资料失败");
      invoiceUploadFiles.value = [];
    },
    finish: () => {
      invoiceBusy.value = false;
    }
  });
}

async function downloadPrivateFileByTicketWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权下载该发票文件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function invalidateSpotProcurementPaymentInvoiceWithCapability(
  paymentIdCoordinate: string,
  invoiceId: string,
  body: { reason: string }
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.canInvalidateInvoice;
  if (!operationAllowed) throw new Error("当前发票不可作废，请刷新后重试");
  return invalidateSpotProcurementPaymentInvoice(paymentIdCoordinate, invoiceId, body);
}

async function onInvoiceFilesSelected(files: File[]) {
  const raw = files[0];
  const current = detail.value;
  if (!raw || !current) return;
  invoiceBusy.value = true;
  invoiceError.value = "";
  try {
    await appendSpotPaymentInvoiceWithCapability(
      current.payment.id,
      current.payment.procurement.id,
      raw
    );
  } catch (error) {
    invoiceError.value = formatUnknownApiError(error, "补传发票资料失败");
    invoiceUploadFiles.value = [];
    invoiceBusy.value = false;
  }
}

async function downloadInvoiceFile(fileId: string) {
  invoiceError.value = "";
  try {
    await downloadPrivateFileByTicketWithCapability(fileId, {
      downloadReason: "查阅零星材料付款发票资料"
    });
  } catch (error) {
    invoiceError.value = formatUnknownApiError(error, "下载发票资料失败");
  }
}

function openInvalidateInvoiceDialog(row: { id: string; fileName: string }) {
  invoiceInvalidateTarget.value = { id: row.id, fileName: row.fileName };
  invoiceInvalidateError.value = "";
}

function closeInvalidateInvoiceDialog() {
  if (invoiceBusy.value) return;
  invoiceInvalidateTarget.value = null;
  invoiceInvalidateError.value = "";
}

async function confirmInvalidateInvoice(payload: { reason: string }) {
  const current = detail.value;
  const target = invoiceInvalidateTarget.value;
  if (!current || !target) return;
  const reason = payload.reason.trim();
  if (!reason) {
    invoiceInvalidateError.value = "请填写作废发票原因";
    return;
  }
  invoiceBusy.value = true;
  invoiceInvalidateError.value = "";
  try {
    await invalidateSpotProcurementPaymentInvoiceWithCapability(
      current.payment.id,
      target.id,
      { reason }
    );
    invoiceInvalidateTarget.value = null;
    invoiceInvalidateError.value = "";
    showSuccess("已作废该发票资料。");
    await loadDetail();
  } catch (error) {
    invoiceInvalidateError.value = formatUnknownApiError(error, "作废发票资料失败");
  } finally {
    invoiceBusy.value = false;
  }
}

async function onDirectDraftUpdated(payload: { id: string; code: string; status: string; submitted: boolean }) {
  latestApprovalFlow.value = null;
  showSuccess(
    payload.submitted
      ? `付款申请 ${payload.code} 已更新并提交审批（项目经理 → 物资部主管 → 综合部主管 → 财务主管 → 董事长/总经理）。`
      : `付款草稿 ${payload.code} 已保存。`
  );
  await loadDetail();
  progressReloadNonce.value += 1;
}

async function submitDirectV2DraftDirectly() {
  const current = detail.value;
  if (!current) return;
  actionBusy.value = true;
  actionMessage.value = "";
  try {
    await submitSpotProcurementPaymentWithCapability(current.payment.id);
    latestApprovalFlow.value = null;
    showSuccess("零星材料付款已提交审批（项目经理 → 物资部主管 → 综合部主管 → 财务主管 → 董事长/总经理）。");
    await loadDetail();
    progressReloadNonce.value += 1;
  } catch (error) {
    showError(error, "提交付款审批失败");
  } finally {
    actionBusy.value = false;
  }
}
const paymentMethodOptions = [
  { label: "银行转账", value: "bank_transfer" },
  { label: "现金", value: "cash" },
  { label: "微信", value: "wechat" },
  { label: "支付宝", value: "alipay" },
  { label: "其他", value: "other" }
];
const materialColumns = [
  { colKey: "sortOrder", title: "序号", width: 68 },
  { colKey: "materialName", title: "材料名称", width: 165 },
  { colKey: "specification", title: "型号", width: 135 },
  { colKey: "unit", title: "单位", width: 76 },
  { colKey: "approvedQuantity", title: "审批数量", width: 100, align: "right" as const },
  { colKey: "paymentQuantity", title: "付款数量", width: 100, align: "right" as const },
  { colKey: "unitPrice", title: "含税/无票单价", width: 120, align: "right" as const },
  { colKey: "amountCents", title: "金额", width: 118, align: "right" as const },
  { colKey: "expectedInvoiceCondition", title: "预计发票/凭据", width: 150 }
];
const executionLockedAttempt = computed<PaymentExecutionLockedAttempt | null>(() => executionAttempt.value ? ({
  amountYuan: executionAttempt.value.amountYuan,
  paidAt: executionAttempt.value.paidAtInput,
  paymentMethod: executionAttempt.value.paymentMethod,
  paymentChannelId: executionAttempt.value.paymentChannelId,
  voucherCount: executionAttempt.value.voucherFileIds.length
}) : null);
const payerOptions = computed(() => [
  { label: "公共现金（现金账户）", value: "public_cash" },
  { label: "待付款时确定", value: "pending" },
  ...companies.value.map((company) => ({ label: company.name, value: `company:${company.id}` }))
]);
const selectedPayerCompanyName = computed(() => {
  if (payerForm.payerChoice === "public_cash") return "公共现金";
  if (payerForm.payerChoice === "pending") return "待付款时确定";
  if (payerForm.payerChoice.startsWith("company:")) {
    const id = payerForm.payerChoice.slice("company:".length);
    return companies.value.find((company) => company.id === id)?.name ?? "待选择";
  }
  return "待选择";
});

watch(
  () => route.query.tab,
  (tab) => {
    if (props.workbenchAction) return;
    const normalized = resolveSpotPaymentDetailTab(tab);
    activeTab.value = normalized;
    const raw = Array.isArray(tab) ? tab[0] : tab;
    if (raw !== normalized) {
      void router.replace({ query: { ...route.query, tab: normalized } });
    }
  },
  { immediate: true }
);

watch(paymentId, () => {
  refundOperationSequence += 1;
  refundAttempt.value = null;
  refundCompletedReceipt.value = null;
  refundDetailRefreshed.value = false;
  refundFiles.value = [];
});

watch(() => editForm.paymentType, (type) => {
  if (type === "handler_reimbursement") {
    editForm.payeeName = payment.value?.handler.name ?? "";
    editForm.merchantPayeeMismatchNote = "经办人垫付后报回";
  }
});

const resolvedExecutionVouchers = reactive<Record<string, { blob: Blob; fileName: string; mimeType?: string }>>({});
const loadingExecutionVoucherIds = reactive<Record<string, boolean>>({});
const executionVoucherLoadErrors = reactive<Record<string, string>>({});

function executionEvidenceLookup() {
  const lookup = new Map<string, { fileName: string; mimeType?: string; sizeBytes?: number }>();
  for (const file of detail.value?.evidenceFiles ?? []) {
    lookup.set(file.fileId, {
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes
    });
  }
  return lookup;
}

function executionVoucherEntries(record: SpotProcurementPaymentExecutionReadModel) {
  if (record.vouchers?.length) {
    return [...record.vouchers]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((voucher, index) => ({ id: voucher.id, fileId: voucher.fileId, index }));
  }
  if (record.voucherFileId) {
    return [{ id: record.voucherFileId, fileId: record.voucherFileId, index: 0 }];
  }
  return [];
}

function executionVoucherGalleryItems(record: SpotProcurementPaymentExecutionReadModel): InlineFileGalleryItem[] {
  const evidenceMap = executionEvidenceLookup();
  return executionVoucherEntries(record).map((entry) => {
    const evidence = evidenceMap.get(entry.fileId);
    const resolved = resolvedExecutionVouchers[entry.fileId];
    const primaryName =
      entry.fileId === record.voucherFileId &&
      record.voucherFileName &&
      record.voucherFileName !== "付款凭证未读取"
        ? record.voucherFileName
        : "";
    const fileName =
      resolved?.fileName ||
      evidence?.fileName ||
      primaryName ||
      `付款凭证 ${entry.index + 1}`;
    return {
      id: `${record.id}:${entry.id}`,
      fileId: entry.fileId,
      localFile: resolved?.blob ?? null,
      fileName,
      mimeType: resolved?.mimeType ?? evidence?.mimeType,
      sizeBytes: resolved?.blob.size ?? evidence?.sizeBytes,
      tags: record.active ? undefined : [{ label: "对应实付已作废", theme: "danger" }],
      metaItems: [
        `实付 ${money(record.amountCents)}`,
        dateTime(record.paidAt),
        record.paymentMethodLabel
      ]
    };
  });
}

function executionHasUnresolvedVouchers(record: SpotProcurementPaymentExecutionReadModel) {
  const evidenceMap = executionEvidenceLookup();
  return executionVoucherEntries(record).some((entry) => {
    if (resolvedExecutionVouchers[entry.fileId]) return false;
    const evidence = evidenceMap.get(entry.fileId);
    if (evidence?.mimeType || (evidence?.fileName && /\.(?:png|jpe?g|webp|gif|pdf)$/iu.test(evidence.fileName))) {
      return false;
    }
    if (
      entry.fileId === record.voucherFileId &&
      record.voucherFileName &&
      /\.(?:png|jpe?g|webp|gif|pdf)$/iu.test(record.voucherFileName)
    ) {
      return false;
    }
    return true;
  });
}

async function loadExecutionVoucherPreview(fileId: string) {
  if (resolvedExecutionVouchers[fileId] || loadingExecutionVoucherIds[fileId]) return;
  loadingExecutionVoucherIds[fileId] = true;
  executionVoucherLoadErrors[fileId] = "";
  try {
    const result = await downloadInlinePreviewBlob(
      fileId,
      { downloadReason: "零星材料实付凭证在线预览", accessMode: "preview" },
      "preview-blob"
    );
    if (result) {
      resolvedExecutionVouchers[fileId] = result;
    }
  } catch (error) {
    executionVoucherLoadErrors[fileId] = formatUnknownApiError(error, "读取实付凭证原件失败");
  } finally {
    loadingExecutionVoucherIds[fileId] = false;
  }
}

async function loadAllExecutionVoucherPreviews(record: SpotProcurementPaymentExecutionReadModel) {
  const entries = executionVoucherEntries(record);
  await Promise.all(entries.map((entry) => loadExecutionVoucherPreview(entry.fileId)));
}

function money(value: string | null | undefined) {
  if (value === null || value === undefined) return "待确定";
  return formatCentsDisplay(value, { emptyText: "金额异常" });
}

const CENTS_INT_TEXT_PATTERN = /^-?\d+$/u;

function summarizePaymentLinesCents(
  lines: ReadonlyArray<{ amountCents?: string | null }>,
  approvalAmountCents: string | null | undefined
): { label: string; value: string; approvalHint: string } {
  let sumCents = 0n;
  let pricedCount = 0;
  let invalidCount = 0;
  for (const line of lines) {
    const raw = typeof line.amountCents === "string" ? line.amountCents.trim() : "";
    if (!raw) continue;
    if (!CENTS_INT_TEXT_PATTERN.test(raw)) {
      invalidCount += 1;
      continue;
    }
    sumCents += BigInt(raw);
    pricedCount += 1;
  }

  const approvalRaw = typeof approvalAmountCents === "string" ? approvalAmountCents.trim() : "";
  const approvalCents = approvalRaw && CENTS_INT_TEXT_PATTERN.test(approvalRaw)
    ? BigInt(approvalRaw)
    : null;
  const approvalText = approvalCents !== null ? money(approvalCents.toString()) : null;

  if (invalidCount > 0) {
    return {
      label: "明细合计：",
      value: "金额异常",
      approvalHint: approvalText ? `（审批金额 ${approvalText}）` : ""
    };
  }
  if (pricedCount === 0) {
    return {
      label: "明细合计：",
      value: "待确定",
      approvalHint: approvalText ? `（审批金额 ${approvalText}）` : ""
    };
  }

  const totalText = money(sumCents.toString());
  const isPartial = pricedCount < lines.length;
  const isMismatch = approvalCents !== null && sumCents !== approvalCents;
  const label = isPartial
    ? `已核价 ${pricedCount}/${lines.length} 项小计`
    : isMismatch
      ? "明细合计 "
      : "金额合计：";
  return {
    label: isPartial ? `${label} ` : label,
    value: totalText,
    approvalHint: isMismatch && approvalText ? `（审批金额 ${approvalText}）` : ""
  };
}

const actualLinesSummary = computed(() =>
  summarizePaymentLinesCents(
    detail.value?.actualLines ?? [],
    detail.value?.payment.approvalAmountCents
  )
);

const materialsSummary = computed(() =>
  summarizePaymentLinesCents(
    detail.value?.materials ?? [],
    detail.value?.payment.approvalAmountCents
  )
);

function dateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

function refundDateText(value: string | null | undefined) {
  if (!value) return "—";
  try { return chinaDateOnly(value); } catch { return "日期待核对"; }
}

const ARCHIVE_TRIGGER_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "payment.execution.record": "登记实付后自动更新",
  "payment.approval.completed": "审批通过自动生成",
  "payment.approve": "审批通过自动生成",
  "payment.invoice.append": "补传发票后自动更新",
  "payment.invoice.invalidate": "作废发票资料",
  "procurement.abnormal_termination.confirmed": "采购异常终止确认",
  "discrepancy.changed": "差异处理变更",
  "refund.record": "登记退款",
  "approval.approve": "审批通过",
  "approval.reject": "审批驳回",
  "approval.return": "审批退回",
  "approval.return_to_applicant": "退回申请人修改"
});

const ARCHIVE_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  generated: "已生成",
  pending: "生成中",
  failed: "生成失败，待重试"
});

function formatArchiveTriggerLabel(raw: string | null | undefined): string {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key) return "业务变更自动更新";
  return ARCHIVE_TRIGGER_LABELS[key] ?? formatLedgerStatusToken(key, "业务变更自动更新");
}

function formatArchiveStatusLabel(statusLabel: string | null | undefined, status: string | null | undefined): string {
  const label = typeof statusLabel === "string" ? statusLabel.trim() : "";
  if (label && !/^[a-z][a-z0-9_.-]*$/u.test(label)) return label;
  const key = typeof status === "string" ? status.trim() : "";
  return ARCHIVE_STATUS_LABELS[key] ?? formatLedgerStatusToken(label || key, "待重试");
}

function selectPaymentTab(value: unknown) {
  const tab = resolveSpotPaymentDetailTab(value);
  activeTab.value = tab;
  return router.replace({ query: { ...route.query, tab } });
}

function actionEnabled(key: string) {
  return Boolean(detail.value?.availableActions.find((action) => action.key === key)?.enabled);
}

function paymentReviewActionEnabled(key: "review_approval") {
  return Boolean(
    spotProcurementPaymentCapability.value?.availableActions.some(
      (action) => action.key === key && action.enabled
    )
  );
}

function actionLabel(key: string) {
  return detail.value?.availableActions.find((action) => action.key === key)?.label ?? "办理";
}

function showSuccess(message: string) { actionState.value = "success"; actionMessage.value = message; }
function showError(error: unknown, fallback: string) { actionState.value = "error"; actionMessage.value = formatUnknownApiError(error, fallback); }

function stopStaleApplicationOperation() {
  showError(new Error("页面已切换到另一张付款申请，原操作已停止，请在当前单据重新办理。"), "原付款申请操作已停止");
}

async function loadDetail() {
  const requestId = ++latestDetailRequestId;
  const requestedPaymentId = paymentId.value;
  paymentReviewDetailEpoch += 1;
  invalidatePaymentReviewSelection();
  spotProcurementPaymentCapability.value = null;
  if (!requestedPaymentId) {
    detail.value = null;
    loading.value = false;
    loadError.value = "付款申请编号缺失";
    return;
  }
  loading.value = true; loadError.value = "";
  try {
    const detailRequest = fetchSpotProcurementPaymentDetail(requestedPaymentId);
    const serverDetail = await detailRequest;
    if (requestId !== latestDetailRequestId || requestedPaymentId !== paymentId.value) return;
    const viewDetail = structuredClone(serverDetail);
    spotProcurementPaymentCapability.value = serverDetail;
    detail.value = viewDetail;
    const stored = readRegisteredAttempt(requestedPaymentId);
    if (stored && recordedRegisteredAttempt(viewDetail, stored)) {
      forgetRegisteredAttempt(requestedPaymentId);
      if (executionAttempt.value?.idempotencyKey === stored.idempotencyKey) {
        resetExecutionAttempt();
        executionVisible.value = false;
      }
      showSuccess("已核对到原付款登记，无需再次提交。");
    }

  } catch (error) {
    if (requestId !== latestDetailRequestId || requestedPaymentId !== paymentId.value) return;
    spotProcurementPaymentCapability.value = null;
    detail.value = null;
    loadError.value = formatUnknownApiError(error, "付款申请读取失败");
  } finally {
    if (requestId === latestDetailRequestId && requestedPaymentId === paymentId.value) {
      loading.value = false;
    }
  }
}

async function loadHistoricalMerchants(projectId: string, paymentIdCoordinate: string) {
  const requestId = ++historicalMerchantRequestId;
  try {
    const result = await fetchSpotProcurementPayments({ projectId });
    if (
      requestId !== historicalMerchantRequestId ||
      paymentId.value !== paymentIdCoordinate ||
      detail.value?.payment.project.id !== projectId
    ) return;
    historicalMerchants.value = [...new Set(result.items.map((item) => item.merchantName?.trim()).filter((name): name is string => Boolean(name)))].slice(0, 20);
  } catch {
    if (requestId === historicalMerchantRequestId && paymentId.value === paymentIdCoordinate) historicalMerchants.value = [];
  }
}

function openEdit(trigger: HTMLElement | null = null) {
  const current = detail.value;
  if (!current || !isRealPayment.value) return;
  applicationOpenedPaymentId = current.payment.id;
  applicationTriggerElement = trigger;
  const paymentLines = new Map((current.materials ?? []).map((line) => [line.procurementLineId, line]));
  editForm.paymentType = current.payment.paymentType ?? "company_direct";
  editForm.merchantName = current.payment.merchantName ?? "";
  editForm.payeeName = current.payment.payee?.name ?? "";
  editForm.merchantPayeeMismatchNote = current.payment.merchantPayeeMismatchNote ?? "";
  editForm.payeeDiffersFromMerchant = editForm.paymentType === "company_direct" && Boolean(
    editForm.payeeName.trim() &&
    editForm.payeeName.trim() !== editForm.merchantName.trim()
  );
  editForm.paymentMethods = (current.paymentMethods ?? []).map((method) => method.value);
  editForm.lines = (current.procurementMaterials ?? []).map((material) => {
    const line = paymentLines.get(material.id);
    return {
      procurementLineId: material.id, materialName: material.materialName, specification: material.specification,
      unit: material.unit ?? "", approvedQuantity: material.approvedQuantity ?? "", included: Boolean(line),
      paymentQuantity: line?.paymentQuantity ?? material.approvedQuantity ?? "",
      unitPrice: line?.unitPrice ?? "",
      expectedInvoiceCondition: line?.expectedInvoiceCondition ?? "no_invoice",
      vatRatePercent: line?.vatRateValue ?? ""
    };
  });
  editForm.channels = (current.paymentChannels ?? []).map((channel) => ({
    channelType: channel.channelType, accountName: channel.accountName ?? "", accountNumber: "", bankName: channel.bankName ?? "", note: channel.note ?? "", isPrimary: channel.primary
  }));
  retainedAttachmentIds.value = current.evidenceFiles.filter((file) => file.status === "active").map((file) => file.fileId);
  attachmentFiles.value = [];
  applicationError.value = "";
  applicationLocalDraftNotice.value = "";
  const serverStep = firstIncompletePaymentStep(current);
  const storage = getSessionStorage();
  const userId = auth.user?.id;
  const localDraft = storage && userId
    ? readSpotPaymentLocalDraft(storage, current.payment.id, userId)
    : null;
  if (localDraft && serverStep < 3) {
    editForm.paymentType = localDraft.draft.paymentType;
    editForm.merchantName = localDraft.draft.merchantName;
    editForm.payeeDiffersFromMerchant = localDraft.draft.payeeDiffersFromMerchant;
    editForm.payeeName = localDraft.draft.payeeName;
    editForm.merchantPayeeMismatchNote = localDraft.draft.merchantPayeeMismatchNote;
    editForm.paymentMethods = [...localDraft.draft.paymentMethods];
    const localLines = new Map(localDraft.draft.lines.map((line) => [line.procurementLineId, line]));
    editForm.lines = editForm.lines.map((line) => ({ ...line, ...localLines.get(line.procurementLineId) }));
    applicationInitialStep.value = Math.max(serverStep, localDraft.resumeStep) as 0 | 1 | 2 | 3;
    applicationLocalDraftNotice.value = "已恢复当前账号在本标签页保存的第 1—2 步业务草稿。收款账号、开户行和附件未在本机保存，请在第 3 步重新填写；完整校验通过前不会同步服务器。";
  } else {
    applicationInitialStep.value = serverStep;
    if (storage && userId && serverStep === 3) {
      clearSpotPaymentLocalDraft(storage, current.payment.id, userId);
    }
  }
  applicationVisible.value = true;
  if (activeTab.value !== "business") {
    void selectPaymentTab("business");
  }
  void loadHistoricalMerchants(current.payment.project.id, current.payment.id);
}

async function saveApplicationDraft(
  exitAfterSave: boolean,
  draftSnapshot?: PaymentApplicationDraft,
  currentStep: 0 | 1 | 2 | 3 = 3
) {
  const current = detail.value;
  if (!current) return "failed" as const;
  const operationPaymentId = current.payment.id;
  const operationToken = ++applicationOperationToken;
  const operationDraft = clonePaymentApplicationDraft(draftSnapshot ?? editForm);
  const operationRetainedAttachmentIds = [...retainedAttachmentIds.value];
  const operationUploadFiles = selectedUploadFiles(attachmentFiles.value);
  if (draftSnapshot) Object.assign(editForm, operationDraft);
  actionBusy.value = true; applicationError.value = "";
  try {
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    const preparationInput = paymentDraftPreparationInput(current, operationDraft);
    prepareSpotPaymentDraft(preparationInput);
    const retained = current.evidenceFiles.filter((file) => operationRetainedAttachmentIds.includes(file.fileId) && file.status === "active").map((file) => ({ fileId: file.fileId, category: normalizeAttachmentCategory(file.purpose) }));
    const payload = await prepareSpotPaymentDraftWithUploads(
      preparationInput,
      retained,
      operationUploadFiles,
      operationDraft.attachmentCategory,
      async (file, fileName) => {
        const uploaded =
          await uploadSpotProcurementPaymentDraftFileWithCapability(
            operationPaymentId,
            file,
            fileName
          );
        assertCurrentApplicationOperation(operationToken, operationPaymentId);
        return uploaded;
      }
    );
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    await updateSpotProcurementPaymentDraftWithCapability(
      operationPaymentId,
      payload
    );
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    clearLocalApplicationDraft(operationPaymentId);
    applicationLocalDraftNotice.value = "";
    showSuccess("付款申请草稿已保存，审批金额已按付款材料重新计算。");
    await loadDetail();
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    if (exitAfterSave) {
      applicationVisible.value = false;
      applicationOpenedPaymentId = null;
      await restoreApplicationTriggerFocus();
    }
    return "server" as const;
  } catch (error) {
    if (error instanceof StaleApplicationOperationError) {
      persistLocalApplicationDraft(operationPaymentId, currentStep, operationDraft, false);
      return "stale" as const;
    }
    if (!isCurrentApplicationOperation(operationToken, operationPaymentId)) {
      persistLocalApplicationDraft(operationPaymentId, currentStep, operationDraft, false);
      return "stale" as const;
    }
    if (exitAfterSave && persistLocalApplicationDraft(operationPaymentId, currentStep, operationDraft)) {
      applicationVisible.value = false;
      applicationOpenedPaymentId = null;
      showSuccess("已在当前标签页本机暂存，尚未同步服务器。账号、开户行和附件不会写入本机草稿，继续办理时需在第 3 步重新填写。");
      await restoreApplicationTriggerFocus();
      return "local" as const;
    }
    applicationError.value = formatUnknownApiError(error, "付款草稿保存失败");
    return "failed" as const;
  } finally {
    if (isCurrentApplicationOperation(operationToken, operationPaymentId)) actionBusy.value = false;
  }
}

async function submitApplication(draftSnapshot: PaymentApplicationDraft) {
  const current = detail.value;
  if (!current) return;
  const saveResult = await saveApplicationDraft(false, draftSnapshot);
  if (saveResult !== "server") return;
  if (paymentId.value !== current.payment.id) {
    return;
  }
  const operationPaymentId = current.payment.id;
  const operationToken = ++applicationOperationToken;
  actionBusy.value = true;
  try {
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    await submitSpotProcurementPaymentWithCapability(operationPaymentId);
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    applicationVisible.value = false;
    applicationOpenedPaymentId = null;
    latestApprovalFlow.value = null;
    showSuccess("付款申请已提交审批。首个审批节点通过前必须确定我方付款主体和拟付款方式。");
    await loadDetail();
    progressReloadNonce.value += 1;
    assertCurrentApplicationOperation(operationToken, operationPaymentId);
    await restoreApplicationTriggerFocus();
  } catch (error) {
    if (error instanceof StaleApplicationOperationError) return;
    applicationError.value = formatUnknownApiError(error, "付款申请提交失败");
  } finally {
    if (isCurrentApplicationOperation(operationToken, operationPaymentId)) actionBusy.value = false;
  }
}

async function cancelApplication() {
  applicationOperationToken += 1;
  applicationOpenedPaymentId = null;
  actionBusy.value = false;
  applicationVisible.value = false;
  await restoreApplicationTriggerFocus();
}

function saveAndExitApplication(
  draftSnapshot: PaymentApplicationDraft,
  currentStep: 0 | 1 | 2 | 3
) {
  void saveApplicationDraft(true, draftSnapshot, currentStep);
}

function openPayer(trigger: HTMLElement | null = null) {
  if (isAccountantReadonly.value) return;
  const current = detail.value;
  if (!current || !current.payment.payerManagement?.visible) return;
  payerOpenedPaymentId = current.payment.id;
  payerTriggerElement = trigger;
  if (current.payment.payerAccountKind === "public_cash") {
    payerForm.payerChoice = "public_cash";
  } else if (current.payment.payerAccountKind === "pending") {
    payerForm.payerChoice = "pending";
  } else {
    const matchedCompanyId = companies.value.find((company) => company.name === current.payment.payerCompanyName)?.id ?? "";
    payerForm.payerChoice = matchedCompanyId ? `company:${matchedCompanyId}` : "";
  }
  payerForm.paymentMethods = (current.paymentMethods ?? []).map((method) => method.value);
  payerForm.changeReason = ""; payerForm.confirmed = false; payerError.value = ""; payerVisible.value = true;
  if (!companies.value.length) void loadCompanies();
}
async function loadCompanies() {
  try {
    companies.value = await fetchActiveCompanyEntities();
    if (!payerForm.payerChoice && payment.value?.payerCompanyName &&
      payment.value.payerAccountKind !== "public_cash" && payment.value.payerAccountKind !== "pending") {
      const matchedId = companies.value.find(
        (company) => company.name === payment.value?.payerCompanyName
      )?.id ?? "";
      if (matchedId) payerForm.payerChoice = `company:${matchedId}`;
    }
  } catch (error) {
    payerError.value = formatUnknownApiError(error, "付款主体选项读取失败");
  }
}
function parseSpotPayerChoice(choice: string): { payerAccountKind: SpotPaymentPayerAccountKind; companyEntityId?: string } {
  if (choice === "public_cash") return { payerAccountKind: "public_cash" };
  if (choice === "pending") return { payerAccountKind: "pending" };
  if (choice.startsWith("company:")) {
    const id = choice.slice("company:".length).trim();
    if (id) return { payerAccountKind: "company", companyEntityId: id };
  }
  throw new Error("请选择我方付款主体");
}
async function savePayer() {
  if (isAccountantReadonly.value) return;
  const current = detail.value;
  if (
    !current ||
    !payerOpenedPaymentId ||
    paymentId.value !== payerOpenedPaymentId ||
    current.payment.id !== payerOpenedPaymentId
  ) {
    resetPayerEditorState();
    stopStaleApplicationOperation();
    return;
  }
  const operationPaymentId = payerOpenedPaymentId;
  actionBusy.value = true; payerError.value = "";
  try {
    if (!payerForm.confirmed) throw new Error("请确认已知悉付款主体变更影响");
    if (!payerForm.paymentMethods.length) throw new Error("请至少选择一种拟付款方式");
    if (current.payment.payerManagement?.requiresReapproval && !payerForm.changeReason.trim()) throw new Error("财务主管调整付款主体时必须填写变更原因");
    const parsedPayer = parseSpotPayerChoice(payerForm.payerChoice);
    await updateSpotProcurementPaymentPayerWithCapability(current.payment.id, {
      payerAccountKind: parsedPayer.payerAccountKind,
      ...(parsedPayer.companyEntityId ? { companyEntityId: parsedPayer.companyEntityId } : {}),
      paymentMethods: payerForm.paymentMethods,
      ...(payerForm.changeReason.trim() ? { changeReason: payerForm.changeReason.trim() } : {})
    });
    if (paymentId.value !== operationPaymentId) return;
    payerVisible.value = false;
    showSuccess(current.payment.payerManagement?.requiresReapproval ? "付款主体已调整，将按本轮冻结岗位重新审批；原审批记录保留。" : "付款主体和拟付款方式已保存。");
    await loadDetail();
    await restorePayerTriggerFocus();
  } catch (error) {
    if (paymentId.value !== operationPaymentId) return;
    const message = formatUnknownApiError(error, "付款主体保存失败");
    if (
      error instanceof SpotProcurementApiError &&
      error.code === "SPOT_PAYMENT_PAYER_TASK_COMPLETED"
    ) {
      payerVisible.value = false;
      showSuccess("任务已由其他岗位完成，已刷新最新付款事实。");
      await loadDetail();
      await restorePayerTriggerFocus();
    } else {
      payerError.value = message;
    }
  }
  finally { actionBusy.value = false; }
}

async function closePayer() {
  payerVisible.value = false;
  await restorePayerTriggerFocus();
  resetPayerEditorState();
}

async function restorePayerTriggerFocus() {
  await nextTick();
  if (payerTriggerElement?.isConnected) payerTriggerElement.focus({ preventScroll: true });
  payerTriggerElement = null;
  payerOpenedPaymentId = null;
  payerForm.payerChoice = "";
  payerForm.paymentMethods = [];
  payerForm.changeReason = "";
  payerForm.confirmed = false;
}

function resetPayerEditorState() {
  payerVisible.value = false;
  payerError.value = "";
  payerForm.payerChoice = "";
  payerForm.paymentMethods = [];
  payerForm.changeReason = "";
  payerForm.confirmed = false;
  payerOpenedPaymentId = null;
  payerTriggerElement = null;
}

async function scrollToInlineApproval() {
  if (activeTab.value !== "business") {
    await selectPaymentTab("business");
  }
  await nextTick();
  const target =
    inlineApprovalSectionRef.value ??
    document.getElementById("spot-payment-inline-approval");
  target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  target?.focus?.({ preventScroll: true });
}

function openPayerFromEvent(event: MouseEvent) {
  openPayer(event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
}

function handleEditDraftAction(event: MouseEvent) {
  if (payment.value?.draftOrigin === "direct_v2") {
    directDraftEditVisible.value = true;
    return;
  }
  openEdit(event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
}

function handleSubmitApprovalAction(event: MouseEvent) {
  if (payment.value?.draftOrigin === "direct_v2") {
    void submitDirectV2DraftDirectly();
    return;
  }
  openEdit(event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
}

function resetApprovalEditorState() {
  clearApprovalError();
  inlineApprovalComment.value = "";
  inlineSelfReviewReason.value = "";
  inlineConfirmationPassword.value = "";
  inlineApprovalPanelRef.value?.reset?.();
  invalidatePaymentReviewSelection();
}

function invalidatePaymentReviewSelection() {
  paymentReviewDialogGeneration += 1;
  Object.assign(paymentReviewConfirmation, {
    dialogGeneration: -1,
    paymentId: "",
    paymentForm: "legacy",
    requiresSelfReviewConfirmation: false
  });
  inlineApprovalComment.value = "";
  inlineSelfReviewReason.value = "";
  inlineConfirmationPassword.value = "";
  clearApprovalError();
}

function paymentReviewCapabilityMatches(
  context: SpotProcurementPaymentReviewActionContext
) {
  const capabilityPaymentId =
    spotProcurementPaymentCapability.value?.payment.id ?? "";
  const capabilityForm =
    spotProcurementPaymentCapability.value?.payment.form === "real_payment"
      ? "real_payment"
      : "legacy";
  const enabledReviewActions =
    spotProcurementPaymentCapability.value?.availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    ) ?? [];
  return (
    detail.value?.payment.id === context.paymentId &&
    capabilityPaymentId === context.paymentId &&
    capabilityForm === context.paymentForm &&
    enabledReviewActions.length === 1 &&
    (enabledReviewActions[0]?.requiresSelfReviewConfirmation === true) ===
      context.requiresSelfReviewConfirmation
  );
}

function paymentReviewSelectionMatches(
  context: SpotProcurementPaymentReviewActionContext
) {
  return (
    paymentReviewConfirmation.dialogGeneration ===
      context.dialogGeneration &&
    paymentReviewConfirmation.paymentId === context.paymentId &&
    paymentReviewConfirmation.paymentForm === context.paymentForm &&
    paymentReviewConfirmation.requiresSelfReviewConfirmation ===
      context.requiresSelfReviewConfirmation
  );
}

function paymentReviewContextIsCurrent(
  context: SpotProcurementPaymentReviewActionContext
) {
  return (
    paymentReviewComponentActive &&
    context.ownerScope === paymentReviewOwnerScope &&
    context.routeGeneration === paymentReviewRouteGeneration &&
    context.detailEpoch === paymentReviewDetailEpoch &&
    context.dialogGeneration === paymentReviewDialogGeneration &&
    context.paymentId === paymentId.value &&
    paymentReviewBusyOwnerId === context.operationId &&
    paymentReviewSelectionMatches(context) &&
    paymentReviewCapabilityMatches(context)
  );
}

function capturePaymentReviewContext(
  decision: "approve" | "return_to_applicant" | "return_to_previous",
  values: JgInlineApprovalActionPayload,
  paymentForm: "real_payment" | "legacy"
): SpotProcurementPaymentReviewActionContext | null {
  if (actionBusy.value || paymentReviewBusyOwnerId !== 0) {
    approvalError.value = "当前审批正在提交，请等待本次操作完成";
    return null;
  }
  const capabilityPaymentId =
    spotProcurementPaymentCapability.value?.payment.id ?? "";
  const capabilityForm =
    spotProcurementPaymentCapability.value?.payment.form === "real_payment"
      ? "real_payment"
      : "legacy";
  const enabledReviewActions =
    spotProcurementPaymentCapability.value?.availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    ) ?? [];
  const comment = values.comment.trim() || undefined;
  if (decision !== "approve" && !comment) {
    approvalError.value = "请填写退回原因";
    return null;
  }
  if (
    capabilityPaymentId !== paymentId.value ||
    detail.value?.payment.id !== capabilityPaymentId ||
    capabilityForm !== paymentForm ||
    enabledReviewActions.length !== 1
  ) {
    approvalError.value = "审批上下文已失效，请刷新页面后重试";
    return null;
  }
  const requiresSelfReviewConfirmation =
    enabledReviewActions[0]?.requiresSelfReviewConfirmation === true;
  const selfReviewReason = requiresSelfReviewConfirmation
    ? values.selfReviewReason.trim()
    : undefined;
  const confirmationPassword = requiresSelfReviewConfirmation
    ? values.confirmationPassword
    : undefined;
  if (
    requiresSelfReviewConfirmation &&
    (!selfReviewReason || !confirmationPassword)
  ) {
    approvalError.value = "请填写自审原因并输入当前密码";
    return null;
  }
  paymentReviewDialogGeneration += 1;
  Object.assign(paymentReviewConfirmation, {
    dialogGeneration: paymentReviewDialogGeneration,
    paymentId: capabilityPaymentId,
    paymentForm,
    requiresSelfReviewConfirmation
  });
  const context = Object.freeze({
    ownerScope: paymentReviewOwnerScope,
    routeGeneration: paymentReviewRouteGeneration,
    detailEpoch: paymentReviewDetailEpoch,
    dialogGeneration: paymentReviewConfirmation.dialogGeneration,
    operationId: ++paymentReviewOperationSequence,
    paymentId: paymentReviewConfirmation.paymentId,
    paymentForm,
    decision,
    requiresSelfReviewConfirmation,
    ...(comment ? { comment } : {}),
    ...(selfReviewReason ? { selfReviewReason } : {}),
    ...(confirmationPassword ? { confirmationPassword } : {})
  });
  paymentReviewBusyOwnerId = context.operationId;
  actionBusy.value = true;
  clearApprovalError();
  confirmationError.value = "";
  return context;
}

function samePaymentReviewContext(
  left: SpotProcurementPaymentReviewActionContext,
  right: SpotProcurementPaymentReviewActionContext
) {
  return (
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.paymentId === right.paymentId &&
    left.paymentForm === right.paymentForm &&
    left.decision === right.decision &&
    left.comment === right.comment &&
    left.requiresSelfReviewConfirmation ===
      right.requiresSelfReviewConfirmation &&
    left.selfReviewReason === right.selfReviewReason &&
    left.confirmationPassword === right.confirmationPassword
  );
}

function preparedPaymentReviewIsCurrent(
  context: SpotProcurementPaymentReviewActionContext,
  result: PrepareSpotProcurementPaymentReviewActionResult
) {
  return (
    result.status === "ready" &&
    samePaymentReviewContext(context, result.context) &&
    paymentReviewContextIsCurrent(context)
  );
}

async function completePaymentReview(
  context: SpotProcurementPaymentReviewActionContext,
  response: { newDraftPaymentId?: string }
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  const reviewedPaymentId = context.paymentId || paymentId.value;
  inlineApprovalComment.value = "";
  inlineSelfReviewReason.value = "";
  inlineConfirmationPassword.value = "";
  clearApprovalError();
  inlineApprovalPanelRef.value?.completeDecision?.("succeeded");
  finishPaymentReview(context);
  latestApprovalFlow.value = null;
  if (context.decision === "return_to_applicant") {
    const newDraftPaymentId = response.newDraftPaymentId?.trim();
    if (!newDraftPaymentId) {
      actionState.value = "error";
      actionMessage.value = "付款申请已退回，但系统未返回新草稿编号，请刷新页面核对";
      toastWarning("付款申请已退回，但系统未返回新草稿编号，请刷新页面核对");
      progressReloadNonce.value += 1;
      return;
    }
    showSuccess("付款申请已退回，并生成新的付款草稿。");
    progressReloadNonce.value += 1;
    try {
      await router.replace({
        path: `/零星材料付款/${encodeURIComponent(newDraftPaymentId)}`,
        query: { ...route.query, tab: "business" }
      });
    } catch (refreshError) {
      toastWarning(formatUnknownApiError(refreshError, "付款申请已退回，但跳转新草稿失败，请手动刷新核对"));
    }
    try {
      await notifySpotPaymentContinuousApprovalCompleted(context.decision, reviewedPaymentId);
    } catch {
      // 审批已成功提交，连续审批队列通知失败不回显假失败报错
    }
    return;
  }
  showSuccess(
    context.decision === "return_to_previous"
      ? "已退回上一审批节点重新审批。"
      : "付款审批已通过。"
  );
  try {
    await loadDetail();
  } catch (refreshError) {
    toastWarning(formatUnknownApiError(refreshError, "付款审批已提交成功，但页面刷新失败，请手动刷新核对"));
  }
  progressReloadNonce.value += 1;
  try {
    await notifySpotPaymentContinuousApprovalCompleted(context.decision, reviewedPaymentId);
  } catch {
    // 审批已成功提交，连续审批队列通知失败不回显假失败报错
  }
}

function stalePaymentReview(
  context: SpotProcurementPaymentReviewActionContext
) {
  if (
    !paymentReviewComponentActive ||
    context.ownerScope !== paymentReviewOwnerScope ||
    context.routeGeneration !== paymentReviewRouteGeneration ||
    context.paymentId !== paymentId.value ||
    paymentReviewBusyOwnerId !== context.operationId
  ) {
    return;
  }
  approvalError.value = "审批状态已变化，请刷新页面核对后重试";
  approvalErrorCode.value = null;
}

async function failPaymentReview(
  context: SpotProcurementPaymentReviewActionContext,
  error: unknown
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  const stolenCheck = await checkSpotPaymentStolenError(
    error,
    context.decision,
    context.paymentId || paymentId.value
  );
  if (!paymentReviewContextIsCurrent(context)) return;
  if (stolenCheck.handledAsStolen) {
    inlineApprovalComment.value = "";
    inlineSelfReviewReason.value = "";
    inlineConfirmationPassword.value = "";
    clearApprovalError();
    latestApprovalFlow.value = null;
    progressReloadNonce.value += 1;
    inlineApprovalPanelRef.value?.completeDecision?.("stolen");
    return;
  }
  approvalError.value = stolenCheck.errorMessage;
  approvalErrorCode.value = readStructuredErrorCode(error);
}

function finishPaymentReview(
  context: SpotProcurementPaymentReviewActionContext
) {
  if (paymentReviewBusyOwnerId !== context.operationId) return;
  paymentReviewBusyOwnerId = 0;
  actionBusy.value = false;
}

function confirmA5PaymentApprove(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementPaymentReviewAction({
    decision: "approve",
    capture: () =>
      capturePaymentReviewContext("approve", payload, "real_payment"),
    preflight: (context) =>
      prepareSpotProcurementPaymentReviewAction({
        ...context,
        decision: "approve",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    stale: stalePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmA5PaymentReturn(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementPaymentReviewAction({
    decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
    capture: () =>
      capturePaymentReviewContext(
        resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        payload,
        "real_payment"
      ),
    preflight: (context) =>
      prepareSpotProcurementPaymentReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    stale: stalePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmLegacyPaymentApprove(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementPaymentReviewAction({
    decision: "approve",
    capture: () =>
      capturePaymentReviewContext("approve", payload, "legacy"),
    preflight: (context) =>
      prepareSpotProcurementPaymentReviewAction({
        ...context,
        decision: "approve",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    stale: stalePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmLegacyPaymentReturn(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementPaymentReviewAction({
    decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
    capture: () =>
      capturePaymentReviewContext(
        resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        payload,
        "legacy"
      ),
    preflight: (context) =>
      prepareSpotProcurementPaymentReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    stale: stalePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function openConfirmation(kind: ConfirmationKind) {
  if (kind === "download") {
    const current = detail.value;
    if (!current || actionBusy.value) return;
    void (async () => {
      actionBusy.value = true;
      try {
        await downloadSpotProcurementPaymentApprovalFormWithCapability(
          current.payment.id,
          current.paymentPdf.businessType,
          current.paymentPdf.businessId,
          {}
        );
        showSuccess("付款审批单已开始下载。");
      } catch (error) {
        showError(error, "付款审批单下载失败，请稍后重试");
      } finally {
        actionBusy.value = false;
      }
    })();
    return;
  }
  const configs: Record<ConfirmationKind, Omit<typeof confirmation, "visible" | "kind">> = {
    withdraw: { title: "撤回付款审批", description: "仅经办人可撤回审批中的付款申请。", confirmText: "确认撤回", confirmTheme: "danger", requireReason: false, requirePassword: false, reasonLabel: "撤回说明" },
    abandon_payment_draft: { title: "删除付款草稿", description: "彻底删除尚未提交的付款草稿，释放余额预占，保留审计记录。删除后无法恢复。", confirmText: "确认删除付款草稿", confirmTheme: "danger", requireReason: true, requirePassword: false, reasonLabel: "删除原因" },
    void: { title: "作废付款申请", description: "付款执行前可作废；作废会保留完整审计历史。", confirmText: "确认作废", confirmTheme: "danger", requireReason: true, requirePassword: false, reasonLabel: "作废原因" },
    download: { title: "下载付款审批单", description: "审批单下载会写入下载人、原因和审计轨迹。", confirmText: "确认下载", confirmTheme: "primary", requireReason: true, requirePassword: true, reasonLabel: "下载用途" }
  };
  Object.assign(confirmation, configs[kind], { visible: true, kind }); confirmationError.value = "";
}

async function confirmAction(values: { reason: string; password: string }) {
  const current = detail.value; if (!current) return;
  actionBusy.value = true; confirmationError.value = "";
  let nextPaymentId: string | null = null;
  try {
    if (confirmation.kind === "withdraw") {
      const result = await withdrawSpotProcurementPaymentWithCapability(current.payment.id); nextPaymentId = result.newDraftPaymentId ?? null; latestApprovalFlow.value = null; resetApprovalEditorState(); showSuccess("付款审批已撤回。");
    } else if (confirmation.kind === "abandon_payment_draft") {
      await abandonSpotProcurementPaymentDraftWithCapability(current.payment.id, {
        expectedUpdatedAt: current.payment.updatedAt,
        reason: values.reason
      });
      showSuccess("付款草稿已删除，余额预占已释放，审计记录保留。");
      confirmation.visible = false;
      await router.replace(`/零星采购/${encodeURIComponent(current.payment.procurement.id)}`);
      return;
    } else if (confirmation.kind === "void") {
      await voidSpotProcurementPaymentWithCapability(current.payment.id, { reason: values.reason }); latestApprovalFlow.value = null; showSuccess("付款申请已作废。");
    } else if (confirmation.kind === "download") {
      await downloadSpotProcurementPaymentApprovalFormWithCapability(current.payment.id, current.paymentPdf.businessType, current.paymentPdf.businessId, { downloadReason: "零星材料付款审批单下载" }); showSuccess("付款审批单已开始下载。");
    }
    confirmation.visible = false;
    if (nextPaymentId) {
      progressReloadNonce.value += 1;
      await router.replace(
        `/零星材料付款/${encodeURIComponent(nextPaymentId)}?tab=business`
      );
      return;
    }
    await loadDetail();
    if (confirmation.kind === "withdraw" || confirmation.kind === "void") {
      progressReloadNonce.value += 1;
    }
  } catch (error) { confirmationError.value = formatUnknownApiError(error, "操作失败"); showError(error, "操作失败"); }
  finally { actionBusy.value = false; }
}

function registeredAttemptKey(paymentIdCoordinate: string) {
  return auth.user?.id ? `spot-registered-execution:${auth.user.id}:${paymentIdCoordinate}` : null;
}

function readRegisteredAttempt(paymentIdCoordinate: string) {
  const key = registeredAttemptKey(paymentIdCoordinate);
  if (!key) return null;
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? JSON.parse(saved) as ExecutionAttempt : null;
  } catch {
    return null;
  }
}

function forgetRegisteredAttempt(paymentIdCoordinate: string) {
  const key = registeredAttemptKey(paymentIdCoordinate);
  try { if (key) sessionStorage.removeItem(key); } catch { /* The server receipt remains authoritative. */ }
}

function recordedRegisteredAttempt(view: SpotProcurementPaymentDetailReadModel, attempt: ExecutionAttempt) {
  return view.executions.some(execution => (execution.actualPayerCompanyId || execution.actualPayerKind === "public_cash") &&
    execution.amountCents === attempt.amountCents && execution.paymentMethod === attempt.paymentMethod &&
    attempt.voucherFileIds.length > 0 && execution.vouchers?.length === attempt.voucherFileIds.length &&
    attempt.voucherFileIds.every(id => execution.vouchers?.some(voucher => voucher.fileId === id)));
}

function eligibleFundingSources(account: FundAccount) {
  return eligibleOperationalFundingSources(account, {
    projectId: payment.value?.project.id,
    originalDebtorCompanyId: detail.value?.originalDebtorCompanyId
  });
}
function fundingSourceLabel(source: FundAccount["sources"][number]) {
  return operationalFundingSourceLabel(source, "已核对资金");
}

function payerAccountOptions() {
  return fundingAccounts.value.filter(account => {
    const allowedKind = canExecuteFundAccount(account, effectiveRoles.value, {
      backendAllowsPublicCash: canRecordPublicCashPayment.value,
      backendAllowsCompany: canRecordCompanyPayment.value
    });
    return allowedKind && account.active && Boolean(account.currentRegistrationId) && Boolean(account.asOfDate);
  });
}

function formatPayerAccountOptionLabel(account: FundAccount) {
  const asOf = formatBeijingDate(account.asOfDate, "未核对");
  const bal = account.balanceYuan !== null ? `余额 ${formatYuanDisplay(account.balanceYuan)}` : "余额待核对";
  return `${account.name}（核对日 ${asOf} · ${bal}）`;
}

function displayFundingScopeKey() {
  return payerAccountOptions().some(account => account.scopeKey === fundingScopeKey.value)
    ? fundingScopeKey.value
    : "";
}

function handleFundingScopeChange(value: unknown) {
  fundingScopeKey.value = String(value ?? "");
  fundingManualSourceMode.value = false;
}

const isCrossCompanySpotProxy = computed(() =>
  Boolean(
    fundingAccount.value &&
      isCrossCompanyOperationalProxy(
        fundingAccount.value,
        detail.value?.originalDebtorCompanyId ?? detail.value?.payment.payerCompanyEntityId
      )
  )
);

const spotAutoPoolSources = computed(() => {
  if (!fundingAccount.value) return [];
  return eligibleFundingSources(fundingAccount.value)
    .filter((source): source is FundAccount["sources"][number] & { id: string } => Boolean(source.id))
    .map((source) => ({
      id: source.id,
      label: fundingSourceLabel(source),
      amountYuan: source.amountYuan ?? "0.00"
    }));
});

function emptyFundingAccountsHint() {
  const scoped = fundingAccounts.value.filter(account =>
    canExecuteFundAccount(account, effectiveRoles.value, {
      backendAllowsPublicCash: canRecordPublicCashPayment.value,
      backendAllowsCompany: canRecordCompanyPayment.value
    })
  );
  if (!scoped.some(account => account.active && account.currentRegistrationId && Boolean(account.asOfDate))) {
    return "当前尚未在「资金账户」完成公司或公共现金余额核对登记；请先登记期初核对。";
  }
  return "当前暂无可用的已核对资金账户；请前往「资金账户」核对账户状态。";
}

async function loadFundingAccounts() {
  const coordinate = executionOpenedPaymentId;
  const request = ++latestFundingRequest;
  const isCurrent = () => Boolean(coordinate && coordinate === executionOpenedPaymentId && coordinate === paymentId.value && request === latestFundingRequest);
  if (!isCurrent() || !canChooseRegisteredFunding.value || !actionEnabled("record_execution")) return;
  fundingError.value = "";
  fundingLoading.value = true;
  try {
    const response = await fetchFundAccounts(isCurrent, { includeSourceOwnership: true });
    if (isCurrent()) {
      fundingAccounts.value = response.accounts;
      const options = payerAccountOptions();
      if (fundingScopeKey.value && !options.some(account => account.scopeKey === fundingScopeKey.value)) {
        fundingScopeKey.value = "";
      }
      if (!fundingScopeKey.value && !executionAttempt.value?.registeredFunding) {
        const preferPublicCash = Boolean(
          cashOnlyExecution.value ||
          (detail.value?.payment.payerAccountKind === "public_cash" && canRecordPublicCashPayment.value)
        );
        if (preferPublicCash && options.some(account => account.scopeKey === "public_cash")) {
          fundingScopeKey.value = "public_cash";
        } else if (options.length === 1) {
          fundingScopeKey.value = options[0]!.scopeKey;
        }
      }
    }
  } catch (error) {
    if (isCurrent()) fundingError.value = formatUnknownApiError(error, "已登记资金账户读取失败");
  } finally {
    if (isCurrent()) fundingLoading.value = false;
  }
}

function selectedRegisteredFunding(payload: PaymentExecutionSubmitPayload): SpotRegisteredFundingInput {
  if (!canChooseRegisteredFunding.value) throw new Error("当前岗位不可使用登记资金账户");
  const account = payerAccountOptions().find(row => row.scopeKey === fundingScopeKey.value);
  if (!account?.currentRegistrationId) throw new Error("请选择有权使用的已核对资金账户");
  const eligibleSources = eligibleFundingSources(account);
  const policy = resolveOperationalPaymentOpeningPolicy({
    asOfDate: account.asOfDate,
    balanceYuan: account.balanceYuan,
    paidAt: payload.paidAt,
    hasEligibleSources: eligibleSources.length > 0,
    actionLabel: "付款"
  });
  const effectiveTreatment = policy.forcedTreatment ?? fundingOpeningTreatment.value;
  const policyError = validateOperationalPaymentOpeningSelection(
    policy,
    effectiveTreatment,
    fundingOpeningReason.value
  );
  if (policyError) throw new Error(policyError);
  if (effectiveTreatment === "included_in_opening") {
    return {
      scopeKey: account.scopeKey,
      expectedRegistrationId: account.currentRegistrationId,
      openingTreatment: "included_in_opening",
      openingReason: fundingOpeningReason.value.trim(),
      ...(fundingOpeningEvidence.value.trim() ? { openingEvidence: fundingOpeningEvidence.value.trim() } : {}),
      sourceAllocations: []
    };
  }
  if (!fundingManualSourceMode.value) {
    const targetCents = BigInt(yuanTextToCentsText(payload.amountYuan));
    planOperationalAutoAllocations({
      account,
      amountCents: targetCents,
      projectId: payment.value?.project.id,
      originalDebtorCompanyId: detail.value?.originalDebtorCompanyId
    });
    return {
      scopeKey: account.scopeKey,
      expectedRegistrationId: account.currentRegistrationId,
      openingTreatment: "not_included",
      autoAllocateSources: true
    };
  }
  const sourceAllocations = eligibleSources.flatMap(source => {
    const entered = fundingAmounts.value[source.id!]?.trim();
    if (!entered) return [];
    const amountCents = yuanTextToCentsText(entered);
    if (BigInt(amountCents) === 0n) return [];
    const [yuan, fraction = ""] = source.amountYuan!.split(".");
    if (BigInt(amountCents) * 100n > BigInt(yuan + fraction.padEnd(4, "0"))) throw new Error("来源使用金额不能超过可用余额");
    return [{sourceBatchId: source.id!, amountCents}];
  });
  if (sourceAllocations.reduce((total, source) => total + BigInt(source.amountCents), 0n) !== BigInt(yuanTextToCentsText(payload.amountYuan))) {
    throw new Error("各资金来源使用金额的合计必须等于本次实付款");
  }
  return {
    scopeKey: account.scopeKey,
    expectedRegistrationId: account.currentRegistrationId,
    openingTreatment: "not_included",
    sourceAllocations
  };
}

const spotVoidRemainingAfterPay = ref(false);
const spotVoidRemainingReason = ref("");
const spotVoidDialogVisible = ref(false);
const spotVoidDialogLoading = ref(false);
const spotVoidDialogError = ref<string | null>(null);

const spotRemainingCentsForVoid = computed<bigint>(() => {
  const d = detail.value;
  if (!d) return 0n;
  const raw =
    d.payment.remainingCompanyPaymentAmountCents ??
    d.companyPayment?.remainingAmountCents ??
    d.payment.remainingAmountCents ??
    "0";
  try {
    const val = BigInt(raw);
    return val > 0n ? val : 0n;
  } catch {
    return 0n;
  }
});

const spotPaidCentsForVoid = computed<bigint>(() => {
  const d = detail.value;
  if (!d) return 0n;
  const raw =
    d.payment.paidAmountCents ??
    d.companyPayment?.paidAmountCents ??
    d.payment.actualPaidAmountCents ??
    "0";
  try {
    const val = BigInt(raw);
    return val > 0n ? val : 0n;
  } catch {
    return 0n;
  }
});

const spotApprovedCentsForVoid = computed<bigint>(() => {
  const d = detail.value;
  if (!d) return 0n;
  const raw = d.payment.effectiveCompanyPaymentAmountCents ?? d.companyPayment?.approvedAmountCents ?? d.payment.approvalAmountCents ?? "0";
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
});

const spotShortClosedNotice = computed(() => {
  const p = payment.value;
  if (!p) return null;
  let canceledCents = 0n;
  try {
    canceledCents = BigInt(p.canceledCompanyPaymentAmountCents ?? "0");
  } catch {
    canceledCents = 0n;
  }
  if (!p.closedShortAt && canceledCents <= 0n) return null;
  const parts: string[] = [];
  if (canceledCents > 0n) {
    parts.push(`已作废余款 ${formatCentsDisplay(canceledCents.toString())}`);
  }
  if (p.closedShortReason?.trim()) {
    parts.push(`原因：${p.closedShortReason.trim()}`);
  }
  if (p.closedShortAt) {
    parts.push(`时间：${dateTime(p.closedShortAt)}`);
  }
  return {
    title: p.status === "voided" ? "本零星材料付款单已整单作废" : "本零星材料付款单已按实结清（余款已作废）",
    message: parts.join(" · ") || "已完成剩余未付金额作废处理。"
  };
});

function formatSpotPlainYuan(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  return `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function spotRemainingAfterEnterCents(amountYuanText: string): bigint {
  const totalRem = spotRemainingCentsForVoid.value;
  if (totalRem <= 0n) return 0n;
  const trimmed = (amountYuanText || "").trim();
  if (!trimmed) return 0n;
  try {
    const entered = BigInt(yuanTextToCentsText(trimmed));
    if (entered <= 0n || entered >= totalRem) return 0n;
    return totalRem - entered;
  } catch {
    return 0n;
  }
}

function handleSpotExecutionAmountChange(amountYuanText: string) {
  if (executionAttempt.value) return;
  if (spotRemainingAfterEnterCents(amountYuanText) <= 0n) {
    spotVoidRemainingAfterPay.value = false;
    spotVoidRemainingReason.value = "";
  }
}

function validateSpotExecutionExtra(payload: { amountYuan: string; paidAt: string }): string {
  if (executionAttempt.value) return "";
  const remainingAfter = spotRemainingAfterEnterCents(payload.amountYuan);
  const shouldVoidSpotRemaining = spotVoidRemainingAfterPay.value && remainingAfter > 0n;
  if (shouldVoidSpotRemaining) {
    const reason = spotVoidRemainingReason.value.trim();
    if (reason.length < 2 || reason.length > 500) {
      return "勾选作废剩余未付金额时，请填写作废原因（2-500字）";
    }
  }
  return "";
}

function openSpotVoidDialog() {
  spotVoidDialogError.value = null;
  spotVoidDialogVisible.value = true;
}

async function voidSpotProcurementPaymentRemainingWithCapability(
  paymentId: string,
  payload: Parameters<typeof voidSpotProcurementPaymentRemaining>[1]
) {
  const fresh = await fetchSpotProcurementPaymentDetail(paymentId);
  const operationAllowed = fresh.canVoidRemaining;
  if (!operationAllowed) throw new Error("当前零星材料付款单不可作废未付金额或权限已变化，请刷新页面");
  return voidSpotProcurementPaymentRemaining(paymentId, payload);
}

async function confirmSpotVoidRemaining(payload: { reason: string; confirmationPassword: string }) {
  if (!payment.value || spotVoidDialogLoading.value) return;
  spotVoidDialogLoading.value = true;
  spotVoidDialogError.value = null;
  try {
    await voidSpotProcurementPaymentRemainingWithCapability(payment.value.id, payload);
    spotVoidDialogVisible.value = false;
    showSuccess(
      spotPaidCentsForVoid.value === 0n
        ? "已整单作废该零星材料未付付款单。"
        : "已按实结清并作废剩余未付金额。"
    );
    await loadDetail();
  } catch (err) {
    spotVoidDialogError.value = formatUnknownApiError(err, "作废剩余未付金额失败");
  } finally {
    spotVoidDialogLoading.value = false;
  }
}

async function prepareExecutionAttempt(
  payload: PaymentExecutionSubmitPayload,
  paymentIdCoordinate: string,
): Promise<ExecutionAttempt> {
  const registeredFunding = selectedRegisteredFunding(payload);
  const proxyRequired = registeredFunding
    ? requiresDirectorProxyReason(
        registeredFunding.scopeKey === "public_cash" ? "public_cash" : "company",
        effectiveRoles.value
      )
    : isDirectorProxyExecution.value;
  const proxyError = validateDirectorProxyReason(directorProxyReason.value, proxyRequired);
  if (proxyError) throw new Error(proxyError);
  const normalizedProxyReason = normalizeDirectorProxyReason(directorProxyReason.value, proxyRequired);
  const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
    bankFeeYuan.value,
    Boolean(registeredFunding && registeredFunding.scopeKey !== "public_cash")
  );
  const remainingAfter = spotRemainingAfterEnterCents(payload.amountYuan);
  const shouldVoidSpotRemaining = spotVoidRemainingAfterPay.value && remainingAfter > 0n;
  const spotVoidReason = spotVoidRemainingReason.value.trim();
  if (shouldVoidSpotRemaining && (spotVoidReason.length < 2 || spotVoidReason.length > 500)) {
    throw new Error("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
  }
  const actualPayerName = fundingAccount.value?.name;
  const prepared = await prepareSpotExecutionWithUploads(
    {
      amountYuan: payload.amountYuan,
      paidAt: payload.paidAt,
      paymentMethod: payload.paymentMethod,
      paymentChannelId: payload.paymentChannelId,
      randomUUID: globalThis.crypto?.randomUUID
        ? () => globalThis.crypto.randomUUID()
        : null
    },
    payload.files,
    (file, fileName) =>
      uploadSpotProcurementExecutionVoucherWithCapability(
        paymentIdCoordinate,
        file,
        fileName
      ),
    payload.paymentMethod === "cash" ? "请上传商家收据" : "请上传付款成功凭证"
  );
  return { ...prepared, amountYuan: payload.amountYuan, paidAtInput: payload.paidAt,
    ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
    ...(bankFeeCents ? { bankFeeCents } : {}),
    ...(shouldVoidSpotRemaining
      ? { voidRemainingAfterPayment: true, voidRemainingReason: spotVoidReason }
      : {}),
    ...(registeredFunding ? {registeredFunding, actualPayerName} : {}) };

}

function openExecution(trigger: HTMLElement | null = null) {
  const current = detail.value;
  if (!current || !actionEnabled("record_execution")) return;
  executionOpenedPaymentId = current.payment.id;
  latestFundingRequest += 1;
  executionAttempt.value ??= readRegisteredAttempt(current.payment.id);
  fundingAccounts.value = [];
  fundingScopeKey.value = "";
  fundingOpeningTreatment.value = "not_included";
  fundingOpeningReason.value = "";
  fundingOpeningEvidence.value = "";
  directorProxyReason.value = executionAttempt.value?.directorProxyReason ?? "";
  const rawBankFeeCents = executionAttempt.value?.bankFeeCents?.trim() ?? "";
  bankFeeYuan.value = CENTS_INT_TEXT_PATTERN.test(rawBankFeeCents)
    ? centsTextToYuanText(rawBankFeeCents).replaceAll(",", "")
    : "";
  spotVoidRemainingAfterPay.value = Boolean(executionAttempt.value?.voidRemainingAfterPayment);
  spotVoidRemainingReason.value = executionAttempt.value?.voidRemainingReason ?? "";
  fundingAmounts.value = {};
  fundingLoading.value = false;
  fundingError.value = "";

  clearExecutionFocusRestore();
  executionTriggerElement = trigger;
  executionError.value = "";
  executionVisible.value = true;
  if (!executionAttempt.value?.registeredFunding) {
    void loadFundingAccounts();
  }
}

async function submitExecution(payload: PaymentExecutionSubmitPayload) {
  if (actionBusy.value) return;
  const current = detail.value;
  if (
    !current ||
    !executionOpenedPaymentId ||
    paymentId.value !== executionOpenedPaymentId ||
    current.payment.id !== executionOpenedPaymentId
  ) {
    resetExecutionEditorState();
    stopStaleApplicationOperation();
    return;
  }
  const operationPaymentId = executionOpenedPaymentId;
  const actorId = auth.user?.id;
  actionBusy.value = true;
  executionError.value = "";
  try {
    const retryAttempt = executionAttempt.value;
    const attempt = retryAttempt ?? (await prepareExecutionAttempt(payload, operationPaymentId));
    if (
      paymentId.value !== operationPaymentId ||
      executionOpenedPaymentId !== operationPaymentId || auth.user?.id !== actorId
    ) return;
    executionAttempt.value = attempt;
    if (attempt.registeredFunding) {
      const key = registeredAttemptKey(operationPaymentId);
      if (!key) throw new Error("登录状态已变化，请重新登录后登记");
      sessionStorage.setItem(key, JSON.stringify(attempt));
    }
    let alreadyRecorded = false;
    if (attempt.registeredFunding) {
      const recovery = await fetchSpotProcurementPaymentDetail(operationPaymentId);
      if (
        paymentId.value !== operationPaymentId ||
        executionOpenedPaymentId !== operationPaymentId || auth.user?.id !== actorId
      ) return;
      if (recovery.payment.id !== operationPaymentId) throw new Error("付款坐标已变化，请刷新详情后重试");
      alreadyRecorded = Boolean(retryAttempt && recordedRegisteredAttempt(recovery, retryAttempt));
      if (
        !alreadyRecorded &&
        attempt.registeredFunding.scopeKey !== "public_cash" &&
        recovery.payment.payerAccountKind === "company" &&
        !recovery.originalDebtorCompanyId
      ) {
        throw new Error("原债公司尚待核对，请核对原单");
      }
    }
    if (!alreadyRecorded) await recordSpotProcurementPaymentExecutionWithCapability(operationPaymentId, {
      idempotencyKey: attempt.idempotencyKey,
      amountCents: attempt.amountCents,
      paidAt: attempt.paidAt,
      paymentMethod: attempt.paymentMethod,
      paymentChannelId: attempt.paymentChannelId,
      voucherFileIds: attempt.voucherFileIds,
      ...(attempt.registeredFunding ? {registeredFunding: attempt.registeredFunding} : {}),
      ...(attempt.directorProxyReason ? { directorProxyReason: attempt.directorProxyReason } : {}),
      ...(attempt.bankFeeCents ? { bankFeeCents: attempt.bankFeeCents } : {}),
      ...(attempt.voidRemainingAfterPayment
        ? {
            voidRemainingAfterPayment: true,
            voidRemainingReason: attempt.voidRemainingReason
          }
        : {}),
      confirmationPassword: payload.confirmationPassword
    });
    spotVoidRemainingAfterPay.value = false;
    spotVoidRemainingReason.value = "";
    if (
      paymentId.value !== operationPaymentId ||
      executionOpenedPaymentId !== operationPaymentId
    ) return;
    if (attempt.registeredFunding) forgetRegisteredAttempt(operationPaymentId);
    resetExecutionAttempt();
    executionVisible.value = false;
    showSuccess(props.workbenchAction ? "实际付款与凭证已登记。" : "实际付款与凭证已登记，累计实付和剩余待付已同步更新。");
    await loadDetail();
    if (paymentId.value !== operationPaymentId) return;
    if (!props.workbenchAction) await selectPaymentTab("executions");
    await restoreExecutionTriggerFocus();
  } catch (error) {
    if (paymentId.value !== operationPaymentId) return;
    executionError.value = formatUnknownApiError(error, "实际付款登记失败");
  } finally {
    if (paymentId.value === operationPaymentId) actionBusy.value = false;
  }
}

async function updateSpotProcurementPaymentDraftWithCapability(
  paymentIdCoordinate: string,
  body: Parameters<typeof updateSpotProcurementPaymentDraft>[1]
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "edit_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款草稿不可编辑");
  return updateSpotProcurementPaymentDraft(paymentIdCoordinate, body);
}

async function updateSpotProcurementPaymentPayerWithCapability(
  paymentIdCoordinate: string,
  body: Parameters<typeof updateSpotProcurementPaymentPayer>[1]
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "manage_payer" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款主体不可调整");
  return updateSpotProcurementPaymentPayer(paymentIdCoordinate, body);
}

async function abandonSpotProcurementPaymentDraftWithCapability(
  paymentIdCoordinate: string,
  body: Parameters<typeof abandonSpotProcurementPaymentDraft>[1]
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "abandon_payment_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款草稿不可放弃");
  return abandonSpotProcurementPaymentDraft(paymentIdCoordinate, body);
}

async function withdrawSpotProcurementPaymentWithCapability(
  paymentIdCoordinate: string
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "withdraw_approval" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款审批不可撤回");
  return withdrawSpotProcurementPayment(paymentIdCoordinate);
}

async function recordSpotProcurementPaymentExecutionWithCapability(
  paymentIdCoordinate: string,
  body: Parameters<typeof recordSpotProcurementPaymentExecution>[1]
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "record_execution" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款不可登记实付");
  return recordSpotProcurementPaymentExecution(paymentIdCoordinate, body);
}

async function submitSpotProcurementPaymentWithCapability(
  paymentIdCoordinate: string
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "submit_approval" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款不可提交审批");
  return submitSpotProcurementPayment(paymentIdCoordinate);
}

async function voidSpotProcurementPaymentWithCapability(
  paymentIdCoordinate: string,
  body: Parameters<typeof voidSpotProcurementPayment>[1]
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "void_payment" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款不可作废");
  return voidSpotProcurementPayment(paymentIdCoordinate, body);
}

async function downloadSpotProcurementPaymentApprovalFormWithCapability(
  paymentIdCoordinate: string,
  businessType: string,
  businessId: string,
  body: { confirmationPassword?: string; downloadReason?: string } = {}
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "download_payment_pdf" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款审批单不可下载");
  return downloadApprovalForm(businessType, businessId, body);
}

async function uploadSpotProcurementPaymentDraftFileWithCapability(
  paymentIdCoordinate: string,
  file: File,
  fileName: string
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "edit_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款草稿不可上传附件");
  return uploadSpotProcurementPaymentDraftFile(
    paymentIdCoordinate,
    file,
    fileName
  );
}

async function uploadSpotProcurementExecutionVoucherWithCapability(
  paymentIdCoordinate: string,
  file: File,
  fileName: string
) {
  const capability = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
  const matchesRequestedPayment = capability.payment.id === paymentIdCoordinate;
  if (!matchesRequestedPayment) throw new Error("付款坐标已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "record_execution" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购付款不可上传实付凭证");
  return uploadSpotProcurementExecutionVoucherFile(
    paymentIdCoordinate,
    file,
    fileName
  );
}

async function closeExecution() {
  executionVisible.value = false;
  executionError.value = "";
  if (executionAttempt.value) {
    showSuccess("本次付款登记参数已安全保留；下次重试会沿用本次提交记录和已上传凭证，不会重复记账。");
  }
  await restoreExecutionTriggerFocus();
}

async function restoreExecutionTriggerFocus() {
  await nextTick();
  const trigger = executionTriggerElement;
  clearExecutionFocusRestore();
  if (!trigger?.isConnected) {
    clearExecutionCoordinates();
    return;
  }
  const focusAfterClose = () => {
    const openDrawer = [...document.querySelectorAll<HTMLElement>(
      ".payment-execution-drawer.jg-fullscreen-page--open"
    )].some((element) => element.getClientRects().length > 0);
    if (openDrawer) return false;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    clearExecutionFocusRestore();
    clearExecutionCoordinates();
    return true;
  };
  if (focusAfterClose()) return;
  let remainingMutations = 12;
  executionFocusObserver = new MutationObserver(() => {
    if (focusAfterClose()) return;
    remainingMutations -= 1;
    if (remainingMutations <= 0) {
      clearExecutionFocusRestore();
      clearExecutionCoordinates();
    }
  });
  executionFocusObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style"]
  });
  executionFocusTimeout = window.setTimeout(() => {
    focusAfterClose();
    clearExecutionFocusRestore();
    clearExecutionCoordinates();
  }, 750);
}

function clearExecutionFocusRestore() {
  executionFocusObserver?.disconnect();
  executionFocusObserver = null;
  if (executionFocusTimeout !== null) window.clearTimeout(executionFocusTimeout);
  executionFocusTimeout = null;
}

function clearExecutionCoordinates() {
  executionTriggerElement = null;
  executionOpenedPaymentId = null;
}

function resetExecutionEditorState() {
  clearExecutionFocusRestore();
  executionVisible.value = false;
  executionError.value = "";
  spotVoidRemainingAfterPay.value = false;
  spotVoidRemainingReason.value = "";
  spotVoidDialogVisible.value = false;
  spotVoidDialogError.value = null;
  clearExecutionCoordinates();
  resetExecutionAttempt();
}

watch(() => auth.user?.id, resetExecutionEditorState);

onBeforeUnmount(clearExecutionFocusRestore);
onBeforeUnmount(() => {
  paymentReviewComponentActive = false;
  paymentReviewBusyOwnerId = 0;
  invalidatePaymentReviewSelection();
  refundOperationSequence += 1;
  refundAttempt.value = null;
  actionBusy.value = false;
});

async function submitRefund() {
  const current = detail.value;
  const operationId = ++refundOperationSequence;
  const file = selectedUploadFiles(refundFiles.value)[0];
  if (!current || !file) {
    actionState.value = "error";
    actionMessage.value = file ? "付款详情尚未读取，请刷新后重试" : "请选择退款到账凭证";
    return;
  }
  actionBusy.value = true;
  actionMessage.value = "";
  try {
    const paymentIdCoordinate = current.payment.id;
    const procurementId = current.payment.procurement.id;
    const operationCurrent = () =>
      operationId === refundOperationSequence &&
      paymentId.value === paymentIdCoordinate &&
      detail.value?.payment.procurement.id === procurementId;
    const fresh = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
    if (!operationCurrent()) return;
    const operationAllowed =
      fresh.currentTask.key === "record_refund" &&
      fresh.currentTask.enabled === true;
    const expected = fresh.discrepancy?.refundExpectedAmountCents;
    if (
      fresh.payment.id !== paymentIdCoordinate ||
      fresh.payment.procurement.id !== procurementId ||
      !expected
    ) {
      throw new Error("当前付款已不可登记退款，请刷新后重试");
    }
    if (!operationAllowed) throw new Error("当前付款已不可登记退款，请刷新后重试");
    const retained = refundAttempt.value;
    if (retained && (retained.paymentId !== paymentIdCoordinate || retained.procurementId !== procurementId)) {
      refundAttempt.value = null;
      throw new Error("退款办理对象已变化，请重新选择凭证");
    }
    if (retained && retained.payload.amountCents !== expected) {
      refundAttempt.value = null;
      throw new Error("待退款金额已变化，请刷新后重试");
    }
    const payload = retained?.payload ?? await prepareSpotRefundWithUpload(
      {
        amountYuan: centsTextToInputYuanText(expected),
        receivedAt: refundForm.receivedAt,
        refundMethod: refundForm.refundMethod,
        randomUUID: globalThis.crypto?.randomUUID ? () => globalThis.crypto.randomUUID() : null
      },
      file,
      (uploadFile, fileName) =>
        uploadSpotProcurementRefundVoucherForPayment(
          paymentIdCoordinate, procurementId, uploadFile, fileName, undefined, operationCurrent
        )
    );
    if (!operationCurrent()) return;
    refundAttempt.value = { paymentId: paymentIdCoordinate, procurementId, payload };
    const result = await recordSpotProcurementRefundForPayment(paymentIdCoordinate, procurementId, payload, operationCurrent) as {
      refund: { amountCents: string; receivedAt: string };
      discrepancy: { status: string };
    };
    if (!operationCurrent()) return;
    refundCompletedReceipt.value = {
      ...result.refund,
      status: result.discrepancy.status
    };
    refundDetailRefreshed.value = false;
    refundAttempt.value = null;
    actionState.value = "success";
    actionMessage.value = "退款到账事实和凭证已登记";
    refundFiles.value = [];
    try {
      const refreshed = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate);
      if (operationCurrent() && refreshed.payment.id === current.payment.id && refreshed.payment.procurement.id === procurementId) {
        detail.value = structuredClone(refreshed);
        spotProcurementPaymentCapability.value = refreshed;
        refundDetailRefreshed.value = true;
      }
    } catch { /* keep the exact 201 business receipt without presenting stale payment totals */ }
  } catch (error) {
    if (operationId !== refundOperationSequence || paymentId.value !== current?.payment.id) return;
    actionState.value = "error";
    actionMessage.value = formatUnknownApiError(error, "退款登记失败");
  } finally {
    if (operationId === refundOperationSequence && paymentId.value === current?.payment.id) actionBusy.value = false;
  }
}
function cancelConfirmation() {
  confirmationError.value = "";
}
function resetExecutionAttempt() {
  executionAttempt.value = null;
  executionError.value = "";
  spotVoidRemainingAfterPay.value = false;
  spotVoidRemainingReason.value = "";
}
function selectedUploadFiles(files: JgUploaderFileItem[]) { return files.map((file) => file.localFile).filter((file): file is File => file instanceof File); }
function paymentDraftPreparationInput(
  current: SpotProcurementPaymentDetailReadModel,
  source: PaymentApplicationDraft = editForm
) {
  const lines = source.lines.filter((line) => line.included);
  assertPaymentQuantitiesWithinApproval(lines);
  const payee = resolveSpotPaymentMerchantPayee(
    source.paymentType === "handler_reimbursement"
      ? {
          paymentType: "handler_reimbursement",
          merchantName: source.merchantName,
          handlerPayeeNameSnapshot: current.payment.handler.name
        }
      : {
          paymentType: "company_direct",
          merchantName: source.merchantName,
          payeeDiffersFromMerchant: source.payeeDiffersFromMerchant,
          payeeName: source.payeeName,
          mismatchNote: source.merchantPayeeMismatchNote
        }
  );
  return {
    paymentType: source.paymentType,
    merchantName: payee.merchantName,
    payeeName: payee.payeeName,
    merchantPayeeMismatchNote: payee.merchantPayeeMismatchNote,
    paymentLines: lines,
    paymentMethods: source.paymentMethods,
    channels: source.channels
  };
}
function getSessionStorage() {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; }
  catch { return null; }
}
function clonePaymentApplicationDraft(source: PaymentApplicationDraft): PaymentApplicationDraft {
  return {
    ...source,
    paymentMethods: [...source.paymentMethods],
    lines: source.lines.map((line) => ({ ...line })),
    channels: source.channels.map((channel) => ({ ...channel }))
  };
}
function isCurrentApplicationOperation(token: number, paymentIdValue: string) {
  return token === applicationOperationToken &&
    paymentId.value === paymentIdValue &&
    detail.value?.payment.id === paymentIdValue;
}
function assertCurrentApplicationOperation(token: number, paymentIdValue: string) {
  if (!isCurrentApplicationOperation(token, paymentIdValue)) {
    throw new StaleApplicationOperationError();
  }
}
function persistLocalApplicationDraft(
  paymentIdValue: string,
  currentStep: 0 | 1 | 2 | 3,
  source: PaymentApplicationDraft = editForm,
  updateNotice = true
) {
  const storage = getSessionStorage();
  const userId = auth.user?.id;
  if (!storage || !userId) return false;
  const resumeStep = Math.min(currentStep, 2) as 0 | 1 | 2;
  const saved = writeSpotPaymentLocalDraft(
    storage,
    paymentIdValue,
    userId,
    resumeStep,
    source as PaymentApplicationDraft & { [key: string]: unknown }
  );
  if (saved && updateNotice) {
    applicationLocalDraftNotice.value = "本机草稿只保存第 1—2 步业务字段，尚未同步服务器；账号、开户行和附件未保存。";
  }
  return saved;
}
function clearLocalApplicationDraft(paymentIdValue: string) {
  const storage = getSessionStorage();
  const userId = auth.user?.id;
  if (storage && userId) clearSpotPaymentLocalDraft(storage, paymentIdValue, userId);
}
function assertPaymentQuantitiesWithinApproval(lines: PaymentApplicationDraft["lines"]) {
  for (const line of lines) {
    if (
      /^\d+(?:\.\d{1,2})?$/u.test(line.paymentQuantity.trim()) &&
      /^\d+(?:\.\d{1,2})?$/u.test(line.approvedQuantity.trim()) &&
      compareDecimalText(line.paymentQuantity, line.approvedQuantity) > 0
    ) {
      throw new Error(`${line.materialName}的付款数量不能超过采购批准数量 ${line.approvedQuantity}`);
    }
  }
}
function compareDecimalText(left: string, right: string) {
  const normalize = (value: string) => {
    const [integer = "0", fraction = ""] = value.trim().split(".");
    return BigInt(`${integer}${fraction.padEnd(2, "0").slice(0, 2)}`);
  };
  const difference = normalize(left) - normalize(right);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}
async function restoreApplicationTriggerFocus() {
  await nextTick();
  const trigger = applicationTriggerElement;
  window.setTimeout(() => {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }, 0);
}
function normalizeAttachmentCategory(value: string) { return ["merchant_receipt", "merchant_quote", "merchant_invoice", "other"].includes(value) ? value as "merchant_receipt" | "merchant_quote" | "merchant_invoice" | "other" : "other" as const; }
function resetApplicationEditorState() {
  applicationOperationToken += 1;
  applicationOpenedPaymentId = null;
  historicalMerchantRequestId += 1;
  applicationVisible.value = false;
  directDraftEditVisible.value = false;
  applicationInitialStep.value = 0;
  applicationError.value = "";
  applicationLocalDraftNotice.value = "";
  attachmentFiles.value = [];
  retainedAttachmentIds.value = [];
  historicalMerchants.value = [];
  applicationTriggerElement = null;
  actionBusy.value = false;
  Object.assign(editForm, {
    paymentType: "company_direct",
    merchantName: "",
    payeeDiffersFromMerchant: false,
    payeeName: "",
    merchantPayeeMismatchNote: "",
    paymentMethods: [],
    lines: [],
    channels: [],
    attachmentCategory: "merchant_quote"
  });
}

const inlineApprovalViewportEnabled = computed(() =>
  Boolean(!props.workbenchAction && payment.value && paymentReviewActionEnabled("review_approval"))
);
const inlineApprovalViewportResetKey = computed(
  () => `${paymentId.value}:${activeTab.value}:${payment.value?.updatedAt ?? ""}:${payment.value?.form ?? ""}`
);
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: inlineApprovalViewportEnabled,
  resetKey: inlineApprovalViewportResetKey
});

const inlineApprovalResetKey = computed(() =>
  [
    paymentId.value,
    payment.value?.form ?? "",
    detail.value?.approval?.status ?? "",
    detail.value?.approval?.currentNodeName ?? "",
    (detail.value?.approval?.currentRoleKeys ?? []).join(","),
    String(detail.value?.approvalTimeline?.length ?? 0)
  ].join(":")
);

watch(
  paymentId,
  () => {
    paymentReviewRouteGeneration += 1;
    paymentReviewBusyOwnerId = 0;
    lastProgressSyncKey = "";
    latestApprovalFlow.value = null;
    spotProcurementPaymentCapability.value = null;
    const interruptedPaymentAction = Boolean(
      applicationOpenedPaymentId || payerOpenedPaymentId || executionOpenedPaymentId
    );
    resetPayerEditorState();
    resetApprovalEditorState();
    resetApplicationEditorState();
    resetExecutionEditorState();
    detail.value = null;
    loadError.value = "";
    actionMessage.value = "";
    if (interruptedPaymentAction) stopStaleApplicationOperation();
    void loadDetail();
  },
  { immediate: true }
);
watch(() => auth.user?.id, () => {
  if (!props.workbenchAction || !paymentId.value) return;
  detail.value = null;
  actionMessage.value = "";
  void loadDetail();
});
let openedWorkbenchExecutionScope = "";
watch([() => props.workbenchAction, paymentId, () => auth.user?.id, () => payment.value?.id, canRegisterInWorkbench],
  ([action, id, actorId, loadedPaymentId, allowed]) => {
    if (action !== "register") {
      openedWorkbenchExecutionScope = "";
      if (action === "record") resetExecutionEditorState();
      return;
    }
    const scope = `${id}:${actorId}`;
    if (!actorId || loadedPaymentId !== id || scope === openedWorkbenchExecutionScope || !allowed) return;
    openedWorkbenchExecutionScope = scope;
    openExecution();
  }, { flush: "post" });
let openedQueryExecutionPaymentId = "";
watch(
  [() => route.query.openPayment, paymentId, () => payment.value?.id, () => actionEnabled("record_execution")],
  ([openFlag, id, loadedPaymentId, allowed]) => {
    if (props.workbenchAction) return;
    if (openFlag !== "1") {
      openedQueryExecutionPaymentId = "";
      return;
    }
    if (!loadedPaymentId || loadedPaymentId !== id || !allowed || openedQueryExecutionPaymentId === id) return;
    openedQueryExecutionPaymentId = id;
    openExecution();
  },
  { flush: "post" }
);
function canInvalidateInvoiceRow(row: {
  status?: string;
  availableActions?: Array<{ key: string; enabled: boolean }>;
}) {
  return (
    row.status === "active" &&
    Boolean(row.availableActions?.some((action) => action.key === "invalidate_invoice" && action.enabled))
  );
}
</script>

<template>
  <JgApprovalDetailShell
    class="spot-payment-detail jg-responsive-detail"
    :class="{ 'jg-responsive-flow spot-payment-detail--workbench': workbenchAction }"
  >
    <div class="detail-back-bar jg-responsive-actions">
      <t-button
        v-if="workbenchAction"
        variant="text"
        size="small"
        @click="router.push(paymentWorkbenchReturn)"
      >
        ← 返回付款工作台
      </t-button>
      <t-button
        v-else
        variant="text"
        size="small"
        @click="router.push('/零星采购工作台?tab=payments')"
      >
        ← 返回零星采购工作台
      </t-button>
    </div>
    <t-alert
      v-if="workbenchAction && actionMessage"
      :theme="actionState"
      :message="actionMessage"
      closable
      @close="actionMessage = ''"
    />
    <BusinessFeedback
      v-if="loading && !detail"
      state="loading"
      title="正在读取付款申请"
      description="系统正在读取付款申请、审批、实付与凭证记录。"
    />
    <BusinessFeedback
      v-else-if="loadError"
      state="error"
      title="付款申请暂不可用"
      :description="loadError"
      action-label="重新读取"
      @action="loadDetail"
    />
    <template v-else-if="detail && payment">
      <template v-if="workbenchAction">
        <JgDetailHeader
          class="spot-payment-detail__header"
          :business-code="payment.code"
          :title="workbenchAction === 'record' ? '零星材料付款记录' : '零星材料付款 · 登记实际付款'"
          :status="payment.statusLabel"
          :status-tone="statusSemanticToTone(spotPaymentStatusSemantic(payment.status))"
          :owner="payment.handler.name"
          :current-node="detail.approval.currentNodeName"
          :next-step="nextStepLabel"
          :requested-amount="money(payment.approvalAmountCents)"
          amount-label="审批金额"
        >
          <template #actions>
            <ApprovalDocumentDownload
              business-type="spot_procurement_payment"
              :business-id="payment.id"
              :refresh-key="`${payment.id}:${payment.status}:${detail.approval.status}:${payment.updatedAt}:${progressReloadNonce}`"
            />
            <JgBusinessRecordLink
              :new-tab="true"
              :to="{ path: `/零星材料付款/${encodeURIComponent(payment.id)}`, query: { tab: 'executions' } }"
              label="查看业务原单"
            />
            <t-button
              v-if="workbenchAction === 'register' && canRegisterInWorkbench && !executionVisible"
              theme="primary"
              @click="openExecution($event.currentTarget as HTMLElement)"
            >
              {{ executionAttempt ? '核对原实际付款' : '登记实际付款' }}
            </t-button>
          </template>
        </JgDetailHeader>
        <dl class="detail-grid payment-facts payment-workbench-facts">
          <div><dt>项目</dt><dd>{{ payment.project.name }}</dd></div>
          <div><dt>收款对象</dt><dd>{{ payment.payee?.name ?? payment.payeeName ?? '待核对' }}</dd></div>
          <div v-if="workbenchAction === 'register' && detail.originalDebtorCompanyName">
            <dt>原债公司</dt><dd>{{ detail.originalDebtorCompanyName }}</dd>
          </div>
          <div><dt>累计实付</dt><dd>{{ money(payment.actualPaidAmountCents) }}</dd></div>
          <div v-if="payment.refundAmountCents && payment.refundAmountCents !== '0'"><dt>累计退款</dt><dd>{{ money(payment.refundAmountCents) }}</dd></div>
          <div v-if="payment.refundAmountCents && payment.refundAmountCents !== '0'"><dt>净实付</dt><dd>{{ money(payment.netPaidAmountCents) }}</dd></div>
          <div><dt>剩余待付</dt><dd>{{ money(payment.remainingAmountCents) }}</dd></div>
        </dl>
      </template>
      <PaymentExecutionDrawer
        v-if="workbenchAction !== 'record'"
        :visible="executionVisible"
        :inline="workbenchAction === 'register'"
        :busy="actionBusy"
        :error="executionError"
        :remaining-amount-cents="payment.remainingAmountCents"
        :payment-methods="detail.paymentMethods ?? []"
        :payment-channels="detail.paymentChannels ?? []"
        :existing-executions="detail.executions"
        :locked-attempt="executionLockedAttempt"
        :registered-attempt="Boolean(executionAttempt?.registeredFunding)"
        :confirm-label="executionConfirmLabel"
        :validate-extra="validateSpotExecutionExtra"
        @close="closeExecution"
        @submit="submitExecution"
        @reset-attempt="resetExecutionAttempt"
        @amount-change="handleSpotExecutionAmountChange"
      >
        <template #funding="{paidAt, amountYuan}">
          <template v-if="canChooseRegisteredFunding">
            <p v-if="!workbenchAction">原拟付款主体：{{ detail.originalDebtorCompanyName ?? payment.payerCompanyName ?? "待付款时确定" }}</p>
            <label><span>实际付款账户</span><t-select :model-value="displayFundingScopeKey()"
              @update:model-value="handleFundingScopeChange"
              :loading="fundingLoading"
              :options="payerAccountOptions().map(account => ({label: formatPayerAccountOptionLabel(account), value: account.scopeKey}))"
              placeholder="选择已核对的资金账户"
            /></label>
            <OperationalPaymentOpeningFieldset
              v-if="fundingAccount"
              v-model:opening-treatment="fundingOpeningTreatment"
              v-model:opening-reason="fundingOpeningReason"
              v-model:opening-evidence="fundingOpeningEvidence"
              :as-of-date="fundingAccount.asOfDate"
              :balance-yuan="fundingAccount.balanceYuan"
              :paid-at="paidAt"
              :has-eligible-sources="eligibleFundingSources(fundingAccount).length > 0"
              action-label="付款"
            />
            <t-alert v-if="fundingError" theme="warning" :message="fundingError" />
            <t-alert v-if="!fundingLoading && !fundingError && !payerAccountOptions().length" theme="warning" :message="emptyFundingAccountsHint()" />
            <FundSourceAutoPoolFieldset
              v-if="fundingAccount && fundingOpeningTreatment === 'not_included'"
              v-model:manual-mode="fundingManualSourceMode"
              v-model:allocations="fundingAmounts"
              :account-kind="fundingAccount.kind"
              :account-name="fundingAccount.name"
              :available-balance-yuan="fundingAccount.balanceYuan"
              :sources="spotAutoPoolSources"
              unit="yuan"
              :is-cross-company-proxy="isCrossCompanySpotProxy"
              :disabled="actionBusy"
            />
          </template>
          <DirectorProxyPaymentField
            v-model="directorProxyReason"
            :visible="isDirectorProxyExecution && !executionLockedAttempt"
            :disabled="actionBusy"
          />
          <BankFeeOptionalField
            v-model="bankFeeYuan"
            :visible="fundingAccount?.kind === 'company' && !executionLockedAttempt"
            :disabled="actionBusy"
          />
          <JgVoidRemainingAfterPayField
            v-if="!executionLockedAttempt && spotRemainingAfterEnterCents(amountYuan) > 0n"
            v-model:checked="spotVoidRemainingAfterPay"
            v-model:reason="spotVoidRemainingReason"
            :remaining-after-pay-yuan-text="formatSpotPlainYuan(spotRemainingAfterEnterCents(amountYuan))"
            :disabled="actionBusy"
          />
        </template>
        <template #funding-confirmation="{ amountYuan }">
          <p v-if="canChooseRegisteredFunding">
            原拟付款主体：{{ detail.originalDebtorCompanyName ?? payment.payerCompanyName ?? "待付款时确定" }}<br>
            实际付款账户：{{ executionAttempt?.actualPayerName ?? fundingAccount?.name ?? "待选择" }}<br>
            核对口径：{{ (executionAttempt?.registeredFunding?.openingTreatment ?? fundingOpeningTreatment) === "included_in_opening" ? "已含在当前核对余额内（仅核销本单并留存凭证，不扣减当前余额）" : "核对后实付（扣减当前账户余额）" }}
          </p>
          <p v-if="isDirectorProxyExecution && (executionAttempt?.directorProxyReason || directorProxyReason.trim())">
            财务主管代办原因：{{ executionAttempt?.directorProxyReason ?? directorProxyReason.trim() }}
          </p>
          <p v-if="executionAttempt?.voidRemainingAfterPayment || (spotVoidRemainingAfterPay && spotRemainingAfterEnterCents(amountYuan) > 0n)">
            结清处理：同步永久作废剩余未付 {{ formatCentsDisplay(spotRemainingAfterEnterCents(executionAttempt?.amountYuan ?? amountYuan).toString()) }}（原因：{{ executionAttempt?.voidRemainingReason ?? spotVoidRemainingReason.trim() }}）
          </p>
        </template>
      </PaymentExecutionDrawer>

      <section v-if="workbenchAction" class="detail-panel payment-workbench-history" aria-labelledby="spot-payment-records-title">
        <h2 id="spot-payment-records-title" class="payment-workbench-records-title">实际付款明细</h2>
        <ul v-if="detail.executions.length" class="payment-workbench-records">
          <li v-for="record in detail.executions" :key="record.id">
            <dl>
              <div><dt>实付金额</dt><dd><strong>{{ money(record.amountCents) }}</strong></dd></div>
              <div><dt>付款时间</dt><dd>{{ dateTime(record.paidAt) }}</dd></div>
              <div>
                <dt>付款凭证</dt>
                <dd>{{ record.vouchers?.length ? `已关联 ${record.vouchers.length} 份` : record.voucherFileId ? '已关联 1 份' : '凭证待核对' }}</dd>
                <dd v-if="record.voucherFileName && record.voucherFileName !== '付款凭证未读取'">{{ record.voucherFileName }}</dd>
              </div>
              <div><dt>付款方式</dt><dd>{{ record.paymentMethodLabel }}</dd></div>
              <div><dt>实际付款公司</dt><dd>{{ record.actualPayerCompanyName ?? '待核对' }}</dd></div>
              <div><dt>状态</dt><dd><JgStatusTag :label="record.active ? '有效' : '已作废'" :tone="record.active ? 'success' : 'danger'" /></dd></div>
            </dl>
            <div
              v-if="executionVoucherEntries(record).length"
              class="execution-voucher-preview"
            >
              <div
                v-if="executionHasUnresolvedVouchers(record)"
                class="execution-voucher-preview__load-bar"
              >
                <t-button
                  size="small"
                  variant="outline"
                  theme="primary"
                  :loading="executionVoucherEntries(record).some((entry) => loadingExecutionVoucherIds[entry.fileId])"
                  @click="loadAllExecutionVoucherPreviews(record)"
                >
                  加载全部实付凭证原件预览
                </t-button>
              </div>
              <JgInlineFileGallery
                :items="executionVoucherGalleryItems(record)"
                preview-reason="零星材料实付凭证在线预览"
                download-reason="零星材料实付凭证下载"
              />
            </div>
          </li>
        </ul>
        <t-empty v-else description="暂无实际付款记录" />
      </section>
      <JgVoidRemainingPaymentDialog
        v-if="payment"
        v-model:visible="spotVoidDialogVisible"
        :loading="spotVoidDialogLoading"
        :code="payment.code"
        title-label="零星材料付款单"
        :approved-yuan-text="formatSpotPlainYuan(spotApprovedCentsForVoid)"
        :paid-yuan-text="formatSpotPlainYuan(spotPaidCentsForVoid)"
        :remaining-yuan-text="formatSpotPlainYuan(spotRemainingCentsForVoid)"
        :is-zero-paid="spotPaidCentsForVoid === 0n"
        :error-message="spotVoidDialogError"
        @confirm="confirmSpotVoidRemaining"
      />
      <JgDetailHeader
        v-if="!workbenchAction"
        class="spot-payment-detail__header"
        :business-code="payment.code"
        title="项目零星付款申请单"
        :status="payment.statusLabel"
        :status-tone="statusSemanticToTone(spotPaymentStatusSemantic(payment.status))"
        :owner="payment.handler.name"
        :current-node="detail.approval.currentNodeName"
        :next-step="nextStepLabel"
        :requested-amount="money(payment.approvalAmountCents)"
        amount-label="审批金额"
      >
        <template #actions>
          <t-button
            v-if="actionEnabled('record_execution')"
            theme="primary"
            :disabled="actionBusy"
            @click="openExecution($event.currentTarget as HTMLElement)"
          >
            {{ actionLabel('record_execution') }}
          </t-button>
          <t-button
            v-if="detail.canVoidRemaining && spotRemainingCentsForVoid > 0n"
            theme="danger"
            variant="outline"
            :disabled="actionBusy || spotVoidDialogLoading"
            @click="openSpotVoidDialog"
          >
            {{ spotPaidCentsForVoid === 0n ? '作废待付单' : '作废剩余未付' }}
          </t-button>
          <t-button
            v-if="actionEnabled('submit_approval')"
            theme="primary"
            :loading="actionBusy"
            @click="handleSubmitApprovalAction"
          >
            提交审批
          </t-button>
          <t-button
            v-if="actionEnabled('edit_draft')"
            variant="outline"
            :disabled="actionBusy"
            @click="handleEditDraftAction"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="payerManagement?.visible && payerManagement.enabled"
            variant="outline"
            :disabled="actionBusy"
            @click="openPayerFromEvent"
          >
            维护付款主体
          </t-button>
          <t-button
            v-if="paymentReviewActionEnabled('review_approval')"
            theme="primary"
            :disabled="actionBusy"
            @click="scrollToInlineApproval"
          >
            办理审批
          </t-button>
          <t-button
            v-if="actionEnabled('withdraw_approval')"
            variant="outline"
            :disabled="actionBusy"
            @click="openConfirmation('withdraw')"
          >
            撤回审批
          </t-button>
          <t-button
            v-if="actionEnabled('abandon_payment_draft')"
            theme="danger"
            variant="outline"
            :disabled="actionBusy"
            @click="openConfirmation('abandon_payment_draft')"
          >
            {{ actionLabel('abandon_payment_draft') }}
          </t-button>
          <t-button
            v-if="actionEnabled('void_payment')"
            theme="danger"
            variant="outline"
            :disabled="actionBusy"
            @click="openConfirmation('void')"
          >
            作废付款申请
          </t-button>
        </template>
      </JgDetailHeader>
      <PublicCashCustodianSetupAlert
        v-if="!workbenchAction"
        :visible="Boolean(detail.needsPublicCashCustodianSetup)"
        action-context="登记公共现金实付"
      />
      <t-alert
        v-if="!workbenchAction && actionMessage"
        :theme="actionState"
        :message="actionMessage"
        closable
        @close="actionMessage = ''"
      />
      <t-alert
        v-if="!workbenchAction && !isRealPayment"
        theme="warning"
        title="历史付款单据"
        message="此记录保留历史格式供查阅。新的付款申请不再使用供应商余额抵扣或旧版票据字段。"
      />
      <ApprovalRejectionBanner
        v-if="!workbenchAction && payment"
        business-type="spot_procurement_payment"
        :business-id="payment.id"
        :active="['draft', 'rejected', 'returned'].includes(payment.status)"
        :refresh-key="`${payment.id}:${payment.status}:${progressReloadNonce}`"
      />
      <t-alert
        v-if="!workbenchAction && spotShortClosedNotice"
        theme="info"
        :title="spotShortClosedNotice.title"
        :message="spotShortClosedNotice.message"
      />
      <JgDetailTabs
        v-if="!workbenchAction"
        :model-value="activeTab"
        :tabs="spotPaymentDetailTabs"
        @update:model-value="selectPaymentTab"
      />

      <div
        v-if="!workbenchAction && activeTab === 'business'"
        class="spot-payment-detail__overview-stack"
      >
        <t-card
          title="付款申请信息"
          :bordered="true"
        >
          <dl class="spot-payment-detail__business-fields">
            <div>
              <dt>项目</dt>
              <dd>{{ payment.project.code }} · {{ payment.project.name }}</dd>
            </div>
            <div>
              <dt>关联采购单</dt>
              <dd>
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="spot_procurement"
                  :record-id="payment.procurement.id"
                  :label="payment.procurement.code"
                  mono
                />
              </dd>
            </div>
            <div>
              <dt>付款类型</dt>
              <dd>{{ payment.paymentTypeLabel ?? "—" }}</dd>
            </div>
            <div>
              <dt>实际商户</dt>
              <dd>{{ payment.merchantName ?? "待填写" }}</dd>
            </div>
            <div>
              <dt>收款对象</dt>
              <dd>{{ payment.payee?.name ?? payment.payeeName ?? "待填写" }}</dd>
            </div>
            <div>
              <dt>主收款渠道</dt>
              <dd>{{ payment.payee?.primaryChannel?.channelTypeLabel ?? "待填写" }} {{ payment.payee?.primaryChannel?.accountNumberLast4 ? `· 尾号 ${payment.payee.primaryChannel.accountNumberLast4}` : "" }}</dd>
            </div>
            <div>
              <dt>我方付款主体</dt>
              <dd>
                <div class="spot-payment-detail__payment-subject">
                  <span>{{ payment.payerCompanyName ?? "待财务/综合部确定" }}</span>
                  <t-button
                    v-if="payerManagement?.visible && payerManagement.enabled"
                    variant="text"
                    theme="primary"
                    size="small"
                    @click="openPayerFromEvent"
                  >
                    维护付款主体
                  </t-button>
                </div>
                <JgStatusTag
                  v-if="payerManagement?.visible && payerManagement.requiresReapproval"
                  label="财务主管调整后将按本轮冻结岗位重新审批"
                  tone="warning"
                />
                <small v-if="payerManagement?.visible && !payerManagement.enabled && payerManagement.disabledReason">
                  {{ payerManagement.disabledReason }}
                </small>
              </dd>
            </div>
            <div>
              <dt>拟付款方式</dt>
              <dd>{{ detail.paymentMethods?.map((method) => method.label).join("、") || "尚未确定拟付款方式" }}</dd>
            </div>
            <div>
              <dt>商户/收款差异</dt>
              <dd>{{ payment.merchantPayeeMismatchNote ?? "一致或未填写" }}</dd>
            </div>
            <div>
              <dt>审批金额</dt>
              <dd class="jg-money">
                {{ money(payment.approvalAmountCents) }}
              </dd>
            </div>
            <div v-if="isRealPayment">
              <dt>累计实付</dt>
              <dd class="jg-money">
                {{ money(payment.actualPaidAmountCents) }}
              </dd>
            </div>
            <div v-if="isRealPayment && hasMainCardRefund">
              <dt>累计退款</dt>
              <dd class="jg-money">
                {{ money(payment.refundAmountCents) }}
              </dd>
            </div>
            <div v-if="isRealPayment && hasMainCardRefund">
              <dt>净实付</dt>
              <dd class="jg-money">
                {{ money(payment.netPaidAmountCents) }}
              </dd>
            </div>
            <div v-if="isRealPayment && hasMainCardCanceled">
              <dt>已作废未付</dt>
              <dd class="jg-money">
                {{ money(payment.canceledCompanyPaymentAmountCents) }}
              </dd>
            </div>
            <div v-if="isRealPayment">
              <dt>剩余待付</dt>
              <dd class="jg-money">
                {{ money(payment.remainingAmountCents) }}
              </dd>
            </div>
            <div>
              <dt>审批状态</dt>
              <dd>
                <JgStatusTag
                  :label="detail.approval.statusLabel"
                  :tone="statusSemanticToTone(spotPaymentApprovalStatusSemantic(detail.approval.status))"
                />
              </dd>
            </div>
            <div
              v-if="payment.paymentNote"
              class="spot-payment-detail__wide-field"
            >
              <dt>付款备注</dt>
              <dd class="spot-payment-detail__note">
                {{ payment.paymentNote }}
              </dd>
            </div>
          </dl>
        </t-card>

        <t-card
          v-if="detail.actualLines?.length || detail.materials?.length"
          :title="`材料明细（${detail.actualLines?.length || detail.materials?.length || 0} 项）`"
          :bordered="true"
        >
          <div
            v-if="!isMobile && detail.actualLines?.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="materialName"
              size="small"
              :columns="[
                { colKey: 'materialName', title: '材料名称', width: 180 },
                { colKey: 'specification', title: '规格型号', width: 140 },
                { colKey: 'unit', title: '单位', width: 80 },
                { colKey: 'quantity', title: '实际数量', width: 100, align: 'right' },
                { colKey: 'unitPrice', title: '实际单价（元）', width: 120, align: 'right' },
                { colKey: 'amountCents', title: '金额', width: 120, align: 'right' },
                { colKey: 'note', title: '备注', width: 160 }
              ]"
              :data="detail.actualLines"
              :scroll="{ x: 900 }"
            >
              <template #specification="{ row }">
                {{ row.specification ?? "—" }}
              </template>
              <template #unit="{ row }">
                {{ row.unit ?? "—" }}
              </template>
              <template #quantity="{ row }">
                {{ row.quantity ?? "—" }}
              </template>
              <template #unitPrice="{ row }">
                {{ row.unitPrice ?? "—" }}
              </template>
              <template #amountCents="{ row }">
                <strong>{{ row.amountCents !== null && row.amountCents !== undefined && row.amountCents.trim() !== "" ? money(row.amountCents) : "—" }}</strong>
              </template>
              <template #note="{ row }">
                {{ row.note ?? "—" }}
              </template>
              <template #footerSummary>
                <div class="spot-payment-table-summary">
                  <span>共 {{ detail.actualLines.length }} 项材料</span>
                  <strong>{{ actualLinesSummary.label }}{{ actualLinesSummary.value }}{{ actualLinesSummary.approvalHint }}</strong>
                </div>
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.actualLines?.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="(row, index) in detail.actualLines"
              :key="`${row.materialName}-${index}`"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong>{{ index + 1 }}. {{ row.materialName }}</strong>
                <strong class="spot-payment-mobile-card__amount">{{ row.amountCents !== null && row.amountCents !== undefined && row.amountCents.trim() !== "" ? money(row.amountCents) : "—" }}</strong>
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div>
                  <dt>规格型号</dt>
                  <dd>{{ row.specification ?? "—" }}</dd>
                </div>
                <div>
                  <dt>实际数量 / 单位</dt>
                  <dd>{{ row.quantity ?? "—" }} {{ row.unit ?? "" }}</dd>
                </div>
                <div>
                  <dt>实际单价（元）</dt>
                  <dd>{{ row.unitPrice ?? "—" }}</dd>
                </div>
                <div
                  v-if="row.note"
                  class="spot-payment-mobile-card__wide"
                >
                  <dt>备注</dt>
                  <dd>{{ row.note }}</dd>
                </div>
              </dl>
            </article>
            <div class="spot-payment-table-summary spot-payment-table-summary--mobile">
              <span>共 {{ detail.actualLines.length }} 项材料</span>
              <strong>{{ actualLinesSummary.label }}{{ actualLinesSummary.value }}{{ actualLinesSummary.approvalHint }}</strong>
            </div>
          </div>
          <div
            v-else-if="!isMobile && detail.materials?.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :columns="materialColumns"
              :data="detail.materials"
              :scroll="{ x: 1030 }"
            >
              <template #unitPrice="{ row }">
                {{ row.unitPrice }}
              </template>
              <template #amountCents="{ row }">
                <strong>{{ money(row.amountCents) }}</strong>
              </template>
              <template #expectedInvoiceCondition="{ row }">
                {{ row.expectedInvoiceCondition === "vat_general" ? "普通增值税发票" : row.expectedInvoiceCondition === "vat_special" ? "专用增值税发票" : "无发票" }}{{ row.vatRateLabel ? ` · ${row.vatRateLabel}` : "" }}
              </template>
              <template #footerSummary>
                <div class="spot-payment-table-summary">
                  <span>共 {{ detail.materials.length }} 项材料</span>
                  <strong>{{ materialsSummary.label }}{{ materialsSummary.value }}{{ materialsSummary.approvalHint }}</strong>
                </div>
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.materials?.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="row in detail.materials"
              :key="row.id"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong>{{ row.sortOrder }}. {{ row.materialName }}</strong>
                <strong class="spot-payment-mobile-card__amount">{{ money(row.amountCents) }}</strong>
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div>
                  <dt>型号</dt>
                  <dd>{{ row.specification || "—" }}</dd>
                </div>
                <div>
                  <dt>单位</dt>
                  <dd>{{ row.unit || "—" }}</dd>
                </div>
                <div>
                  <dt>审批数量</dt>
                  <dd>{{ row.approvedQuantity }}</dd>
                </div>
                <div>
                  <dt>付款数量</dt>
                  <dd>{{ row.paymentQuantity }}</dd>
                </div>
                <div>
                  <dt>含税/无票单价</dt>
                  <dd>{{ row.unitPrice }}</dd>
                </div>
                <div class="spot-payment-mobile-card__wide">
                  <dt>预计发票/凭据</dt>
                  <dd>{{ row.expectedInvoiceCondition === "vat_general" ? "普通增值税发票" : row.expectedInvoiceCondition === "vat_special" ? "专用增值税发票" : "无发票" }}{{ row.vatRateLabel ? ` · ${row.vatRateLabel}` : "" }}</dd>
                </div>
              </dl>
            </article>
            <div class="spot-payment-table-summary spot-payment-table-summary--mobile">
              <span>共 {{ detail.materials.length }} 项材料</span>
              <strong>{{ materialsSummary.label }}{{ materialsSummary.value }}{{ materialsSummary.approvalHint }}</strong>
            </div>
          </div>
        </t-card>

        <t-card
          title="收款渠道（已脱敏）"
          :bordered="true"
        >
          <div
            v-if="!isMobile && detail.paymentChannels?.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :data="detail.paymentChannels"
              :columns="[{ colKey: 'channelTypeLabel', title: '方式' }, { colKey: 'accountName', title: '账户名称' }, { colKey: 'bankName', title: '开户银行' }, { colKey: 'accountNumberLast4', title: '账号末四位' }, { colKey: 'note', title: '备注' }, { colKey: 'primary', title: '主渠道' }]"
            >
              <template #accountNumberLast4="{ row }">
                {{ row.accountNumberLast4 ? `尾号 ${row.accountNumberLast4}` : "—" }}
              </template>
              <template #primary="{ row }">
                <JgStatusTag
                  :label="row.primary ? '主渠道' : '备选渠道'"
                  :tone="row.primary ? 'success' : 'default'"
                />
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.paymentChannels?.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="row in detail.paymentChannels"
              :key="row.id"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong>{{ row.accountName || row.channelTypeLabel }}</strong>
                <JgStatusTag
                  :label="row.primary ? '主渠道' : '备选渠道'"
                  :tone="row.primary ? 'success' : 'default'"
                />
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div>
                  <dt>方式</dt>
                  <dd>{{ row.channelTypeLabel || "—" }}</dd>
                </div>
                <div>
                  <dt>账号末四位</dt>
                  <dd>{{ row.accountNumberLast4 ? `尾号 ${row.accountNumberLast4}` : "—" }}</dd>
                </div>
                <div class="spot-payment-mobile-card__wide">
                  <dt>开户银行</dt>
                  <dd>{{ row.bankName || "—" }}</dd>
                </div>
                <div
                  v-if="row.note"
                  class="spot-payment-mobile-card__wide"
                >
                  <dt>备注</dt>
                  <dd>{{ row.note }}</dd>
                </div>
              </dl>
            </article>
          </div>
          <t-empty
            v-else
            description="待经办人填写收款渠道"
          />
        </t-card>

        <t-card
          :title="`付款依据与附件（${detail.evidenceFiles.length} 份）`"
          :bordered="true"
        >
          <EvidenceFileCards :files="detail.evidenceFiles" />
        </t-card>

        <div
          v-if="paymentReviewActionEnabled('review_approval')"
          id="spot-payment-inline-approval"
          ref="inlineApprovalSectionRef"
          tabindex="-1"
          class="spot-payment-inline-approval"
        >
          <JgInlineApprovalPanel
            v-if="isRealPayment && paymentReviewActionEnabled('review_approval')"
            ref="inlineApprovalPanelRef"
            :key="`real:${paymentId}`"
            :reset-key="inlineApprovalResetKey"
            v-model:comment="inlineApprovalComment"
            v-model:self-review-reason="inlineSelfReviewReason"
            v-model:confirmation-password="inlineConfirmationPassword"
            title="付款审批办理"
            :node-label="detail.approval.currentNodeName"
            :next-step-hint="`通过后：${approvalApproveDestination}；退回后：${approvalReturnDestination}`"
            :busy="actionBusy"
            :error="approvalError"
            :error-code="approvalErrorCode"
            approve-label="同意通过"
            :approve-confirm-text="`确认同意通过本笔 ${money(payment.approvalAmountCents)} 付款审批？通过后进入：${approvalApproveDestination}`"
            approve-confirm-btn="确认通过"
            :show-return="true"
            return-label="退回申请人修改"
            :show-reject="false"
            :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
            :requires-self-review="reviewRequiresSelfReviewConfirmation"
            test-id="spot-payment-inline-approval"
            @clear-error="clearApprovalError"
            @approve="confirmA5PaymentApprove"
            @return="confirmA5PaymentReturn"
          />

          <JgInlineApprovalPanel
            v-if="!isRealPayment && paymentReviewActionEnabled('review_approval')"
            ref="inlineApprovalPanelRef"
            :key="`legacy:${paymentId}`"
            :reset-key="inlineApprovalResetKey"
            v-model:comment="inlineApprovalComment"
            v-model:self-review-reason="inlineSelfReviewReason"
            v-model:confirmation-password="inlineConfirmationPassword"
            title="历史付款审批办理"
            :node-label="detail.approval.currentNodeName"
            next-step-hint="审批通过只进入待付款；退回会保留当前审批历史并生成新的付款草稿。"
            :busy="actionBusy"
            :error="approvalError"
            :error-code="approvalErrorCode"
            approve-label="同意通过"
            approve-confirm-text="审批通过只进入待付款，不会自动生成实际付款记录。确认通过？"
            approve-confirm-btn="确认通过"
            :show-return="true"
            return-label="退回申请人"
            :show-reject="false"
            :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
            :requires-self-review="reviewRequiresSelfReviewConfirmation"
            test-id="spot-payment-inline-approval"
            @clear-error="clearApprovalError"
            @approve="confirmLegacyPaymentApprove"
            @return="confirmLegacyPaymentReturn"
          />
        </div>

        <t-card
          v-if="!refundCompletedReceipt && detail.currentTask.key === 'record_refund' && detail.currentTask.enabled && detail.discrepancy?.status === 'awaiting_refund'"
          class="payment-refund-form"
          title="登记退款"
          :bordered="true"
        >
          <t-alert
            theme="info"
            title="待退款整笔差额"
            :message="money(detail.discrepancy.refundExpectedAmountCents)"
          />
          <div class="form-grid">
            <label><span>退款到账金额</span><t-input :value="money(detail.discrepancy.refundExpectedAmountCents)" readonly /></label>
            <label><span>到账日期</span><t-date-picker v-model="refundForm.receivedAt" value-type="YYYY-MM-DD" /></label>
            <label><span>到账方式</span><t-radio-group v-model="refundForm.refundMethod"><t-radio value="bank_transfer">银行转账</t-radio><t-radio value="cash">现金</t-radio></t-radio-group></label>
            <div>
              <span>退款到账凭证</span>
              <JgFileUploader
                v-model="refundFiles"
                variant="compact"
                :max="1"
                :defer-upload="true"
                :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
                :disabled="actionBusy"
                select-button-text="选择或拖入退款凭证"
                hint="凭证将在确认登记退款时一并上传。"
                preview-reason="核对零星材料退款到账凭证"
                download-reason="下载零星材料退款到账凭证"
              />
            </div>
          </div>
          <t-popconfirm content="退款金额必须等于待退款差额，确认后写入到账事实。" @confirm="submitRefund">
            <t-button theme="primary" :loading="actionBusy">确认登记退款</t-button>
          </t-popconfirm>
        </t-card>
        <t-card
          v-else-if="refundCompletedReceipt || (detail.discrepancy?.status === 'resolved' && detail.discrepancy.refund)"
          class="payment-refund-receipt"
          title="退款回执"
          :bordered="true"
        >
          <dl class="fact-list">
            <div><dt>退款金额</dt><dd>{{ money(refundCompletedReceipt?.amountCents ?? detail.discrepancy?.refund?.amountCents) }}</dd></div>
            <div><dt>到账日期</dt><dd>{{ refundDateText(refundCompletedReceipt?.receivedAt ?? detail.discrepancy?.refund?.receivedAt) }}</dd></div>
            <div><dt>当前状态</dt><dd>{{ refundCompletedReceipt?.status === 'resolved' ? '已处理完成' : (detail.discrepancy?.statusLabel ?? '已处理完成') }}</dd></div>
            <div><dt>净实付</dt><dd>{{ refundCompletedReceipt && !refundDetailRefreshed ? '刷新后读取' : money(detail.payment.netPaidAmountCents) }}</dd></div>
          </dl>
        </t-card>

        <PaymentApplicationStepper
          v-if="applicationVisible"
          :key="detail.payment.id"
          :detail="detail"
          :draft="editForm"
          :initial-step="applicationInitialStep"
          :historical-merchants="historicalMerchants"
          :attachment-files="attachmentFiles"
          :retained-attachment-ids="retainedAttachmentIds"
          :busy="actionBusy"
          :error="applicationError"
          :local-draft-notice="applicationLocalDraftNotice"
          @update:attachment-files="attachmentFiles = $event"
          @update:retained-attachment-ids="retainedAttachmentIds = $event"
          @save="saveAndExitApplication"
          @submit="submitApplication"
          @cancel="cancelApplication"
        />
      </div>

      <section
        v-else-if="!workbenchAction && activeTab === 'executions'"
        class="detail-panel"
      >
        <header><h2>实际付款与凭证</h2><p>审批通过不代表已付款；此处仅展示实付、退款、净付、剩余与逐笔凭证事实。</p></header>
        <PaymentCompositionCard
          :approval-amount-cents="payment.approvalAmountCents"
          :actual-paid-amount-cents="payment.actualPaidAmountCents"
          :refund-amount-cents="payment.refundAmountCents"
          :net-paid-amount-cents="payment.netPaidAmountCents"
          :remaining-amount-cents="payment.remainingAmountCents"
          :payment-fact-consistent="payment.paymentFactConsistent"
        />
        <section>
          <h3>逐笔实际付款</h3>
          <p>原拟付款主体：{{ detail.originalDebtorCompanyName ?? payment.payerCompanyName ?? "待核对" }}</p>
          <div
            v-if="!isMobile && detail.executions.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :data="detail.executions"
              :columns="[{colKey:'paidAt',title:'付款时间',width:180},{colKey:'amountCents',title:'实付金额',width:130,align:'right'},{colKey:'paymentMethodLabel',title:'方式',width:110},{colKey:'executedBy',title:'登记人',width:110},{colKey:'actualPayer',title:'实际付款账户',minWidth:160},{colKey:'vouchers',title:'凭证',width:150},{colKey:'active',title:'状态',width:100}]"
            >
              <template #paidAt="{row}">
                {{ dateTime(row.paidAt) }}
              </template><template #amountCents="{row}">
                <strong>{{ money(row.amountCents) }}</strong>
              </template><template #actualPayer="{row}">
                {{ row.actualPayerCompanyName ?? "待核对" }}
                <JgBusinessRecordLink
                  v-if="row.relationshipEntryId"
                  :to="{path: '/公司互转台账', query: {
                    projectId: payment.project.id, originalOperationalPaymentId: row.relationshipEntryId, view: 'history'
                  }}"
                  label="查看原债"
                  :new-tab="true"
                />
              </template><template #executedBy="{row}">
                {{ row.executedBy.name }}
              </template><template #vouchers="{row}">
                {{ row.vouchers?.length ? `已关联 ${row.vouchers.length} 份` : row.voucherFileId ? '已关联 1 份' : '凭证待核对' }}
              </template><template #active="{row}">
                <JgStatusTag
                  :label="row.active ? '有效' : '已作废'"
                  :tone="row.active ? 'success' : 'danger'"
                />
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.executions.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="row in detail.executions"
              :key="row.id"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong class="spot-payment-mobile-card__amount">{{ money(row.amountCents) }}</strong>
                <JgStatusTag
                  :label="row.active ? '有效' : '已作废'"
                  :tone="row.active ? 'success' : 'danger'"
                />
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div>
                  <dt>付款时间</dt>
                  <dd>{{ dateTime(row.paidAt) }}</dd>
                </div>
                <div>
                  <dt>方式</dt>
                  <dd>{{ row.paymentMethodLabel }}</dd>
                </div>
                <div>
                  <dt>登记人</dt>
                  <dd>{{ row.executedBy.name }}</dd>
                </div>
                <div>
                  <dt>凭证</dt>
                  <dd>{{ row.vouchers?.length ? `已关联 ${row.vouchers.length} 份` : row.voucherFileId ? '已关联 1 份' : '凭证待核对' }}</dd>
                </div>
                <div class="spot-payment-mobile-card__wide">
                  <dt>实际付款账户</dt>
                  <dd>
                    {{ row.actualPayerCompanyName ?? "待核对" }}
                    <JgBusinessRecordLink
                      v-if="row.relationshipEntryId"
                      :to="{path: '/公司互转台账', query: {
                        projectId: payment.project.id, originalOperationalPaymentId: row.relationshipEntryId, view: 'history'
                      }}"
                      label="查看原债"
                      :new-tab="true"
                    />
                  </dd>
                </div>
              </dl>
            </article>
          </div>
          <div
            v-if="detail.executions.some((record) => executionVoucherEntries(record).length > 0)"
            class="execution-vouchers-section"
          >
            <h4>实付凭证原件预览</h4>
            <div
              v-for="record in detail.executions.filter((item) => executionVoucherEntries(item).length > 0)"
              :key="`voucher-gallery-${record.id}`"
              class="execution-voucher-preview"
            >
              <div class="execution-voucher-preview__head">
                <strong>{{ dateTime(record.paidAt) }} · 实付 {{ money(record.amountCents) }}</strong>
                <t-button
                  v-if="executionHasUnresolvedVouchers(record)"
                  size="small"
                  variant="outline"
                  theme="primary"
                  :loading="executionVoucherEntries(record).some((entry) => loadingExecutionVoucherIds[entry.fileId])"
                  @click="loadAllExecutionVoucherPreviews(record)"
                >
                  加载全部原件预览
                </t-button>
              </div>
              <t-alert
                v-for="entry in executionVoucherEntries(record).filter((item) => executionVoucherLoadErrors[item.fileId])"
                :key="`voucher-err-${entry.fileId}`"
                theme="error"
                :message="executionVoucherLoadErrors[entry.fileId]"
              />
              <JgInlineFileGallery
                :items="executionVoucherGalleryItems(record)"
                preview-reason="零星材料实付凭证在线预览"
                download-reason="零星材料实付凭证下载"
              />
            </div>
          </div>
          <t-empty
            v-if="!detail.executions.length"
            description="付款审批通过后，由财务逐笔登记实际付款。"
          />
        </section>
      </section>

      <div
        v-else-if="!workbenchAction && activeTab === 'attachments'"
        class="spot-payment-detail__overview-stack"
      >
        <section class="detail-panel">
          <header>
            <h2>发票资料</h2>
            <p>付款完成后可随时补传发票照片或 PDF 电子发票，自动关联本张付款申请并留存备查。</p>
          </header>
          <t-alert
            v-if="invoiceError"
            theme="error"
            :message="invoiceError"
          />
          <dl class="detail-grid">
            <div>
              <dt>发票状态</dt>
              <dd>
                <JgStatusTag
                  :label="detail.invoice?.statusLabel ?? '待补发票'"
                  :tone="detail.invoice?.status === 'uploaded' ? 'success' : 'default'"
                />
              </dd>
            </div>
            <div>
              <dt>有效发票附件数</dt>
              <dd>{{ detail.invoice?.activeCount ?? 0 }} 份</dd>
            </div>
          </dl>

          <div
            v-if="detail.invoice?.canAppend"
            class="invoice-upload-box"
          >
            <JgFileUploader
              v-model="invoiceUploadFiles"
              variant="compact"
              :max="1"
              accept="image/*,.pdf"
              :defer-upload="true"
              :show-gallery="false"
              :cleanup-unlinked-on-remove="false"
              :disabled="invoiceBusy"
              :loading="invoiceBusy"
              select-button-text="选择或拖入发票（图片/PDF）"
              hint="支持上传图片（JPG/PNG）或 PDF 电子发票，付款后可多次补传"
              @select-files="onInvoiceFilesSelected"
              @error="(msg) => { invoiceError = msg; }"
            />
          </div>
          <JgInlineFileGallery
            v-if="activeInvoiceGalleryItems.length"
            :items="activeInvoiceGalleryItems"
            pdf-preview-mode="dialog"
            preview-reason="零星材料付款发票在线预览"
            download-reason="零星材料付款发票下载"
          />
          <t-alert
            v-else-if="!detail.executions.some((item) => item.active)"
            theme="info"
            message="财务登记实际付款后，经办人、物资主管或财务会计/主管即可在此补传发票照片或 PDF。"
          />

          <div
            v-if="!isMobile && detail.invoice?.invoices?.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :columns="[
                { colKey: 'fileName', title: '发票文件' },
                { colKey: 'status', title: '状态', width: 100 },
                { colKey: 'createdAt', title: '上传时间', width: 160 },
                { colKey: 'operation', title: '操作', width: 160 }
              ]"
              :data="detail.invoice.invoices.map((inv) => ({
                ...inv,
                fileName: inv.file?.originalName ?? '发票附件',
                createdAt: dateTime(inv.createdAt)
              }))"
            >
              <template #status="{ row }">
                <JgStatusTag
                  :label="row.status === 'active' ? '有效' : '已作废'"
                  :tone="row.status === 'active' ? 'success' : 'danger'"
                />
              </template>
              <template #operation="{ row }">
                <div class="action-buttons">
                  <t-link
                    theme="primary"
                    @click.prevent="downloadInvoiceFile(row.fileId)"
                  >
                    下载查看
                  </t-link>
                  <t-link
                    v-if="canInvalidateInvoiceRow(row)"
                    theme="danger"
                    @click.prevent="openInvalidateInvoiceDialog(row)"
                  >
                    作废
                  </t-link>
                </div>
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.invoice?.invoices?.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="inv in detail.invoice.invoices"
              :key="inv.id"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong>{{ inv.file?.originalName ?? "发票附件" }}</strong>
                <JgStatusTag
                  :label="inv.status === 'active' ? '有效' : '已作废'"
                  :tone="inv.status === 'active' ? 'success' : 'danger'"
                />
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div class="spot-payment-mobile-card__wide">
                  <dt>上传时间</dt>
                  <dd>{{ dateTime(inv.createdAt) }}</dd>
                </div>
              </dl>
              <footer class="spot-payment-mobile-card__actions">
                <t-link
                  theme="primary"
                  @click.prevent="downloadInvoiceFile(inv.fileId)"
                >
                  下载查看
                </t-link>
                <t-link
                  v-if="canInvalidateInvoiceRow(inv)"
                  theme="danger"
                  @click.prevent="openInvalidateInvoiceDialog({ id: inv.id, fileName: inv.file?.originalName ?? '发票附件' })"
                >
                  作废
                </t-link>
              </footer>
            </article>
          </div>
          <t-empty
            v-else
            description="暂未上传发票资料"
          />
        </section>
      </div>

      <section
        v-else-if="!workbenchAction && activeTab === 'archives'"
        class="detail-panel"
      >
        <header><h2>单据凭证</h2><p>展示付款审批文件、关联采购原单、PDF 与补充凭证材料。</p></header>
        <section>
          <header><h3>关联采购原单</h3><p>以采购申请提交时内容和材料为准，不与付款材料、价格或票据条件混合。</p></header>
          <dl class="detail-grid">
            <div>
              <dt>关联采购单号</dt>
              <dd>
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="spot_procurement"
                  :record-id="payment.procurement.id"
                  :label="payment.procurement.code"
                  mono
                />
              </dd>
            </div>
            <div><dt>采购项目</dt><dd>{{ payment.project.name }}</dd></div>
            <div><dt>采购事由</dt><dd>{{ detail.procurementVersion.reason || "—" }}</dd></div>
            <div><dt>采购备注</dt><dd>{{ detail.procurementVersion.note || "—" }}</dd></div>
            <div>
              <dt>采购审批状态</dt><dd>
                <JgStatusTag
                  :label="detail.procurementVersion.statusLabel"
                  :tone="detail.procurementVersion.status === 'approved' ? 'success' : 'default'"
                />
              </dd>
            </div>
            <div><dt>采购审批时间</dt><dd>{{ dateTime(detail.procurementVersion.approvedAt) }}</dd></div>
          </dl>
          <div
            v-if="!isMobile && detail.procurementMaterials?.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :data="detail.procurementMaterials"
              :columns="[{colKey:'sortOrder',title:'序号',width:68},{colKey:'materialName',title:'材料名称',width:180},{colKey:'specification',title:'规格型号',width:150},{colKey:'unit',title:'单位',width:80},{colKey:'approvedQuantity',title:'审批数量',width:110,align:'right'},{colKey:'note',title:'备注',width:180}]"
              :scroll="{ x: 800 }"
            >
              <template #specification="{row}">
                {{ row.specification ?? "—" }}
              </template><template #approvedQuantity="{row}">
                {{ row.approvedQuantity }}
              </template><template #note="{row}">
                {{ row.note ?? "—" }}
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.procurementMaterials?.length"
            class="spot-payment-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="row in detail.procurementMaterials"
              :key="row.id"
              class="spot-payment-mobile-card"
            >
              <header class="spot-payment-mobile-card__head">
                <strong>{{ row.sortOrder }}. {{ row.materialName }}</strong>
                <span>{{ row.approvedQuantity }} {{ row.unit || "" }}</span>
              </header>
              <dl class="spot-payment-mobile-card__facts">
                <div>
                  <dt>规格型号</dt>
                  <dd>{{ row.specification ?? "—" }}</dd>
                </div>
                <div
                  v-if="row.note"
                  class="spot-payment-mobile-card__wide"
                >
                  <dt>备注</dt>
                  <dd>{{ row.note }}</dd>
                </div>
              </dl>
            </article>
          </div>
          <t-empty
            v-else
            description="暂无关联的采购材料明细"
          />
          <div class="action-buttons">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="spot_procurement"
              :record-id="payment.procurement.id"
              appearance="button-outline"
              label="查看当前采购单、审批与 PDF 可用性"
            />
          </div>
          <small>审批单与 PDF 是否可下载，以关联采购原单当前状态为准。</small>
        </section>
        <dl class="detail-grid">
          <div>
            <dt>付款审批文件</dt><dd>
              <JgStatusTag
                :label="detail.approvalOriginal ? `已生成于 ${dateTime(detail.approvalOriginal.createdAt)}` : '付款审批完成后生成'"
                :tone="detail.approvalOriginal ? 'success' : 'default'"
              />
            </dd>
          </div>
          <div>
            <dt>付款凭证包</dt><dd>
              <JgStatusTag
                :label="detail.archiveStatus?.label ?? '待付款审批完成后生成'"
                :tone="detail.archiveStatus?.status === 'generated' ? 'success' : 'default'"
              />
            </dd>
          </div>
        </dl>
        <t-button
          v-if="actionEnabled('download_payment_pdf')"
          variant="outline"
          @click="openConfirmation('download')"
        >
          下载付款审批单
        </t-button>
        <div
          v-if="!isMobile && detail.archives?.length"
          class="jg-table-region jg-table-region--standard jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            :data="detail.archives"
            :columns="[{colKey:'versionNo',title:'版本记录'},{colKey:'trigger',title:'生成原因'},{colKey:'status',title:'状态'},{colKey:'files',title:'关联资料'},{colKey:'createdAt',title:'生成时间'}]"
          >
            <template #versionNo="{row}">
              V{{ row.versionNo }}
            </template><template #trigger="{row}">
              {{ formatArchiveTriggerLabel(row.trigger) }}
            </template><template #status="{row}">
              <JgStatusTag
                :label="formatArchiveStatusLabel(row.statusLabel, row.status)"
                :tone="row.status === 'generated' ? 'success' : 'danger'"
              />
            </template><template #files="{row}">
              {{ row.files.length }} 份
            </template><template #createdAt="{row}">
              {{ dateTime(row.createdAt) }}
            </template>
          </t-table>
        </div>
        <div
          v-else-if="isMobile && detail.archives?.length"
          class="spot-payment-mobile-cards jg-mobile-record-list"
        >
          <article
            v-for="row in detail.archives"
            :key="row.id"
            class="spot-payment-mobile-card"
          >
            <header class="spot-payment-mobile-card__head">
              <strong>V{{ row.versionNo }} · {{ formatArchiveTriggerLabel(row.trigger ?? row.archiveTrigger) }}</strong>
              <JgStatusTag
                :label="formatArchiveStatusLabel(row.statusLabel, row.status)"
                :tone="row.status === 'generated' ? 'success' : 'danger'"
              />
            </header>
            <dl class="spot-payment-mobile-card__facts">
              <div>
                <dt>关联资料</dt>
                <dd>{{ row.files.length }} 份</dd>
              </div>
              <div>
                <dt>生成时间</dt>
                <dd>{{ dateTime(row.createdAt) }}</dd>
              </div>
            </dl>
          </article>
        </div>
        <t-empty
          v-else
          description="暂无付款凭证文件"
        />
      </section>

      <DirectSpotPaymentDialog
        v-if="!workbenchAction && payment.draftOrigin === 'direct_v2'"
        v-model:visible="directDraftEditVisible"
        :procurement-id="payment.procurement.id"
        :procurement-code="payment.procurement.code"
        :project-name="`${payment.project.code} · ${payment.project.name}`"
        :lines="[]"
        :edit-payment="detail"
        :upload-draft-file="uploadSpotProcurementPaymentDraftFileWithCapability"
        :save-draft="updateSpotProcurementPaymentDraftWithCapability"
        :submit-draft="submitSpotProcurementPaymentWithCapability"
        @updated="onDirectDraftUpdated"
      />

      <t-dialog
        v-if="!workbenchAction"
        v-model:visible="payerVisible"
        attach="body"
        header="维护我方付款主体"
        width="min(640px, 94vw)"
        :close-on-esc-keydown="!actionBusy"
        :close-on-overlay-click="false"
        destroy-on-close
        :confirm-btn="{ content: '确认变更', loading: actionBusy }"
        @confirm="savePayer"
        @close="closePayer"
      >
        <div class="edit-form">
          <t-alert
            theme="warning"
            title="受控变更"
            :message="payerManagement?.requiresReapproval ? '财务主管变更后将按本轮冻结岗位重新审批，请再次确认原因。' : '付款主体与拟付款方式只可由财务人员、综合部主管或财务主管在当前合法阶段维护。'"
          /><dl
            v-if="payerManagement?.requiresReapproval"
            class="detail-grid"
          >
            <div><dt>原付款主体</dt><dd>{{ payment.payerCompanyName ?? "未确定" }}</dd></div>
            <div><dt>新付款主体</dt><dd>{{ selectedPayerCompanyName }}</dd></div>
            <div><dt>审批影响</dt><dd>重置本轮已通过的审批状态，按本轮冻结岗位重新审批；原审批记录保留</dd></div>
          </dl><label><span>我方付款主体</span><t-select
            v-model="payerForm.payerChoice"
            :options="payerOptions"
            placeholder="选择我方主体公司、公共现金或待付款时确定"
          /></label><label><span>拟付款方式</span><t-checkbox-group
            v-model="payerForm.paymentMethods"
            :options="paymentMethodOptions"
          /></label><label v-if="payerManagement?.requiresReapproval"><span>变更原因</span><t-textarea
            v-model="payerForm.changeReason"
            :autosize="{ minRows: 2, maxRows: 4 }"
          /></label><t-checkbox v-model="payerForm.confirmed">
            我已确认本次付款主体变更及其审批影响
          </t-checkbox><t-alert
            v-if="payerError"
            theme="error"
            title="暂时无法保存"
            :message="payerError"
          />
        </div>
      </t-dialog>

      <SensitiveActionDialog
        v-if="!workbenchAction"
        v-model="confirmation.visible"
        :title="confirmation.title"
        :description="confirmation.description"
        :confirm-text="confirmation.confirmText"
        :confirm-theme="confirmation.confirmTheme"
        :require-reason="confirmation.requireReason"
        :require-password="confirmation.requirePassword"
        :reason-label="confirmation.reasonLabel"
        :loading="actionBusy"
        :error="confirmationError"
        @confirm="confirmAction"
        @cancel="cancelConfirmation"
      />

      <SensitiveActionDialog
        v-if="!workbenchAction"
        :model-value="Boolean(invoiceInvalidateTarget)"
        title="作废发票资料"
        :description="invoiceInvalidateTarget ? `确认作废发票附件「${invoiceInvalidateTarget.fileName}」？作废后仅保留留痕，不再计为有效发票。` : ''"
        confirm-text="确认作废"
        confirm-theme="danger"
        require-reason
        reason-label="作废原因"
        :loading="invoiceBusy"
        :error="invoiceInvalidateError"
        @update:model-value="(visible) => { if (!visible) closeInvalidateInvoiceDialog(); }"
        @confirm="confirmInvalidateInvoice"
        @cancel="closeInvalidateInvoiceDialog"
      />
    </template>
    <DutySmsStatusPanel
      v-if="!workbenchAction && payment?.id && detail?.availableActions.some(action => action.key === 'record_execution' && action.enabled)"
      domain="spot-procurement-payments"
      :business-id="payment.id"
    />
    <ApprovalProgressPanel
      v-if="!workbenchAction"
      business-type="spot_procurement_payment"
      :business-id="payment?.id"
      :refresh-key="`${payment?.id ?? ''}:${payment?.status ?? ''}:${payment?.updatedAt ?? ''}:${detail?.executions.length ?? 0}:${progressReloadNonce}`"
      @loaded="handleApprovalProgressLoaded"
    />
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(!workbenchAction && payment && paymentReviewActionEnabled('review_approval'))"
        :hidden-by-target="inlineApprovalInView"
        summary-label="零星采购付款审批"
        primary-label="前往审批办理"
        :show-secondary="false"
        :primary-loading="actionBusy"
        @primary="scrollToInlineApproval"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<style scoped>
.spot-payment-detail__overview-stack {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}

.spot-payment-detail__business-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
  overflow-wrap: anywhere;
}

.spot-payment-detail__business-fields > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.spot-payment-detail__business-fields dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.spot-payment-detail__business-fields dd {
  margin: 0;
  color: var(--jg-color-text-primary);
}

.spot-payment-detail__wide-field {
  grid-column: 1 / -1;
}

.spot-payment-detail__note {
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  white-space: pre-wrap;
}

.spot-payment-detail__payment-subject {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.edit-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
}
.edit-section h3,
.edit-section p { margin: 0; }
.edit-section p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.payment-facts dd {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.spot-payment-detail--workbench > * {
  width: 100%;
  max-width: var(--jg-layout-form-max-width);
}
.payment-workbench-facts {
  grid-template-columns: repeat(auto-fit, minmax(min(132px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
}
.payment-workbench-facts > div,
.payment-workbench-history {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}
.payment-workbench-records-title {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
}
.payment-workbench-records { margin: 0; padding: 0; list-style: none; }
.payment-workbench-records li {
  padding: var(--jg-space-md) 0;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.payment-workbench-records dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(132px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  overflow-wrap: anywhere;
}
.payment-workbench-records dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.payment-workbench-records dd { margin: 0; }
.payment-review-confirmation__field { display: grid; gap: var(--jg-space-sm); }
.payment-review-confirmation__field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.execution-vouchers-section {
  display: grid;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
}
.execution-vouchers-section h4 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}
.execution-voucher-preview {
  display: grid;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}
.execution-voucher-preview__head,
.execution-voucher-preview__load-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
@container jg-page (max-width: 840px) {
  .spot-payment-detail__business-fields,
  .spot-payment-detail__header :deep(.jg-detail-header__facts) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .spot-payment-detail__header :deep(.jg-detail-header__main) {
    width: 100%;
  }

  .spot-payment-detail__header :deep(.jg-detail-header__facts) {
    display: grid;
    gap: var(--jg-space-md);
  }

  .spot-payment-detail__header :deep(.jg-detail-header__facts div) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}

.spot-payment-table-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.spot-payment-table-summary strong {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}

.spot-payment-table-summary--mobile {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.spot-payment-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.spot-payment-mobile-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}

.spot-payment-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.spot-payment-mobile-card__amount {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}

.spot-payment-mobile-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.spot-payment-mobile-card__facts > div {
  min-width: 0;
}

.spot-payment-mobile-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.spot-payment-mobile-card__facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

.spot-payment-mobile-card__wide { grid-column: 1 / -1; }

.spot-payment-mobile-card__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.payment-refund-form .form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
  margin-block: var(--jg-space-md);
}

.payment-refund-form .form-grid label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-refund-form .form-grid label > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.payment-refund-form .form-grid :deep(.t-date-picker) {
  width: 100%;
  min-width: 0;
}

.payment-refund-receipt .fact-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
}

.payment-refund-receipt .fact-list > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-refund-receipt .fact-list dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-refund-receipt .fact-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.spot-payment-inline-approval { min-width: 0; outline: none; scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }

@media (max-width: 767px) {
  .payment-refund-form .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .spot-payment-detail__business-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .payment-facts:not(.payment-workbench-facts) {
    grid-template-columns: minmax(0, 1fr);
  }
  .spot-payment-detail__header :deep(.jg-detail-header__main) {
    width: 100%;
  }
  .spot-payment-detail__header :deep(.jg-detail-header__facts) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md);
  }
  .spot-payment-detail__header :deep(.jg-detail-header__facts div) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}
</style>
