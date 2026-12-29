<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { toastError, toastSuccess, toastWarning } from "../../lib/feedback-toast";
import {
  abandonExternalContractApplication,
  confirmExternalContractArchive,
  confirmExternalContractSeal,
  EXTERNAL_CONTRACT_STATUS_LABELS,
  EXTERNAL_CONTRACT_TYPE_LABELS,
  getExternalContractApplicationDetail,
  reviewExternalContractApplication,
  submitExternalContractApplication,
  uploadExternalContractApplicationFile,
  uploadExternalContractSignedArchive,
  withdrawExternalContractApplication,
  type ExternalContractApplicationDetail,
  type ExternalContractPendingDuty
} from "../../api/external-contract-application.api";
import {
  downloadApprovalForm,
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import {
  chinaDateOnly,
  EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS,
  isReturnToPreviousAction
} from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../lib/duty-sms-status";
import { formatBeijingDate } from "../../lib/date-display";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import { contractTypeLabel } from "./contract-labels";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { centsTextToYuanText } from "../../lib/money";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import {
  useContinuousApprovalStore,
  type ContinuousApprovalCompletionContext
} from "../../stores/continuous-approval.store";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import {
  CONTRACT_SIGNED_SCAN_ACCEPT,
  isContractSignedScanImageFile,
  validateContractSignedScanFile
} from "../../components/file-upload-policy.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { normalizeExternalContractDetail } from "./external-contract-detail.normalize";

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();

const applicationId = computed(() => String(route.params.applicationId ?? ""));
const detail = ref<ExternalContractApplicationDetail | null>(null);
usePageTitle(
  () =>
    detail.value
      ? buildRecordPageTitle({
          code: detail.value.paperContractNumber || detail.value.applicationCode,
          name: detail.value.contractName,
          fallback: "表外/对上合同审批详情"
        })
      : "表外/对上合同审批详情",
  { fallback: "表外/对上合同审批详情" }
);
const loading = ref(false);
const busy = ref(false);
const errorMessage = ref("");
let loadRequestSeq = 0;
let lastSyncedApprovalFlowKey = "";

// Inline review state
const selectedDutyNodeIndex = ref<number | undefined>(undefined);
const reviewComment = ref("");
const ownerRiskConfirmed = ref(false);
const selfReviewReason = ref("");
const reviewPassword = ref("");
const reviewError = ref("");
const reviewErrorCode = ref<string | null>(null);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  reset: () => void;
  completeDecision: (outcome?: InlineApprovalDecisionOutcome) => void;
} | null>(null);

function clearReviewError() {
  reviewError.value = "";
  reviewErrorCode.value = null;
}

function resetExternalReviewFormState(outcome?: InlineApprovalDecisionOutcome) {
  reviewComment.value = "";
  selfReviewReason.value = "";
  reviewPassword.value = "";
  ownerRiskConfirmed.value = false;
  clearReviewError();
  if (outcome) {
    inlineApprovalPanelRef.value?.completeDecision(outcome);
  } else {
    inlineApprovalPanelRef.value?.reset();
  }
}

function isApprovalFlowTerminal(status: string | undefined): boolean {
  return Boolean(status && status !== "in_progress" && status !== "approval_pending");
}

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyExternalContractContinuousApprovalCompleted(
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      businessType: "external_contract_application",
      businessId: detail.value?.id || applicationId.value,
      routeFullPath: route.fullPath,
      ...context
    },
    { userId: auth.user?.id }
  );
}

async function checkExternalContractStolenError(
  err: unknown,
  fallbackMessage: string,
  action: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(err, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(err, {
    action,
    businessType: "external_contract_application",
    businessId: detail.value?.id || applicationId.value,
    routeFullPath: route.fullPath
  });
}

function resetExternalContractTransientState() {
  errorMessage.value = "";
  selectedDutyNodeIndex.value = undefined;
  reviewComment.value = "";
  ownerRiskConfirmed.value = false;
  selfReviewReason.value = "";
  reviewPassword.value = "";
  clearReviewError();
  latestApprovalFlow.value = null;
  lastSyncedApprovalFlowKey = "";
  inlineApprovalPanelRef.value?.reset();
  sealDialogVisible.value = false;
  sealPassword.value = "";
  sealComment.value = "";
  abandonDialogVisible.value = false;
  abandonDialogError.value = "";
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  directArchiveDialogVisible.value = false;
  directArchiveDialogError.value = "";
  archiveConfirmVisible.value = false;
  confirmArchivePassword.value = "";
  confirmArchiveSelfReason.value = "";
  confirmArchivePaperNumber.value = "";
  archiveSelfConfirmReason.value = "";
  confirmImmediately.value = false;
  signedArchiveModalVisible.value = false;
  signedUploadedFiles.value = [];
  pendingSignedUploads.value = [];
  archivePaperNumber.value = "";
  signedAt.value = chinaDateOnly();
  uploadingSigned.value = false;
}

// Seal confirmation dialog
const sealDialogVisible = ref(false);
const sealPassword = ref("");
const sealComment = ref("");

// Archive upload state
const signedAt = ref(chinaDateOnly());
const archivePaperNumber = ref("");
const signedUploadedFiles = ref<Array<{ id: string; originalName: string; sizeBytes: number }>>([]);
const pendingSignedUploads = ref<UploadFile[]>([]);
const uploadingSigned = ref(false);
const confirmImmediately = ref(false);
const archiveSelfConfirmReason = ref("");

// Sensitive action dialogs
const abandonDialogVisible = ref(false);
const abandonDialogError = ref("");
const withdrawDialogVisible = ref(false);
const withdrawReason = ref("");
const withdrawDialogError = ref("");
const directArchiveDialogVisible = ref(false);
const directArchiveDialogError = ref("");

// Director archive confirm dialog
const archiveConfirmVisible = ref(false);
const confirmArchivePassword = ref("");
const confirmArchiveSelfReason = ref("");
const confirmArchivePaperNumber = ref("");

const pendingDuties = computed<ExternalContractPendingDuty[]>(
  () => detail.value?.reviewContext.pendingDuties ?? []
);

const selectedDuty = computed<ExternalContractPendingDuty | null>(() => {
  if (!pendingDuties.value.length) return null;
  return (
    pendingDuties.value.find((duty) => duty.nodeIndex === selectedDutyNodeIndex.value) ??
    pendingDuties.value[0]
  );
});

const expectedReviewNodeIndex = computed<number | undefined>(() => selectedDuty.value?.nodeIndex);

const requiresOwnerRiskConfirmation = computed(() => {
  if (!detail.value) return false;
  if (selectedDuty.value) return selectedDuty.value.requiresOwnerRiskConfirmation;
  return detail.value.ownerContractRisk.requiresExplicitConfirmation;
});

const isSelectedDutySelfReview = computed(() => {
  if (!detail.value) return false;
  if (selectedDuty.value) return selectedDuty.value.isSelfReview;
  return detail.value.reviewContext.isSelfReview;
});

const canReviewCurrent = computed(() => Boolean(detail.value?.availableActions.includes("review")));

const reviewExtraValidationError = computed(() => {
  if (requiresOwnerRiskConfirmation.value && !ownerRiskConfirmed.value) {
    return "请先勾选确认业主主合同风险提示后再同意终审";
  }
  return "";
});

const reviewPanelResetKey = computed(() =>
  [
    applicationId.value,
    detail.value?.approvalInstance?.id ?? "",
    selectedDutyNodeIndex.value ?? detail.value?.approvalInstance?.currentNodeIndex ?? "",
    detail.value?.approvalInstance?.actionLogs?.length ?? 0,
    detail.value?.updatedAt ?? ""
  ].join(":")
);

const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: () => canReviewCurrent.value,
  resetKey: () => `${applicationId.value}:${reviewPanelResetKey.value}`
});

watch(selectedDutyNodeIndex, (nextIndex, prevIndex) => {
  ownerRiskConfirmed.value = false;
  reviewPassword.value = "";
  clearReviewError();
  if (prevIndex !== undefined && nextIndex !== prevIndex) {
    inlineApprovalPanelRef.value?.reset();
  }
});

watch([ownerRiskConfirmed, reviewComment, selfReviewReason, reviewPassword], () => {
  clearReviewError();
});

function handleExternalApprovalFlowLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow || !detail.value) return;
  const currentId = detail.value.id;
  if (flow.businessId && flow.businessId !== currentId) return;
  if (!canReviewCurrent.value) return;
  if (loading.value || busy.value) return;
  const expectedApprovalInstanceId = detail.value.approvalInstance?.id ?? "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  if (!isApprovalFlowTerminal(flow.status) && flow.canHandle) return;
  const syncKey = `${currentId}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.updatedAt ?? ""}:${flow.history?.length ?? 0}:${flow.canHandle ? 1 : 0}`;
  if (lastSyncedApprovalFlowKey === syncKey) return;
  lastSyncedApprovalFlowKey = syncKey;
  void loadDetail();
}

async function scrollToApprovalPanel() {
  await nextTick();
  if (typeof document === "undefined") return;
  const refEl = inlineApprovalSectionRef.value;
  const target =
    refEl && typeof refEl.scrollIntoView === "function"
      ? refEl
      : document.getElementById("external-contract-inline-approval-panel");
  if (target && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (target && typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }
}

const EXTERNAL_UNIFIED_STATUS_LABELS: Record<string, string> = {
  approved_pending_seal: "待盖章",
  seal_approved_pending_archive: "待上传双签件",
  pending_archive_confirm: "待归档确认"
};

const statusLabel = computed(() =>
  detail.value
    ? (EXTERNAL_UNIFIED_STATUS_LABELS[detail.value.status] ??
        EXTERNAL_CONTRACT_STATUS_LABELS[detail.value.status] ??
        formatLedgerStatusToken(detail.value.status, "处理中"))
    : ""
);

const statusTheme = computed(() => {
  const s = detail.value?.status;
  if (s === "effective") return "success";
  if (s === "rejected" || s === "abandoned") return "danger";
  if (
    s === "returned_for_revision" ||
    s === "approved_pending_seal" ||
    s === "seal_approved_pending_archive" ||
    s === "pending_archive_confirm"
  ) {
    return "warning";
  }
  return "primary";
});

const typeBadgeText = computed(() =>
  detail.value?.applicationType === "outside"
    ? "表外合同（施工企业与下游签约）"
    : "对上合同（施工企业与我方公司签约）"
);

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    typeBadgeText.value,
    "新签审批",
    `${row.project.name}（${row.project.code}）`,
    row.paperContractNumber && row.paperContractNumber !== row.applicationCode
      ? `审批单号 ${row.applicationCode}`
      : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const facts: JgDetailHeaderPartyFact[] = [
    { label: "所属项目", value: `${row.project.name}（${row.project.code}）` },
    { label: "甲方（施工企业）", value: row.affiliateNameSnapshot },
    {
      label: row.applicationType === "upward" ? "乙方（我方参与公司）" : "乙方（下游合作单位）",
      value: row.counterpartyName
    },
    { label: "经办人", value: row.applicantName }
  ];
  if (selectedDuty.value?.name) {
    facts.push({ label: "当前待办岗位", value: selectedDuty.value.name });
  }
  return facts;
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const items: JgDetailHeaderKpiItem[] = [
    row.amountNature === "uncapped" || !row.amountCents
      ? { label: "合同金额", value: "无固定总价（按实结算）", isHero: true }
      : { label: "合同金额", cents: row.amountCents, isHero: true },
    {
      label: "合同类型",
      value: EXTERNAL_CONTRACT_TYPE_LABELS[row.contractTypeKey] ?? contractTypeLabel(row.contractTypeKey)
    },
    {
      label: "实际签订日期",
      value: row.signedAt ? formatBeijingDate(row.signedAt) : "待双签归档登记"
    }
  ];
  return items;
});

const headerCurrentNode = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (selectedDuty.value?.name) return selectedDuty.value.name;
  return statusLabel.value;
});

const headerNextStep = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.status === "draft" || row.status === "returned_for_revision") return "核对合同内容与草稿附件后提交审批";
  if (row.status === "in_approval") return "等待当前审批岗位办理";
  if (row.status === "approved_pending_seal") {
    return row.availableActions.includes("confirm_seal")
      ? "请点击右上角「确认我方用章已完成」完成线下盖章确认"
      : "等待综合部主管确认我方线下用章完成，盖章完成后即可上传双方签章原件";
  }
  if (row.status === "seal_approved_pending_archive") {
    return row.availableActions.includes("upload_signed_archive")
      ? "请点击右上角「上传双方签章原件」（支持 PDF 或图片）"
      : "待本项目合同员上传双方签章原件，请将双签扫描件交由项目合同员上传";
  }
  if (row.status === "pending_archive_confirm") {
    return row.availableActions.includes("confirm_archive")
      ? "请点击右上角「确认归档生效」核对原件并归档"
      : "双方签章原件已上传，等待合同部主管核对确认归档生效";
  }
  if (row.status === "effective") return "合同已正式生效入账，附件与审批单可随时查阅";
  return "流程已结束，历史记录保留留痕";
});

type ExternalHeaderPrimaryActionKey =
  | "confirm_seal"
  | "upload_signed_archive"
  | "confirm_archive"
  | "submit";

const headerPrimaryAction = computed<{
  key: ExternalHeaderPrimaryActionKey;
  label: string;
} | null>(() => {
  const row = detail.value;
  if (!row) return null;
  if (row.availableActions.includes("confirm_seal")) {
    return { key: "confirm_seal", label: "确认我方用章已完成" };
  }
  if (row.status === "pending_archive_confirm" && row.availableActions.includes("confirm_archive")) {
    return { key: "confirm_archive", label: "确认归档生效" };
  }
  if (row.availableActions.includes("upload_signed_archive")) {
    return { key: "upload_signed_archive", label: "上传双方签章原件" };
  }
  if (row.availableActions.includes("confirm_archive")) {
    return { key: "confirm_archive", label: "确认归档生效" };
  }
  if (row.availableActions.includes("submit")) {
    return { key: "submit", label: "提交审批" };
  }
  return null;
});

const headerPrimaryActionLabel = computed(() => headerPrimaryAction.value?.label ?? "");

const signedArchiveModalVisible = ref(false);
const MAX_SIGNED_ARCHIVE_FILES = 20;

function closeSealDialog() {
  sealDialogVisible.value = false;
  sealPassword.value = "";
  sealComment.value = "";
}

function closeArchiveConfirmDialog() {
  archiveConfirmVisible.value = false;
  confirmArchivePassword.value = "";
  confirmArchiveSelfReason.value = "";
}

const postApprovalViewerGuidance = computed<{ title: string; message: string } | null>(() => {
  const row = detail.value;
  if (!row) return null;
  if (row.status === "approved_pending_seal" && !row.availableActions.includes("confirm_seal")) {
    return {
      title: "当前阶段：待盖章",
      message: "当前等待综合部主管确认我方线下盖章完成，盖章完成后即可由项目合同员上传双方签章原件。"
    };
  }
  if (
    row.status === "seal_approved_pending_archive" &&
    !row.availableActions.includes("upload_signed_archive")
  ) {
    return {
      title: "当前阶段：待上传双签件",
      message: "待本项目合同员上传双方签章原件，请将双签扫描件（PDF 或清晰图片）交由项目合同员上传。"
    };
  }
  if (row.status === "pending_archive_confirm" && !row.availableActions.includes("confirm_archive")) {
    return {
      title: "当前阶段：待归档确认",
      message: "双方签章原件已上传，当前等待合同部主管核对确认归档生效。"
    };
  }
  return null;
});

function handleHeaderPrimaryAction() {
  const action = headerPrimaryAction.value;
  if (!action || busy.value) return;
  if (action.key === "confirm_seal") {
    sealDialogVisible.value = true;
    return;
  }
  if (action.key === "upload_signed_archive") {
    signedArchiveModalVisible.value = true;
    return;
  }
  if (action.key === "confirm_archive") {
    archiveConfirmVisible.value = true;
    return;
  }
  if (action.key === "submit") {
    void handleSubmit();
  }
}

function moveSignedUploadedFile(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= signedUploadedFiles.value.length) return;
  const next = [...signedUploadedFiles.value];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  signedUploadedFiles.value = next;
}

async function loadDetail() {
  const targetId = applicationId.value.trim();
  const requestSeq = ++loadRequestSeq;
  if (!targetId) {
    loading.value = false;
    return;
  }
  loading.value = true;
  errorMessage.value = "";
  try {
    const res = await getExternalContractApplicationDetail(applicationId.value);
    if (requestSeq !== loadRequestSeq || targetId !== applicationId.value.trim()) return;
    const normalized = normalizeExternalContractDetail(res);
    detail.value = normalized;
    const duties = normalized.reviewContext.pendingDuties ?? [];
    if (duties.length > 0) {
      const stillValid = duties.some((duty) => duty.nodeIndex === selectedDutyNodeIndex.value);
      selectedDutyNodeIndex.value = stillValid ? selectedDutyNodeIndex.value : duties[0].nodeIndex;
    } else {
      selectedDutyNodeIndex.value = undefined;
    }
    archivePaperNumber.value = normalized.paperContractNumber ?? "";
    confirmArchivePaperNumber.value = normalized.paperContractNumber ?? "";
    signedAt.value = normalized.signedAt
      ? formatBeijingDate(normalized.signedAt, chinaDateOnly())
      : chinaDateOnly();
    signedUploadedFiles.value = normalized.signedFiles.map((f) => ({
      id: f.fileId,
      originalName: f.originalName,
      sizeBytes: f.sizeBytes
    }));
  } catch (err) {
    if (requestSeq !== loadRequestSeq || targetId !== applicationId.value.trim()) return;
    errorMessage.value = formatUnknownApiError(err, "加载合同审批申请详情失败");
  } finally {
    if (requestSeq === loadRequestSeq && targetId === applicationId.value.trim()) {
      loading.value = false;
    }
  }
}

const downloadingApprovalPdf = ref(false);
const headerApprovalDocAvailable = ref(false);

async function handleDownloadFile(fileId: string, originalName: string) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  if (!capability.availableActions.includes("create_private_file_download_ticket")) {
    throw new Error("当前账号无权下载该合同文件");
  }
  await downloadPrivateFileByTicket(fileId, {
    downloadReason: `查阅合同资料 ${originalName}`
  });
}

const auth = useAuthStore();
const EXTERNAL_CONTRACT_FILE_READ_ROLE_SET = new Set<string>(EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS);

const canReadExternalContractFiles = computed(() => {
  const row = detail.value;
  if (!row) return false;
  const userId = auth.user?.id;
  if (userId && row.applicantUserId === userId) return true;
  if ((auth.user?.roleKeys ?? []).some((role) => EXTERNAL_CONTRACT_FILE_READ_ROLE_SET.has(role))) {
    return true;
  }
  if (row.reviewContext?.canReview) return true;
  if (
    userId &&
    row.approvalInstance?.actionLogs?.some(
      (log) =>
        log.actorUserId === userId &&
        (["approve", "reject", "return_to_applicant"].includes(log.action) ||
          isReturnToPreviousAction(log.action))
    )
  ) {
    return true;
  }
  return false;
});

function resolveExternalFileCanDownload(file: { canDownload?: boolean }): boolean {
  if (typeof file.canDownload === "boolean") return file.canDownload;
  return canReadExternalContractFiles.value;
}

const canDownloadFallbackApprovalPdf = computed(() => {
  const row = detail.value;
  if (!row?.approvalInstance) return false;
  if (!["approved", "in_progress", "approval_pending"].includes(row.approvalInstance.status)) {
    return false;
  }
  return (
    row.availableActions.includes("download_approval_form") ||
    canReadExternalContractFiles.value
  );
});

const draftFileGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (detail.value?.draftFiles ?? []).map((file) => {
    const canDownload = resolveExternalFileCanDownload(file as { canDownload?: boolean });
    return {
      id: file.id || file.fileId,
      fileId: file.fileId,
      fileName: file.originalName,
      mimeType: file.mimeType || undefined,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该合同资料",
      onDownload: canDownload ? () => handleDownloadFile(file.fileId, file.originalName) : undefined
    };
  })
);

const signedFileGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (detail.value?.signedFiles ?? []).map((file) => {
    const canDownload = resolveExternalFileCanDownload(file as { canDownload?: boolean });
    return {
      id: file.id || file.fileId,
      fileId: file.fileId,
      fileName: file.originalName,
      mimeType: file.mimeType || undefined,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该签章归档原件",
      onDownload: canDownload ? () => handleDownloadFile(file.fileId, file.originalName) : undefined
    };
  })
);

async function handleDownloadApprovalPdf() {
  if (!detail.value?.approvalInstance) return;
  if (downloadingApprovalPdf.value) return;
  downloadingApprovalPdf.value = true;
  try {
    await downloadApprovalForm("external_contract_application", detail.value.id, {
      expectedApprovalInstanceId: detail.value.approvalInstance.id,
      downloadReason: "下载表外/对上合同审批单"
    });
  } catch (err) {
    toastError(formatUnknownApiError(err, "下载审批单 PDF 失败"));
  } finally {
    downloadingApprovalPdf.value = false;
  }
}

async function handleSubmit() {
  if (!detail.value) return;
  busy.value = true;
  try {
    await submitExternalContractApplication(detail.value.id);
    toastSuccess(`已提交我方审批，${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`);
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "提交审批失败"));
  } finally {
    busy.value = false;
  }
}

async function handleReview(
  decision: "approve" | "return_to_applicant" | "reject",
  payload?: JgInlineApprovalActionPayload
) {
  if (!detail.value || busy.value) return;
  const effectiveDecision: "approve" | "return_to_applicant" | "return_to_previous" | "reject" =
    decision !== "approve" && payload?.returnTarget === "previous"
      ? "return_to_previous"
      : decision;
  const comment = (payload ? payload.comment : reviewComment.value).trim();
  const reason = (payload ? payload.selfReviewReason : selfReviewReason.value).trim();
  const password = payload ? payload.confirmationPassword : reviewPassword.value;
  clearReviewError();
  if (effectiveDecision !== "approve" && !comment) {
    const message = effectiveDecision === "reject" ? "驳回终止时请填写明确原因" : "退回或驳回时请填写审批意见";
    reviewError.value = message;
    toastWarning(message);
    return;
  }
  if (
    decision === "approve" &&
    requiresOwnerRiskConfirmation.value &&
    !ownerRiskConfirmed.value
  ) {
    const message = "请先勾选确认业主主合同风险提示后再同意终审";
    reviewError.value = message;
    toastWarning(message);
    return;
  }
  const reviewedId = detail.value.id;
  busy.value = true;
  try {
    await reviewExternalContractApplication(reviewedId, {
      decision: effectiveDecision,
      comment: comment || undefined,
      ownerContractRiskConfirmed: requiresOwnerRiskConfirmation.value
        ? ownerRiskConfirmed.value || undefined
        : undefined,
      selfReviewReason: isSelectedDutySelfReview.value
        ? reason || undefined
        : undefined,
      confirmationPassword: isSelectedDutySelfReview.value
        ? password || undefined
        : undefined,
      expectedNodeIndex: expectedReviewNodeIndex.value
    });
    toastSuccess(
      effectiveDecision === "approve"
        ? "审批已通过"
        : effectiveDecision === "return_to_previous"
          ? "已退回上一审批节点重审"
          : effectiveDecision === "return_to_applicant" ? "已退回经办人修改" : "已驳回申请"
    );
    resetExternalReviewFormState("succeeded");
  } catch (err) {
    const stolenCheck = await checkExternalContractStolenError(
      err,
      decision === "reject" ? "驳回终止失败" : "审批处理失败",
      effectiveDecision
    );
    if (stolenCheck.handledAsStolen) {
      resetExternalReviewFormState("stolen");
      toastWarning(stolenCheck.errorMessage);
      try {
        await loadDetail();
      } catch {
        // loadDetail captures its own load errors
      }
      return;
    }
    reviewError.value = stolenCheck.errorMessage;
    reviewErrorCode.value = extractApiErrorCode(err);
    toastError(stolenCheck.errorMessage);
    return;
  } finally {
    busy.value = false;
  }

  try {
    await loadDetail();
  } catch {
    // loadDetail captures its own load errors without overturning a succeeded review
  }
  try {
    await notifyExternalContractContinuousApprovalCompleted({
      action: effectiveDecision,
      businessId: reviewedId
    });
  } catch {
    // Continuous approval queue failure must not overturn a succeeded review
  }
}

const contractAmountDisplay = computed(() => {
  if (!detail.value) return "—";
  return detail.value.amountNature === "uncapped" || !detail.value.amountCents
    ? "无固定总价（按实结算）"
    : `¥${centsTextToYuanText(detail.value.amountCents)}`;
});

const mobileStickySummaryLabel = computed(() =>
  detail.value ? `合同审批 · ${contractAmountDisplay.value}` : "合同审批"
);

const baseContractFacts = computed<SensitiveActionFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "合同名称", value: detail.value.contractName },
    { label: "审批单号", value: detail.value.paperContractNumber || detail.value.applicationCode },
    { label: "所属项目", value: detail.value.project.name },
    { label: "合同金额", value: contractAmountDisplay.value, emphasis: true }
  ];
});

const directArchiveFacts = computed<SensitiveActionFact[]>(() => {
  if (!detail.value) return [];
  return [
    ...baseContractFacts.value,
    { label: "实际签订日期", value: signedAt.value || "—" },
    { label: "纸面合同号", value: archivePaperNumber.value.trim() || detail.value.applicationCode },
    { label: "双方签章原件", value: `${signedUploadedFiles.value.length} 份` }
  ];
});

function openAbandonDialog() {
  if (!detail.value || busy.value) return;
  abandonDialogError.value = "";
  abandonDialogVisible.value = true;
}

function openWithdrawDialog() {
  if (!detail.value || busy.value) return;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  if (busy.value) return;
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
}

async function handleWithdraw() {
  if (!detail.value || busy.value) return;
  busy.value = true;
  withdrawDialogError.value = "";
  try {
    await withdrawExternalContractApplication(
      detail.value.id,
      withdrawReason.value.trim() || undefined
    );
    withdrawDialogVisible.value = false;
    withdrawReason.value = "";
    resetExternalReviewFormState("succeeded");
    toastSuccess("已撤回至草稿状态，可修改后重新送审");
    await loadDetail();
  } catch (err) {
    withdrawDialogError.value = formatUnknownApiError(err, "撤回审批失败");
  } finally {
    busy.value = false;
  }
}

async function handleAbandon(values: { reason: string }) {
  if (!detail.value) return;
  if (busy.value) return;
  busy.value = true;
  abandonDialogError.value = "";
  try {
    await abandonExternalContractApplication(detail.value.id, values.reason.trim());
    abandonDialogVisible.value = false;
    toastSuccess("申请已放弃");
    await loadDetail();
  } catch (err) {
    abandonDialogError.value = formatUnknownApiError(err, "放弃申请失败");
  } finally {
    busy.value = false;
  }
}

async function handleConfirmSeal() {
  if (!detail.value) return;
  if (!sealPassword.value.trim()) {
    toastWarning("请输入当前登录密码");
    return;
  }
  busy.value = true;
  try {
    const targetId = detail.value.id;
    await confirmExternalContractSeal(targetId, {
      confirmationPassword: sealPassword.value,
      sealComment: sealComment.value.trim() || undefined
    });
    sealDialogVisible.value = false;
    sealPassword.value = "";
    sealComment.value = "";
    toastSuccess("已确认我方用章完成，可通知经办人上传双方签章归档原件");
    await loadDetail();
    await notifyExternalContractContinuousApprovalCompleted({
      action: "confirm_seal",
      businessId: targetId
    });
  } catch (err) {
    const stolenCheck = await checkExternalContractStolenError(err, "确认用章失败", "confirm_seal");
    if (stolenCheck.handledAsStolen) {
      sealDialogVisible.value = false;
      sealPassword.value = "";
      sealComment.value = "";
      toastWarning(stolenCheck.errorMessage);
      return;
    }
    toastError(stolenCheck.errorMessage);
  } finally {
    busy.value = false;
  }
}

async function handleSignedFileChange(files: UploadFile[]) {
  const rawFiles = files
    .map((item) => item.raw)
    .filter((raw): raw is File => raw instanceof File);
  pendingSignedUploads.value = [];
  if (!rawFiles.length) return;
  for (const file of rawFiles) {
    const formatError = validateContractSignedScanFile(file);
    if (formatError) {
      toastWarning(formatError);
      return;
    }
  }
  const existingKeys = new Set(
    signedUploadedFiles.value.map((item) => `${item.originalName}::${item.sizeBytes}`)
  );
  const uniqueFiles: File[] = [];
  let skippedDuplicateCount = 0;
  for (const file of rawFiles) {
    const key = `${file.name}::${file.size}`;
    if (existingKeys.has(key)) {
      skippedDuplicateCount += 1;
      continue;
    }
    existingKeys.add(key);
    uniqueFiles.push(file);
  }
  if (!uniqueFiles.length) {
    if (skippedDuplicateCount > 0) {
      toastWarning("所选文件已在已上传列表中，请勿重复上传");
    }
    return;
  }
  if (signedUploadedFiles.value.length + uniqueFiles.length > MAX_SIGNED_ARCHIVE_FILES) {
    toastWarning(`双方签章原件最多上传 ${MAX_SIGNED_ARCHIVE_FILES} 份`);
    return;
  }
  const startApplicationId = applicationId.value.trim();
  const startRequestSeq = loadRequestSeq;
  uploadingSigned.value = true;
  let uploadedCount = 0;
  try {
    for (const file of uniqueFiles) {
      if (applicationId.value.trim() !== startApplicationId || loadRequestSeq !== startRequestSeq) {
        return;
      }
      const uploaded = await uploadExternalContractApplicationFile(file);
      if (applicationId.value.trim() !== startApplicationId || loadRequestSeq !== startRequestSeq) {
        return;
      }
      if (!signedUploadedFiles.value.some((item) => item.id === uploaded.id)) {
        signedUploadedFiles.value.push({
          id: uploaded.id,
          originalName: uploaded.originalName,
          sizeBytes: uploaded.sizeBytes
        });
        uploadedCount += 1;
      }
    }
    if (uploadedCount > 0) {
      toastSuccess(
        skippedDuplicateCount > 0
          ? `已上传 ${uploadedCount} 份双方签章原件（跳过 ${skippedDuplicateCount} 份重复文件）`
          : `已上传 ${uploadedCount} 份双方签章原件`
      );
    }
  } catch (err) {
    if (applicationId.value.trim() === startApplicationId && loadRequestSeq === startRequestSeq) {
      toastError(formatUnknownApiError(err, "上传双方签章原件失败"));
    }
  } finally {
    if (applicationId.value.trim() === startApplicationId && loadRequestSeq === startRequestSeq) {
      uploadingSigned.value = false;
    }
  }
}

async function handleSubmitSignedArchive() {
  if (!detail.value || busy.value) return;
  if (!signedUploadedFiles.value.length) {
    toastWarning("请至少上传 1 份双方签章原件（PDF 或图片）");
    return;
  }
  if (confirmImmediately.value) {
    directArchiveDialogError.value = "";
    directArchiveDialogVisible.value = true;
    return;
  }
  busy.value = true;
  try {
    await uploadExternalContractSignedArchive(detail.value.id, {
      signedAt: signedAt.value,
      paperContractNumber: archivePaperNumber.value.trim() || undefined,
      signedFileIds: signedUploadedFiles.value.map((f) => f.id),
      confirmImmediately: false
    });
    signedArchiveModalVisible.value = false;
    toastSuccess("已上传双方签章原件，等待合同部主管确认归档");
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "提交双方签章归档失败"));
  } finally {
    busy.value = false;
  }
}

async function confirmDirectSignedArchive(values: { password: string }) {
  if (!detail.value || busy.value) return;
  busy.value = true;
  directArchiveDialogError.value = "";
  try {
    const targetId = detail.value.id;
    await uploadExternalContractSignedArchive(targetId, {
      signedAt: signedAt.value,
      paperContractNumber: archivePaperNumber.value.trim() || undefined,
      signedFileIds: signedUploadedFiles.value.map((f) => f.id),
      confirmImmediately: true,
      confirmationPassword: values.password,
      selfConfirmReason: archiveSelfConfirmReason.value.trim() || undefined
    });
    directArchiveDialogVisible.value = false;
    signedArchiveModalVisible.value = false;
    archiveSelfConfirmReason.value = "";
    toastSuccess("已归档生效并写入合同台账");
    await loadDetail();
    await notifyExternalContractContinuousApprovalCompleted({
      action: "confirm_direct_archive",
      businessId: targetId
    });
  } catch (err) {
    const stolenCheck = await checkExternalContractStolenError(
      err,
      "提交双方签章归档失败",
      "confirm_direct_archive"
    );
    if (stolenCheck.handledAsStolen) {
      directArchiveDialogVisible.value = false;
      directArchiveDialogError.value = "";
      toastWarning(stolenCheck.errorMessage);
      return;
    }
    directArchiveDialogError.value = stolenCheck.errorMessage;
  } finally {
    busy.value = false;
  }
}

async function handleConfirmArchive() {
  if (!detail.value) return;
  if (!confirmArchivePassword.value.trim()) {
    toastWarning("请输入当前登录密码完成归档确认");
    return;
  }
  busy.value = true;
  try {
    const targetId = detail.value.id;
    await confirmExternalContractArchive(targetId, {
      confirmationPassword: confirmArchivePassword.value,
      selfConfirmReason: confirmArchiveSelfReason.value.trim() || undefined,
      paperContractNumber: confirmArchivePaperNumber.value.trim() || undefined
    });
    archiveConfirmVisible.value = false;
    confirmArchivePassword.value = "";
    confirmArchiveSelfReason.value = "";
    toastSuccess("归档已确认生效，合同已正式进入台账");
    await loadDetail();
    await notifyExternalContractContinuousApprovalCompleted({
      action: "confirm_archive",
      businessId: targetId
    });
  } catch (err) {
    const stolenCheck = await checkExternalContractStolenError(
      err,
      "确认归档生效失败",
      "confirm_archive"
    );
    if (stolenCheck.handledAsStolen) {
      archiveConfirmVisible.value = false;
      confirmArchivePassword.value = "";
      confirmArchiveSelfReason.value = "";
      toastWarning(stolenCheck.errorMessage);
      return;
    }
    toastError(stolenCheck.errorMessage);
  } finally {
    busy.value = false;
  }
}

watch(applicationId, () => {
  loadRequestSeq += 1;
  resetExternalContractTransientState();
  detail.value = null;
  void loadDetail();
});

onMounted(() => {
  void loadDetail();
});

onBeforeUnmount(() => {
  loadRequestSeq += 1;
  resetExternalContractTransientState();
});
</script>

<template>
  <section class="ext-detail-page jg-responsive-detail">
    <div
      v-if="!detail || !isCompact"
      class="detail-back-bar"
    >
      <t-button
        variant="text"
        size="small"
        @click="router.push('/合同工作台')"
      >
        ← 返回合同工作台
      </t-button>
    </div>

    <JgResultState
      :loading="loading"
      :error="errorMessage"
      :has-results="Boolean(detail)"
      @retry="loadDetail"
    >
      <JgDetailHeader
        v-if="detail"
        collapsible
        :business-code="detail.paperContractNumber || detail.applicationCode"
        :title="detail.contractName"
        :status="statusLabel"
        :status-tone="statusTheme"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.summary"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.applicantName"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        :primary-action-label="headerPrimaryActionLabel"
        :primary-action-disabled="busy"
        back-to="/合同工作台"
        back-label="返回合同工作台"
        @primary-action="handleHeaderPrimaryAction"
      >
        <template #actions>
          <t-button
            v-if="detail.availableActions.includes('edit')"
            variant="outline"
            :disabled="busy"
            @click="router.push(`/合同工作台/表外对上新建?editId=${encodeURIComponent(detail.id)}`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="detail.availableActions.includes('withdraw')"
            variant="outline"
            :loading="busy"
            data-testid="ext-detail-withdraw-btn"
            @click="openWithdrawDialog"
          >
            撤回修改
          </t-button>
          <t-button
            v-if="detail.availableActions.includes('abandon')"
            theme="danger"
            variant="outline"
            :loading="busy"
            @click="openAbandonDialog"
          >
            放弃申请
          </t-button>
          <ApprovalDocumentDownload
            business-type="external_contract_application"
            :business-id="detail.id"
            :approval-instance-id="detail.approvalInstance?.id"
            :refresh-key="`${detail.id}:${detail.status}:${detail.approvalInstance?.id ?? ''}:${detail.approvalInstance?.actionLogs?.length ?? 0}`"
            @availability-change="headerApprovalDocAvailable = $event.available"
          />
          <t-button
            v-if="!headerApprovalDocAvailable && canDownloadFallbackApprovalPdf"
            variant="outline"
            :loading="downloadingApprovalPdf"
            :disabled="busy"
            @click="handleDownloadApprovalPdf"
          >
            下载审批单 PDF
          </t-button>
        </template>
      </JgDetailHeader>

    <t-card v-if="detail" :bordered="true">
      <t-alert
        v-if="postApprovalViewerGuidance"
        theme="info"
        :title="postApprovalViewerGuidance.title"
        :message="postApprovalViewerGuidance.message"
        class="ext-mb"
      />

      <t-alert
        v-if="detail.ownerContractRisk"
        :theme="
          detail.ownerContractRisk.status === 'clear' || detail.applicationType === 'upward'
            ? 'info'
            : detail.ownerContractRisk.status === 'uncapped_owner_contract'
              ? 'info'
              : 'warning'
        "
        :message="detail.ownerContractRisk.message"
        class="ext-section"
      />

      <t-descriptions :column="isCompact ? 1 : 2" bordered class="ext-section">
        <t-descriptions-item label="甲方（施工企业）">{{ detail.affiliateNameSnapshot }}</t-descriptions-item>
        <t-descriptions-item
          :label="detail.applicationType === 'upward' ? '乙方（我方参与公司）' : '乙方（下游合作单位）'"
        >
          {{ detail.counterpartyName }}
        </t-descriptions-item>
        <t-descriptions-item label="合同类型">
          {{ EXTERNAL_CONTRACT_TYPE_LABELS[detail.contractTypeKey] ?? contractTypeLabel(detail.contractTypeKey) }}
        </t-descriptions-item>
        <t-descriptions-item label="合同金额">
          {{
            detail.amountNature === "uncapped" || !detail.amountCents
              ? "无固定总价（按实结算）"
              : `${centsTextToYuanText(detail.amountCents)} 元`
          }}
        </t-descriptions-item>
        <t-descriptions-item label="参考税率">
          {{ detail.taxRateBps !== null ? `${detail.taxRateBps / 100}%` : "未填" }}
        </t-descriptions-item>
        <t-descriptions-item label="实际签订日期">
          {{ detail.signedAt ? formatBeijingDate(detail.signedAt) : "待双方签章归档时登记" }}
        </t-descriptions-item>
        <t-descriptions-item label="主要内容摘要" :span="isCompact ? 1 : 2">
          {{ detail.summary }}
        </t-descriptions-item>
        <t-descriptions-item v-if="detail.paymentTermsSummary" label="付款及结算条款" :span="isCompact ? 1 : 2">
          {{ detail.paymentTermsSummary }}
        </t-descriptions-item>
        <t-descriptions-item v-if="detail.advanceAllowed" label="合同预付款约定" :span="isCompact ? 1 : 2">
          上限 {{ detail.advanceLimitCents ? `${centsTextToYuanText(detail.advanceLimitCents)} 元` : "—" }} ·
          {{ detail.advanceTermsSummary }}
        </t-descriptions-item>
      </t-descriptions>

      <div class="ext-section">
        <h3 class="ext-block-title">待审合同草稿文档（{{ detail.draftFiles.length }} 份）</h3>
        <JgInlineFileGallery
          v-if="draftFileGalleryItems.length"
          :items="draftFileGalleryItems"
          preview-reason="在线预览表外/对上合同待审草稿文档"
          download-reason="查阅表外/对上合同待审草稿文档"
        />
        <t-empty v-else description="暂未上传待审草稿文档" />
      </div>

      <div v-if="signedFileGalleryItems.length" class="ext-section">
        <h3 class="ext-block-title">双方签章归档原件（{{ signedFileGalleryItems.length }} 份）</h3>
        <JgInlineFileGallery
          :items="signedFileGalleryItems"
          preview-reason="在线预览表外/对上合同双方签章归档原件"
          download-reason="查阅表外/对上合同双方签章归档原件"
        />
      </div>

      <!-- Inline approval review panel -->
      <div
        v-if="detail.availableActions.includes('review')"
        id="external-contract-inline-approval-panel"
        ref="inlineApprovalSectionRef"
        tabindex="-1"
        class="ext-section ext-inline-approval-wrap"
      >
        <JgInlineApprovalPanel
          ref="inlineApprovalPanelRef"
          :key="applicationId"
          :reset-key="reviewPanelResetKey"
          v-model:comment="reviewComment"
          v-model:self-review-reason="selfReviewReason"
          v-model:confirmation-password="reviewPassword"
          :title="detail.reviewContext.isParallel ? '多人审批处理' : '当前审批处理'"
          :node-label="selectedDuty?.name ?? ''"
          :next-step-hint="detail.reviewContext.isParallel ? '多人审批：选择待办岗位并提交审批结果' : ''"
          :busy="busy"
          :error="reviewError"
          :error-code="reviewErrorCode"
          :extra-validation-error="reviewExtraValidationError"
          comment-placeholder="请填写审批意见"
          :show-approve="true"
          approve-label="同意通过"
          approve-confirm-text="确认同意通过本次表外/对上合同审批？"
          approve-confirm-btn="确认通过"
          :show-return="true"
          return-label="退回申请人修改"
          :show-reject="true"
          reject-label="驳回终止"
          :reject-require-confirm="true"
          reject-confirm-text="驳回终止后本流程立即结束，申请人需重新发起新申请，确认驳回终止？"
          :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
          reject-confirm-btn="确认驳回终止"
          :requires-self-review="isSelectedDutySelfReview"
          @approve="(payload) => handleReview('approve', payload)"
          @return="(payload) => handleReview('return_to_applicant', payload)"
          @reject="(payload) => handleReview('reject', payload)"
          @clear-error="clearReviewError"
        >
          <template #extra>
            <t-form v-if="pendingDuties.length > 0 || requiresOwnerRiskConfirmation" label-align="top">
              <t-form-item v-if="pendingDuties.length > 1" label="选择本次办理的审批岗位" required-mark>
                <t-radio-group v-model="selectedDutyNodeIndex" variant="default-filled">
                  <t-radio-button
                    v-for="duty in pendingDuties"
                    :key="duty.nodeIndex"
                    :value="duty.nodeIndex"
                  >
                    {{ duty.name }}
                  </t-radio-button>
                </t-radio-group>
              </t-form-item>
              <t-form-item v-else-if="pendingDuties.length === 1" label="当前审批岗位">
                <t-space align="center" size="small" break-line>
                  <JgStatusTag :label="pendingDuties[0].name" tone="primary" size="small" />
                  <JgStatusTag v-if="detail.reviewContext.isParallel" label="多人审批" tone="default" size="small" />
                </t-space>
              </t-form-item>

              <t-form-item v-if="requiresOwnerRiskConfirmation">
                <t-checkbox v-model="ownerRiskConfirmed">
                  我已知晓本项目业主主合同风险提示，仍同意通过本次表外合同终审
                </t-checkbox>
              </t-form-item>
            </t-form>
          </template>
        </JgInlineApprovalPanel>
      </div>

      <!-- Comprehensive director seal confirmation (upward only) -->
      <t-card
        v-if="detail.availableActions.includes('confirm_seal')"
        title="综合部线下用章确认（仅对上合同）"
        :bordered="true"
        class="ext-section"
      >
        <p class="ext-hint">请确认我方已完成该对上合同线下盖章后，点击下方按钮放行进入双签归档阶段。</p>
        <t-button theme="primary" @click="sealDialogVisible = true">确认我方用章已完成</t-button>
      </t-card>

      <!-- Contract director archive confirmation -->
      <t-card
        v-if="detail.availableActions.includes('confirm_archive')"
        title="合同部主管归档确认"
        :bordered="true"
        class="ext-section"
      >
        <p class="ext-hint">
          确认归档后，系统将自动把本合同写入正式台账；若为表外合同，将同步把下游合作单位自动入库并按合同类型分类，同时计入项目经营总账。
        </p>
        <t-button theme="primary" @click="archiveConfirmVisible = true">确认归档生效</t-button>
      </t-card>

      <!-- Upload mutually signed archive scan (inline quick entry -> opens unified modal) -->
      <t-card
        v-if="detail.availableActions.includes('upload_signed_archive')"
        :title="
          detail.status === 'pending_archive_confirm' && detail.availableActions.includes('confirm_archive')
            ? '补充或重新上传双方签章原件（次级操作）'
            : '上传双方签章合同原件'
        "
        :bordered="true"
        class="ext-section"
      >
        <p class="ext-hint">
          支持上传多份 PDF 或清晰图片（JPG / PNG / WEBP），可调整页序后提交合同部主管归档生效。
          <template v-if="signedUploadedFiles.length">
            当前已选 {{ signedUploadedFiles.length }} 份原件。
          </template>
        </p>
        <t-button
          :theme="
            detail.status === 'pending_archive_confirm' && detail.availableActions.includes('confirm_archive')
              ? 'default'
              : 'primary'
          "
          :variant="
            detail.status === 'pending_archive_confirm' && detail.availableActions.includes('confirm_archive')
              ? 'outline'
              : 'base'
          "
          :loading="busy"
          @click="signedArchiveModalVisible = true"
        >
          {{
            detail.status === 'pending_archive_confirm' && detail.availableActions.includes('confirm_archive')
              ? '补充或重新上传双签原件'
              : '上传双方签章原件'
          }}
        </t-button>
      </t-card>

      <!-- Unified end-to-end approval & post-approval progress flowchart -->
      <div class="ext-section">
        <ApprovalProgressPanel
          business-type="external_contract_application"
          :business-id="detail.id"
          post-approval-business-type="external_contract_post_approval"
          :post-approval-preset="detail.applicationType === 'upward' ? 'upward' : 'outside'"
          :refresh-key="`${detail.id}:${detail.status}:${detail.approvalInstance?.id ?? ''}:${detail.approvalInstance?.actionLogs?.length ?? 0}:${detail.sealConfirmedAt ?? ''}:${detail.archiveConfirmedAt ?? ''}:${detail.signedFiles.length}`"
          @loaded="handleExternalApprovalFlowLoaded"
        />
      </div>
    </t-card>
    </JgResultState>

    <t-dialog
      attach="body"
      v-model:visible="withdrawDialogVisible"
      header="确认撤回合同审批？"
      width="min(92vw, 520px)"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: busy }"
      :cancel-btn="{ content: '继续审批', disabled: busy }"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!busy"
      data-testid="ext-detail-withdraw-dialog"
      @confirm="handleWithdraw"
      @cancel="closeWithdrawDialog"
      @close="closeWithdrawDialog"
    >
      <div class="ext-withdraw-dialog-body">
        <p>撤回后当前审批将终止并退回草稿状态，可修改后重新提交审批（原因选填，免密码）。</p>
        <t-textarea
          v-model="withdrawReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :maxlength="500"
          placeholder="填写撤回原因（选填，例如：合同条款或主体需调整）"
          aria-label="撤回原因"
        />
        <t-alert
          v-if="withdrawDialogError"
          theme="error"
          :message="withdrawDialogError"
        />
      </div>
    </t-dialog>

    <SensitiveActionDialog
      v-model="abandonDialogVisible"
      title="确认放弃合同审批申请"
      description="放弃后本申请将终结作废，不可再继续提交审批或归档生效。请填写明确的放弃原因。"
      :facts="baseContractFacts"
      confirm-text="确认放弃申请"
      confirm-theme="danger"
      require-reason
      reason-label="放弃原因"
      :loading="busy"
      :error="abandonDialogError"
      @confirm="handleAbandon"
      @cancel="abandonDialogError = ''"
    />

    <SensitiveActionDialog
      v-model="directArchiveDialogVisible"
      title="确认上传并立即归档生效"
      description="确认后将把双方签章原件立即归档生效并写入正式合同台账，且计入项目经营总账。请输入当前登录密码确认。"
      :facts="directArchiveFacts"
      confirm-text="确认归档生效"
      confirm-theme="primary"
      require-password
      :loading="busy"
      :error="directArchiveDialogError"
      @confirm="confirmDirectSignedArchive"
      @cancel="directArchiveDialogError = ''"
    />

    <t-dialog
      attach="body"
      v-model:visible="signedArchiveModalVisible"
      header="上传双方签章合同原件"
      width="min(680px, 94vw)"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <t-form
        v-if="detail?.availableActions.includes('upload_signed_archive')"
        label-align="top"
      >
        <div class="ext-grid-2">
          <t-form-item label="实际签订日期" required-mark>
            <t-date-picker v-model="signedAt" value-type="YYYY-MM-DD" />
          </t-form-item>
          <t-form-item label="纸面合同编号（选填，留空则沿用审批单号）">
            <t-input v-model="archivePaperNumber" placeholder="例如：HT-2026-088" />
          </t-form-item>
        </div>

        <t-form-item label="双方签章原件（支持多份 PDF / JPG / PNG / WEBP，须独立上传，不能直接复用草稿文件）" required-mark>
          <t-upload
            v-model="pendingSignedUploads"
            theme="file-input"
            :auto-upload="false"
            multiple
            :accept="CONTRACT_SIGNED_SCAN_ACCEPT"
            :disabled="uploadingSigned || busy"
            :placeholder="uploadingSigned ? '正在上传...' : '选择并上传双方签章原件（PDF 或图片）'"
            @change="handleSignedFileChange"
          />
          <div v-if="signedUploadedFiles.length" class="ext-file-list ext-mt">
            <div v-for="(file, index) in signedUploadedFiles" :key="file.id" class="ext-file-row">
              <div class="ext-file-name">
                <JgStatusTag
                  size="small"
                  :tone="isContractSignedScanImageFile({ name: file.originalName }) ? 'success' : 'primary'"
                  :label="isContractSignedScanImageFile({ name: file.originalName }) ? '图片' : 'PDF'"
                />
                <span>{{ file.originalName }}</span>
              </div>
              <div class="ext-file-actions">
                <t-button
                  size="small"
                  variant="text"
                  :disabled="busy || index === 0"
                  @click="moveSignedUploadedFile(index, -1)"
                >
                  上移
                </t-button>
                <t-button
                  size="small"
                  variant="text"
                  :disabled="busy || index === signedUploadedFiles.length - 1"
                  @click="moveSignedUploadedFile(index, 1)"
                >
                  下移
                </t-button>
                <t-popconfirm
                  content="确定移除该签章原件扫描件吗？"
                  confirm-btn="确认移除"
                  cancel-btn="取消"
                  theme="danger"
                  @confirm="signedUploadedFiles = signedUploadedFiles.filter((f) => f.id !== file.id)"
                >
                  <t-button
                    size="small"
                    variant="text"
                    theme="danger"
                  >
                    移除
                  </t-button>
                </t-popconfirm>
              </div>
            </div>
          </div>
        </t-form-item>

        <div
          v-if="
            detail.canDirectArchiveConfirm ||
            detail.availableActions.includes('confirm_archive')
          "
          class="ext-mb"
        >
          <t-checkbox v-model="confirmImmediately">
            我是合同部主管，上传后同时确认归档生效（点击提交后在确认弹窗中输入密码）
          </t-checkbox>
          <div v-if="confirmImmediately" class="ext-mt">
            <t-form-item label="自录自认说明（选填）">
              <t-input v-model="archiveSelfConfirmReason" placeholder="例如：主管亲自核对双签原件" />
            </t-form-item>
          </div>
        </div>

        <div class="ext-dialog-footer">
          <t-button variant="outline" :disabled="busy" @click="signedArchiveModalVisible = false">
            取消
          </t-button>
          <t-button theme="primary" :loading="busy" :disabled="uploadingSigned" @click="handleSubmitSignedArchive">
            {{ confirmImmediately ? "上传并立即归档生效" : "提交双签原件等待主管确认" }}
          </t-button>
        </div>
      </t-form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="sealDialogVisible"
      header="确认对上合同我方用章完成"
      :confirm-btn="{ content: '确认完成', loading: busy }"
      @confirm="handleConfirmSeal"
      @cancel="closeSealDialog"
      @close="closeSealDialog"
    >
      <t-form label-align="top">
        <t-form-item label="当前登录密码" required-mark>
          <t-input v-model="sealPassword" type="password" placeholder="请输入登录密码" />
        </t-form-item>
        <t-form-item label="用章备注（选填）">
          <t-input v-model="sealComment" placeholder="例如：已加盖公章及骑缝章" />
        </t-form-item>
      </t-form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="archiveConfirmVisible"
      header="确认双方签章原件归档生效"
      :confirm-btn="{ content: '确认归档生效', loading: busy }"
      @confirm="handleConfirmArchive"
      @cancel="closeArchiveConfirmDialog"
      @close="closeArchiveConfirmDialog"
    >
      <t-form label-align="top">
        <t-form-item label="最终纸面合同编号（选填）">
          <t-input v-model="confirmArchivePaperNumber" placeholder="留空则沿用原编号" />
        </t-form-item>
        <t-form-item label="当前登录密码" required-mark>
          <t-input v-model="confirmArchivePassword" type="password" placeholder="请输入登录密码" />
        </t-form-item>
        <t-form-item label="主管自认说明（如由本人上传时填写）">
          <t-input v-model="confirmArchiveSelfReason" placeholder="选填" />
        </t-form-item>
      </t-form>
    </t-dialog>

    <JgMobileStickyActionBar
      :visible="canReviewCurrent"
      :hidden-by-target="inlineApprovalInView"
      :summary-label="mobileStickySummaryLabel"
      primary-label="去审批通过"
      secondary-label="去退回/驳回"
      :primary-loading="busy"
      :secondary-loading="busy"
      @primary="scrollToApprovalPanel"
      @secondary="scrollToApprovalPanel"
    />
  </section>
</template>

<style scoped>
.ext-detail-page, .ext-withdraw-dialog-body { display: flex; flex-direction: column; gap: var(--jg-space-md); }
.ext-section { margin-top: var(--jg-space-lg); }
.ext-inline-approval-wrap { min-width: 0; outline: none; scroll-margin-top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset) + var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }
.ext-block-title { margin: 0 0 var(--jg-space-sm); font-size: var(--jg-font-size-section-title); }
.ext-file-list { display: flex; flex-direction: column; gap: var(--jg-space-xs); }
.ext-file-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--jg-space-sm); padding: var(--jg-space-xs) var(--jg-space-sm); background: var(--jg-color-bg-panel); border-radius: var(--jg-radius-control); }
.ext-file-name { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.ext-file-actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs); }
.ext-dialog-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); padding-top: var(--jg-space-sm); border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.ext-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: var(--jg-space-md); }
.ext-hint { margin: 0 0 var(--jg-space-sm); color: var(--jg-color-text-secondary); }
.ext-mt { margin-top: var(--jg-space-sm); }
.ext-mb { margin-bottom: var(--jg-space-sm); }
@media (max-width: 767px) {
  .ext-inline-approval-wrap { scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }
  .ext-grid-2 { grid-template-columns: minmax(0, 1fr); }
  .ext-detail-page :deep(.t-radio-group--filled) { display: flex; flex-direction: column; align-items: stretch; width: 100%; height: auto; gap: var(--jg-space-xs); }
  .ext-detail-page :deep(.t-radio-group--filled .t-radio-group__bg-block) { display: none; }
  .ext-detail-page :deep(.t-radio-group--filled .t-radio-button) { width: 100%; height: auto; min-height: var(--jg-layout-control-min-height); padding-block: var(--jg-space-xs); white-space: normal; line-height: var(--jg-line-height-body); justify-content: flex-start; text-align: left; }
  .ext-detail-page :deep(.t-radio-group--filled .t-radio-button__label) { white-space: normal; overflow-wrap: anywhere; }
  .ext-detail-page :deep(.t-radio-group--filled .t-radio-button.t-is-checked) { background: var(--jg-color-bg-panel); color: var(--jg-color-brand); border-radius: var(--jg-radius-control); box-shadow: var(--jg-shadow-segment-thumb); }
}
</style>
