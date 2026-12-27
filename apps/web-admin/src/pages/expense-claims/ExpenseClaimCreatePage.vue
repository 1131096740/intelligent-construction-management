<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { businessAmountToPaymentCents, chinaDateOnly, normalizeBusinessAmount, sumBusinessAmounts } from "@jiangkong/shared-domain";
import { toastError, toastSuccess, toastWarning } from "../../lib/feedback-toast";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { formatUnknownApiError } from "../../api/error-message";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../lib/duty-sms-status";
import {
  createDebouncedRecoverySaver,
  isLocalBusinessFormConflictError,
  LocalBusinessFormConflictError,
  localBusinessForm
} from "../../lib/local-business-form";
import {
  attachExpenseClaimAttachment,
  createExpenseClaim,
  editReturnedExpenseClaimDraft,
  fetchExpenseClaimActionCapability,
  fetchExpenseClaimCreateOptions,
  fetchExpenseClaimDetail,
  fetchExpenseClaimExpenseCategories,
  fetchExpenseClaimSelectableProcurements,
  fetchExpenseClaimSelectablePurchaseBatches,
  removeExpenseClaimAttachment,
  submitExpenseClaim,
  uploadExpenseClaimDraftAttachmentFile,
  uploadExpenseClaimPreCreateDraftAttachmentFile,
  type CreateExpenseClaimPayload,
  type EditReturnedExpenseClaimDraftInput,
  type ExpenseClaimAttachmentCategory,
  type ExpenseClaimCreateOptions,
  type ExpenseClaimDetailReadModel,
  type ExpenseCategoryOption,
  type ExpensePaymentSubjectKind,
  type SelectableAdvanceProcurement,
  type SelectablePurchaseBatch
} from "../../api/expense-claim.api";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../lib/money";
import { formatBeijingDate } from "../../lib/date-display";
import { normalizeExpensePaymentMethod } from "../../lib/expense-payee-display";
import {
  buildExternalLoanBorrowerAutoCompleteOptions,
  computeExternalLoanOffsetPreview,
  filterExternalLoanBorrowerOption,
  findExternalLoanBorrowerByName,
  findSameNameSystemUser
} from "../../lib/external-loan-borrower";
import { normalizeDateOnlyInput } from "../../lib/business-entry-adapters";
import { createPinyinSelectFilter } from "../../lib/pinyin-match";
import { formatCompressionFeedback, smartCompressFiles } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgAmount from "../../components/JgAmount.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgImageCompressToggle from "../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgSubmitResult, { resolveApprovalSmsTimingHint } from "../../components/JgSubmitResult.vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import {
  applyJgBusinessGridLiveEdit,
  normalizeLivePreviewDecimalText,
  type JgBusinessGridLiveEdit
} from "../../components/jg-business-grid.config";
import ExpenseClaimAttachmentGallery from "./components/ExpenseClaimAttachmentGallery.vue";
import LinkedProcurementMultiSelect from "./components/LinkedProcurementMultiSelect.vue";
import { parseExpenseAmountYuan, validateExpenseQuantity } from "./expense-claim-money";
import ExpenseClaimLineEditor, { type ExpenseClaimLineDraft } from "./components/ExpenseClaimLineEditor.vue";
import ExpenseClaimApplicationFields from "./components/ExpenseClaimApplicationFields.vue";
import ExpenseClaimPayeeFields from "./components/ExpenseClaimPayeeFields.vue";

const props = defineProps<{
  mode?: "create" | "edit-draft";
}>();

type ApplicantMode = "self" | "system_user" | "no_account";
type ClaimType = CreateExpenseClaimPayload["claimType"];
type IncidentalExpenseCategory = NonNullable<CreateExpenseClaimPayload["incidentalExpenseCategory"]>;

interface ExpenseClaimCreateAttachmentDraft {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category: ExpenseClaimAttachmentCategory;
  expenseCategory?: string;
}

const CREATE_ATTACHMENT_ACCEPT = "image/*,.pdf,.doc,.docx,.xls,.xlsx";
const MAX_CREATE_ATTACHMENTS = 50;
const ATTACHMENT_CATEGORY_OPTIONS: Array<{ label: string; value: ExpenseClaimAttachmentCategory }> = [
  { label: "发票", value: "invoice" },
  { label: "收据或其他凭证", value: "receipt_or_other" },
  { label: "其他说明", value: "other" }
];

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();
const workbenchPath = "/费用与报销工作台";

const editClaimId = computed(() => {
  if (props.mode !== "edit-draft") return "";
  const raw = route.params?.claimId;
  return typeof raw === "string" ? raw.trim() : "";
});
const isEditMode = computed(() => props.mode === "edit-draft" && Boolean(editClaimId.value));
const detailPagePath = computed(() =>
  editClaimId.value ? `/费用与报销/${encodeURIComponent(editClaimId.value)}` : workbenchPath
);

const options = ref<ExpenseClaimCreateOptions | null>(null);
const editDetail = ref<ExpenseClaimDetailReadModel | null>(null);
const pinyinSelectFilter = createPinyinSelectFilter();
const loadingOptions = ref(false);
const saving = ref(false);
const submittingAfterSave = ref(false);
const error = ref("");

interface SubmittedExpenseResult {
  id: string;
  code: string;
  detailPath: string;
  subtitle: string;
  claimTypeLabel: string;
  scopeLabel: string;
  payerLabel: string;
  payerName: string;
  payeeLabel: string;
  payeeName: string;
  amountText?: string;
  amountCents?: string;
  attachedCount: number;
  approvalRoute: string[];
  smsTimingHint: string;
}

const submittedResult = ref<SubmittedExpenseResult | null>(null);

const canEditCurrentDraft = computed(() =>
  !isEditMode.value || Boolean(editDetail.value?.canEditReturnedDraft)
);
const isSpecialSourceLocked = computed(() => Boolean(
  isEditMode.value &&
  editDetail.value &&
  (editDetail.value.actualPurchaseBatchId ||
    editDetail.value.generalProcurementId ||
    (editDetail.value.claimType === "incidental_expense" && editDetail.value.generalProcurement))
));
const isLinkedIncidentalCategoryLocked = computed(() => Boolean(
  isEditMode.value &&
  editDetail.value &&
  form.claimType === "incidental_expense" &&
  (editDetail.value.generalProcurementId ||
    editDetail.value.generalProcurement ||
    editDetail.value.actualPurchaseBatchId)
));
const editStatusLabel = computed(() => {
  const row = editDetail.value;
  if (!row) return "";
  if (row.status === "draft" && row.latestRejection) return "已驳回（待修改）";
  return ({
    draft: "草稿",
    approval_pending: "审批中",
    approved_pending_payment: "待公司付款",
    partially_paid: "部分公司付款",
    paid: "公司补付完成",
    approved_pending_disbursement: "待放款",
    partially_disbursed: "部分放款",
    disbursed: "已放款",
    offset_completed: "借款冲销完成",
    rejected: "已驳回",
    voided: "已放弃",
    withdrawn: "已放弃"
  } as Record<string, string>)[row.status] ?? "处理中";
});
const editStatusTone = computed(() => {
  const row = editDetail.value;
  if (!row) return "default" as const;
  if (row.status === "rejected" || (row.status === "draft" && Boolean(row.latestRejection))) {
    return "danger" as const;
  }
  if (row.status === "draft" || row.status === "voided" || row.status === "withdrawn") {
    return "default" as const;
  }
  return "warning" as const;
});
const shellTitle = computed(() => {
  if (!isEditMode.value) return "新建费用申请";
  return editDetail.value?.submittedAt ? "修改费用草稿" : "编辑费用草稿";
});
const shellSubtitle = computed(() => {
  if (!isEditMode.value) {
    return "一屏完成填写并上传发票/凭证，可直接保存草稿或直接提交审批。";
  }
  return "草稿编辑与新建同权，可直接调整业务类型、所属项目、报销人、明细、收款信息与附件；切换业务类型保存后将自动分配新前缀单号。";
});
const activeEditAttachmentCount = computed(() =>
  (editDetail.value?.attachments ?? []).filter((item) => !item.removedAt).length
);
const displayedAttachmentCount = computed(() =>
  isEditMode.value ? activeEditAttachmentCount.value : form.attachments.length
);
const formContainerRef = ref<HTMLElement | null>(null);
const errorAlertRef = ref<HTMLElement | null>(null);
const cameraFileInputRef = ref<HTMLInputElement | null>(null);
const lineEditorRef = ref<{
  commitActiveEdit?: () => Promise<void>;
  scrollToAndFocusLine?: (targetIndex: number) => Promise<void> | void;
  clearUndoState?: () => void;
} | null>(null);
const lineLiveEdit = ref<JgBusinessGridLiveEdit | null>(null);
const localDraftSavedAt = ref("");

function formatDraftSavedClock(now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(now);
  } catch {
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }
}
const fieldErrors = reactive({
  reason: "",
  applicantName: "",
  applicantUserId: "",
  paymentSubjectChoice: "",
  incidentalExpenseCategory: ""
});

function validateReasonOnBlur() {
  fieldErrors.reason = form.reason.trim()
    ? ""
    : form.claimType === "loan"
      ? "请填写借款事由"
      : "请填写报销事由";
}

function validateApplicantNameOnBlur() {
  fieldErrors.applicantName =
    form.applicantMode === "no_account" && !form.applicantName.trim()
      ? form.claimType === "loan"
        ? "请填写借款人姓名"
        : "请填写报销人姓名"
      : "";
}

function validateApplicantUserOnBlur() {
  fieldErrors.applicantUserId =
    form.applicantMode === "system_user" && !form.applicantUserId
      ? "请选择实际报销人或借款人"
      : "";
}

function validatePaymentSubjectOnBlur() {
  if (form.claimType === "loan") {
    fieldErrors.paymentSubjectChoice = "";
    return;
  }
  fieldErrors.paymentSubjectChoice = resolvedPaymentSubject.value.kind
    ? !form.projectId && resolvedPaymentSubject.value.kind === "pending"
      ? "公司日常费用请明确付款公司或公共现金"
      : ""
    : form.projectId
      ? "请选择拟付款主体"
      : "请选择承担与付款主体";
}

function validateCategoryOnBlur() {
  fieldErrors.incidentalExpenseCategory =
    form.claimType === "incidental_expense" &&
    !isLinkedIncidentalCategoryLocked.value &&
    !form.incidentalExpenseCategory
      ? "请选择费用分类"
      : "";
}
const leaveConfirmVisible = ref(false);
const pendingLeaveTarget = ref<RouteLocationRaw | null>(null);
let bypassLeaveGuard = false;
let initialFormDigest = "";

function emptyLine(): ExpenseClaimLineDraft {
  return {
    expenseCategory: "",
    occurredOn: chinaDateOnly(new Date()),
    purpose: "",
    quantity: "",
    receiptCount: "1",
    amountYuan: "",
    evidenceType: "invoice",
    noEvidenceReason: "",
    remark: ""
  };
}

const form = reactive({
  claimType: "reimbursement" as ClaimType,
  loanFundingChannel: "company" as "public_cash" | "company",
  loanExpectedClearanceOn: "",
  actualPurchaseBatchId: "",
  linkedProcurementKeys: [] as string[],
  incidentalExpenseCategory: "" as IncidentalExpenseCategory | "",
  paymentSubjectChoice: "",
  companyEntityId: "",
  costBearingCompany: "pending",
  factWitnessUserId: "",
  projectId: "",
  applicantMode: "self" as ApplicantMode,
  applicantUserId: "",
  applicantName: "",
  applicantPhone: "",
  reason: "",
  requestedAmountYuan: "",
  paymentMethod: "bank_transfer",
  payeeName: "",
  payeeAccountName: "",
  payeeBankName: "",
  payeeBankAccount: "",
  lines: [emptyLine()] as ExpenseClaimLineDraft[],
  attachments: [] as ExpenseClaimCreateAttachmentDraft[],
  allowGeneralLoanOffset: false,
  closeProcurementOnApprove: false
});

const attachmentCategory = ref<ExpenseClaimAttachmentCategory>("invoice");
const attachmentCategoryManuallyPicked = ref(false);
const attachmentCompressionFeedback = ref("");
const attachmentUploading = ref(false);
const attachmentUploadProgress = ref("");
const attachmentError = ref("");
const failedAttachmentFiles = ref<File[]>([]);
const localUploadingItems = ref<InlineFileGalleryItem[]>([]);
const localAttachmentFiles = reactive<Record<string, File>>({});
let attachmentBatchSeq = 0;

function attachmentCategoryLabel(category: ExpenseClaimAttachmentCategory): string {
  if (category === "invoice") return "发票";
  if (category === "receipt_or_other") return "收据或其他凭证";
  return "其他说明";
}

function handleAttachmentCategoryChange(value: unknown) {
  if (value === "invoice" || value === "receipt_or_other" || value === "other") {
    attachmentCategory.value = value;
    attachmentCategoryManuallyPicked.value = true;
  }
}

const galleryAttachmentItems = computed<InlineFileGalleryItem[]>(() => [
  ...form.attachments.map((item) => ({
    id: item.fileId,
    fileId: item.fileId,
    localFile: localAttachmentFiles[item.fileId] ?? null,
    fileName: item.originalName,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    tags: [
      {
        label: attachmentCategoryLabel(item.category),
        theme: item.category === "invoice" ? ("primary" as const) : ("default" as const)
      },
      ...(item.expenseCategory ? [{ label: item.expenseCategory, theme: "default" as const }] : [])
    ],
    canDownload: (item as { canDownload?: boolean }).canDownload ?? true,
    canRemove: !saving.value && !attachmentUploading.value
  })),
  ...localUploadingItems.value
]);

function clearLocalAttachmentFiles() {
  for (const key of Object.keys(localAttachmentFiles)) {
    delete localAttachmentFiles[key];
  }
}

async function handleAttachmentUploadChange(files: UploadFile[]) {
  const selectedFiles = files
    .map((item) => item.raw)
    .filter((file): file is File => file instanceof File);
  if (!selectedFiles.length || attachmentUploading.value || saving.value) return;

  const seq = ++attachmentBatchSeq;
  attachmentError.value = "";
  attachmentCompressionFeedback.value = "";
  localUploadingItems.value = selectedFiles.map((file, index) => ({
    id: `create-local-upload-${seq}-${index}`,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    localFile: file,
    uploadState: "uploading",
    uploadProgressText: "上传中…",
    canDownload: false
  }));

  const results = await smartCompressFiles(selectedFiles);
  attachmentCompressionFeedback.value = formatCompressionFeedback(results);
  const rawFiles = results.map((item) => item.file);
  localUploadingItems.value = rawFiles.map((file, index) => ({
    id: `create-local-upload-${seq}-${index}`,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    localFile: file,
    uploadState: "uploading",
    uploadProgressText: results[index]?.summaryText || "上传中…",
    canDownload: false
  }));
  await uploadCreateAttachments(rawFiles);
}

function triggerCameraCapture() {
  if (saving.value || attachmentUploading.value) return;
  const input = cameraFileInputRef.value;
  if (!input) return;
  input.value = "";
  input.click();
}

async function handleCameraCaptureChange(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const picked = input?.files ? Array.from(input.files) : [];
  if (input) input.value = "";
  if (!picked.length) return;
  await handleAttachmentUploadChange(picked.map((file) => ({ raw: file }) as UploadFile));
}

async function uploadExpenseClaimPreCreateAttachmentWithCapability(file: File) {
  const capability = await fetchExpenseClaimCreateOptions();
  const operationAllowed = capability.availableActions.includes("create_expense_claim");
  if (!operationAllowed) throw new Error("当前用户不能上传费用附件");
  return uploadExpenseClaimPreCreateDraftAttachmentFile(file, file.name);
}

async function uploadEditDraftAttachmentWithCapability(claimId: string, file: File) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用草稿已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能上传该草稿附件");
  const uploaded = await uploadExpenseClaimDraftAttachmentFile(claimId, file, file.name);
  await attachExpenseClaimAttachment(claimId, {
    fileId: uploaded.id,
    category: attachmentCategory.value
  });
  return uploaded;
}

async function removeEditDraftAttachmentWithCapability(claimId: string, attachmentId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用草稿已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("remove_expense_claim_attachment");
  const matchesRequestedAttachment = capability.removableAttachmentIds.includes(attachmentId);
  if (!operationAllowed || !matchesRequestedAttachment) {
    throw new Error("当前草稿附件不可移除，请刷新后核对");
  }
  return removeExpenseClaimAttachment(claimId, attachmentId);
}

async function syncEditDraftAttachmentsSnapshot(claimId: string) {
  const refreshed = await fetchExpenseClaimDetail(claimId);
  if (editClaimId.value === claimId && editDetail.value) {
    editDetail.value = {
      ...editDetail.value,
      attachments: refreshed.attachments,
      updatedAt: refreshed.updatedAt
    };
  }
}

async function uploadCreateAttachments(files: File[]) {
  if (!files.length || attachmentUploading.value || saving.value) return;
  attachmentUploading.value = true;
  attachmentError.value = "";
  const nextFailed: File[] = [];
  let lastError: unknown = null;
  let uploadedAnyInEditMode = false;
  const activeClaimId = editClaimId.value;
  try {
    for (const [index, file] of files.entries()) {
      const currentCount = isEditMode.value
        ? activeEditAttachmentCount.value + (uploadedAnyInEditMode ? 1 : 0)
        : form.attachments.length;
      if (!isEditMode.value && currentCount >= MAX_CREATE_ATTACHMENTS) {
        attachmentError.value = `单张费用申请创建时最多上传 ${MAX_CREATE_ATTACHMENTS} 份附件。`;
        break;
      }
      attachmentUploadProgress.value = `正在自动上传第 ${index + 1} / ${files.length} 份：${file.name}`;
      try {
        if (isEditMode.value && activeClaimId) {
          await uploadEditDraftAttachmentWithCapability(activeClaimId, file);
          uploadedAnyInEditMode = true;
        } else {
          const uploaded = await uploadExpenseClaimPreCreateAttachmentWithCapability(file);
          if (!form.attachments.some((existing) => existing.fileId === uploaded.id)) {
            localAttachmentFiles[uploaded.id] = file;
            form.attachments.push({
              fileId: uploaded.id,
              originalName: uploaded.originalName?.trim() || file.name,
              mimeType: uploaded.mimeType?.trim() || file.type || "application/octet-stream",
              sizeBytes: typeof uploaded.sizeBytes === "number" ? uploaded.sizeBytes : file.size,
              category: attachmentCategory.value
            });
          }
        }
      } catch (failure) {
        nextFailed.push(file);
        lastError = failure;
      }
    }
    if (isEditMode.value && activeClaimId && uploadedAnyInEditMode) {
      await syncEditDraftAttachmentsSnapshot(activeClaimId);
    }
    failedAttachmentFiles.value = nextFailed;
    if (nextFailed.length > 0) {
      attachmentError.value = formatUnknownApiError(lastError, "部分费用附件上传失败，请点击重试");
    }
  } finally {
    attachmentUploading.value = false;
    attachmentUploadProgress.value = "";
    localUploadingItems.value = [];
  }
}

async function removeEditDraftAttachment(attachmentId: string) {
  const activeClaimId = editClaimId.value;
  if (!isEditMode.value || !activeClaimId || saving.value || attachmentUploading.value) return;
  attachmentUploading.value = true;
  attachmentError.value = "";
  try {
    await removeEditDraftAttachmentWithCapability(activeClaimId, attachmentId);
    await syncEditDraftAttachmentsSnapshot(activeClaimId);
    toastSuccess("已移除草稿附件");
  } catch (failure) {
    attachmentError.value = formatUnknownApiError(failure, "移除草稿附件失败");
  } finally {
    attachmentUploading.value = false;
  }
}

function retryFailedAttachments() {
  if (!failedAttachmentFiles.value.length || attachmentUploading.value) return;
  const retryBatch = [...failedAttachmentFiles.value];
  failedAttachmentFiles.value = [];
  void uploadCreateAttachments(retryBatch);
}

function clearFailedAttachments() {
  failedAttachmentFiles.value = [];
  attachmentError.value = "";
}

function removeUploadedAttachment(fileId: string) {
  if (saving.value || attachmentUploading.value) return;
  form.attachments = form.attachments.filter((item) => item.fileId !== fileId);
  delete localAttachmentFiles[fileId];
}

const recoveryMessage = ref("");
const recoveryConflict = ref(false);
const submissionUncertain = ref(false);
let recovery: ReturnType<typeof localBusinessForm<{ form: typeof form; submissionUncertain: boolean }>> | undefined;
let recoveryReady = false;
let creationRequestStarted = false;
let recoveryOwner = "";
let optionsLoadGeneration = 0;
let hydratingOptions = false;

function resolveExpenseCreateRecoveryScene(params: {
  generalIds: string[];
  spotIds: string[];
  batchId: string;
}): string {
  if (params.generalIds.length > 0) {
    const normalized = [...new Set(params.generalIds)].sort().join(",");
    return `expense-create:gp:${normalized}`;
  }
  if (params.spotIds.length > 0) {
    const normalized = [...new Set(params.spotIds)].sort().join(",");
    return `expense-create:sp:${normalized}`;
  }
  if (params.batchId) {
    return `expense-create:batch:${params.batchId}`;
  }
  return "expense-create";
}

function formDigest() {
  return JSON.stringify(form);
}

const hasUnsavedChanges = computed(() => {
  if (!options.value || !initialFormDigest) return false;
  return formDigest() !== initialFormDigest;
});

function writeRecoveryNow() {
  if (!recoveryReady || !recovery) return false;
  try {
    recovery.save({ form, submissionUncertain: submissionUncertain.value });
    recoveryConflict.value = false;
    localDraftSavedAt.value = formatDraftSavedClock();
    recoveryMessage.value = "填写已按当前账号自动暂存在本机，尚未提交审批。";
    return true;
  } catch (saveError) {
    if (isLocalBusinessFormConflictError(saveError)) {
      recoveryConflict.value = true;
      recoveryMessage.value =
        "检测到另一页面已更新过本机暂存，当前填写与已上传附件均保留完好。请核对原页面，或点击下方按钮确认以当前页面继续保存。";
    } else {
      recoveryMessage.value = "本机暂存未成功，请保留当前页面并检查浏览器存储。";
    }
    return false;
  }
}

function adoptCurrentRecovery() {
  if (!recovery || saving.value) return;
  try {
    recovery.takeover({ form, submissionUncertain: submissionUncertain.value });
    recoveryConflict.value = false;
    error.value = "";
    localDraftSavedAt.value = formatDraftSavedClock();
    recoveryMessage.value = "已忽略旧暂存并以当前页面继续暂存，现在可以正常保存或提交。";
  } catch {
    recoveryMessage.value = "本机暂存未成功，请保留当前页面并检查浏览器存储。";
  }
}

function unlockUncertainSubmission() {
  if (saving.value) return;
  submissionUncertain.value = false;
  error.value = "";
  persistRecovery();
}

const recoverySaver = createDebouncedRecoverySaver(writeRecoveryNow, 350);

function persistRecovery() {
  return recoverySaver.flush(true);
}

function schedulePersistRecovery() {
  if (!recoveryReady || !recovery) return;
  recoverySaver.schedule();
}

watch(form, schedulePersistRecovery, { deep: true });

const applicationFields = computed({
  get: () => ({ reason: form.reason, requestedAmountYuan: form.requestedAmountYuan }),
  set: (value: { reason: string; requestedAmountYuan: string }) => {
    form.reason = value.reason;
    form.requestedAmountYuan = value.requestedAmountYuan;
  }
});

const companyOptions = computed(() => {
  const source = options.value?.companyEntities?.length
    ? options.value.companyEntities
    : (editDetail.value?.paymentSubjectCompanyEntities ?? []);
  return source.map((item) => ({ label: item.name, value: item.id }));
});
const editBearingCompanyOptions = computed(() => {
  if (!form.projectId) return [];
  const row = editDetail.value;
  const source = options.value?.bearingCompanyOptions?.length
    ? options.value.bearingCompanyOptions
    : (row?.bearingCompanyOptions ?? []);
  const seen = new Set<string>();
  const choices = source
    .filter((item) => item.projectId === form.projectId)
    .filter((item) => {
      if (seen.has(item.companyEntityId)) return false;
      seen.add(item.companyEntityId);
      return true;
    })
    .map((item) => ({ label: item.companyNameSnapshot, value: item.companyEntityId }));
  const sameProjectAsDetail = Boolean(row && form.projectId === (row.projectId ?? ""));
  if (
    sameProjectAsDetail &&
    row?.costBearingCompanyEntityId &&
    !choices.some((option) => option.value === row.costBearingCompanyEntityId)
  ) {
    choices.push({
      label: row.costBearingCompanyName ?? "原承担公司（待核对）",
      value: row.costBearingCompanyEntityId
    });
  }
  const hasLegacyOrgChoice = Boolean(
    sameProjectAsDetail &&
    !row?.costBearingCompanySpecified &&
    row?.companyEntityNameSnapshot
  );
  if (!choices.length && !hasLegacyOrgChoice) return [];
  return [
    { label: "归属本项目", value: "pending" },
    ...(hasLegacyOrgChoice
      ? [{ label: `沿用原使用单位（${row!.companyEntityNameSnapshot}）`, value: "organization" }]
      : []),
    ...choices
  ];
});
const showEditCostBearingField = computed(() => Boolean(
  isEditMode.value &&
  form.claimType !== "loan" &&
  Boolean(form.projectId) &&
  !editDetail.value?.actualPurchaseBatchId &&
  (form.claimType === "reimbursement"
    ? form.linkedProcurementKeys.length === 0
    : !editDetail.value?.generalProcurement && !editDetail.value?.spotProcurement) &&
  editBearingCompanyOptions.value.length > 0
));
const factWitnessOptions = computed(() =>
  (options.value?.factWitnessUsers ?? []).map((item) => ({ label: item.name, value: item.id }))
);
const showEditFactWitnessField = computed(() => Boolean(
  isEditMode.value &&
  !form.projectId &&
  form.claimType !== "loan" &&
  factWitnessOptions.value.length > 0
));
const paymentSubjectOptions = computed(() => {
  const companies = companyOptions.value.map((item) => ({ label: item.label, value: `company:${item.value}` }));
  if (form.projectId) {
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
const resolvedPaymentSubject = computed<{ kind: ExpensePaymentSubjectKind | null; companyEntityId: string | null }>(() => {
  if (form.paymentSubjectChoice === "public_cash") return { kind: "public_cash", companyEntityId: null };
  if (form.paymentSubjectChoice === "pending") return { kind: "pending", companyEntityId: null };
  if (form.paymentSubjectChoice.startsWith("company:")) {
    const id = form.paymentSubjectChoice.slice("company:".length);
    return id ? { kind: "company", companyEntityId: id } : { kind: null, companyEntityId: null };
  }
  return { kind: null, companyEntityId: null };
});
watch(
  () => form.paymentSubjectChoice,
  () => {
    form.companyEntityId = resolvedPaymentSubject.value.companyEntityId ?? "";
  }
);
watch(
  () => form.projectId,
  (projectId) => {
    if (!projectId && form.paymentSubjectChoice === "pending") {
      form.paymentSubjectChoice = options.value?.companyEntities[0]?.id
        ? `company:${options.value.companyEntities[0].id}`
        : "public_cash";
    }
  }
);
const incidentalExpenseCategoryOptions = computed(() => {
  const fromDefinition = options.value?.entryDefinition.fields.find((field) => field.key === "incidentalExpenseCategory")?.options;
  if (fromDefinition && fromDefinition.length > 0) return fromDefinition;
  return (options.value?.incidentalExpenseCategories ?? []).map((item) => ({
    label: item.label,
    value: item.key
  }));
});

const expenseCategoryOptions = ref<ExpenseCategoryOption[]>(options.value?.expenseCategories ?? []);
const categoryLoadGeneration = ref(0);
const selectableBatches = ref<SelectablePurchaseBatch[]>([]);
const selectableBatchLoading = ref(false);
const selectableBatchMessage = ref("");
const selectableProcurements = ref<SelectableAdvanceProcurement[]>([]);
const excludedQueryProcurementIds = ref<string[]>([]);
const clearProcurementConfirmVisible = ref(false);
const pendingScopeChange = ref<{ kind: "claimType"; value: ClaimType } | { kind: "projectId"; value: string } | null>(null);
const lastAutoProcurementReason = ref("");
const batchBankAutoFillHint = ref("");
let batchLoadGeneration = 0;

function procurementOptionKey(item: Pick<SelectableAdvanceProcurement, "kind" | "id">) {
  return `${item.kind}:${item.id}`;
}

const selectedProcurements = computed(() => {
  const byKey = new Map(selectableProcurements.value.map((item) => [procurementOptionKey(item), item]));
  return form.linkedProcurementKeys
    .map((key) => byKey.get(key))
    .filter((item): item is SelectableAdvanceProcurement => Boolean(item));
});
const selectedProcurementKind = computed<"general" | "spot_material" | null>(
  () => selectedProcurements.value[0]?.kind ?? null
);
const selectedPurchaseBatch = computed(() => selectableBatches.value.find((batch) => batch.batchId === form.actualPurchaseBatchId) ?? null);
const canProxyProcurement = computed(() => Boolean(options.value?.canProxyProcurementReimbursement));
const lockedToSelfApplicant = computed(() =>
  Boolean(
    form.claimType === "reimbursement" &&
      (form.actualPurchaseBatchId ||
        (form.linkedProcurementKeys.length > 0 && !canProxyProcurement.value))
  )
);

const payeeFields = computed({
  get: () => ({
    payeeName: form.payeeName,
    payeeAccountName: form.payeeAccountName,
    payeeBankName: form.payeeBankName,
    payeeBankAccount: form.payeeBankAccount
  }),
  set: (value) => {
    form.payeeName = value.payeeName;
    form.payeeAccountName = value.payeeAccountName;
    form.payeeBankName = value.payeeBankName;
    form.payeeBankAccount = value.payeeBankAccount;
  }
});

const isSelfApplicant = computed(() => form.applicantMode === "self"
  || (form.applicantMode === "system_user" && form.applicantUserId === options.value?.selfApplicantUserId));
const availableProjects = computed(() => {
  const base = options.value?.projects.filter((project) =>
    !isSelfApplicant.value || options.value?.selfProjectIds.includes(project.id)
  ) ?? [];
  const currentProject = isEditMode.value ? editDetail.value?.project : null;
  if (currentProject && !base.some((project) => project.id === currentProject.id)) {
    return [currentProject, ...base];
  }
  return base;
});
const projectOptions = computed(() => [
  {
    label:
      form.claimType === "loan"
        ? "无项目（免项目经理审批）"
        : form.claimType === "incidental_expense"
          ? "公司日常（无项目，3 岗多人审批）"
          : "非项目报销（公司日常）",
    value: ""
  },
  ...availableProjects.value.map((item) => ({ label: `${item.code} · ${item.name}`, value: item.id }))
]);
const applicantOptions = computed(() => options.value?.applicantUsers.map((item) => ({ label: item.name, value: item.id })) ?? []);
const externalLoanBorrowerOptions = computed(() =>
  buildExternalLoanBorrowerAutoCompleteOptions(options.value?.externalLoanBorrowers)
);
const sameNameSystemColleague = computed(() =>
  form.applicantMode === "no_account"
    ? findSameNameSystemUser(options.value?.applicantUsers, form.applicantName)
    : null
);
const externalLoanOffsetPreview = computed(() =>
  form.claimType === "reimbursement" && form.applicantMode === "no_account"
    ? computeExternalLoanOffsetPreview({
        borrowers: options.value?.externalLoanBorrowers,
        externalName: form.applicantName,
        projectId: form.projectId,
        companyEntityId: form.companyEntityId,
        requestedAmountYuan: lineTotalYuan.value
      })
    : null
);
const externalLoanOffsetPreviewMessage = computed(() => {
  const preview = externalLoanOffsetPreview.value;
  if (!preview) return "";
  const availableText = formatCentsDisplay(preview.availableOffsetAmountCents);
  if (!preview.requestedAmountCents) {
    return `「${preview.borrowerName}」当前范围未清可冲抵备用金余额 ${availableText}，填写费用明细金额后提交将自动冲抵。`;
  }
  const offsetText = formatCentsDisplay(preview.estimatedOffsetAmountCents);
  const payableText = formatCentsDisplay(preview.estimatedPayableAmountCents);
  return `「${preview.borrowerName}」当前范围未清可冲抵备用金余额 ${availableText}；本次提交后预计自动冲抵 ${offsetText}，预计剩余应付 ${payableText}。`;
});
function parseLoanCents(value?: string | null): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}
const selfLoanBalancePreview = computed(() => {
  if (form.claimType !== "reimbursement" || !isSelfApplicant.value) return null;
  const balances = options.value?.selfLoanBalances;
  if (!balances) return null;
  const projectScope = form.projectId
    ? balances.projects.find((item) => item.projectId === form.projectId) ?? null
    : null;
  const projectAvailableCents = parseLoanCents(projectScope?.availableOffsetAmountCents);
  const generalAvailableCents = parseLoanCents(balances.general?.availableOffsetAmountCents);
  const useGeneralOffset = form.projectId ? form.allowGeneralLoanOffset : true;
  const effectiveAvailableCents = form.projectId
    ? projectAvailableCents + (useGeneralOffset ? generalAvailableCents : 0n)
    : generalAvailableCents;
  let requestedCents: bigint | null = null;
  if (lineTotalYuan.value) {
    try {
      const cents = businessAmountToPaymentCents(lineTotalYuan.value);
      requestedCents = cents !== null ? BigInt(cents) : null;
    } catch {
      requestedCents = null;
    }
  }
  const estimatedOffsetCents = requestedCents !== null
    ? (requestedCents < effectiveAvailableCents ? requestedCents : effectiveAvailableCents)
    : 0n;
  const estimatedPayableCents = requestedCents !== null
    ? requestedCents - estimatedOffsetCents
    : null;
  return {
    totalAvailableCents: parseLoanCents(balances.totalAvailableOffsetAmountCents),
    projectAvailableCents,
    generalAvailableCents,
    effectiveAvailableCents,
    requestedCents,
    estimatedOffsetCents,
    estimatedPayableCents,
    hasAnyBalance: projectAvailableCents > 0n || generalAvailableCents > 0n || parseLoanCents(balances.totalAvailableOffsetAmountCents) > 0n
  };
});
function handleSelectExternalLoanBorrower(selectedValue: string) {
  const matched = findExternalLoanBorrowerByName(options.value?.externalLoanBorrowers, selectedValue);
  form.applicantName = matched ? matched.name : selectedValue;
  if (matched) {
    form.applicantPhone = matched.phone ?? "";
  }
}
const payeeNameError = computed(() => incidentalPayeeError() && error.value === incidentalPayeeError() ? error.value : "");
const reimbursementDefinition = computed(
  () =>
    options.value?.reimbursementEntryDefinition ??
    editDetail.value?.returnedDraftEntryDefinition ??
    options.value?.entryDefinition
);

const previewLines = computed(() =>
  applyJgBusinessGridLiveEdit(form.lines, lineLiveEdit.value)
);

watch(() => form.lines, () => {
  lineLiveEdit.value = null;
});

const lineTotalYuan = computed(() => {
  const nonEmptyAmounts = previewLines.value
    .map((line) => normalizeLivePreviewDecimalText(line.amountYuan))
    .filter(Boolean);
  if (!nonEmptyAmounts.length) return null;
  try {
    return sumBusinessAmounts(
      previewLines.value.map((line) =>
        normalizeBusinessAmount(normalizeLivePreviewDecimalText(line.amountYuan) || "0")
      )
    );
  } catch {
    return null;
  }
});

// 报销金额始终由费用明细自动汇总，避免手动填写总金额与明细合计不一致。
watch(
  [() => form.claimType, lineTotalYuan],
  ([claimType, total]) => {
    if (claimType === "reimbursement") {
      form.requestedAmountYuan = total ?? "";
    }
  },
  { immediate: true }
);

function parseQueryClaimType(raw: unknown): ClaimType | null {
  if (raw === "reimbursement" || raw === "incidental_expense" || raw === "loan") return raw;
  return null;
}

function resetForm(initialType: ClaimType = "reimbursement") {
  lineEditorRef.value?.clearUndoState?.();
  error.value = "";
  lineLiveEdit.value = null;
  excludedQueryProcurementIds.value = [];
  lastAutoProcurementReason.value = "";
  batchBankAutoFillHint.value = "";
  form.claimType = initialType;
  form.loanFundingChannel = "company";
  form.loanExpectedClearanceOn = "";
  form.actualPurchaseBatchId = "";
  form.linkedProcurementKeys = [];
  form.incidentalExpenseCategory = "";
  const firstCompanyId = options.value?.companyEntities[0]?.id ?? "";
  form.companyEntityId = firstCompanyId;
  form.paymentSubjectChoice = firstCompanyId ? `company:${firstCompanyId}` : "public_cash";
  form.costBearingCompany = "pending";
  form.factWitnessUserId = "";
  form.projectId = "";
  form.applicantMode = "self";
  form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  form.applicantName = "";
  form.applicantPhone = "";
  form.reason = "";
  form.requestedAmountYuan = "";
  form.paymentMethod = "bank_transfer";
  form.payeeName = "";
  form.payeeAccountName = "";
  form.payeeBankName = "";
  form.payeeBankAccount = "";
  form.lines = [emptyLine()];
  form.attachments = [];
  form.allowGeneralLoanOffset = false;
  form.closeProcurementOnApprove = false;
  attachmentCategory.value = initialType === "loan" ? "other" : "invoice";
  attachmentCategoryManuallyPicked.value = false;
  attachmentCompressionFeedback.value = "";
  attachmentError.value = "";
  failedAttachmentFiles.value = [];
  localUploadingItems.value = [];
  clearLocalAttachmentFiles();
}

function parseProcurementIdsQuery(singular: unknown, plural: unknown): string[] {
  const collected: string[] = [];
  const pushRaw = (val: unknown) => {
    if (typeof val === "string") {
      for (const part of val.split(",")) {
        const trimmed = part.trim();
        if (trimmed && !collected.includes(trimmed)) collected.push(trimmed);
      }
    } else if (Array.isArray(val)) {
      for (const item of val) pushRaw(item);
    }
  };
  pushRaw(singular);
  pushRaw(plural);
  return collected;
}

function paymentSubjectChoiceFromDetail(
  detail: ExpenseClaimDetailReadModel,
  loaded: ExpenseClaimCreateOptions
): string {
  if (detail.paymentSubject === "public_cash") return "public_cash";
  if (detail.paymentSubject === "pending") return "pending";
  if (detail.paymentSubjectCompanyEntityId) return `company:${detail.paymentSubjectCompanyEntityId}`;
  const fallbackCompanyId =
    loaded.companyEntities[0]?.id ?? detail.paymentSubjectCompanyEntities[0]?.id ?? "";
  return fallbackCompanyId ? `company:${fallbackCompanyId}` : "public_cash";
}

function extractInitialLinkedProcurementKeys(detail: ExpenseClaimDetailReadModel): string[] {
  if ((detail.linkedProcurements ?? []).length > 0) {
    return (detail.linkedProcurements ?? []).map(
      (item) => `${item.procurementKind}:${item.procurementId}`
    );
  }
  if (detail.generalProcurement) return [`general:${detail.generalProcurement.id}`];
  if (detail.spotProcurement) return [`spot_material:${detail.spotProcurement.id}`];
  return [];
}

function hydrateFormFromEditDetail(
  detail: ExpenseClaimDetailReadModel,
  loaded: ExpenseClaimCreateOptions
) {
  resetForm(detail.claimType);
  form.claimType = detail.claimType;
  form.loanFundingChannel = detail.loanFundingChannel === "public_cash" ? "public_cash" : "company";
  form.loanExpectedClearanceOn = formatBeijingDate(detail.loanExpectedClearanceAt, "");
  form.actualPurchaseBatchId = detail.actualPurchaseBatchId ?? "";
  form.incidentalExpenseCategory = (detail.incidentalExpenseCategory ?? "") as IncidentalExpenseCategory | "";
  form.projectId = detail.projectId ?? "";
  form.paymentSubjectChoice = paymentSubjectChoiceFromDetail(detail, loaded);
  form.companyEntityId = resolvedPaymentSubject.value.companyEntityId ?? "";
  form.costBearingCompany = detail.costBearingCompanySpecified
    ? (detail.costBearingCompanyEntityId ?? "pending")
    : detail.companyEntityNameSnapshot
      ? "organization"
      : "pending";
  form.factWitnessUserId = detail.factWitnessUserId ?? "";
  if (detail.applicantUserId === null) {
    form.applicantMode = "no_account";
    form.applicantUserId = "";
    form.applicantName = detail.applicantNameSnapshot ?? "";
    form.applicantPhone = detail.applicantPhoneSnapshot ?? "";
  } else if (!detail.applicantUserId || detail.applicantUserId === loaded.selfApplicantUserId) {
    form.applicantMode = "self";
    form.applicantUserId = loaded.selfApplicantUserId ?? "";
    form.applicantName = "";
    form.applicantPhone = "";
  } else {
    form.applicantMode = "system_user";
    form.applicantUserId = detail.applicantUserId;
    form.applicantName = "";
    form.applicantPhone = "";
  }
  form.reason = detail.reason ?? "";
  form.requestedAmountYuan =
    detail.claimType === "reimbursement"
      ? (detail.requestedAmountYuan ?? centsTextToYuanText(detail.requestedAmountCents).replaceAll(",", ""))
      : centsTextToYuanText(detail.requestedAmountCents).replaceAll(",", "");
  form.paymentMethod = normalizeExpensePaymentMethod(
    detail.paymentMethod,
    detail.claimType === "loan" && form.loanFundingChannel === "public_cash" ? "cash" : "bank_transfer"
  );
  form.payeeName = detail.payeeNameSnapshot ?? "";
  form.payeeAccountName = detail.payeeAccountNameSnapshot ?? "";
  form.payeeBankName = detail.payeeBankNameSnapshot ?? "";
  form.payeeBankAccount = detail.payeeBankAccountSnapshot ?? "";
  form.lines = detail.lines.length
    ? detail.lines.map((line): ExpenseClaimLineDraft => ({
        expenseCategory: line.expenseCategory,
        occurredOn: formatBeijingDate(line.occurredOn, chinaDateOnly(new Date())),
        purpose: line.purpose,
        quantity: line.quantity ?? "",
        receiptCount: String(line.receiptCount),
        amountYuan: line.amountYuan ?? centsTextToYuanText(line.amountCents).replaceAll(",", ""),
        evidenceType:
          line.evidenceType === "none" || line.evidenceType === "receipt_or_other"
            ? line.evidenceType
            : "invoice",
        noEvidenceReason: line.noEvidenceReason ?? "",
        remark: line.remark ?? ""
      }))
    : [emptyLine()];
  form.linkedProcurementKeys = extractInitialLinkedProcurementKeys(detail);
  form.allowGeneralLoanOffset = Boolean(detail.allowGeneralLoanOffset);
  form.closeProcurementOnApprove = Boolean(detail.closeProcurementOnApprove);
  attachmentCategory.value = detail.claimType === "loan" ? "other" : "invoice";
  attachmentCategoryManuallyPicked.value = false;
}

async function loadOptions() {
  const generation = ++optionsLoadGeneration;
  const owner = auth.user?.id ?? "";
  const editing = isEditMode.value;
  const activeClaimId = editClaimId.value;
  recoveryReady = false;
  recovery = undefined;
  recoveryOwner = owner;
  submittedResult.value = null;
  loadingOptions.value = true;
  error.value = "";
  try {
    const [loaded, loadedDetail] = editing && activeClaimId
      ? await Promise.all([
          fetchExpenseClaimCreateOptions(),
          fetchExpenseClaimDetail(activeClaimId)
        ])
      : [await fetchExpenseClaimCreateOptions(), null];
    if (generation !== optionsLoadGeneration || auth.user?.id !== owner) return;
    hydratingOptions = true;
    options.value = loaded;
    editDetail.value = loadedDetail;
    expenseCategoryOptions.value = loaded.expenseCategories ?? [];
    if (editing && loadedDetail) {
      hydrateFormFromEditDetail(loadedDetail, loaded);
      recoveryMessage.value = "";
      submissionUncertain.value = false;
      await nextTick();
      hydratingOptions = false;
      await loadSelectableProcurements(!form.projectId ? "company_daily" : undefined);
      if (loadedDetail.actualPurchaseBatchId) {
        await loadSelectableBatches();
      }
      await nextTick();
      initialFormDigest = formDigest();
      return;
    }
    const queryClaimType = parseQueryClaimType(route.query.type ?? route.query.claimType);
    resetForm(queryClaimType ?? "reimbursement");
    const queryProjectId = typeof route.query.projectId === "string" ? route.query.projectId.trim() : "";
    const queryScope = typeof route.query.scope === "string" ? route.query.scope.trim() : "";
    const queryBatchId = typeof route.query.batchId === "string" ? route.query.batchId.trim() : "";
    const queryGeneralIds = parseProcurementIdsQuery(
      route.query.generalProcurementId,
      route.query.generalProcurementIds
    );
    const querySpotIds = parseProcurementIdsQuery(
      route.query.spotProcurementId,
      route.query.spotProcurementIds
    );
    const launchedFromContext = Boolean(
      queryGeneralIds.length || querySpotIds.length || queryBatchId || queryClaimType
    );
    if (queryProjectId && loaded.projects.some((project) => project.id === queryProjectId)) {
      form.projectId = queryProjectId;
      form.paymentSubjectChoice = "pending";
    }
    recoveryMessage.value = "";
    recoveryConflict.value = false;
    submissionUncertain.value = false;
    const recoveryScene = resolveExpenseCreateRecoveryScene({
      generalIds: queryGeneralIds,
      spotIds: querySpotIds,
      batchId: queryBatchId
    });
    if (owner && !launchedFromContext) {
      recovery = localBusinessForm(localStorage, owner, recoveryScene);
      try {
        const saved = recovery.restore();
        if (saved) {
          const restored = saved.form as Record<string, unknown>;
          delete restored.factWitnessUserId;
          delete restored.costBearingCompany;
          const legacyKey =
            typeof restored.linkedProcurementKey === "string"
              ? restored.linkedProcurementKey.trim()
              : "";
          delete restored.linkedProcurementKey;
          if (!Array.isArray(restored.linkedProcurementKeys)) {
            restored.linkedProcurementKeys = legacyKey ? [legacyKey] : [];
          } else {
            restored.linkedProcurementKeys = [
              ...new Set(
                restored.linkedProcurementKeys.filter(
                  (item): item is string => typeof item === "string" && item.trim().length > 0
                )
              )
            ];
          }
          if (Array.isArray(restored.attachments)) {
            const seenAttachmentIds = new Set<string>();
            restored.attachments = restored.attachments
              .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
              .map((item) => {
                const fileId = typeof item.fileId === "string" ? item.fileId.trim() : "";
                const rawCategory = item.category;
                const category: ExpenseClaimAttachmentCategory =
                  rawCategory === "invoice" || rawCategory === "receipt_or_other" || rawCategory === "other"
                    ? rawCategory
                    : "invoice";
                const expenseCategory =
                  typeof item.expenseCategory === "string" && item.expenseCategory.trim()
                    ? item.expenseCategory.trim()
                    : undefined;
                return {
                  fileId,
                  originalName:
                    typeof item.originalName === "string" && item.originalName.trim()
                      ? item.originalName.trim()
                      : "已上传附件",
                  mimeType:
                    typeof item.mimeType === "string" && item.mimeType.trim()
                      ? item.mimeType.trim()
                      : "application/octet-stream",
                  sizeBytes:
                    typeof item.sizeBytes === "number" && Number.isFinite(item.sizeBytes)
                      ? item.sizeBytes
                      : 0,
                  category,
                  ...(expenseCategory ? { expenseCategory } : {})
                };
              })
              .filter((item) => {
                if (!item.fileId || seenAttachmentIds.has(item.fileId)) return false;
                seenAttachmentIds.add(item.fileId);
                return true;
              });
          } else {
            restored.attachments = [];
          }
          Object.assign(form, restored);
          if (!form.paymentSubjectChoice) {
            form.paymentSubjectChoice = form.companyEntityId ? `company:${form.companyEntityId}` : "public_cash";
          }
          if (!form.projectId && form.paymentSubjectChoice === "pending") {
            form.paymentSubjectChoice = options.value?.companyEntities[0]?.id
              ? `company:${options.value.companyEntities[0].id}`
              : "public_cash";
          }
          submissionUncertain.value = saved.submissionUncertain;
          recoveryMessage.value = "已恢复本机暂存内容，请核对后保存或提交。";
        }
      } catch {
        recoveryMessage.value = "无法读取本机暂存，请保留原页面并检查浏览器存储。";
      }
    } else if (owner) {
      recovery = localBusinessForm(localStorage, owner, recoveryScene);
      try {
        recovery.syncRevision();
      } catch {
        recoveryMessage.value = "无法读取本机暂存，请保留原页面并检查浏览器存储。";
      }
    }
    await nextTick();
    hydratingOptions = false;
    await loadSelectableProcurements(!queryProjectId && queryScope === "company_daily" ? "company_daily" : undefined);
    if (queryGeneralIds.length || querySpotIds.length) {
      const requestedKind = queryGeneralIds.length ? "general" : "spot_material";
      const requestedIds = (requestedKind === "general" ? queryGeneralIds : querySpotIds).slice(0, 20);
      const overflowIds = (requestedKind === "general" ? queryGeneralIds : querySpotIds).slice(20);
      const matchedKeys: string[] = [];
      const missingIds: string[] = [...overflowIds];
      const availableSet = new Set(selectableProcurements.value.map((item) => procurementOptionKey(item)));
      for (const id of requestedIds) {
        const key = `${requestedKind}:${id}`;
        if (availableSet.has(key)) {
          matchedKeys.push(key);
        } else {
          missingIds.push(id);
        }
      }
      if (matchedKeys.length) {
        form.linkedProcurementKeys = matchedKeys;
      }
      excludedQueryProcurementIds.value = missingIds;
    } else if (queryBatchId) {
      await loadSelectableBatches();
      if (selectableBatches.value.some((batch) => batch.batchId === queryBatchId)) {
        form.actualPurchaseBatchId = queryBatchId;
      }
    }
    await nextTick();
    initialFormDigest = formDigest();
    recoveryReady = true;
  } catch (requestError) {
    if (generation === optionsLoadGeneration) error.value = formatUnknownApiError(requestError, "读取费用创建选项失败");
  } finally {
    hydratingOptions = false;
    if (generation === optionsLoadGeneration) loadingOptions.value = false;
  }
}

function buildDefaultMergedReason(items: SelectableAdvanceProcurement[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) {
    return `${items[0]!.code} 员工垫付报销：${items[0]!.reason}`;
  }
  const kindLabel = items[0]!.kind === "general" ? "综合采购" : "零星材料采购";
  const summary = [...new Set(items.map((item) => item.reason.trim()).filter(Boolean))]
    .slice(0, 3)
    .join("；");
  return `${items[0]!.code} 等 ${items.length} 张${kindLabel}合并垫付报销${summary ? `：${summary}` : ""}`;
}

function hasExclusiveDataForClaimTypeChange(currentType: ClaimType): boolean {
  if (currentType === "reimbursement") {
    if (
      form.linkedProcurementKeys.length > 0 ||
      Boolean(form.actualPurchaseBatchId) ||
      form.allowGeneralLoanOffset ||
      form.closeProcurementOnApprove ||
      form.lines.length > 1
    ) {
      return true;
    }
    return form.lines.some((line) =>
      Boolean(
        line.expenseCategory.trim() ||
          line.purpose.trim() ||
          line.amountYuan.trim() ||
          line.quantity.trim() ||
          line.noEvidenceReason.trim() ||
          line.remark.trim()
      )
    );
  }
  if (currentType === "loan") {
    return Boolean(
      form.requestedAmountYuan.trim() ||
        form.loanExpectedClearanceOn.trim() ||
        form.loanFundingChannel === "public_cash"
    );
  }
  return Boolean(form.requestedAmountYuan.trim() || form.incidentalExpenseCategory);
}

const scopeChangeDialogHeader = computed(() =>
  pendingScopeChange.value?.kind === "claimType" ? "确认切换业务类型" : "确认切换所属项目"
);
const scopeChangeDialogBody = computed(() =>
  pendingScopeChange.value?.kind === "claimType"
    ? "切换业务类型将自动重新分配新前缀单号，并清空原类型专属的明细与关联采购单，通用事由和附件将尽量保留，确认切换？"
    : "切换项目将自动清空原项目下已关联的采购单并重新核对付款主体与权限，确认切换？"
);
const scopeChangeConfirmText = computed(() =>
  pendingScopeChange.value?.kind === "claimType" ? "确认切换" : "确认切换并清空"
);
const scopeChangeCancelText = computed(() =>
  pendingScopeChange.value?.kind === "claimType" ? "保留原类型" : "保留原项目"
);

function applyClaimTypeChange(nextType: ClaimType) {
  lineEditorRef.value?.clearUndoState?.();
  const prevType = form.claimType;
  if (prevType === "reimbursement" && nextType !== "reimbursement") {
    form.linkedProcurementKeys = [];
    form.actualPurchaseBatchId = "";
    form.allowGeneralLoanOffset = false;
    form.closeProcurementOnApprove = false;
    form.lines = [emptyLine()];
    form.requestedAmountYuan = "";
  } else if (prevType === "loan" && nextType !== "loan") {
    form.loanExpectedClearanceOn = "";
    form.requestedAmountYuan = "";
    if (!form.paymentSubjectChoice) {
      const firstCompanyId = options.value?.companyEntities[0]?.id ?? "";
      form.paymentSubjectChoice = form.projectId
        ? "pending"
        : firstCompanyId
          ? `company:${firstCompanyId}`
          : "public_cash";
    }
  } else if (prevType === "incidental_expense" && nextType !== "incidental_expense") {
    form.incidentalExpenseCategory = "";
    form.requestedAmountYuan = "";
  }
  if (form.reason.trim() && form.reason.trim() === lastAutoProcurementReason.value) {
    form.reason = "";
  }
  lastAutoProcurementReason.value = "";
  if (nextType === "reimbursement" && form.lines.length === 0) {
    form.lines = [emptyLine()];
  }
  form.claimType = nextType;
}

function applyProjectChange(nextProjectId: string) {
  form.linkedProcurementKeys = [];
  form.actualPurchaseBatchId = "";
  form.closeProcurementOnApprove = false;
  form.costBearingCompany = "pending";
  if (form.reason.trim() && form.reason.trim() === lastAutoProcurementReason.value) {
    form.reason = "";
  }
  lastAutoProcurementReason.value = "";
  if (nextProjectId) {
    form.factWitnessUserId = "";
  } else {
    form.allowGeneralLoanOffset = false;
    if (form.paymentSubjectChoice === "pending") {
      form.paymentSubjectChoice = options.value?.companyEntities[0]?.id
        ? `company:${options.value.companyEntities[0].id}`
        : "public_cash";
    }
  }
  form.projectId = nextProjectId;
}

function handleClaimTypeSelect(nextValue: unknown) {
  if (isSpecialSourceLocked.value) return;
  const nextType = parseQueryClaimType(nextValue);
  if (!nextType || nextType === form.claimType) return;
  if (hasExclusiveDataForClaimTypeChange(form.claimType)) {
    pendingScopeChange.value = { kind: "claimType", value: nextType };
    clearProcurementConfirmVisible.value = true;
    return;
  }
  applyClaimTypeChange(nextType);
}

function handleProjectSelect(nextValue: unknown) {
  if (isSpecialSourceLocked.value) return;
  const nextProjectId = typeof nextValue === "string" ? nextValue : "";
  if (nextProjectId === form.projectId) return;
  const mismatch = selectedProcurements.value.some((item) => {
    const itemProj = item.scope === "company_daily" ? "" : (item.projectId ?? "");
    return itemProj !== nextProjectId;
  });
  if (
    form.actualPurchaseBatchId ||
    (form.linkedProcurementKeys.length > 0 && (mismatch || selectedProcurements.value.length > 0 || form.linkedProcurementKeys.length > 0))
  ) {
    pendingScopeChange.value = { kind: "projectId", value: nextProjectId };
    clearProcurementConfirmVisible.value = true;
    return;
  }
  applyProjectChange(nextProjectId);
}

function confirmClearProcurementSelection() {
  const pending = pendingScopeChange.value;
  clearProcurementConfirmVisible.value = false;
  pendingScopeChange.value = null;
  if (!pending) return;
  if (pending.kind === "claimType") {
    applyClaimTypeChange(pending.value);
  } else {
    applyProjectChange(pending.value);
  }
}

function cancelClearProcurementSelection() {
  clearProcurementConfirmVisible.value = false;
  pendingScopeChange.value = null;
}

watch(() => [auth.user?.id, editClaimId.value, props.mode], () => { void loadOptions(); });
watch(() => form.claimType, (claimType) => {
  if (hydratingOptions) return;
  if (claimType !== "reimbursement") {
    form.actualPurchaseBatchId = "";
    form.linkedProcurementKeys = [];
    form.allowGeneralLoanOffset = false;
    form.closeProcurementOnApprove = false;
  }
  if (claimType === "loan") {
    form.paymentMethod = form.loanFundingChannel === "public_cash" ? "cash" : "bank_transfer";
  }
  if (!attachmentCategoryManuallyPicked.value) {
    attachmentCategory.value = claimType === "loan" ? "other" : "invoice";
  }
  if (claimType === "reimbursement") {
    form.requestedAmountYuan = lineTotalYuan.value ?? "";
  }
  void loadSelectableProcurements(!form.projectId && isEditMode.value ? "company_daily" : undefined);
});
watch(() => form.loanFundingChannel, (channel) => {
  if (hydratingOptions) return;
  if (form.claimType === "loan") {
    form.paymentMethod = channel === "public_cash" ? "cash" : "bank_transfer";
  }
});
watch(() => form.companyEntityId, () => {
  void loadExpenseCategories();
});
watch(() => form.projectId, () => {
  if (hydratingOptions) return;
  form.actualPurchaseBatchId = "";
  form.costBearingCompany = "pending";
  if (form.projectId) {
    form.factWitnessUserId = "";
  } else {
    form.allowGeneralLoanOffset = false;
  }
  if (selectedProcurements.value.length > 0) {
    const mismatch = selectedProcurements.value.some((item) => {
      const itemProj = item.scope === "company_daily" ? "" : (item.projectId ?? "");
      return itemProj !== form.projectId;
    });
    if (mismatch) {
      form.linkedProcurementKeys = [];
    }
  }
  void loadSelectableProcurements(!form.projectId && isEditMode.value ? "company_daily" : undefined);
});
watch(
  () => form.linkedProcurementKeys,
  () => {
    if (hydratingOptions) return;
    const items = selectedProcurements.value;
    if (!items.length) return;
    const first = items[0]!;
    form.claimType = "reimbursement";
    form.actualPurchaseBatchId = "";
    if (!canProxyProcurement.value) {
      form.applicantMode = "self";
      form.applicantUserId = options.value?.selfApplicantUserId ?? "";
    } else if (form.applicantMode === "no_account") {
      form.applicantMode = "self";
      form.applicantUserId = options.value?.selfApplicantUserId ?? "";
    }
    const targetProjectId = first.scope === "company_daily" ? "" : (first.projectId ?? "");
    if (targetProjectId !== form.projectId) {
      form.projectId = targetProjectId;
    }
    const nextAutoReason = buildDefaultMergedReason(items);
    if (!form.reason.trim() || form.reason.trim() === lastAutoProcurementReason.value) {
      form.reason = nextAutoReason;
    }
    lastAutoProcurementReason.value = nextAutoReason;
    const firstCategory = items.find((item) => item.categoryLabel)?.categoryLabel;
    if (firstCategory) {
      form.lines = form.lines.map((line) => ({
        ...line,
        expenseCategory: line.expenseCategory || firstCategory,
        purpose: line.purpose || first.reason
      }));
    }
    error.value = "";
  },
  { deep: true }
);
watch(() => form.actualPurchaseBatchId, (batchId) => {
  if (hydratingOptions) return;
  const batch = selectableBatches.value.find((item) => item.batchId === batchId);
  batchBankAutoFillHint.value = "";
  if (!batch) return;
  form.claimType = "reimbursement";
  form.linkedProcurementKeys = [];
  form.applicantMode = "self";
  form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  const category = batch.categoryLabel;
  if (category) form.lines = form.lines.map((line) => ({ ...line, expenseCategory: category }));
  error.value = "";
  batchBankAutoFillHint.value =
    "关联采购批次的员工垫付报销不会自动带入供应商收款账户，请核对并填写实际收款人的收款账户信息。";
});

async function loadSelectableProcurements(explicitScope?: "project" | "company_daily") {
  const generation = ++batchLoadGeneration;
  selectableBatchMessage.value = "";
  if (form.claimType !== "reimbursement") {
    selectableProcurements.value = [];
    return;
  }
  selectableBatchLoading.value = true;
  try {
    const loaded = await fetchExpenseClaimSelectableProcurements({
      ...(isEditMode.value && editClaimId.value ? { excludeClaimId: editClaimId.value } : {}),
      ...(form.projectId ? { projectId: form.projectId } : {}),
      ...(!form.projectId && explicitScope ? { scope: explicitScope } : {})
    });
    if (generation !== batchLoadGeneration) return;
    const merged = [...loaded.items];
    const currentDetail = editDetail.value;
    if (
      isEditMode.value &&
      currentDetail &&
      form.projectId === (currentDetail.projectId ?? "")
    ) {
      const seenKeys = new Set(merged.map((item) => procurementOptionKey(item)));
      for (const linked of currentDetail.linkedProcurements ?? []) {
        const key = `${linked.procurementKind}:${linked.procurementId}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          merged.unshift({
            kind: linked.procurementKind,
            id: linked.procurementId,
            code: linked.code,
            scope: linked.scope === "company_daily" ? "company_daily" : "project",
            projectId: linked.projectId,
            projectName: currentDetail.project ? currentDetail.project.name : "公司日常",
            category: linked.category ?? "",
            categoryLabel: linked.categoryLabel ?? "采购申请",
            reason: linked.reason,
            estimatedAmount: linked.estimatedAmount,
            applicantName: linked.applicantName,
            updatedAt: currentDetail.updatedAt
          });
        }
      }
    }
    selectableProcurements.value = merged;
    if (!merged.length) {
      selectableBatchMessage.value = "当前范围下没有审批通过待办理的采购申请，可直接按普通报销填写。";
    }
  } catch {
    if (generation === batchLoadGeneration) {
      selectableProcurements.value = [];
      selectableBatchMessage.value = "暂无法读取可关联的原采购单，可稍后重试或直接按普通报销填写。";
    }
  } finally {
    if (generation === batchLoadGeneration) selectableBatchLoading.value = false;
  }
}

async function loadExpenseCategories() {
  const companyId = form.companyEntityId;
  const generation = ++categoryLoadGeneration.value;
  if (!companyId) {
    expenseCategoryOptions.value = options.value?.expenseCategories ?? [];
    return;
  }
  try {
    const loaded = await fetchExpenseClaimExpenseCategories(companyId);
    if (generation === categoryLoadGeneration.value) expenseCategoryOptions.value = loaded.categories;
  } catch {
    if (generation === categoryLoadGeneration.value) expenseCategoryOptions.value = options.value?.expenseCategories ?? [];
  }
}

async function loadSelectableBatches() {
  const generation = ++batchLoadGeneration;
  selectableBatchMessage.value = "";
  if ((!form.companyEntityId && !form.projectId) || form.claimType !== "reimbursement") {
    selectableBatches.value = [];
    return;
  }
  selectableBatchLoading.value = true;
  try {
    const loaded = await fetchExpenseClaimSelectablePurchaseBatches({
      ...(form.companyEntityId ? { companyEntityId: form.companyEntityId } : {}),
      ...(form.projectId ? { projectId: form.projectId } : {})
    });
    if (generation !== batchLoadGeneration) return;
    selectableBatches.value = loaded.batches;
    if (!loaded.batches.length) selectableBatchMessage.value = "当前范围下没有仍可占用的实际采购批次，可直接按无采购报销填写。";
  } catch {
    if (generation === batchLoadGeneration) {
      selectableBatches.value = [];
      selectableBatchMessage.value = "暂无法读取可垫付报销的实际采购批次，可稍后重试或直接按无采购报销填写。";
    }
  } finally {
    if (generation === batchLoadGeneration) selectableBatchLoading.value = false;
  }
}

function addLineWithCategory(name: string) {
  if (
    form.lines.length === 1 &&
    !form.lines[0].expenseCategory.trim() &&
    !form.lines[0].purpose.trim() &&
    !form.lines[0].amountYuan.trim()
  ) {
    form.lines = [{ ...form.lines[0], expenseCategory: name }];
    void lineEditorRef.value?.scrollToAndFocusLine?.(0);
    return;
  }
  form.lines = [...form.lines, { ...emptyLine(), expenseCategory: name }];
  void lineEditorRef.value?.scrollToAndFocusLine?.(form.lines.length - 1);
}

watch(() => form.applicantMode, (mode) => {
  if (mode === "self") form.applicantUserId = options.value?.selfApplicantUserId ?? "";
});
watch(availableProjects, (projects) => {
  if (hydratingOptions) return;
  if (form.projectId && !projects.some((project) => project.id === form.projectId)) form.projectId = "";
});

function incidentalPayeeError(): string {
  return form.claimType === "incidental_expense" && !form.payeeName.trim() ? "无合同直接付款收款对象必填" : "";
}

const missingRequiredSummary = computed(() => {
  const missing: string[] = [];
  if (form.claimType === "loan" && form.loanFundingChannel !== "public_cash" && form.loanFundingChannel !== "company") {
    missing.push("放款渠道");
  }
  if (form.claimType === "incidental_expense" && !isLinkedIncidentalCategoryLocked.value && !form.incidentalExpenseCategory) {
    missing.push("费用分类");
  }
  if (form.claimType !== "loan") {
    if (!resolvedPaymentSubject.value.kind || (!form.projectId && resolvedPaymentSubject.value.kind === "pending")) {
      missing.push(form.projectId ? "拟付款主体" : "承担与付款主体");
    }
  }
  if (lockedToSelfApplicant.value && !isSelfApplicant.value) {
    missing.push("须由垫付人本人发起");
  }
  if (form.linkedProcurementKeys.length > 0 && form.applicantMode === "no_account") {
    missing.push("报销人（关联采购仅限系统内人员）");
  }
  if (form.applicantMode === "no_account") {
    if (!form.applicantName.trim()) {
      missing.push(form.claimType === "loan" ? "借款人姓名" : "报销人姓名");
    }
  } else if (!form.applicantUserId) {
    missing.push("报销人/借款人");
  }
  if (!form.reason.trim()) {
    missing.push(form.claimType === "loan" ? "借款事由" : form.claimType === "reimbursement" ? "报销事由" : "费用事由");
  }
  if (form.claimType === "reimbursement") {
    const lines = previewLines.value;
    if (!lines.length) {
      missing.push("费用明细");
    } else {
      const hasIncompleteLineMeta = lines.some(
        (line) => !line.expenseCategory.trim() || !line.occurredOn.trim() || !line.purpose.trim()
      );
      if (hasIncompleteLineMeta) missing.push("明细类别与用途");
      const hasInvalidOccurredOn = lines.some(
        (line) => Boolean(line.occurredOn.trim()) && !normalizeDateOnlyInput(line.occurredOn)
      );
      if (hasInvalidOccurredOn) missing.push("发生日期格式");
      const hasInvalidReceiptCount = lines.some(
        (line) => !/^\d+$/.test(line.receiptCount) || Number(line.receiptCount) > 10000
      );
      if (hasInvalidReceiptCount) missing.push("单据张数");
      const hasInvalidQuantity = lines.some((line) => {
        try {
          validateExpenseQuantity(line.quantity, "费用明细");
          return false;
        } catch {
          return true;
        }
      });
      if (hasInvalidQuantity) missing.push("数量格式");
      const hasInvalidLineAmount = !lineTotalYuan.value || lines.some((line) => {
        try {
          parseExpenseAmountYuan(normalizeLivePreviewDecimalText(line.amountYuan), "费用金额");
          return false;
        } catch {
          return true;
        }
      }) || (() => {
        try {
          parseExpenseAmountYuan(lineTotalYuan.value, "申请合计金额");
          return false;
        } catch {
          return true;
        }
      })();
      if (hasInvalidLineAmount) missing.push("明细金额");
      if (lines.some((line) => line.evidenceType === "none" && !line.noEvidenceReason.trim())) {
        missing.push("无凭证原因");
      }
    }
  } else {
    if (
      form.claimType === "loan" &&
      form.loanExpectedClearanceOn.trim() &&
      !normalizeDateOnlyInput(form.loanExpectedClearanceOn)
    ) {
      missing.push("预计清账日期格式");
    }
    let validAmount = false;
    const rawAmount = form.requestedAmountYuan.trim();
    if (rawAmount) {
      try {
        validAmount = BigInt(yuanTextToCentsText(rawAmount)) > 0n;
      } catch {
        validAmount = false;
      }
    }
    if (!validAmount) {
      missing.push(form.claimType === "loan" ? "借款金额" : "付款金额");
    }
  }
  if (form.claimType === "incidental_expense" && !form.payeeName.trim()) {
    missing.push("收款对象");
  }
  return {
    count: missing.length,
    items: missing,
    summary: missing.slice(0, 3).join("、") + (missing.length > 3 ? ` 等 ${missing.length} 项` : "")
  };
});

const actionBarAmountText = computed(() => {
  if (form.claimType === "reimbursement") {
    return lineTotalYuan.value ?? "";
  }
  const raw = form.requestedAmountYuan.trim();
  if (!raw) return "";
  try {
    yuanTextToCentsText(raw);
    return raw;
  } catch {
    return "";
  }
});

const actionBarDraftHint = computed(() => {
  if (isEditMode.value) {
    return "修改草稿需点击「保存草稿」或「保存并提交审批」才会同步到系统。";
  }
  return "仅存本机，点「保存草稿」才存入系统。";
});

const mobileDraftStatusText = computed(() => {
  if (recoveryConflict.value) {
    return "另一页面已更新暂存，请到顶部确认后再继续保存";
  }
  if (localDraftSavedAt.value) {
    return `已暂存本机（${localDraftSavedAt.value}）· 点「保存草稿」存入系统`;
  }
  if (recoveryMessage.value) {
    return recoveryMessage.value;
  }
  return "已开启本机自动暂存 · 点「保存草稿」存入系统";
});

function claimTypeDisplayLabel(claimType: ClaimType): string {
  if (claimType === "loan") return "暂支备用金 / 借款";
  if (claimType === "incidental_expense") return "无合同直接付款";
  return "员工报销";
}

function resolveCurrentScopeLabel(): string {
  if (form.projectId) {
    const matched =
      availableProjects.value.find((item) => item.id === form.projectId) ??
      options.value?.projects.find((item) => item.id === form.projectId);
    return matched ? `${matched.code} · ${matched.name}` : "指定项目";
  }
  return form.claimType === "loan" ? "无项目（通用备用金）" : "公司日常";
}

function resolveSubmittedPartySummary(): {
  payerLabel: string;
  payerName: string;
  payeeLabel: string;
  payeeName: string;
} {
  const claimType = form.claimType;
  const payerLabel =
    claimType === "loan"
      ? "放款主体"
      : claimType === "incidental_expense"
        ? "付款单位"
        : "承担与付款主体";
  const payeeLabel =
    claimType === "loan"
      ? "借款人（收款方）"
      : claimType === "incidental_expense"
        ? "收款对象"
        : "报销人（收款方）";

  let payerName = "";
  if (claimType === "loan") {
    payerName =
      form.loanFundingChannel === "public_cash"
        ? "公共现金"
        : "待财务明确付款主体";
  } else {
    const subject = resolvedPaymentSubject.value;
    if (subject.kind === "public_cash") {
      payerName = "公共现金";
    } else if (subject.kind === "pending") {
      payerName = "待财务明确付款主体";
    } else if (subject.kind === "company") {
      const matchedCompany = companyOptions.value.find(
        (item) => item.value === subject.companyEntityId
      );
      payerName = matchedCompany?.label?.trim() || "待财务明确付款主体";
    } else {
      payerName = "待财务明确付款主体";
    }
  }

  let applicantName = "";
  if (form.applicantMode === "no_account") {
    applicantName = form.applicantName.trim();
  } else {
    const targetUserId =
      form.applicantMode === "self"
        ? (options.value?.selfApplicantUserId || auth.user?.id || "")
        : form.applicantUserId;
    const matchedUser = options.value?.applicantUsers.find((user) => user.id === targetUserId);
    applicantName =
      matchedUser?.name?.trim() ||
      (form.applicantMode === "self" ? (auth.user?.name?.trim() ?? "") : "");
  }

  const explicitPayee = form.payeeName.trim() || form.payeeAccountName.trim();
  let payeeName = "";
  if (claimType === "incidental_expense") {
    payeeName = explicitPayee || applicantName;
  } else if (applicantName && explicitPayee && explicitPayee !== applicantName) {
    payeeName = `${applicantName}（收款：${explicitPayee}）`;
  } else {
    payeeName = applicantName || explicitPayee;
  }

  return {
    payerLabel,
    payerName,
    payeeLabel,
    payeeName
  };
}

function buildSubmittedApprovalRoute(): string[] {
  const includeDeputyGm =
    form.claimType === "reimbursement" &&
    (selectedProcurementKind.value === "general" || selectedPurchaseBatch.value?.kind === "general");
  return [
    ...(form.projectId ? ["项目经理"] : []),
    "综合部主管",
    "财务主管",
    ...(includeDeputyGm ? ["副总经理"] : []),
    "董事长/总经理任一人"
  ];
}

async function createAnotherClaim() {
  const generation = ++optionsLoadGeneration;
  const owner = auth.user?.id ?? "";
  submittedResult.value = null;
  bypassLeaveGuard = false;
  fieldErrors.reason = "";
  fieldErrors.applicantName = "";
  fieldErrors.applicantUserId = "";
  fieldErrors.paymentSubjectChoice = "";
  fieldErrors.incidentalExpenseCategory = "";
  recoveryMessage.value = "";
  localDraftSavedAt.value = "";
  recoveryConflict.value = false;
  submissionUncertain.value = false;
  const queryClaimType = parseQueryClaimType(route.query.type ?? route.query.claimType);
  hydratingOptions = true;
  try {
    try {
      const refreshed = await fetchExpenseClaimCreateOptions();
      if (generation === optionsLoadGeneration && auth.user?.id === owner) {
        options.value = refreshed;
        expenseCategoryOptions.value = refreshed.expenseCategories ?? [];
      }
    } catch {
      /* keep existing options when silent refresh fails */
    }
    if (generation !== optionsLoadGeneration || auth.user?.id !== owner) return;
    resetForm(queryClaimType ?? "reimbursement");
    recoveryOwner = owner;
    if (owner) {
      recovery = localBusinessForm(localStorage, owner, "expense-create");
      try {
        recovery.syncRevision();
      } catch {
        /* ignore localStorage revision sync error on reset */
      }
    }
    await nextTick();
  } finally {
    hydratingOptions = false;
  }
  initialFormDigest = formDigest();
  recoveryReady = Boolean(recovery);
  void loadSelectableProcurements();
}

function validateAll(): string {
  if (form.claimType === "loan" && form.loanFundingChannel !== "public_cash" && form.loanFundingChannel !== "company") {
    return "请选择放款渠道（现金或公司）";
  }
  if (form.claimType === "incidental_expense" && !isLinkedIncidentalCategoryLocked.value && !form.incidentalExpenseCategory) {
    return "请选择费用分类";
  }
  if (form.claimType !== "loan" && !resolvedPaymentSubject.value.kind) {
    return form.projectId ? "请选择拟付款主体" : "请选择承担与付款主体";
  }
  if (form.claimType !== "loan" && !form.projectId && resolvedPaymentSubject.value.kind === "pending") {
    return "公司日常费用请明确付款公司或公共现金";
  }
  if (lockedToSelfApplicant.value && !isSelfApplicant.value) {
    return "关联采购申请的垫付报销仅限垫付人本人发起";
  }
  if (form.linkedProcurementKeys.length > 0 && form.applicantMode === "no_account") {
    return "关联采购申请的垫付报销不支持非系统内人员，请选择本人或系统内在职同事";
  }
  if (form.applicantMode === "no_account" && !form.applicantName.trim()) {
    return form.claimType === "loan" ? "请填写借款人姓名" : "请填写报销人姓名";
  }
  if (form.applicantMode !== "no_account" && !form.applicantUserId) {
    return "请选择报销人或借款人";
  }
  if (!form.reason.trim()) {
    return form.claimType === "loan" ? "请填写借款事由" : "请填写费用事由";
  }
  if (form.claimType === "reimbursement") {
    if (!form.lines.length) return "请至少填写一行费用明细";
    try {
      for (const [index, line] of form.lines.entries()) {
        if (!line.expenseCategory.trim() || !line.occurredOn.trim() || !line.purpose.trim()) {
          return `第 ${index + 1} 行请补全费用类别、发生日期和用途`;
        }
        if (!normalizeDateOnlyInput(line.occurredOn)) {
          return `第 ${index + 1} 行发生日期格式不正确，请填写有效日期（如 2026-09-22）`;
        }
        if (!/^\d+$/.test(line.receiptCount) || Number(line.receiptCount) > 10000) {
          return `第 ${index + 1} 行单据张数必须是 0 到 10000 的整数`;
        }
        validateExpenseQuantity(line.quantity, `第 ${index + 1} 行`);
        parseExpenseAmountYuan(line.amountYuan, `第 ${index + 1} 行费用金额`);
        if (line.evidenceType === "none" && !line.noEvidenceReason.trim()) {
          return `第 ${index + 1} 行无凭证费用必须填写原因`;
        }
      }
      if (!lineTotalYuan.value) return "请填写费用明细金额";
      parseExpenseAmountYuan(lineTotalYuan.value, "申请合计金额");
    } catch (validationError) {
      return (validationError as Error).message;
    }
  } else {
    if (form.claimType === "loan" && form.loanExpectedClearanceOn.trim() && !normalizeDateOnlyInput(form.loanExpectedClearanceOn)) {
      return "预计清账日期格式不正确，请填写有效日期（如 2026-09-22）";
    }
    if (!form.requestedAmountYuan.trim()) {
      return form.claimType === "loan" ? "请填写借款金额" : "请填写付款金额";
    }
    try {
      if (BigInt(yuanTextToCentsText(form.requestedAmountYuan.trim())) <= 0n) {
        return "申请金额必须大于 0";
      }
    } catch {
      return "金额必须是非负数字，最多保留两位小数";
    }
  }
  if (incidentalPayeeError()) return incidentalPayeeError();
  return "";
}

function payload(): CreateExpenseClaimPayload {
  const subject = resolvedPaymentSubject.value;
  const base: Omit<CreateExpenseClaimPayload, "requestedAmountCents" | "requestedAmountYuan" | "lines"> = {
    claimType: form.claimType,
    ...(form.claimType === "loan" ? { loanFundingChannel: form.loanFundingChannel } : {}),
    ...(form.claimType === "loan" && form.loanExpectedClearanceOn.trim()
      ? { loanExpectedClearanceOn: normalizeDateOnlyInput(form.loanExpectedClearanceOn) ?? form.loanExpectedClearanceOn.trim() }
      : {}),
    actualPurchaseBatchId: form.claimType === "reimbursement" && form.actualPurchaseBatchId ? form.actualPurchaseBatchId : undefined,
    generalProcurementIds:
      form.claimType === "reimbursement" && selectedProcurementKind.value === "general"
        ? selectedProcurements.value.map((item) => item.id)
        : undefined,
    spotProcurementIds:
      form.claimType === "reimbursement" && selectedProcurementKind.value === "spot_material"
        ? selectedProcurements.value.map((item) => item.id)
        : undefined,
    incidentalExpenseCategory: form.claimType === "incidental_expense" && form.incidentalExpenseCategory ? form.incidentalExpenseCategory : undefined,
    ...(form.claimType !== "loan"
      ? {
          paymentSubjectKind: subject.kind ?? "company",
          companyEntityId: subject.kind === "company" ? subject.companyEntityId : null,
          ...(form.projectId ? { costBearingCompanyEntityId: null } : {})
        }
      : {}),
    projectId: form.projectId || undefined,
    applicantUserId: form.applicantMode === "no_account" ? undefined : form.applicantMode === "self" ? options.value?.selfApplicantUserId : form.applicantUserId,
    applicantName: form.applicantMode === "no_account" ? form.applicantName.trim() : undefined,
    applicantPhone: form.applicantMode === "no_account" ? (form.applicantPhone.trim() || undefined) : undefined,
    reason: form.reason.trim(),
    paymentMethod: form.paymentMethod || undefined,
    payeeName: form.payeeName.trim() || undefined,
    payeeAccountName: form.payeeAccountName.trim() || undefined,
    payeeBankName: form.payeeBankName.trim() || undefined,
    payeeBankAccount: form.payeeBankAccount.trim() || undefined,
    attachments: form.attachments.length
      ? form.attachments.map((item) => ({
          fileId: item.fileId,
          category: item.category,
          ...(item.expenseCategory?.trim() ? { expenseCategory: item.expenseCategory.trim() } : {})
        }))
      : undefined
  };
  if (form.claimType !== "reimbursement") {
    return { ...base, requestedAmountCents: yuanTextToCentsText(form.requestedAmountYuan.trim()) };
  }
  const totalYuan = lineTotalYuan.value ?? form.requestedAmountYuan;
  return {
    ...base,
    ...(form.claimType === "reimbursement" && form.projectId && form.allowGeneralLoanOffset
      ? { allowGeneralLoanOffset: true }
      : {}),
    ...(form.claimType === "reimbursement" && selectedProcurements.value.length > 0 && form.closeProcurementOnApprove
      ? { closeProcurementOnApprove: true }
      : {}),
    requestedAmountYuan: parseExpenseAmountYuan(totalYuan, "申请金额"),
    lines: form.lines.map((line, index) => ({
      expenseCategory: line.expenseCategory.trim(),
      occurredOn: normalizeDateOnlyInput(line.occurredOn) ?? line.occurredOn.trim(),
      purpose: line.purpose.trim(),
      quantity: line.quantity.trim() || undefined,
      receiptCount: Number(line.receiptCount),
      amountYuan: parseExpenseAmountYuan(line.amountYuan, `第 ${index + 1} 行费用金额`),
      evidenceType: line.evidenceType,
      noEvidenceReason: line.evidenceType === "none" ? line.noEvidenceReason.trim() : undefined,
      remark: line.remark.trim() || undefined
    }))
  };
}

function scrollToValidationError(message: string, level: "warning" | "error" = "warning") {
  error.value = message;
  if (level === "error") {
    toastError(message);
  } else {
    toastWarning(message);
  }
  void nextTick(() => {
    const firstInvalidField = formContainerRef.value?.querySelector<HTMLElement>(
      ".t-is-error, .t-form__status--error, [aria-invalid='true']"
    );
    const target = firstInvalidField ?? errorAlertRef.value;
    target?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  });
}

function buildEditDraftPayload(): EditReturnedExpenseClaimDraftInput {
  const row = editDetail.value;
  if (!row) throw new Error("草稿详情尚未加载完成，请稍后重试");
  const subject = resolvedPaymentSubject.value;
  const draftPayload: EditReturnedExpenseClaimDraftInput = {
    expectedUpdatedAt: row.updatedAt,
    reason: form.reason.trim(),
    paymentMethod: form.paymentMethod || null,
    payeeName: form.payeeName.trim() || null,
    payeeAccountName: form.payeeAccountName.trim() || null,
    payeeBankName: form.payeeBankName.trim() || null,
    payeeBankAccount: form.payeeBankAccount.trim() || null
  };
  if (!isSpecialSourceLocked.value) {
    draftPayload.claimType = form.claimType;
    draftPayload.projectId = form.projectId || null;
  }
  if (form.applicantMode === "no_account") {
    draftPayload.applicantUserId = null;
    draftPayload.applicantName = form.applicantName.trim();
    draftPayload.applicantPhone = form.applicantPhone.trim() || null;
  } else {
    draftPayload.applicantUserId =
      form.applicantMode === "self"
        ? (options.value?.selfApplicantUserId ?? null)
        : (form.applicantUserId || null);
    draftPayload.applicantName = null;
    draftPayload.applicantPhone = null;
  }
  if (!form.projectId && form.claimType !== "loan") {
    draftPayload.factWitnessUserId = form.factWitnessUserId || null;
  } else if (row.factWitnessUserId) {
    draftPayload.factWitnessUserId = null;
  }
  if (form.claimType !== "loan") {
    draftPayload.paymentSubjectKind = subject.kind ?? "company";
    draftPayload.companyEntityId = subject.kind === "company" ? subject.companyEntityId : null;
    if (!form.projectId) {
      draftPayload.costBearingCompanyEntityId = null;
    } else if (!row.actualPurchaseBatchId) {
      if (form.claimType === "reimbursement" && form.linkedProcurementKeys.length > 0) {
        draftPayload.costBearingCompanyEntityId = null;
      } else if (form.costBearingCompany !== "organization") {
        draftPayload.costBearingCompanyEntityId =
          form.costBearingCompany === "pending" ? null : form.costBearingCompany;
      } else if (form.projectId !== (row.projectId ?? "") || row.costBearingCompanySpecified) {
        draftPayload.costBearingCompanyEntityId = null;
      }
    }
  }
  if (form.claimType === "reimbursement") {
    draftPayload.allowGeneralLoanOffset = Boolean(form.projectId && form.allowGeneralLoanOffset);
    draftPayload.closeProcurementOnApprove = Boolean(
      form.linkedProcurementKeys.length > 0 && form.closeProcurementOnApprove
    );
    if (!row.actualPurchaseBatchId) {
      const keys = form.linkedProcurementKeys;
      if (keys.length > 0) {
        const firstKind = keys[0]!.startsWith("spot_material:") ? "spot_material" : "general";
        const ids = keys.map((key) => key.slice(key.indexOf(":") + 1)).filter(Boolean);
        if (firstKind === "general") {
          draftPayload.generalProcurementIds = ids;
        } else {
          draftPayload.spotProcurementIds = ids;
        }
      } else {
        draftPayload.generalProcurementIds = [];
        draftPayload.spotProcurementIds = [];
      }
    }
    const totalYuan = lineTotalYuan.value ?? form.requestedAmountYuan;
    draftPayload.requestedAmountYuan = parseExpenseAmountYuan(totalYuan, "申请金额");
    draftPayload.lines = form.lines.map((line, index) => ({
      expenseCategory: line.expenseCategory.trim(),
      occurredOn: normalizeDateOnlyInput(line.occurredOn) ?? line.occurredOn.trim(),
      purpose: line.purpose.trim(),
      quantity: line.quantity.trim() || undefined,
      receiptCount: Number(line.receiptCount),
      amountYuan: parseExpenseAmountYuan(line.amountYuan, `第 ${index + 1} 行费用金额`),
      evidenceType: line.evidenceType,
      noEvidenceReason: line.evidenceType === "none" ? line.noEvidenceReason.trim() : undefined,
      remark: line.remark.trim() || undefined
    }));
  } else if (form.claimType === "loan") {
    draftPayload.loanFundingChannel = form.loanFundingChannel;
    draftPayload.loanExpectedClearanceOn = form.loanExpectedClearanceOn.trim()
      ? (normalizeDateOnlyInput(form.loanExpectedClearanceOn) ?? form.loanExpectedClearanceOn.trim())
      : null;
    draftPayload.requestedAmountCents = yuanTextToCentsText(form.requestedAmountYuan.trim());
  } else {
    if (!isLinkedIncidentalCategoryLocked.value) {
      draftPayload.incidentalExpenseCategory = form.incidentalExpenseCategory || null;
    }
    draftPayload.requestedAmountCents = yuanTextToCentsText(form.requestedAmountYuan.trim());
  }
  return draftPayload;
}

async function editExpenseClaimDraftWithCapability(
  claimId: string,
  body: EditReturnedExpenseClaimDraftInput
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用草稿已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("edit_returned_expense_claim");
  if (!operationAllowed) throw new Error("当前费用草稿不能修改，请刷新后核对");
  return editReturnedExpenseClaimDraft(claimId, body);
}

async function save(submitImmediately = false) {
  if (isEditMode.value) {
    if (!editDetail.value || !canEditCurrentDraft.value) {
      scrollToValidationError("当前费用草稿不可修改，请返回费用详情核对。");
      return;
    }
    if (attachmentUploading.value) {
      scrollToValidationError("附件正在上传中，请稍候完成后再保存或提交。");
      return;
    }
    if (failedAttachmentFiles.value.length > 0) {
      scrollToValidationError(
        `有 ${failedAttachmentFiles.value.length} 份附件尚未上传成功，请先点击“重试上传失败附件”或“清除失败记录”后再保存或提交。`
      );
      return;
    }
    if (saving.value) return;
    await lineEditorRef.value?.commitActiveEdit?.();
    lineLiveEdit.value = null;
    await nextTick();
    validateCategoryOnBlur();
    validatePaymentSubjectOnBlur();
    validateApplicantUserOnBlur();
    validateApplicantNameOnBlur();
    validateReasonOnBlur();
    const validationError = validateAll();
    if (validationError) {
      scrollToValidationError(validationError, "warning");
      return;
    }
    error.value = "";
    saving.value = true;
    submittingAfterSave.value = submitImmediately;
    const claimId = editDetail.value.id;
    const previousCode = editDetail.value.code;
    try {
      const saved = await editExpenseClaimDraftWithCapability(claimId, buildEditDraftPayload());
      if (editDetail.value && editDetail.value.id === claimId) {
        editDetail.value = {
          ...editDetail.value,
          code: saved.code ?? editDetail.value.code,
          updatedAt: saved.updatedAt
        };
      }
      const newCode = saved.code && saved.code !== previousCode ? saved.code : "";
      if (submitImmediately) {
        try {
          await submitExpenseClaimWithCapability(claimId);
          toastSuccess(
            newCode
              ? `草稿已保存（新单号 ${newCode}）并提交审批；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`
              : `草稿已保存并提交审批；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`
          );
        } catch (submitError) {
          toastWarning(
            `草稿已保存${newCode ? `（新单号 ${newCode}）` : ""}，但自动提交未完成：${formatUnknownApiError(submitError, "请在详情页点击提交审批")}`
          );
        }
      } else {
        toastSuccess(
          newCode
            ? `草稿已保存，单号已更新为 ${newCode}`
            : "草稿已保存"
        );
      }
      bypassLeaveGuard = true;
      await router.replace(detailPagePath.value);
    } catch (requestError) {
      const apiMessage = formatUnknownApiError(requestError, "保存费用草稿失败");
      scrollToValidationError(apiMessage, "error");
    } finally {
      saving.value = false;
      submittingAfterSave.value = false;
    }
    return;
  }
  if (submissionUncertain.value) {
    scrollToValidationError(
      "上次保存的结果尚未确认，请先返回“费用与报销工作台”的“我的草稿”核对，避免重复创建。"
    );
    return;
  }
  if (attachmentUploading.value) {
    scrollToValidationError("附件正在上传中，请稍候完成后再保存或提交。");
    return;
  }
  if (failedAttachmentFiles.value.length > 0) {
    scrollToValidationError(
      `有 ${failedAttachmentFiles.value.length} 份附件尚未上传成功，请先点击“重试上传失败附件”或“清除失败记录”后再保存或提交。`
    );
    return;
  }
  if (saving.value) return;
  await lineEditorRef.value?.commitActiveEdit?.();
  lineLiveEdit.value = null;
  await nextTick();
  validateCategoryOnBlur();
  validatePaymentSubjectOnBlur();
  validateApplicantUserOnBlur();
  validateApplicantNameOnBlur();
  validateReasonOnBlur();
  const validationError = validateAll();
  if (validationError) {
    scrollToValidationError(validationError, "warning");
    return;
  }
  error.value = "";
  saving.value = true;
  submittingAfterSave.value = submitImmediately;
  creationRequestStarted = false;
  try {
    const current = recovery;
    if (!current) throw new Error("本机草稿尚未就绪，请保留填写并重新登录后再试。");
    const claim = await current.submit(async () => {
      submissionUncertain.value = true;
      if (!persistRecovery()) {
        submissionUncertain.value = false;
        if (recoveryConflict.value) {
          throw new LocalBusinessFormConflictError(
            "另一页面已更新这份草稿，当前没有重复提交。请核对原页面，或点击上方「忽略旧暂存，以当前页面继续保存」后再试。"
          );
        }
        throw new Error("本机暂存失败，本次尚未提交。请保留当前页面并检查浏览器存储。");
      }
      const result = await createExpenseClaimWithCapability(payload());
      recoverySaver.cancel();
      recoveryReady = false;
      try {
        current.complete({ form, submissionUncertain: false });
      } catch {
        /* The server has confirmed the result; do not replay. */
      }
      return result;
    });
    const attachedCount = form.attachments.length;
    if (submitImmediately) {
      try {
        await submitExpenseClaimWithCapability(claim.id);
        const detailPath = `/费用与报销/${encodeURIComponent(claim.id)}`;
        const subtitle =
          attachedCount > 0
            ? `已随单附 ${attachedCount} 份发票/凭证，如需补充资料可在单据详情页继续上传。`
            : "当前未上传发票/凭证，审批与财务核对前可随时前往单据详情页补充上传。";
        const submittedAmountText =
          claim.requestedAmountYuan ||
          (form.claimType === "reimbursement"
            ? (lineTotalYuan.value ?? "")
            : form.requestedAmountYuan.trim());
        const submittedParties = resolveSubmittedPartySummary();
        submittedResult.value = {
          id: claim.id,
          code: claim.code || claim.id,
          detailPath,
          subtitle,
          claimTypeLabel: claimTypeDisplayLabel(form.claimType),
          scopeLabel: resolveCurrentScopeLabel(),
          ...submittedParties,
          amountText: submittedAmountText || undefined,
          amountCents: !submittedAmountText && claim.requestedAmountCents ? claim.requestedAmountCents : undefined,
          attachedCount,
          approvalRoute: buildSubmittedApprovalRoute(),
          smsTimingHint: resolveApprovalSmsTimingHint()
        };
        toastSuccess(
          attachedCount > 0
            ? `已创建并提交审批（已附 ${attachedCount} 份发票/凭证），如需补传资料可在详情页继续追加；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`
            : `已创建并提交审批，如需补传发票照片可在详情页继续上传；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`
        );
        bypassLeaveGuard = true;
        window?.scrollTo?.({ top: 0, behavior: "smooth" });
        return;
      } catch (submitError) {
        toastWarning(
          `草稿已保存，但自动提交未完成：${formatUnknownApiError(submitError, "请在详情页点击提交审批")}`
        );
      }
    } else {
      toastSuccess(
        attachedCount > 0
          ? `草稿已保存（已附 ${attachedCount} 份发票/凭证），可在详情页核对或提交审批`
          : "草稿已保存，可在详情页补充发票照片并提交审批"
      );
    }
    bypassLeaveGuard = true;
    await router.replace(`/费用与报销/${encodeURIComponent(claim.id)}`);
  } catch (requestError) {
    if (isLocalBusinessFormConflictError(requestError)) {
      recoveryConflict.value = true;
      submissionUncertain.value = false;
    } else {
      const status = (requestError as { status?: number }).status;
      const isExplicitServerRejection =
        typeof status === "number" &&
        status >= 400 &&
        status !== 502 &&
        status !== 503 &&
        status !== 504;
      if (!creationRequestStarted || isExplicitServerRejection) {
        submissionUncertain.value = false;
        persistRecovery();
      }
    }
    const apiMessage = formatUnknownApiError(requestError, "创建费用申请失败");
    scrollToValidationError(apiMessage, "error");
  } finally {
    saving.value = false;
    submittingAfterSave.value = false;
  }
}

async function createExpenseClaimWithCapability(
  body: Parameters<typeof createExpenseClaim>[0]
) {
  const capability = await fetchExpenseClaimCreateOptions();
  const operationAllowed = capability.availableActions.includes("create_expense_claim");
  if (!operationAllowed) throw new Error("当前用户不能新建费用申请");
  const currentUser = auth.user;
  if (!currentUser) throw new Error("请重新登录后核对填写。");
  const ownerMatches = currentUser.id === recoveryOwner;
  if (!ownerMatches) throw new Error("登录状态已变化，本次未提交，请重新打开填写页面。");
  creationRequestStarted = true;
  return createExpenseClaim(body);
}

async function submitExpenseClaimWithCapability(claimId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const operationAllowed = capability.availableActions.includes("submit_expense_claim");
  if (!operationAllowed) throw new Error("当前草稿暂不可提交审批");
  return submitExpenseClaim(claimId);
}

function finishRecovery() {
  try {
    recoverySaver.cancel();
    recovery?.complete({ form, submissionUncertain: true });
    recoveryReady = false;
    bypassLeaveGuard = true;
    void router.push(workbenchPath);
  } catch {
    error.value = "本机状态尚未保存，请保留当前页面。";
  }
}

function requestBack() {
  void router.push(isEditMode.value ? detailPagePath.value : workbenchPath);
}

function confirmLeavePage() {
  const target = pendingLeaveTarget.value ?? (isEditMode.value ? detailPagePath.value : workbenchPath);
  leaveConfirmVisible.value = false;
  pendingLeaveTarget.value = null;
  bypassLeaveGuard = true;
  void router.push(target);
}

function cancelLeavePage() {
  leaveConfirmVisible.value = false;
  pendingLeaveTarget.value = null;
}

onBeforeRouteLeave((to) => {
  if (bypassLeaveGuard || submittedResult.value) return true;
  if (saving.value) return false;
  if (!hasUnsavedChanges.value) return true;
  pendingLeaveTarget.value = to.fullPath;
  leaveConfirmVisible.value = true;
  return false;
});

function handleBeforeUnload(event: BeforeUnloadEvent) {
  recoverySaver.flush(false);
  if (submittedResult.value) return;
  if (!saving.value && !hasUnsavedChanges.value) return;
  event.preventDefault();
  event.returnValue = "";
}

function handlePageHide() {
  recoverySaver.flush(false);
}

onMounted(() => {
  window.addEventListener("beforeunload", handleBeforeUnload);
  window.addEventListener("pagehide", handlePageHide);
  void loadOptions();
});

onBeforeUnmount(() => {
  recoverySaver.flush(false);
  optionsLoadGeneration += 1;
  window.removeEventListener("beforeunload", handleBeforeUnload);
  window.removeEventListener("pagehide", handlePageHide);
});
</script>

<template>
  <JgActionPageShell
    :title="submittedResult ? '费用申请已提交审批' : shellTitle"
    :subtitle="submittedResult ? '单据已进入审批流程，您可查看详情核对进度、继续填写新单或返回工作台。' : shellSubtitle"
    :business-code="submittedResult ? submittedResult.code : (isEditMode ? (editDetail?.code ?? '') : '')"
    :status-label="submittedResult ? '审批中' : (isEditMode ? editStatusLabel : '')"
    :status-tone="submittedResult ? 'primary' : (isEditMode ? editStatusTone : 'default')"
    :back-label="isEditMode ? '返回费用详情' : '返回费用与报销工作台'"
    :busy="saving"
    :loading="!submittedResult && loadingOptions && !options"
    loading-label="正在准备费用填报表单…"
    :sticky-footer="!submittedResult"
    wide
    @back="requestBack"
  >
    <JgSubmitResult
      v-if="submittedResult"
      title="费用申请已提交审批"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      :amount-cents="submittedResult.amountCents"
      :business-type-label="submittedResult.claimTypeLabel"
      :scope-label="submittedResult.scopeLabel"
      :payer-label="submittedResult.payerLabel"
      :payer-name="submittedResult.payerName"
      :payee-label="submittedResult.payeeLabel"
      :payee-name="submittedResult.payeeName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="再填一单"
      secondary-action-label="返回费用与报销工作台"
      :secondary-action-to="workbenchPath"
      @create-another="createAnotherClaim"
    />

    <section
      v-else
      ref="formContainerRef"
      class="expense-claim-create jg-surface-panel"
      :inert="saving || undefined"
    >
      <p
        v-if="options && (!isEditMode || editDetail) && canEditCurrentDraft"
        class="recovery-message"
      >
        <template v-if="!isEditMode">
          带 <span class="jg-required-mark" aria-hidden="true">*</span> 为必填项，系统会自动暂存到本机，点击「保存草稿」才存入系统。
        </template>
        <template v-else>
          带 <span class="jg-required-mark" aria-hidden="true">*</span> 为必填项，修改完成后请点击底部「保存草稿」或「保存并提交审批」。
        </template>
      </p>
      <ApprovalRejectionBanner
        v-if="isEditMode && editDetail"
        business-type="expense_claim"
        :business-id="editDetail.id"
        :active="editDetail.status === 'draft' || editDetail.status === 'rejected'"
        :rejection="editDetail.latestRejection ?? null"
      />
      <p
        v-if="!isEditMode && recoveryMessage"
        class="recovery-message"
        role="status"
      >
        {{ recoveryMessage }}
      </p>
      <div
        v-if="!isEditMode && recoveryConflict && !saving"
        class="expense-claim-create__recovery-actions"
      >
        <t-alert
          theme="warning"
          message="另一页面更新了本机暂存，当前表单填写和已上传附件仍完整保留。确认无需保留旧暂存后，可以当前页面继续保存。"
        />
        <t-popconfirm
          content="确认忽略旧的本机暂存，以当前页面的填写内容和附件继续保存？此操作不会影响已提交到系统的单据。"
          :confirm-btn="{ content: '确认以当前页面继续', theme: 'primary' }"
          cancel-btn="取消"
          @confirm="adoptCurrentRecovery"
        >
          <t-button
            size="small"
            theme="default"
            variant="outline"
          >
            忽略旧暂存，以当前页面继续保存
          </t-button>
        </t-popconfirm>
      </div>
      <div
        v-if="!isEditMode && submissionUncertain && !saving"
        class="expense-claim-create__recovery-actions"
      >
        <t-alert
          theme="warning"
          message="上次保存因网络或网关响应超时暂未确认结果。请先在“费用与报销工作台 → 我的草稿”核对是否已生成单据；如确认未生成，可点击解锁继续提交。"
        />
        <t-space
          size="small"
          break-line
        >
          <t-popconfirm
            content="确认已在工作台核对未生成重复单据，解锁当前页面并继续保存或提交？"
            :confirm-btn="{ content: '确认解锁继续', theme: 'primary' }"
            cancel-btn="暂不解锁"
            @confirm="unlockUncertainSubmission"
          >
            <t-button
              size="small"
              theme="primary"
              variant="outline"
            >
              已核对未重复建单，解锁继续提交
            </t-button>
          </t-popconfirm>
          <t-popconfirm
            content="确认已核对系统中的草稿？结束本次填写不会撤回或删除系统记录；下一份申请需要重新填写。"
            @confirm="finishRecovery"
          >
            <t-button
              size="small"
              variant="outline"
            >
              已核对记录，结束本次填写
            </t-button>
          </t-popconfirm>
        </t-space>
      </div>
      <div
        v-if="error"
        ref="errorAlertRef"
      >
        <t-alert
          theme="error"
          :message="error"
          close
          @close="error = ''"
        />
      </div>

      <t-loading :loading="loadingOptions && Boolean(options)" :delay="200">
        <t-alert
          v-if="isEditMode && editDetail && !canEditCurrentDraft"
          theme="warning"
          message="当前费用申请状态已变化或无权修改草稿，请返回费用详情核对。"
        />
        <template v-else-if="options && (!isEditMode || editDetail)">
          <!-- 1. 业务类型与基本范围 -->
          <section class="expense-claim-create__card">
            <h2 class="expense-claim-create__card-title">
              1. 选择业务类型与归属范围
            </h2>
            <t-alert
              v-if="isSpecialSourceLocked"
              theme="info"
              message="本草稿已绑定历史采购批次或对公采购直付来源，业务类型与所属项目保持锁定，其余字段和附件均可正常修改。"
            />
            <t-form label-align="top" required-mark-position="left">
              <t-form-item
                label="业务类型"
                required-mark
              >
                <t-radio-group
                  :value="form.claimType"
                  :disabled="isSpecialSourceLocked"
                  class="expense-claim-create__type-grid"
                  @change="handleClaimTypeSelect"
                >
                  <label
                    class="expense-claim-create__type-card"
                    :class="{ 'is-active': form.claimType === 'reimbursement' }"
                  >
                    <t-radio value="reimbursement">
                      员工报销
                    </t-radio>
                    <span class="expense-claim-create__type-desc">员工垫付后按明细报销，自动抵扣个人未清暂支</span>
                  </label>
                  <label
                    class="expense-claim-create__type-card"
                    :class="{ 'is-active': form.claimType === 'incidental_expense' }"
                  >
                    <t-radio value="incidental_expense">
                      无合同直接付款
                    </t-radio>
                    <span class="expense-claim-create__type-desc">无合同项目或公司日常直接付款（零星费用）</span>
                  </label>
                  <label
                    class="expense-claim-create__type-card"
                    :class="{ 'is-active': form.claimType === 'loan' }"
                  >
                    <t-radio value="loan">
                      暂支备用金 / 借款
                    </t-radio>
                    <span class="expense-claim-create__type-desc">提前预支工作备用金，后续报销冲账或退回余款</span>
                  </label>
                </t-radio-group>
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'reimbursement'"
                :label="isEditMode && Boolean(editDetail?.actualPurchaseBatchId) ? '关联原采购批次（不可变更）' : '关联原采购申请（选填）'"
              >
                <template v-if="isEditMode && Boolean(editDetail?.actualPurchaseBatchId)">
                  <t-alert
                    theme="info"
                    :message="
                      selectedPurchaseBatch
                        ? `当前草稿已绑定实际采购批次（原采购 ${selectedPurchaseBatch.procurementCode ?? '待核对'} · ${selectedPurchaseBatch.supplierName}，剩余可付 ${centsTextToYuanText(selectedPurchaseBatch.availableAmountCents)} 元），批次绑定关系不可变更。`
                        : '当前草稿已绑定实际采购批次，批次绑定关系与所属项目/业务类型锁定不可变更。'
                    "
                  />
                </template>
                <template v-else>
                  <LinkedProcurementMultiSelect
                    v-model="form.linkedProcurementKeys"
                    :options="selectableProcurements"
                    :loading="selectableBatchLoading"
                  />
                  <p class="expense-claim-create__hint">
                    {{ selectableBatchMessage || "员工垫付报销可关联原采购单：综合采购含副总经理审批环节；零星材料采购走 4 岗多人审批。支持合并同项目（或同为公司日常）且同类型的多张未完成采购单（最多 20 张）。" }}
                  </p>
                  <t-alert
                    v-if="excludedQueryProcurementIds.length > 0"
                    theme="warning"
                    :message="`有 ${excludedQueryProcurementIds.length} 张传入的采购单当前已被占用或不可合并，已自动剔除，请回到原采购单核对`"
                    close
                    @close="excludedQueryProcurementIds = []"
                  />
                  <t-alert
                    v-if="selectedProcurements.length > 0"
                    theme="info"
                    :message="
                      selectedProcurements.length === 1
                        ? `已关联${selectedProcurements[0]!.kind === 'general' ? '综合采购' : '零星材料采购'} ${selectedProcurements[0]!.code}（${selectedProcurements[0]!.projectName} · ${selectedProcurements[0]!.categoryLabel}）${selectedProcurements[0]!.kind === 'general' ? '，审批流含副总经理节点' : ''}`
                        : `已合并关联 ${selectedProcurements.length} 张${selectedProcurementKind === 'general' ? '综合采购' : '零星材料采购'}（${selectedProcurements.map((item) => item.code).join('、')}）${selectedProcurementKind === 'general' ? '，审批流含副总经理审批' : '，走 4 岗多人审批'}`
                    "
                  />
                  <t-alert
                    v-else-if="selectedPurchaseBatch"
                    theme="info"
                    :message="`原采购 ${selectedPurchaseBatch.procurementCode ?? '待核对'} · ${selectedPurchaseBatch.supplierName}；剩余可付 ${centsTextToYuanText(selectedPurchaseBatch.availableAmountCents)} 元`"
                  />
                </template>
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'incidental_expense' && !isLinkedIncidentalCategoryLocked"
                label="费用分类"
                required-mark
                :status="fieldErrors.incidentalExpenseCategory ? 'error' : undefined"
                :tips="fieldErrors.incidentalExpenseCategory || undefined"
              >
                <t-select
                  v-model="form.incidentalExpenseCategory"
                  :options="incidentalExpenseCategoryOptions"
                  filterable
                  :filter="pinyinSelectFilter"
                  aria-label="费用分类"
                  placeholder="选择非材料临时服务、临时机械台班、零星用工等分类（支持拼音）"
                  @change="validateCategoryOnBlur"
                  @blur="validateCategoryOnBlur"
                />
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'loan'"
                label="放款渠道"
                required-mark
              >
                <t-radio-group v-model="form.loanFundingChannel">
                  <t-radio value="company">
                    公司（财务/出纳公司放款）
                  </t-radio>
                  <t-radio value="public_cash">
                    现金（综合部主管现金放款）
                  </t-radio>
                </t-radio-group>
                <p class="expense-claim-create__hint">
                  无需提前选公司；审批通过后按所选渠道放款（财务主管或综合部主管可留痕改换渠道）。
                </p>
              </t-form-item>

              <div class="jg-form-grid--2">
                <t-form-item label="所属项目 / 范围">
                  <template #label>
                    <span class="expense-claim-create__label-with-help">
                      <span>所属项目 / 范围</span>
                      <JgBusinessHelp
                        v-if="form.projectId && form.claimType !== 'loan'"
                        title="项目成本归属说明"
                        text="成本归属：归属本项目（审批通过后直接计入本项目经营成本，实际付款时仍可按真实出钱账户选择公司户或公共现金）。"
                      />
                    </span>
                  </template>
                  <t-select
                    :key="`${form.claimType}:${isSelfApplicant}`"
                    :value="form.projectId"
                    :options="projectOptions"
                    :disabled="isSpecialSourceLocked"
                    filterable
                    :filter="pinyinSelectFilter"
                    aria-label="所属项目或范围"
                    placeholder="选择所属项目（支持拼音搜索），或不选走公司日常"
                    @change="handleProjectSelect"
                  />
                </t-form-item>
                <t-form-item
                  v-if="form.claimType !== 'loan'"
                  :label="form.projectId ? '拟付款主体' : '承担与付款主体'"
                  required-mark
                  :status="fieldErrors.paymentSubjectChoice ? 'error' : undefined"
                  :tips="fieldErrors.paymentSubjectChoice || undefined"
                >
                  <t-select
                    v-model="form.paymentSubjectChoice"
                    :options="paymentSubjectOptions"
                    filterable
                    :filter="pinyinSelectFilter"
                    :aria-label="form.projectId ? '拟付款主体' : '承担与付款主体'"
                    :placeholder="form.projectId ? '选择我方公司、公共现金或待付款时确定' : '选择主体公司或公共现金'"
                    @change="validatePaymentSubjectOnBlur"
                    @blur="validatePaymentSubjectOnBlur"
                  />
                </t-form-item>
                <t-form-item
                  v-if="showEditCostBearingField"
                  label="成本归属"
                >
                  <t-select
                    v-model="form.costBearingCompany"
                    :options="editBearingCompanyOptions"
                    filterable
                    :filter="pinyinSelectFilter"
                    aria-label="成本归属"
                    placeholder="选择本项目成本归属"
                  />
                </t-form-item>
                <t-form-item
                  v-if="showEditFactWitnessField"
                  label="非项目事实证明人（选填）"
                >
                  <t-select
                    v-model="form.factWitnessUserId"
                    :options="factWitnessOptions"
                    clearable
                    filterable
                    :filter="pinyinSelectFilter"
                    aria-label="非项目事实证明人"
                    placeholder="选填：如需要可指定或清除非项目事实证明人"
                  />
                </t-form-item>
                <t-form-item
                  v-if="form.claimType === 'loan'"
                  label="预计清账日期（选填）"
                >
                  <t-date-picker
                    v-model="form.loanExpectedClearanceOn"
                    value-type="YYYY-MM-DD"
                    format="YYYY-MM-DD"
                    aria-label="预计清账日期"
                    clearable
                    :allow-input="!isCompact"
                    placeholder="选择或输入预计清账日期"
                    class="expense-claim-create__date-picker"
                  />
                </t-form-item>
              </div>

              <div class="jg-form-grid--2">
                <t-form-item
                  label="报销人 / 借款人"
                  required-mark
                >
                  <t-radio-group
                    v-model="form.applicantMode"
                    :disabled="lockedToSelfApplicant"
                  >
                    <t-radio value="self">
                      本人
                    </t-radio>
                    <t-radio
                      v-if="options.canProxy !== false"
                      value="system_user"
                    >
                      代系统同事办
                    </t-radio>
                    <t-radio
                      v-if="options.canProxy !== false && form.linkedProcurementKeys.length === 0"
                      value="no_account"
                    >
                      非系统内人员
                    </t-radio>
                  </t-radio-group>
                </t-form-item>
                <t-form-item
                  v-if="form.applicantMode === 'system_user'"
                  label="选择同事"
                  required-mark
                  :status="fieldErrors.applicantUserId ? 'error' : undefined"
                  :tips="fieldErrors.applicantUserId || undefined"
                >
                  <t-select
                    v-model="form.applicantUserId"
                    :options="applicantOptions"
                    :disabled="lockedToSelfApplicant"
                    filterable
                    :filter="pinyinSelectFilter"
                    placeholder="请选择实际报销人/借款人（支持拼音）"
                    @change="validateApplicantUserOnBlur"
                    @blur="validateApplicantUserOnBlur"
                  />
                </t-form-item>
              </div>

              <t-alert
                v-if="form.linkedProcurementKeys.length > 0 && canProxyProcurement"
                theme="info"
                message="综合部代填采购合并报销仅可选择系统内在职员工；提交后将按实际报销人自动抵扣其未清暂支，请核对实际报销人及收款银行账户信息。"
              />

              <div
                v-if="form.applicantMode === 'no_account'"
                class="jg-form-grid--2"
              >
                <t-form-item
                  :label="form.claimType === 'loan' ? '借款人姓名' : '报销人姓名'"
                  required-mark
                  :status="fieldErrors.applicantName ? 'error' : undefined"
                  :tips="fieldErrors.applicantName || undefined"
                >
                  <t-auto-complete
                    v-model="form.applicantName"
                    :options="externalLoanBorrowerOptions"
                    :filter="filterExternalLoanBorrowerOption"
                    highlight-keyword
                    clearable
                    :placeholder="form.claimType === 'loan' ? '可从已有非系统内借款人选择，或直接输入新姓名' : '可从已有非系统内人员选择，或直接输入姓名'"
                    @select="handleSelectExternalLoanBorrower"
                    @blur="validateApplicantNameOnBlur"
                  />
                </t-form-item>
                <t-form-item label="联系电话（选填）">
                  <t-input
                    v-model="form.applicantPhone"
                    placeholder="选填，便于财务或综合部核对联系"
                  />
                </t-form-item>
              </div>

              <t-alert
                v-if="sameNameSystemColleague"
                theme="warning"
                :message="`系统内已有同名同事「${sameNameSystemColleague.name}」，如系本人请改选「代系统同事办」，以免与员工账号分开挂账。`"
              />

              <t-alert
                v-if="externalLoanOffsetPreview"
                theme="info"
                :message="externalLoanOffsetPreviewMessage"
              />

              <div
                v-if="selfLoanBalancePreview"
                class="expense-claim-create__loan-preview"
                aria-label="本人未清备用金余额与预计冲抵"
              >
                <div class="expense-claim-create__loan-preview-head">
                  <strong>本人未清备用金余额</strong>
                  <span v-if="!selfLoanBalancePreview.hasAnyBalance">当前暂无未清备用金余额</span>
                </div>
                <div
                  v-if="selfLoanBalancePreview.hasAnyBalance || form.projectId"
                  class="expense-claim-create__loan-preview-grid"
                >
                  <div v-if="form.projectId">
                    <span>本项目可用备用金</span>
                    <strong class="jg-money">¥{{ centsTextToYuanText(selfLoanBalancePreview.projectAvailableCents.toString()) }}</strong>
                  </div>
                  <div>
                    <span>个人通用可用备用金</span>
                    <strong class="jg-money">¥{{ centsTextToYuanText(selfLoanBalancePreview.generalAvailableCents.toString()) }}</strong>
                  </div>
                  <div v-if="selfLoanBalancePreview.requestedCents !== null">
                    <span>预计自动冲抵</span>
                    <strong class="jg-money">¥{{ centsTextToYuanText(selfLoanBalancePreview.estimatedOffsetCents.toString()) }}</strong>
                  </div>
                  <div v-if="selfLoanBalancePreview.estimatedPayableCents !== null">
                    <span>预计公司应补付</span>
                    <strong class="jg-money">¥{{ centsTextToYuanText(selfLoanBalancePreview.estimatedPayableCents.toString()) }}</strong>
                  </div>
                </div>
              </div>

              <t-form-item
                v-if="form.claimType === 'reimbursement' && Boolean(form.projectId)"
                label="备用金冲抵选项"
              >
                <t-checkbox v-model="form.allowGeneralLoanOffset">
                  顺延冲抵个人通用备用金
                </t-checkbox>
                <span class="expense-claim-create__option-hint">
                  默认仅冲抵本项目备用金；勾选后本项目不足部分自动顺延冲抵个人通用备用金。
                </span>
              </t-form-item>
            </t-form>
          </section>

          <!-- 2. 事由与金额 / 费用明细 -->
          <section class="expense-claim-create__card">
            <h2 class="expense-claim-create__card-title">
              {{ form.claimType === "reimbursement" ? "2. 填写事由与费用明细" : "2. 填写事由与金额" }}
            </h2>

            <template v-if="form.claimType === 'reimbursement'">
              <t-form label-align="top" required-mark-position="left">
                <t-form-item
                  label="报销事由"
                  required-mark
                  :status="fieldErrors.reason ? 'error' : undefined"
                  :tips="fieldErrors.reason || undefined"
                >
                  <t-textarea
                    v-model="form.reason"
                    placeholder="简要说明本次报销的主要事项，例如：某项目出差交通与住宿报销"
                    @blur="validateReasonOnBlur"
                    @change="() => { if (fieldErrors.reason) validateReasonOnBlur(); }"
                  />
                </t-form-item>
              </t-form>

              <div class="expense-claim-create__categories">
                <span>常用费用类别（点选快速填入）：</span>
                <t-button
                  v-for="category in expenseCategoryOptions"
                  :key="category.name"
                  size="small"
                  theme="default"
                  variant="outline"
                  @click="addLineWithCategory(category.name)"
                >
                  {{ category.name }}{{ category.usageCount ? `（${category.usageCount}）` : "" }}
                </t-button>
              </div>

              <t-alert
                v-if="selectedPurchaseBatch"
                theme="info"
                :message="`关联原采购报销沿用原类别「${selectedPurchaseBatch.categoryLabel ?? '待核对'}」；数量可留空，有值时最多 4 位小数。`"
              />

              <section
                v-if="selectedProcurements.length > 0"
                class="expense-claim-create__ref-card"
                aria-label="已关联采购单参考卡"
              >
                <div class="expense-claim-create__ref-head">
                  <strong>已关联采购单参考（{{ selectedProcurements.length }} 张）</strong>
                  <span>明细行可自由汇总填写，整单统一上传发票</span>
                </div>
                <ul class="expense-claim-create__ref-list">
                  <li
                    v-for="item in selectedProcurements"
                    :key="item.id"
                  >
                    <span class="jg-mono-code">{{ item.code }}</span>
                    <span>{{ item.categoryLabel }}</span>
                    <span>{{ item.reason }}</span>
                    <span class="jg-money">
                      {{ item.estimatedAmount != null ? `预计 ${formatYuanDisplay(item.estimatedAmount)}` : "预计金额待明确" }}
                    </span>
                  </li>
                </ul>
                <div class="expense-claim-create__procurement-close-option">
                  <t-checkbox v-model="form.closeProcurementOnApprove">
                    审批通过后自动将关联采购单标记为「已完成」
                  </t-checkbox>
                  <span class="expense-claim-create__option-hint">
                    默认不自动标记完成（可继续混用直付或分批报销）；勾选后不影响已发起付款单的出纳实付。
                  </span>
                </div>
              </section>

              <ExpenseClaimLineEditor
                ref="lineEditorRef"
                v-model="form.lines"
                :definition="reimbursementDefinition ?? options.entryDefinition"
                amount-derived-from-lines
                @live-edit="lineLiveEdit = $event"
              />

              <div class="expense-claim-create__total-bar">
                <span>申请合计金额（由明细自动汇总）</span>
                <strong class="jg-money">
                  <JgAmount
                    v-if="lineTotalYuan"
                    :value="lineTotalYuan"
                    align="left"
                  />
                  <span v-else>待填写明细金额</span>
                </strong>
              </div>
            </template>

            <template v-else>
              <ExpenseClaimApplicationFields
                v-model="applicationFields"
                :definition="options.entryDefinition"
              />
              <p class="expense-claim-create__hint">
                {{ form.claimType === "loan"
                  ? "暂支备用金无需填写明细；审批通过后按渠道放款，后续报销自动冲账或退回余款。"
                  : "无合同直接付款无需填写报销明细；项目范围走 4 岗多人审批，公司日常走 3 岗多人审批。" }}
              </p>
            </template>
          </section>

          <!-- 3. 收款信息 -->
          <section class="expense-claim-create__card">
            <h2 class="expense-claim-create__card-title">
              3. 收款信息
            </h2>
            <t-form label-align="top" required-mark-position="left">
              <t-form-item label="收款方式">
                <t-radio-group v-model="form.paymentMethod">
                  <t-radio value="bank_transfer">
                    银行转账
                  </t-radio>
                  <t-radio value="cash">
                    现金
                  </t-radio>
                  <t-radio value="wechat">
                    微信
                  </t-radio>
                  <t-radio value="alipay">
                    支付宝
                  </t-radio>
                </t-radio-group>
              </t-form-item>
              <ExpenseClaimPayeeFields
                v-model="payeeFields"
                :definition="options.entryDefinition"
                :is-incidental="form.claimType === 'incidental_expense'"
                :payee-name-error="payeeNameError"
              />
              <p
                v-if="batchBankAutoFillHint"
                class="expense-claim-create__bank-hint"
                role="status"
              >
                {{ batchBankAutoFillHint }}
              </p>
            </t-form>
          </section>

          <!-- 4. 发票与附件凭证 -->
          <section class="expense-claim-create__card">
            <div class="expense-claim-create__card-head">
              <h2 class="expense-claim-create__card-title">
                4. 发票与附件凭证（选填）
                <JgBusinessHelp
                  title="发票与凭证上传说明"
                  text="发票或凭证为选填项，不阻断提交。建议在此直接上传发票/收据照片以便审批与财务核对，也可后续在详情页补传。"
                />
              </h2>
              <JgStatusTag
                v-if="displayedAttachmentCount > 0"
                :label="`已上传 ${displayedAttachmentCount} 份`"
                tone="success"
                size="small"
              />
            </div>

            <div class="expense-claim-create__uploader">
              <div class="expense-claim-create__uploader-controls">
                <t-select
                  :value="attachmentCategory"
                  label="资料类别"
                  aria-label="附件资料类别"
                  :disabled="saving || attachmentUploading"
                  :options="ATTACHMENT_CATEGORY_OPTIONS"
                  @change="handleAttachmentCategoryChange"
                />
                <t-upload
                  :model-value="[]"
                  theme="custom"
                  :auto-upload="false"
                  multiple
                  :disabled="saving || attachmentUploading"
                  :accept="CREATE_ATTACHMENT_ACCEPT"
                  @change="handleAttachmentUploadChange"
                >
                  <t-button
                    theme="primary"
                    variant="outline"
                    :loading="attachmentUploading"
                  >
                    选择或拍照上传发票/凭证
                  </t-button>
                </t-upload>
                <template v-if="isCompact">
                  <!-- ui-rules-ignore: native-file-input; Android WeChat camera-only capture trigger -->
                  <input
                    ref="cameraFileInputRef"
                    type="file"
                    accept="image/*"
                    capture="environment"
                    class="expense-claim-create__camera-input"
                    aria-label="拍照上传发票或凭证"
                    data-testid="expense-claim-camera-input"
                    @change="handleCameraCaptureChange"
                  >
                  <t-button
                    theme="primary"
                    :loading="attachmentUploading"
                    :disabled="saving || attachmentUploading"
                    data-testid="expense-claim-camera-upload-btn"
                    @click="triggerCameraCapture"
                  >
                    拍照上传
                  </t-button>
                </template>
              </div>

              <JgImageCompressToggle
                :disabled="saving || attachmentUploading"
                :feedback="attachmentCompressionFeedback"
              />

              <p class="expense-claim-create__hint">
                {{ isEditMode
                  ? `选完文件或拍照后自动上传并直接绑定到当前草稿，也可在下方直接移除已有草稿附件；支持常见图片（JPG、PNG）、PDF 及 Word/Excel 文档，${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}。`
                  : `选完文件或拍照后自动上传并直接预览，保存草稿或提交审批时自动绑定；支持常见图片（JPG、PNG）、PDF 及 Word/Excel 文档，${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}。` }}
              </p>

              <t-alert
                v-if="attachmentUploading && attachmentUploadProgress"
                theme="info"
                :message="attachmentUploadProgress"
              />

              <t-alert
                v-if="attachmentError"
                theme="error"
                :message="attachmentError"
                close
                @close="attachmentError = ''"
              />

              <div
                v-if="failedAttachmentFiles.length"
                class="expense-claim-create__failed-attachments"
              >
                <t-alert
                  theme="warning"
                  :message="`有 ${failedAttachmentFiles.length} 份附件未上传成功（${failedAttachmentFiles.map((file) => file.name).join('、')}），请点击重试或清除后再提交。`"
                />
                <div class="expense-claim-create__failed-actions">
                  <t-button
                    size="small"
                    theme="primary"
                    :loading="attachmentUploading"
                    @click="retryFailedAttachments"
                  >
                    重试上传失败附件
                  </t-button>
                  <t-button
                    size="small"
                    variant="outline"
                    :disabled="attachmentUploading"
                    @click="clearFailedAttachments"
                  >
                    清除失败记录
                  </t-button>
                </div>
              </div>
            </div>

            <JgInlineFileGallery
              v-if="isEditMode ? localUploadingItems.length > 0 : galleryAttachmentItems.length > 0"
              class="expense-claim-create__gallery"
              :items="isEditMode ? localUploadingItems : galleryAttachmentItems"
              :busy="saving || attachmentUploading"
              preview-reason="新建费用申请附件预览"
              download-reason="新建费用申请附件下载"
              @remove="removeUploadedAttachment"
            />
            <ExpenseClaimAttachmentGallery
              v-if="isEditMode && editDetail"
              :attachments="editDetail.attachments"
              :can-remove-draft="canEditCurrentDraft"
              :busy="saving || attachmentUploading"
              empty-message="当前草稿暂未上传附件，可直接点击上方按钮上传发票或凭证。"
              preview-reason="修改费用草稿附件查看"
              @remove="removeEditDraftAttachment"
            />
          </section>
        </template>
      </t-loading>
    </section>

    <template
      v-if="!submittedResult"
      #footer
    >
      <div class="expense-claim-create__sticky-footer">
        <div
          v-if="!isEditMode && canEditCurrentDraft"
          class="expense-claim-create__mobile-draft-hint"
          role="status"
          aria-live="polite"
          data-testid="expense-claim-mobile-draft-hint"
        >
          <span
            class="expense-claim-create__mobile-draft-dot"
            aria-hidden="true"
          />
          <span>{{ mobileDraftStatusText }}</span>
        </div>
        <JgFormActionBar
          :missing-count="canEditCurrentDraft ? missingRequiredSummary.count : undefined"
          :missing-summary="canEditCurrentDraft ? missingRequiredSummary.summary : ''"
          :amount-text="actionBarAmountText"
          amount-label="本单合计"
          :draft-hint="actionBarDraftHint"
          :cancel-label="isEditMode ? '取消并返回' : '取消'"
          draft-label="保存草稿"
          :show-draft="canEditCurrentDraft"
          primary-label="保存并提交审批"
          :show-primary="canEditCurrentDraft"
          :busy="saving"
          :draft-loading="saving && !submittingAfterSave"
          :primary-loading="saving && submittingAfterSave"
          :disabled="loadingOptions || saving || attachmentUploading || (!isEditMode && submissionUncertain)"
          @cancel="requestBack"
          @save-draft="save(false)"
          @submit="save(true)"
        />
      </div>
    </template>
  </JgActionPageShell>

  <t-dialog
    attach="body"
    v-model:visible="leaveConfirmVisible"
    :header="isEditMode ? '离开修改费用草稿' : '离开新建费用申请'"
    :body="isEditMode
      ? '当前对草稿的修改尚未保存，确定现在离开吗？'
      : '当前填写内容尚未保存为正式草稿，系统已自动暂存在本机。确定现在离开吗？'"
    :confirm-btn="{ content: '离开页面', theme: 'primary' }"
    cancel-btn="继续填写"
    :close-on-overlay-click="false"
    @confirm="confirmLeavePage"
    @cancel="cancelLeavePage"
    @close="cancelLeavePage"
  />
  <t-dialog
    attach="body"
    v-model:visible="clearProcurementConfirmVisible"
    :header="scopeChangeDialogHeader"
    :body="scopeChangeDialogBody"
    :confirm-btn="{ content: scopeChangeConfirmText, theme: 'primary' }"
    :cancel-btn="scopeChangeCancelText"
    :close-on-overlay-click="false"
    @confirm="confirmClearProcurementSelection"
    @cancel="cancelClearProcurementSelection"
    @close="cancelClearProcurementSelection"
  />
</template>

<style scoped>
.expense-claim-create {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
  padding: var(--jg-space-xl);
}

.expense-claim-create :deep(.t-form__item),
.expense-claim-create :deep(.t-form__controls),
.expense-claim-create :deep(.t-form__controls-content) {
  min-width: 0;
  max-width: 100%;
}

.expense-claim-create :deep(.t-form__label) {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

.expense-claim-create :deep(.t-form__controls-content) {
  flex-direction: column;
  align-items: stretch;
}

.expense-claim-create__date-picker { width: 100%; min-width: 0; }
.expense-claim-create__sticky-footer {
  display: contents;
}
.expense-claim-create__mobile-draft-hint { display: none; }

.expense-claim-create__camera-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}

.expense-claim-create__card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.expense-claim-create__recovery-actions { display: grid; justify-items: start; gap: var(--jg-space-sm); }
.expense-claim-create__card-title { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-section-title); }
.expense-claim-create__type-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--jg-space-sm); width: 100%; }

.expense-claim-create__type-card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  cursor: pointer;
}

.expense-claim-create__type-card.is-active {
  border-color: var(--jg-color-focus-outline);
  background: var(--jg-color-bg-brand-soft);
}

.expense-claim-create__type-desc {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.expense-claim-create__hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__categories {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  align-items: center;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__total-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-primary);
}

.recovery-message { margin: 0; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.expense-claim-create__bank-hint { margin: var(--jg-space-xs) 0 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }

.expense-claim-create__ref-card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-claim-create__ref-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__ref-head span {
  color: var(--jg-color-text-tertiary);
}

.expense-claim-create__ref-list {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding-left: var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__ref-list li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.expense-claim-create__loan-preview {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.expense-claim-create__loan-preview-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__loan-preview-head span {
  color: var(--jg-color-text-tertiary);
}

.expense-claim-create__loan-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.expense-claim-create__loan-preview-grid > div {
  display: grid;
  gap: var(--jg-space-xs);
}

.expense-claim-create__loan-preview-grid span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__loan-preview-grid strong {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.expense-claim-create__option-hint {
  margin-left: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__procurement-close-option {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.expense-claim-create__card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.expense-claim-create__uploader {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-claim-create__uploader-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.expense-claim-create__uploader-controls :deep(.t-select__wrap) {
  flex: 0 1 220px;
  width: 220px;
  max-width: 100%;
  min-width: 0;
}

.expense-claim-create__failed-attachments { display: grid; gap: var(--jg-space-sm); }
.expense-claim-create__failed-actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); }

@media (max-width: 767px) {
  .expense-claim-create { padding: var(--jg-space-md); gap: var(--jg-space-md); }
  .expense-claim-create__card { padding: var(--jg-space-md); }
  .expense-claim-create__type-grid { grid-template-columns: minmax(0, 1fr); }
  .expense-claim-create__uploader-controls :deep(.t-select__wrap) { flex: 1 1 100%; width: 100%; }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__image-grid) { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--jg-space-xs); }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__image-stage) { min-height: 84px; padding: var(--jg-space-xs); }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__image) { height: 84px; }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__image-footer) { padding: var(--jg-space-xs); gap: var(--jg-space-xs); }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__file-name) { font-size: var(--jg-font-size-mini); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__meta) { display: none; }
  .expense-claim-create__gallery :deep(.jg-inline-gallery__actions .t-button) { min-height: 32px; padding-inline: var(--jg-space-xs); font-size: var(--jg-font-size-meta); }
  .expense-claim-create__sticky-footer { position: sticky; bottom: 0; z-index: var(--jg-z-sticky-bar); display: grid; }
  .expense-claim-create__sticky-footer :deep(.jg-form-action-bar) { position: static; }
  .expense-claim-create__mobile-draft-hint {
    display: flex;
    align-items: center;
    gap: var(--jg-space-xs);
    margin-inline: calc(var(--jg-layout-content-padding-compact) * -1);
    padding: var(--jg-space-xs) var(--jg-layout-content-padding-compact);
    background: var(--jg-color-bg-muted);
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
    line-height: var(--jg-line-height-compact);
  }
  .expense-claim-create__mobile-draft-dot {
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    border-radius: var(--jg-radius-pill);
    background: var(--jg-status-success-ink);
  }
  :global(html[data-keyboard="open"] .expense-claim-create__sticky-footer) { position: static; }
}
</style>
