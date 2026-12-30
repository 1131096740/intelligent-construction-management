<script setup lang="ts">
import { useAuthStore } from "../../auth/auth.store";
import {
  isFinanceAccountantOnly,
  resolveEffectiveRoleKeys
} from "../../lib/payment-execution-role";
import { businessAmountToPaymentCents, calculateBusinessLineAmount } from "@jiangkong/shared-domain";
import { formatCentsDisplay, formatYuanDisplay, sumDecimalYuanTexts } from "../../lib/money";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import {buildApprovalSelfReviewPayload} from "../../components/approval-self-review.config";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import { registerApprovalDraftHandler } from "../../lib/use-unsaved-changes-guard";
import {
  useContinuousApprovalStore,
  type ContinuousApprovalCompletionContext
} from "../../stores/continuous-approval.store";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import { toastWarning } from "../../lib/feedback-toast";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import type { BusinessSummaryTone } from "../../components/business-status-summary.config";
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch
} from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import { createDebouncedRecoverySaver } from "../../lib/local-recovery-storage";
import { resolveInlineApprovalReturnDecision } from "../../lib/approval-return-decision";
import {
  abandonSpotProcurementDraft,
  closeSpotProcurement,
  confirmSpotProcurementAbnormalTermination,
  createSpotProcurementVersion,
  executeSpotProcurementReviewAction,
  executeSpotProcurementWithdrawalAction,
  fetchSpotProcurementDetail,
  fetchSpotProcurementApplicationDefinitions,
  fetchSpotProcurementCreateProjectOptions,
  prepareSpotProcurementReviewAction,
  prepareSpotProcurementWithdrawalAction,
  rejectSpotProcurementAbnormalTermination,
  requestSpotProcurementAbnormalTermination,
  recreateSpotProcurementPaymentDraft,
  submitSpotProcurement,
  uploadSpotProcurementCloseFile,
  uploadSpotProcurementDraftFile,
  updateSpotProcurementDraft,
  voidSpotProcurement,
  withdrawSpotProcurementAbnormalTermination,
  type PrepareSpotProcurementReviewActionResult,
  type PrepareSpotProcurementWithdrawalActionResult,
  type SpotProcurementCreateProjectOptionReadModel,
  type SpotProcurementReviewActionContext,
  type SpotProcurementReviewActionDecision,
  type SpotProcurementSettlementSummary,
  type SpotProcurementWithdrawalActionContext,
  type SpotProcurementDetailReadModel
} from "../../api/spot-procurement.api";
import {
  downloadApprovalForm,
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import EvidenceFileCards from "../../components/EvidenceFileCards.vue";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { statusSemanticToTone } from "../../components/jg-status-tag.config";
import MergedReimbursementNoticeCard from "../../components/MergedReimbursementNoticeCard.vue";
import {
  SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY,
  SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY,
  spotProcurementQuotationFileError,
  spotProcurementReferencePhotoFileError
} from "../../components/file-upload-policy.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { ProcurementLineDraft } from "./components/ProcurementLineEditor.vue";
const ProcurementLineEditor = defineAsyncComponent(() => import("./components/ProcurementLineEditor.vue"));
import {
  activeSpotProcurementAttachmentIds,
  retainedSpotProcurementAttachments
} from "./spot-procurement-attachments";
import {
  paymentTaskRoute,
  resolveSpotPaymentMerchantPayeeDisplay,
  spotPaymentStatusSemantic,
  spotPaymentTaskPresentation
} from "./spot-payment-workbench.config";

type ActionKind =
  | "withdraw"
  | "close"
  | "void"
  | "download";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const progressReloadNonce = ref(0);

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifySpotProcurementContinuousApprovalCompleted(
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      businessType: "spot_procurement_version",
      businessId: procurementId.value,
      routeFullPath: route.fullPath,
      ...context
    },
    { userId: auth.user?.id }
  );
}

async function checkSpotProcurementStolenError(
  error: unknown,
  fallbackMessage: string,
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    businessType: "spot_procurement_version",
    businessId: procurementId.value,
    routeFullPath: route.fullPath,
    ...context
  });
}
const spotProcurementCapability = ref<SpotProcurementDetailReadModel | null>(null);
const detail = ref<SpotProcurementDetailReadModel | null>(null);
const loading = ref(false);
const actionBusy = ref(false);
const loadError = ref("");
const actionMessage = ref("");
const actionState = ref<"success" | "error">("success");
const activeTab = ref("overview");
const directPaymentVisible = ref(false);
const detailTabs = computed(() => [
  { value: "overview", label: "采购申请" },
  { value: "payments", label: "关联付款与报销" }
]);
const editVisible = ref(false);
const editMode = ref<"draft" | "version">("draft");
const editError = ref("");
const editSaveStatus = ref("");
const editSaveBlocked = ref(false);
const editEditorPending = ref(false);
const editEditorBuffered = ref(false);
const editCloseConfirm = ref(false);
const editGridSession = ref(0);
const editLineEditorRef = ref<{ commitActiveEdit?: () => Promise<void> }>();
function cleanDepartmentDisplay(value?: string | null): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "未分配部门" || trimmed === "未分配") return "—";
  return trimmed;
}
interface EditSession {procurementId: string; versionId: string; routeGeneration: number}
const editSession = ref<EditSession | null>(null);
function editSessionCurrent(session: EditSession | null) {
  return Boolean(session && editSession.value === session && reviewComponentActive &&
    detailRouteGeneration === session.routeGeneration && procurementId.value === session.procurementId &&
    detail.value?.procurement.id === session.procurementId && detail.value.currentVersion.id === session.versionId);
}
const hasUnsavedEdit = computed(() => editSignature() !== savedEditSignature.value || editEditorBuffered.value);
function editEditorInput(state: {pending: boolean; edited: boolean}) {
  editEditorPending.value = state.pending;
  editEditorBuffered.value = state.pending && (editEditorBuffered.value || state.edited);
  if (editEditorBuffered.value) {
    editAutosaveSaver.cancel();
    editSaveStatus.value = "当前单元格尚未确认，请按Tab或Enter后保存";
  } else queueEditSave();
}
function closeEdit() {
  if (actionBusy.value) return;
  editAutosaveSaver.cancel();
  if (hasUnsavedEdit.value) editCloseConfirm.value = true;
  else discardEdit();
}
function cleanupUncommittedEditAttachments() {
  for (const item of [...editQuotationFiles.value, ...editReferencePhotoFiles.value]) {
    if (item.uploadedInSession && item.fileId) {
      item.uploadedInSession = false;
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}
function discardEdit() {
  editProjectSwitchRequestId += 1;
  editAutosaveSaver.cancel();
  cleanupUncommittedEditAttachments();
  uploadedEditFiles = new WeakMap();
  editQuotationFiles.value = [];
  editReferencePhotoFiles.value = [];
  editCloseConfirm.value = false;
  editVisible.value = false;
  editSession.value = null;
  editEditorPending.value = false;
  editEditorBuffered.value = false;
}
function keepEdit() {editCloseConfirm.value = false; queueEditSave();}
function beforeEditUnload(event: BeforeUnloadEvent) {
  if (editVisible.value && hasUnsavedEdit.value) {event.preventDefault(); event.returnValue = "";}
}
function guardEditNavigation() {
  if (!editVisible.value || !hasUnsavedEdit.value) return true;
  editError.value = "当前填写尚未保存，请先确认单元格并保存，或关闭填写窗口后再离开";
  return false;
}
onBeforeRouteLeave(guardEditNavigation);
onBeforeRouteUpdate(guardEditNavigation);
const confirmedEditSave = ref<{versionId: string; draftRevision: number} | null>(null);
const serverDraftCheck = ref("");
const editAutosaveSaver = createDebouncedRecoverySaver(() => {
  if (!actionBusy.value && editVisible.value) {
    void saveDraft(true);
    return true;
  }
  return false;
}, 800);
const savedEditSignature = ref("");
let uploadedEditFiles = new WeakMap<File, string>();
function buildEditSignature(
  formState: typeof editForm,
  retainedIds: readonly string[],
  quotationCount: number,
  photoCount: number
) {
  return JSON.stringify({
    form: formState,
    retainedAttachmentFileIds: [...retainedIds].sort(),
    pendingQuotationCount: quotationCount,
    pendingPhotoCount: photoCount
  });
}
const editSignature = () =>
  buildEditSignature(
    editForm,
    retainedAttachmentFileIds.value,
    editQuotationFiles.value.length,
    editReferencePhotoFiles.value.length
  );
function queueEditSave() {
  editAutosaveSaver.cancel();
  if (!editSessionCurrent(editSession.value) || editEditorBuffered.value || editCloseConfirm.value || !editVisible.value || editMode.value !== "draft" || detail.value?.currentVersion.requestProtocolVersion !== 2 || editSaveBlocked.value || editSignature() === savedEditSignature.value) return;
  editSaveStatus.value = "有待保存修改";
  editAutosaveSaver.schedule();
}
async function checkServerDraft() {
  const current = detail.value;
  const session = editSession.value;
  if (!current || !editSessionCurrent(session)) return;
  try {
    const fresh = await fetchSpotProcurementDetail(current.procurement.id);
    if (!editSessionCurrent(session)) return;
    serverDraftCheck.value = `服务器当前材料：${fresh.lines.map(line => line.materialName).join("；")}。本页填写仍保留，请核对后再重新打开草稿，当前不会自动覆盖。`;
  } catch (error) {
    if (editSessionCurrent(session)) serverDraftCheck.value = formatUnknownApiError(error, "暂未读到服务器内容，请保留当前页面稍后核对");
  }
}

const editQuotationFiles = ref<JgUploaderFileItem[]>([]);
const editReferencePhotoFiles = ref<JgUploaderFileItem[]>([]);
const retainedAttachmentFileIds = ref<string[]>([]);
const activeEditAttachments = computed(() =>
  (detail.value?.attachments ?? []).filter((file) => file.status === "active")
);
const inactiveEditAttachments = computed(() =>
  (detail.value?.attachments ?? []).filter((file) => file.status !== 'active')
);
const retainedAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  activeEditAttachments.value
    .filter((file) => retainedAttachmentFileIds.value.includes(file.fileId))
    .map((file) => ({
      id: file.fileId,
      fileId: file.fileId,
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      tags: file.purpose ? [{ label: file.purpose }] : undefined,
      metaItems: file.statusLabel ? [file.statusLabel] : undefined,
      canDownload: file.canDownload,
      disabledReason: file.disabledReason,
      canRemove: !actionBusy.value
    }))
);
const removedActiveAttachmentCount = computed(
  () =>
    activeEditAttachments.value.filter(
      (file) => !retainedAttachmentFileIds.value.includes(file.fileId)
    ).length
);
function removeRetainedAttachment(fileId: string) {
  if (actionBusy.value) return;
  retainedAttachmentFileIds.value = retainedAttachmentFileIds.value.filter(
    (id) => id !== fileId
  );
  queueEditSave();
}
function restoreRetainedAttachments() {
  if (actionBusy.value) return;
  retainedAttachmentFileIds.value = activeSpotProcurementAttachmentIds(
    detail.value?.attachments ?? []
  );
  queueEditSave();
}
async function uploadEditQuotationFile(file: File) {
  const current = detail.value;
  if (!current) throw new Error("采购详情尚未读取完成");
  const validationError = spotProcurementQuotationFileError(file);
  if (validationError) throw new Error(validationError);
  const uploaded = await uploadSpotProcurementDraftFileWithCapability(
    current.procurement.id,
    file
  );
  uploadedEditFiles.set(file, uploaded.id);
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}
async function uploadEditReferencePhotoFile(file: File) {
  const current = detail.value;
  if (!current) throw new Error("采购详情尚未读取完成");
  const validationError = spotProcurementReferencePhotoFileError(file);
  if (validationError) throw new Error(validationError);
  const uploaded = await uploadSpotProcurementDraftFileWithCapability(
    current.procurement.id,
    file
  );
  uploadedEditFiles.set(file, uploaded.id);
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}
const editProjectOptions = ref<SpotProcurementCreateProjectOptionReadModel[]>([]);
const editProjectSwitchVisible = ref(false);
const pendingEditProjectId = ref("");
const editForm = reactive({
  projectId: "",
  applicationDepartment: "",
  applicationName: "",
  requestedArrivalAt: "",
  estimatedTotalAmount: "",
  reason: "",
  note: "",
  changeReason: "",
  lines: [] as ProcurementLineDraft[]
});
const canEditProjectInDraft = computed(
  () =>
    editMode.value === "draft" &&
    !(detail.value?.versions ?? []).some((version) => version.status === "approved")
);
const editProjectSelectOptions = computed(() => {
  const map = new Map<string, { label: string; value: string }>();
  const currentProject = detail.value?.procurement.project;
  if (currentProject) {
    map.set(currentProject.id, {
      label: `${currentProject.code} · ${currentProject.name}`,
      value: currentProject.id
    });
  }
  for (const project of editProjectOptions.value) {
    map.set(project.id, {
      label: `${project.code} · ${project.name}`,
      value: project.id
    });
  }
  return Array.from(map.values());
});
function handleEditProjectSelectChange(rawNextProjectId: unknown) {
  const nextProjectId = typeof rawNextProjectId === "string" ? rawNextProjectId : "";
  if (!nextProjectId || nextProjectId === editForm.projectId) return;
  pendingEditProjectId.value = nextProjectId;
  editProjectSwitchVisible.value = true;
}
function cancelEditProjectSwitch() {
  editProjectSwitchVisible.value = false;
  pendingEditProjectId.value = "";
}
let editProjectSwitchRequestId = 0;
function readStructuredErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}
async function confirmEditProjectSwitch() {
  const nextProjectId = pendingEditProjectId.value;
  editProjectSwitchVisible.value = false;
  pendingEditProjectId.value = "";
  if (!nextProjectId || nextProjectId === editForm.projectId) return;
  const session = editSession.value;
  if (!editVisible.value || !editSessionCurrent(session)) return;
  editAutosaveSaver.cancel();
  const requestId = ++editProjectSwitchRequestId;
  try {
    await fetchSpotProcurementApplicationDefinitions(nextProjectId);
    if (
      requestId !== editProjectSwitchRequestId ||
      !editVisible.value ||
      !editSessionCurrent(session)
    ) {
      return;
    }
    editError.value = "";
    editForm.projectId = nextProjectId;
  } catch (error) {
    if (
      requestId !== editProjectSwitchRequestId ||
      !editVisible.value ||
      !editSessionCurrent(session)
    ) {
      return;
    }
    editError.value = formatUnknownApiError(error, "读取目标项目采购配置失败，请核对权限后重试");
  }
}
watch(editForm, queueEditSave, {deep: true, flush: "post"});
const confirmation = reactive({
  visible: false,
  kind: "withdraw" as ActionKind,
  procurementId: "",
  title: "",
  description: "",
  confirmText: "确认",
  confirmTheme: "primary" as "primary" | "danger",
  requireReason: false,
  requirePassword: false,
  reasonLabel: "操作原因",
  error: "",
  errorCode: null as string | null
});
const reviewConfirmation = reactive({
  dialogGeneration: -1,
  procurementId: "",
  expectedVersionId: "",
  expectedApprovalInstanceId: "",
  expectedNodeIndex: -1
});
const withdrawalConfirmation = reactive({
  dialogGeneration: -1,
  procurementId: "",
  expectedVersionId: "",
  expectedApprovalInstanceId: "",
  expectedNodeIndex: -1
});
const abnormalTerminationRequestVisible = ref(false);
const abnormalTerminationRequestError = ref("");
const abnormalTerminationRequestErrorCode = ref<string | null>(null);
const abnormalTerminationRequestProcurementId = ref("");
const abnormalTerminationConfirmVisible = ref(false);
const abnormalTerminationConfirmError = ref("");
const abnormalTerminationConfirmErrorCode = ref<string | null>(null);
const abnormalTerminationConfirmProcurementId = ref("");
const abnormalTerminationRejectVisible = ref(false);
const abnormalTerminationRejectError = ref("");
const abnormalTerminationRejectErrorCode = ref<string | null>(null);
const abnormalTerminationRejectProcurementId = ref("");
const abnormalTerminationWithdrawVisible = ref(false);
const abnormalTerminationWithdrawError = ref("");
const abnormalTerminationWithdrawErrorCode = ref<string | null>(null);
const abnormalTerminationWithdrawProcurementId = ref("");
let detailRouteGeneration = 0;
let detailLoadRequestId = 0;
let submitOperationId = 0;
let detailEpoch = 0;
let reviewDialogGeneration = 0;
let reviewOperationSequence = 0;
let reviewBusyOwnerId = 0;
let reviewComponentActive = true;
const reviewOwnerScope = globalThis.crypto.randomUUID();
let withdrawalDialogGeneration = 0;
let withdrawalOperationSequence = 0;
let withdrawalBusyOwnerId = 0;
let withdrawalComponentActive = true;
const withdrawalOwnerScope = globalThis.crypto.randomUUID();

type AbnormalTerminationActionContext = {
  procurementId: string;
  routeGeneration: number;
};
type SubmitActionContext = {
  coordinates?: {expectedVersionId: string; expectedDraftRevision?: number};
  procurementId: string;
  routeGeneration: number;
  operationId: number;
};

const procurementId = computed(() =>
  typeof route.params.procurementId === "string" ? route.params.procurementId : ""
);
const primaryAction = computed(() => {
  const action = detail.value?.availableActions.find(
    (candidate) => candidate.key === detail.value?.primaryAction
  );
  if (
    action?.key === "withdraw_approval" &&
    (detail.value?.procurement.form !== "real_application" ||
      spotProcurementCapability.value?.procurement.form !==
        "real_application")
  ) {
    return undefined;
  }
  return action;
});
const submitApprovalAction = computed(() =>
  spotProcurementCapability.value?.procurement.id === procurementId.value
    ? spotProcurementCapability.value.availableActions.find(
        (action) => action.key === "submit_approval"
      ) ?? null
    : null
);
function reviewApprovalActionEnabled(key: "review_approval") {
  return Boolean(
    spotProcurementCapability.value?.availableActions.some(
      (action) => action.key === key && action.enabled
    )
  );
}
function withdrawalApprovalActionEnabled(
  key: "withdraw_approval"
) {
  return Boolean(
    spotProcurementCapability.value?.procurement.form ===
      "real_application" &&
      spotProcurementCapability.value.availableActions.some(
        (action) => action.key === key && action.enabled
      )
  );
}
const reviewApprovalEnabled = computed(() =>
  spotProcurementCapability.value?.procurement.id ===
    procurementId.value &&
  spotProcurementCapability.value.currentVersion.id ===
    spotProcurementCapability.value.reviewApprovalContext
      ?.expectedVersionId &&
  Boolean(
    spotProcurementCapability.value.reviewApprovalContext
      ?.expectedApprovalInstanceId
  ) &&
  Number.isInteger(
    spotProcurementCapability.value.reviewApprovalContext
      ?.expectedNodeIndex
  ) &&
  (spotProcurementCapability.value.reviewApprovalContext
    ?.expectedNodeIndex ?? -1) >= 0 &&
  reviewApprovalActionEnabled("review_approval")
);
const withdrawalApprovalEnabled = computed(() =>
  spotProcurementCapability.value?.procurement.form ===
    "real_application" &&
  spotProcurementCapability.value.procurement.id ===
    procurementId.value &&
  spotProcurementCapability.value.currentVersion.id ===
    spotProcurementCapability.value.withdrawApprovalContext
      ?.expectedVersionId &&
  Boolean(
    spotProcurementCapability.value.withdrawApprovalContext
      ?.expectedApprovalInstanceId
  ) &&
  Number.isInteger(
    spotProcurementCapability.value.withdrawApprovalContext
      ?.expectedNodeIndex
  ) &&
  (spotProcurementCapability.value.withdrawApprovalContext
    ?.expectedNodeIndex ?? -1) >= 0 &&
  withdrawalApprovalActionEnabled("withdraw_approval")
);
const linkedPayment = computed(() => {
  const paymentId = detail.value?.procurement.payment?.paymentId;
  if (!paymentId) return null;
  return detail.value?.payments.find((payment) => payment.id === paymentId) ?? null;
});
const linkedPaymentActionLabel = computed(() => {
  const payment = linkedPayment.value;
  if (!payment) return "";
  return paymentActionLabel(payment);
});
const abnormalTerminationRequestAction = computed(() =>
  spotProcurementCapability.value?.procurement.id ===
  abnormalTerminationRequestProcurementId.value
    ? spotProcurementCapability.value.availableActions.find(
        (action) => action.key === "request_abnormal_termination"
      ) ?? null
    : null
);
const abnormalTerminationConfirmAction = computed(() =>
  spotProcurementCapability.value?.procurement.id ===
  abnormalTerminationConfirmProcurementId.value
    ? spotProcurementCapability.value.availableActions.find(
        (action) => action.key === "confirm_abnormal_termination"
      ) ?? null
    : null
);
const abnormalTerminationRejectAction = computed(() =>
  spotProcurementCapability.value?.procurement.id ===
  abnormalTerminationRejectProcurementId.value
    ? spotProcurementCapability.value.availableActions.find(
        (action) => action.key === "reject_abnormal_termination"
      ) ?? null
    : null
);
const abnormalTerminationWithdrawAction = computed(() =>
  spotProcurementCapability.value?.procurement.id ===
  abnormalTerminationWithdrawProcurementId.value
    ? spotProcurementCapability.value.availableActions.find(
        (action) => action.key === "withdraw_abnormal_termination"
      ) ?? null
    : null
);
const abnormalTerminationConfirmDescription = computed(() => {
  const reason = detail.value?.abnormalTermination?.reason;
  return reason
    ? `确认后采购将异常终止，已形成事实继续保留。发起原因：${reason}`
    : "确认后采购将异常终止，已形成的付款、收货与审计事实继续保留。";
});
const draftLifecycleDialogVisible = ref(false);
const draftLifecycleAction = ref<"delete_pristine_draft" | "abandon_application" | null>(null);
const draftLifecycleError = ref("");
const draftLifecycleErrorCode = ref<string | null>(null);
const draftLifecycleFacts = computed(() => [
  { label: "申请单号", value: detail.value?.procurement.code ?? "—" },
  { label: "采购事由", value: detail.value?.currentVersion.reason ?? "零星采购申请" },
  { label: "最后保存时间", value: dateTime(detail.value?.procurement.updatedAt) }
]);
function openDraftLifecycleDialog(action: "delete_pristine_draft" | "abandon_application") {
  draftLifecycleAction.value = action;
  draftLifecycleError.value = "";
  draftLifecycleErrorCode.value = null;
  draftLifecycleDialogVisible.value = true;
}
function closeDraftLifecycleDialog() {
  draftLifecycleDialogVisible.value = false;
  draftLifecycleAction.value = null;
  draftLifecycleError.value = "";
  draftLifecycleErrorCode.value = null;
}
const materialFields = computed(() => [
  { colKey: "specification", title: "型号", width: 160 },
  { colKey: "unit", title: "单位", width: 90 },
  { colKey: "quantity", title: "数量", width: 120, align: "right" as const },
  ...(detail.value?.currentVersion.requestProtocolVersion === 2 ? [
    { colKey: "estimatedUnitPrice", title: "预计单价（元）", width: 140, align: "right" as const },
    { colKey: "estimatedAmount", title: "预计金额（元）", width: 140, align: "right" as const }
  ] as const : []),
  { colKey: "note", title: "备注", width: 180 }
] as const);
const materialColumns = computed(() => [
  { colKey: "sortOrder", title: "序号", width: 70 },
  { colKey: "materialName", title: "名称", width: 180 },
  ...materialFields.value.map((field) => ({ ...field }))
]);

function resolveLineEstimatedAmountText(line: SpotProcurementDetailReadModel["lines"][number]): string | null {
  if (line.estimatedAmount && line.estimatedAmount.trim()) {
    return line.estimatedAmount.trim();
  }
  try {
    return calculateBusinessLineAmount(line.quantity ?? null, line.estimatedUnitPrice ?? null);
  } catch {
    return null;
  }
}

function formatSpotLineFieldCell(
  line: SpotProcurementDetailReadModel["lines"][number],
  colKey: "specification" | "unit" | "quantity" | "estimatedUnitPrice" | "estimatedAmount" | "note"
): string {
  if (colKey === "estimatedAmount") {
    const resolved = resolveLineEstimatedAmountText(line);
    return resolved ? formatYuanDisplay(resolved) : "—";
  }
  if (colKey === "estimatedUnitPrice") {
    const raw = line.estimatedUnitPrice?.trim();
    return raw ? formatYuanDisplay(raw) : "—";
  }
  const value = line[colKey];
  if (value === null || value === undefined || String(value).trim() === "") return "—";
  return String(value);
}

const spotLinesEstimatedSummary = computed(() => {
  const lines = detail.value?.lines ?? [];
  const lineAmounts = lines.map((line) => resolveLineEstimatedAmountText(line));
  const pricedCount = lineAmounts.filter((item): item is string => Boolean(item)).length;
  const totalYuan = sumDecimalYuanTexts(lineAmounts);
  const label = pricedCount > 0 && pricedCount < lines.length
    ? `已核价 ${pricedCount}/${lines.length} 项小计`
    : "预计金额合计";
  return {
    itemCount: lines.length,
    pricedCount,
    totalYuan,
    label,
    totalDisplay: totalYuan ? formatYuanDisplay(totalYuan) : "待采购核价"
  };
});

const spotEffectiveEstimatedTotalDisplay = computed(() => {
  const current = detail.value;
  if (!current) return "待确定";
  const explicit = current.currentVersion.estimatedTotalAmount?.trim();
  if (explicit) return formatYuanDisplay(explicit);
  if (spotLinesEstimatedSummary.value.totalYuan) {
    return formatYuanDisplay(spotLinesEstimatedSummary.value.totalYuan);
  }
  return "待采购核价";
});

function parseSafeCents(value?: string | null): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

const spotLinkedClaimStatusMap: Record<string, string> = {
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
  withdrawn: "已放弃",
  returned: "已退回"
};

function spotLinkedClaimStatusLabel(status: string): string {
  return spotLinkedClaimStatusMap[status] ?? formatLedgerStatusToken(status, "处理中");
}

function spotLinkedClaimStatusTone(status: string): "default" | "primary" | "warning" | "danger" | "success" {
  if (["paid", "disbursed", "offset_completed"].includes(status)) return "success";
  if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(status)) return "primary";
  if (["rejected", "returned"].includes(status)) return "danger";
  if (["voided", "withdrawn"].includes(status)) return "warning";
  return "default";
}

function spotPaymentRowAmountCents(
  payment: SpotProcurementDetailReadModel["payments"][number]
): string | null {
  const raw =
    payment.approvalAmountCents ??
    payment.companyPaymentAmountCents ??
    payment.settlementAmountCents;
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  return trimmed === "" ? null : trimmed;
}

function spotPaymentRowAmountDisplay(
  payment: SpotProcurementDetailReadModel["payments"][number]
): string {
  const cents = spotPaymentRowAmountCents(payment);
  return cents !== null ? formatCentsDisplay(cents) : "待确定";
}

type SpotProcurementSettlementSummaryExtended = SpotProcurementSettlementSummary & {
  reimbursementPaidAmountCents?: string;
  mergedReimbursementCount?: number;
  mergedReimbursementTotalAmountCents?: string;
  mergedReimbursementPaidAmountCents?: string;
};

const spotSettlementSummary = computed<SpotProcurementSettlementSummaryExtended | null>(() => {
  const current = detail.value;
  if (!current) return null;

  const draftPayments = (current.payments ?? []).filter((p) => p.status === "draft");
  const draftClaims = (current.advanceReimbursements ?? []).filter((c) => c.status === "draft");
  const fallbackDraftPaymentCount = draftPayments.length;
  const fallbackDraftReimbursementCount = draftClaims.length;
  const fallbackDraftTotalCount = fallbackDraftPaymentCount + fallbackDraftReimbursementCount;
  let fallbackDraftAmount = 0n;
  for (const p of draftPayments) {
    fallbackDraftAmount += parseSafeCents(spotPaymentRowAmountCents(p));
  }
  for (const c of draftClaims) {
    const isMerged = Boolean(c.isMergedReimbursement) || (c.linkedProcurementCount ?? 1) > 1;
    if (!isMerged) {
      fallbackDraftAmount += parseSafeCents(c.requestedAmountCents);
    }
  }

  const activeClaims = (current.advanceReimbursements ?? []).filter(
    (c) => !["draft", "rejected", "voided", "withdrawn", "returned", "abandoned"].includes(c.status)
  );
  let fallbackSingleReimbPaid = 0n;
  let fallbackMergedReimbCount = 0;
  let fallbackMergedReimbTotal = 0n;
  let fallbackMergedReimbPaid = 0n;
  for (const c of activeClaims) {
    const isMerged = Boolean(c.isMergedReimbursement) || (c.linkedProcurementCount ?? 1) > 1;
    if (isMerged) {
      fallbackMergedReimbCount += 1;
      fallbackMergedReimbTotal += parseSafeCents(c.requestedAmountCents);
      fallbackMergedReimbPaid += parseSafeCents(c.fundedAmountCents);
    } else {
      fallbackSingleReimbPaid += parseSafeCents(c.fundedAmountCents);
    }
  }

  if (current.settlementSummary) {
    const server = current.settlementSummary as SpotProcurementSettlementSummaryExtended;
    const est = server.estimatedAmountCents !== null && server.estimatedAmountCents !== undefined
      ? parseSafeCents(server.estimatedAmountCents)
      : null;
    const occ = parseSafeCents(server.totalOccupiedAmountCents);
    const remainingAmountCents =
      server.remainingAmountCents !== undefined
        ? server.remainingAmountCents
        : est !== null
          ? (est > occ ? est - occ : 0n).toString()
          : null;
    const draftPaymentCount = server.draftPaymentCount ?? fallbackDraftPaymentCount;
    const draftReimbursementCount = server.draftReimbursementCount ?? fallbackDraftReimbursementCount;
    const draftTotalCount = server.draftTotalCount ?? (draftPaymentCount + draftReimbursementCount);
    const draftAmountCents = server.draftAmountCents ?? fallbackDraftAmount.toString();
    return {
      ...server,
      reimbursementPaidAmountCents:
        server.reimbursementPaidAmountCents ?? fallbackSingleReimbPaid.toString(),
      mergedReimbursementCount:
        server.mergedReimbursementCount ?? fallbackMergedReimbCount,
      mergedReimbursementTotalAmountCents:
        server.mergedReimbursementTotalAmountCents ?? fallbackMergedReimbTotal.toString(),
      mergedReimbursementPaidAmountCents:
        server.mergedReimbursementPaidAmountCents ?? fallbackMergedReimbPaid.toString(),
      remainingAmountCents,
      draftPaymentCount,
      draftReimbursementCount,
      draftTotalCount,
      draftAmountCents
    };
  }

  const activePayments = (current.payments ?? []).filter(
    (p) => !["draft", "voided", "invalidated", "rejected", "withdrawn", "returned", "abandoned"].includes(p.status)
  );
  let directRequested = 0n;
  let directPaid = 0n;
  let inProgress = 0;
  for (const p of activePayments) {
    const req = parseSafeCents(spotPaymentRowAmountCents(p));
    const paid = parseSafeCents(p.actualPaidAmountCents ?? p.paidAmountCents);
    directRequested += req;
    directPaid += paid;
    if (["approval_pending", "approved_pending_payment", "partially_paid"].includes(p.status)) {
      inProgress += 1;
    }
  }
  let reimbAmount = 0n;
  for (const c of activeClaims) {
    const isMerged = Boolean(c.isMergedReimbursement) || (c.linkedProcurementCount ?? 1) > 1;
    if (!isMerged) {
      reimbAmount += parseSafeCents(c.requestedAmountCents);
    }
    if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(c.status)) {
      inProgress += 1;
    }
  }
  let estimatedAmountCents: string | null = null;
  const rawEstimated = current.currentVersion.estimatedTotalAmount?.trim() || spotLinesEstimatedSummary.value.totalYuan;
  if (rawEstimated) {
    try {
      estimatedAmountCents = businessAmountToPaymentCents(rawEstimated);
    } catch {
      estimatedAmountCents = null;
    }
  }
  const totalOccupied = directRequested + reimbAmount;
  const estimatedCents = estimatedAmountCents !== null ? parseSafeCents(estimatedAmountCents) : null;
  const remainingAmountCents =
    estimatedCents !== null ? (estimatedCents > totalOccupied ? estimatedCents - totalOccupied : 0n).toString() : null;
  const overEstimated = estimatedCents !== null && totalOccupied > estimatedCents;
  return {
    estimatedAmountCents,
    directPaymentCount: activePayments.length,
    directPaymentRequestedAmountCents: directRequested.toString(),
    directPaymentPaidAmountCents: directPaid.toString(),
    reimbursementCount: activeClaims.length,
    reimbursementAmountCents: reimbAmount.toString(),
    reimbursementPaidAmountCents: fallbackSingleReimbPaid.toString(),
    mergedReimbursementCount: fallbackMergedReimbCount,
    mergedReimbursementTotalAmountCents: fallbackMergedReimbTotal.toString(),
    mergedReimbursementPaidAmountCents: fallbackMergedReimbPaid.toString(),
    totalOccupiedAmountCents: totalOccupied.toString(),
    remainingAmountCents,
    draftPaymentCount: fallbackDraftPaymentCount,
    draftReimbursementCount: fallbackDraftReimbursementCount,
    draftTotalCount: fallbackDraftTotalCount,
    draftAmountCents: fallbackDraftAmount.toString(),
    overEstimated,
    inProgressCount: inProgress,
    hasActiveDirectPayment: activePayments.length > 0,
    hasActiveReimbursement: activeClaims.length > 0
  };
});

const spotReimbursementSummaryDisplay = computed(() => {
  const s = spotSettlementSummary.value;
  if (!s) return { value: formatCentsDisplay("0"), meta: "" };
  const singleCents = parseSafeCents(s.reimbursementAmountCents);
  const singlePaidCents = parseSafeCents(s.reimbursementPaidAmountCents);
  const mergedCount = s.mergedReimbursementCount ?? 0;
  const mergedTotalText = formatCentsDisplay(s.mergedReimbursementTotalAmountCents ?? "0");
  const mergedPaidCents = parseSafeCents(s.mergedReimbursementPaidAmountCents);
  if (mergedCount > 0 && singleCents === 0n) {
    return {
      value: `多单合并报销（整单合计 ${mergedTotalText}，未拆单）`,
      meta: mergedPaidCents > 0n
        ? `整单已实付 ${formatCentsDisplay(mergedPaidCents.toString())}`
        : "不计入单张占用"
    };
  }
  if (mergedCount > 0) {
    return {
      value: formatCentsDisplay(s.reimbursementAmountCents),
      meta: `已实付 ${formatCentsDisplay(singlePaidCents.toString())} · 另含 ${mergedCount} 笔合并整单 ${mergedTotalText}（未拆单）`
    };
  }
  return {
    value: formatCentsDisplay(s.reimbursementAmountCents),
    meta: s.reimbursementCount > 0
      ? `已实付 ${formatCentsDisplay(singlePaidCents.toString())}`
      : ""
  };
});

const showSpotSettlementSummaryCard = computed(() => {
  const current = detail.value;
  if (!current) return false;
  return (
    ["approved_in_progress", "closed", "abnormally_terminated"].includes(current.procurement.status) ||
    current.payments.length > 0 ||
    (current.advanceReimbursements?.length ?? 0) > 0
  );
});

const spotNextStepLabel = computed(() => {
  const current = detail.value;
  if (!current) return "";
  if (current.nextStepLabel?.trim()) return current.nextStepLabel.trim();
  const summary = spotSettlementSummary.value;
  if (current.procurement.status === "approved_in_progress" && summary && summary.inProgressCount > 0) {
    return `采购结算中（进行中 ${summary.inProgressCount} 笔）`;
  }
  if (current.purchaseTask?.pending) {
    if (current.purchaseTask.label && current.purchaseTask.label !== "待采购") {
      return current.purchaseTask.label;
    }
    return current.purchaseTask.canHandle ? "按需求采购" : "等待本项目物资员采购";
  }
  return primaryAction.value?.label ?? "等待既定条件满足";
});

const hasOverviewPostApprovalActions = computed(() => {
  const current = detail.value;
  if (!current || current.procurement.status !== "approved_in_progress") return false;
  return (
    actionEnabled("create_direct_payment") ||
    current.canAdvanceReimburse !== false ||
    actionEnabled("close_procurement")
  );
});

const spotPostApprovalGuidance = computed(() => {
  const current = detail.value;
  if (!current || current.procurement.status !== "approved_in_progress") return null;
  const canDirect = actionEnabled("create_direct_payment");
  const canReimburse = current.canAdvanceReimburse !== false;
  const blockedReason = !canReimburse && current.advanceReimburseBlockedReason && !current.mergedReimbursement
    ? current.advanceReimburseBlockedReason
    : "";
  if (blockedReason && !canDirect) {
    return { title: "当前暂不可新增报销", message: blockedReason };
  }
  const baseText = current.currentVersion.requestProtocolVersion === 2
    ? "支持同一采购单自由混用、分批结算（不限 3000 元）：①「直接付款给商家」由公司直付，不经过员工个人账户；②「员工垫付报销」适用于自己垫钱或用备用金采购（自动冲抵备用金、支持多单合并）。"
    : "支持同一采购单自由混用、分批结算（不限原申请金额/数量，未提交旧付款草稿不影响新发起）：①「直接付款给商家」由公司直付；②「员工垫付报销」适用于自己垫钱或用备用金采购（自动冲抵备用金）。";
  return {
    title: "审批已通过，请选择采后付款或报销方式",
    message: blockedReason ? `${baseText} 提示：${blockedReason}` : `${baseText} 全部买完后可点击「标记采购完成」（不阻断已发起付款单的出纳实付）。`
  };
});

const spotHeaderAmountDisplay = computed(() => {
  const current = detail.value;
  if (!current) return "";
  if (current.currentVersion.requestProtocolVersion === 2) {
    return spotEffectiveEstimatedTotalDisplay.value;
  }
  const payment = current.procurement.payment;
  if (payment?.approvalAmountCents) {
    return formatCentsDisplay(payment.approvalAmountCents);
  }
  if (spotLinesEstimatedSummary.value.totalYuan) {
    return formatYuanDisplay(spotLinesEstimatedSummary.value.totalYuan);
  }
  return paymentSummaryLabel(current);
});

const spotProcurementHeaderTitle = computed(() => {
  const current = detail.value;
  if (!current) return "";
  const reason = current.currentVersion?.reason?.trim();
  if (reason) return reason;
  const materials = (current.lines ?? [])
    .map((line) => line.materialName?.trim())
    .filter((name): name is string => Boolean(name))
    .slice(0, 2)
    .join("、");
  return materials || current.procurement?.project?.name || "";
});
usePageTitle(
  () =>
    detail.value
      ? buildRecordPageTitle({
          code: detail.value.procurement?.code,
          name: spotProcurementHeaderTitle.value,
          fallback: "零星采购详情"
        })
      : "零星采购详情",
  { fallback: "零星采购详情" }
);

function statusTone(status: string): BusinessSummaryTone {
  if (status === "closed") return "success";
  if (["voided", "abandoned", "abnormally_terminated"].includes(status)) return "danger";
  if (status === "approval_pending") return "warning";
  if (status === "approved_in_progress") return "primary";
  return "default";
}

function dateOnly(value: string | null | undefined) {
  return formatBeijingDate(value);
}

function dateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value, { seconds: true });
}

function toDateInput(value: string | undefined) {
  if (!value) return "";
  return formatBeijingDate(value, "");
}

function paymentSummaryLabel(current: SpotProcurementDetailReadModel) {
  const payment = current.procurement.payment;
  if (payment) {
    if (payment.approvalAmountCents === null) return "付款金额待确定";
    return payment.statusLabel;
  }
  return current.paymentSummary?.statusLabel ?? "付款金额待确定";
}

function actionEnabled(key: string) {
  return Boolean(detail.value?.availableActions.find((action) => action.key === key && action.enabled));
}

function actionLabel(key: string) {
  return detail.value?.availableActions.find((action) => action.key === key)?.label ?? "";
}

function paymentDetailUrl(paymentId: string) {
  return `/零星材料付款/${encodeURIComponent(paymentId)}?tab=business`;
}

function paymentActionLabel(
  payment: SpotProcurementDetailReadModel["payments"][number]
) {
  if (
    isFinanceAccountantOnly(resolveEffectiveRoleKeys(auth.user)) &&
    paymentTaskRoute(payment.currentTask.key) === "payer"
  ) {
    return "查看付款申请";
  }
  const presentation = spotPaymentTaskPresentation(payment.currentTask);
  if (
    presentation.actionLabel === "填写" &&
    paymentTaskRoute(payment.currentTask.key) === "edit-draft"
  ) {
    return "填写付款申请";
  }
  if (presentation.actionLabel === "处理") return "处理付款";
  return "查看付款申请";
}

function openLinkedPayment() {
  if (!linkedPayment.value) return;
  openRouteInNewTab(router, paymentDetailUrl(linkedPayment.value.id));
}

function clearReviewConfirmation() {
  reviewConfirmation.dialogGeneration = -1;
  reviewConfirmation.procurementId = "";
  reviewConfirmation.expectedVersionId = "";
  reviewConfirmation.expectedApprovalInstanceId = "";
  reviewConfirmation.expectedNodeIndex = -1;
}

function invalidateReviewDialog(close: boolean) {
  reviewDialogGeneration += 1;
  clearReviewConfirmation();
  if (close) {
    reviewComment.value = "";
    reviewSelfReviewReason.value = "";
    reviewConfirmationPassword.value = "";
    reviewError.value = "";
  }
}

function clearWithdrawalConfirmation() {
  withdrawalConfirmation.dialogGeneration = -1;
  withdrawalConfirmation.procurementId = "";
  withdrawalConfirmation.expectedVersionId = "";
  withdrawalConfirmation.expectedApprovalInstanceId = "";
  withdrawalConfirmation.expectedNodeIndex = -1;
}

function invalidateWithdrawalDialog(close: boolean) {
  withdrawalDialogGeneration += 1;
  clearWithdrawalConfirmation();
  if (close && confirmation.kind === "withdraw") {
    confirmation.visible = false;
    confirmation.error = "";
    confirmation.errorCode = null;
  }
}

async function loadDetail() {
  const expectedProcurementId = procurementId.value;
  const generation = detailRouteGeneration;
  const requestId = ++detailLoadRequestId;
  if (!expectedProcurementId) return;
  detailEpoch += 1;
  invalidateReviewDialog(true);
  invalidateWithdrawalDialog(true);
  spotProcurementCapability.value = null;
  loading.value = true;
  loadError.value = "";
  try {
    const detailRequest = fetchSpotProcurementDetail(expectedProcurementId);
    const serverDetail = await detailRequest;
    if (
      requestId !== detailLoadRequestId ||
      generation !== detailRouteGeneration ||
      procurementId.value !== expectedProcurementId
    ) {
      return;
    }
    const viewDetail = structuredClone(serverDetail);
    spotProcurementCapability.value = serverDetail;
    detail.value = viewDetail;
  } catch (error) {
    if (
      requestId !== detailLoadRequestId ||
      generation !== detailRouteGeneration ||
      procurementId.value !== expectedProcurementId
    ) {
      return;
    }
    spotProcurementCapability.value = null;
    detail.value = null;
    loadError.value = formatUnknownApiError(error, "零星采购详情读取失败");
  } finally {
    if (
      requestId === detailLoadRequestId &&
      generation === detailRouteGeneration &&
      procurementId.value === expectedProcurementId
    ) {
      loading.value = false;
    }
  }
}

async function openEdit(mode: "draft" | "version" = "draft") {
  let current = detail.value;
  if (editVisible.value || actionBusy.value) return;
  if (mode === "draft" && current?.currentVersion.requestProtocolVersion === 2) {
    const expectedProcurementId = current.procurement.id;
    const expectedGeneration = detailRouteGeneration;
    try {
      const fresh = await fetchSpotProcurementDetail(expectedProcurementId);
      if (!reviewComponentActive || detailRouteGeneration !== expectedGeneration || procurementId.value !== expectedProcurementId || editVisible.value) return;
      detail.value = fresh;
      current = fresh;
      confirmedEditSave.value = null;
    } catch (error) {
      if (!reviewComponentActive || detailRouteGeneration !== expectedGeneration || procurementId.value !== expectedProcurementId) return;
      actionState.value = "error";
      actionMessage.value = formatUnknownApiError(error, "草稿未能重新读取，请稍后再打开，原保存结果不变");
      return;
    }
  }
  const actionKey = mode === "version" ? "create_version" : "edit_draft";
  if (!current || !actionEnabled(actionKey)) return;
  editMode.value = mode;
  editProjectSwitchRequestId += 1;
  editAutosaveSaver.cancel();
  editEditorPending.value = false;
  editEditorBuffered.value = false;
  editCloseConfirm.value = false;
  editGridSession.value++;
  editSession.value = {procurementId: current.procurement.id, versionId: current.currentVersion.id, routeGeneration: detailRouteGeneration};
  editForm.projectId = current.procurement.project.id;
  editForm.applicationDepartment = current.currentVersion.applicationDepartment ?? "";
  editForm.applicationName = current.currentVersion.applicationName ?? "";
  editForm.requestedArrivalAt = toDateInput(current.currentVersion.requestedArrivalAt ?? undefined);
  editForm.estimatedTotalAmount = current.currentVersion.estimatedTotalAmount ?? "";
  editForm.reason = current.currentVersion.reason;
  editForm.note = current.currentVersion.note ?? "";
  editForm.changeReason = "";
  if (mode === "draft" && editProjectOptions.value.length === 0) {
    void fetchSpotProcurementCreateProjectOptions()
      .then((options) => {
        editProjectOptions.value = options;
      })
      .catch(() => undefined);
  }
  editForm.lines = current.lines.map((line) => ({
    clientRowKey: line.id || crypto.randomUUID(),
    materialName: line.materialName,
    specification: line.specification ?? "",
    unit: line.unit ?? "",
    quantity: line.quantity ?? "",
    estimatedUnitPrice: line.estimatedUnitPrice ?? "",
    estimatedAmount: line.estimatedAmount ?? "",
    note: line.note ?? ""
  }));
  editQuotationFiles.value = [];
  editReferencePhotoFiles.value = [];
  uploadedEditFiles = new WeakMap();
  retainedAttachmentFileIds.value = activeSpotProcurementAttachmentIds(current.attachments);
  editError.value = "";
  savedEditSignature.value = editSignature();
  editSaveStatus.value = "当前草稿已保存";
  editSaveBlocked.value = false;
  serverDraftCheck.value = "";
  editVisible.value = true;
}

async function saveDraft(automatic = false) {
  editAutosaveSaver.cancel();
  const session = editSession.value;
  if (!automatic) {
    await editLineEditorRef.value?.commitActiveEdit?.();
  }
  await nextTick();
  editEditorPending.value = false;
  editEditorBuffered.value = false;
  if (!session || !editVisible.value || !editSessionCurrent(session)) return;
  if (actionBusy.value || editSaveBlocked.value) return;
  const submittedForm = JSON.parse(JSON.stringify(editForm)) as typeof editForm;
  const submittedRetainedIds = [...retainedAttachmentFileIds.value];
  const submittedQuotationEntries = [...editQuotationFiles.value];
  const submittedPhotoEntries = [...editReferencePhotoFiles.value];
  const anyEditAttachmentUploading =
    submittedQuotationEntries.some((entry) => entry.uploadState === "uploading") ||
    submittedPhotoEntries.some((entry) => entry.uploadState === "uploading");
  if (anyEditAttachmentUploading) {
    if (!automatic) {
      editError.value = "附件正在上传，请等待上传完成后保存";
    }
    return;
  }
  const anyEditAttachmentFailed =
    submittedQuotationEntries.some((entry) => entry.uploadState === "failed") ||
    submittedPhotoEntries.some((entry) => entry.uploadState === "failed");
  if (anyEditAttachmentFailed) {
    if (!automatic) {
      editError.value = "有附件上传失败，请先重试或移除失败项后再保存";
    }
    return;
  }
  let effectiveSavedSignature = buildEditSignature(
    submittedForm,
    submittedRetainedIds,
    submittedQuotationEntries.length,
    submittedPhotoEntries.length
  );
  const current = detail.value;
  if (!current) return;
  const mode = editMode.value;
  const saveIsCurrent = () => editSessionCurrent(session);
  editError.value = "";
  let requestStarted = false;
  actionBusy.value = true;
  editSaveStatus.value = "保存中";
  try {
    const applicationDepartment = requiredText(submittedForm.applicationDepartment, "申请部门");
    const applicationName = requiredText(submittedForm.applicationName, "申请人");
    const reason = submittedForm.reason.trim() || undefined;
    if (!submittedForm.lines.length) throw new Error("请至少填写一条材料明细");
    const attachments = retainedSpotProcurementAttachments(current.attachments, submittedRetainedIds);
    const seenAttachmentFileIds = new Set(attachments.map((item) => item.fileId));
    const newlyUploadedIds: string[] = [];
    for (const entry of submittedQuotationEntries) {
      let uploadedFileId = entry.fileId;
      if (!uploadedFileId) {
        const file = extractEditUploadFile(entry);
        if (!file) continue;
        const validationError = spotProcurementQuotationFileError(file);
        if (validationError) throw new Error(validationError);
        uploadedFileId = uploadedEditFiles.get(file);
        if (!uploadedFileId) {
          const uploaded = await uploadSpotProcurementDraftFileWithCapability(
            current.procurement.id,
            file
          );
          if (!saveIsCurrent()) return;
          uploadedFileId = uploaded.id;
          uploadedEditFiles.set(file, uploadedFileId);
        }
        entry.fileId = uploadedFileId;
      }
      if (!seenAttachmentFileIds.has(uploadedFileId)) {
        seenAttachmentFileIds.add(uploadedFileId);
        attachments.push({ fileId: uploadedFileId, category: "merchant_quote" });
      }
      newlyUploadedIds.push(uploadedFileId);
    }
    for (const entry of submittedPhotoEntries) {
      let uploadedFileId = entry.fileId;
      if (!uploadedFileId) {
        const file = extractEditUploadFile(entry);
        if (!file) continue;
        const validationError = spotProcurementReferencePhotoFileError(file);
        if (validationError) throw new Error(validationError);
        uploadedFileId = uploadedEditFiles.get(file);
        if (!uploadedFileId) {
          const uploaded = await uploadSpotProcurementDraftFileWithCapability(
            current.procurement.id,
            file
          );
          if (!saveIsCurrent()) return;
          uploadedFileId = uploaded.id;
          uploadedEditFiles.set(file, uploadedFileId);
        }
        entry.fileId = uploadedFileId;
      }
      if (!seenAttachmentFileIds.has(uploadedFileId)) {
        seenAttachmentFileIds.add(uploadedFileId);
        attachments.push({ fileId: uploadedFileId, category: "reference_photo" });
      }
      newlyUploadedIds.push(uploadedFileId);
    }
    const targetProjectId =
      mode === "draft" && canEditProjectInDraft.value && submittedForm.projectId
        ? submittedForm.projectId
        : current.procurement.project.id;
    const definitions = await fetchSpotProcurementApplicationDefinitions(
      targetProjectId
    );
    if (!saveIsCurrent()) return;
    const baseDraft = {
      entryDefinitionVersions: {
        application: definitions.application.version,
        line: definitions.line.version
      },
      applicationDepartment,
      applicationName,
      requestedArrivalAt: submittedForm.requestedArrivalAt || null,
      estimatedTotalAmount: submittedForm.estimatedTotalAmount.trim() || null,
      reason,
      note: optionalText(submittedForm.note),
      lines: submittedForm.lines.map((line) => ({
        materialName: requiredText(line.materialName, "材料名称"),
        specification: optionalText(line.specification) ?? undefined,
        unit: optionalText(line.unit) ?? null,
        quantity: line.quantity.trim() ? requiredQuantity(line.quantity) : null,
        estimatedUnitPrice: line.estimatedUnitPrice?.trim() || null,
        estimatedAmount: line.estimatedAmount?.trim() || null,
        note: optionalText(line.note) ?? undefined
      })),
      attachments
    };
    if (mode === "version") {
      requestStarted = true;
      await createSpotProcurementVersionWithCapability(current.procurement.id, {
        ...baseDraft,
        changeReason: requiredText(submittedForm.changeReason, "版本变更原因")
      });
      if (!saveIsCurrent()) return;
      const confirmedQuotationSet = new Set(submittedQuotationEntries);
      const confirmedPhotoSet = new Set(submittedPhotoEntries);
      for (const entry of [...submittedQuotationEntries, ...submittedPhotoEntries]) {
        entry.uploadedInSession = false;
      }
      editQuotationFiles.value = editQuotationFiles.value.filter(
        (entry) => !confirmedQuotationSet.has(entry)
      );
      editReferencePhotoFiles.value = editReferencePhotoFiles.value.filter(
        (entry) => !confirmedPhotoSet.has(entry)
      );
    } else {
      const draft = {
        ...baseDraft,
        ...(canEditProjectInDraft.value && submittedForm.projectId
          ? { projectId: submittedForm.projectId }
          : {}),
        expectedDraftRevision: current.currentVersion.draftRevision,
        expectedVersionId: current.currentVersion.id
      };
      requestStarted = true;
      const receipt = await updateSpotProcurementDraftWithCapability(
        current.procurement.id,
        draft
      );
      if (!saveIsCurrent()) return;
      if (typeof receipt.draftRevision === "number") confirmedEditSave.value = {versionId: draft.expectedVersionId, draftRevision: receipt.draftRevision};
      savedEditSignature.value = effectiveSavedSignature;
      editSaveStatus.value = "草稿已保存，正在核对最新内容";
      const confirmed = await fetchSpotProcurementDetail(current.procurement.id);
      if (!saveIsCurrent()) return;
      if (confirmed.currentVersion.id !== draft.expectedVersionId ||
        (current.currentVersion.requestProtocolVersion === 2 && confirmed.currentVersion.draftRevision !== receipt.draftRevision)) {
        throw new Error("服务器草稿已变化，请保留当前填写并核对最新内容");
      }
      // Replace the confirmed content and its revision together. The form may
      // already contain newer input, so this read must never refill editForm.
      // Promote confirmed newly uploaded files into retainedAttachmentFileIds
      // and remove only those confirmed entries from the pending pickers so
      // subsequent autosaves neither re-upload nor drop them.
      const activeConfirmedIds = new Set(activeSpotProcurementAttachmentIds(confirmed.attachments));
      const newlyUploadedActiveIds = newlyUploadedIds.filter((id) => activeConfirmedIds.has(id));
      const confirmedSubmittedRetained = [
        ...new Set([
          ...submittedRetainedIds.filter((id) => activeConfirmedIds.has(id)),
          ...newlyUploadedActiveIds
        ])
      ];
      retainedAttachmentFileIds.value = [
        ...new Set([
          ...retainedAttachmentFileIds.value.filter((id) => activeConfirmedIds.has(id)),
          ...newlyUploadedActiveIds
        ])
      ];
      const confirmedQuotationSet = new Set(submittedQuotationEntries);
      const confirmedPhotoSet = new Set(submittedPhotoEntries);
      for (const entry of [...submittedQuotationEntries, ...submittedPhotoEntries]) {
        entry.uploadedInSession = false;
      }
      editQuotationFiles.value = editQuotationFiles.value.filter(
        (entry) => !confirmedQuotationSet.has(entry)
      );
      editReferencePhotoFiles.value = editReferencePhotoFiles.value.filter(
        (entry) => !confirmedPhotoSet.has(entry)
      );
      detail.value = confirmed;
      effectiveSavedSignature = buildEditSignature(
        submittedForm,
        confirmedSubmittedRetained,
        0,
        0
      );
    }
    if (!saveIsCurrent()) return;
    savedEditSignature.value = effectiveSavedSignature;
    editSaveStatus.value = automatic ? "已自动保存" : "草稿已保存";
    if (automatic) return;
    editVisible.value = false;
    showSuccess(mode === "version" ? "采购变更草稿已创建。" : "采购草稿已保存。");
    await loadDetail();
  } catch (error) {
    if (!saveIsCurrent()) return;
    if (confirmedEditSave.value?.versionId === current.currentVersion.id &&
      confirmedEditSave.value.draftRevision !== current.currentVersion.draftRevision) {
      editSaveBlocked.value = true;
      editSaveStatus.value = "草稿已保存，最新内容暂未核对";
      editError.value = "本次保存已成功，后续读取失败或草稿又有变化。当前填写仍保留，已停止自动写入；核对后重新打开，不会重发本次保存。";
      return;
    }
    editError.value = formatUnknownApiError(error, "采购草稿保存失败");
    editSaveStatus.value = "保存失败，当前填写保留";
    const status = (error as {status?: number}).status;
    if (requestStarted && (status === 409 || !status || status >= 500)) {editSaveBlocked.value = true; editSaveStatus.value = "保存结果待核对，请保留当前填写并核对服务器最新内容";}
  } finally {
    // A successful new-version save may reload a newer version in this same
    // session. Release only this route/session's busy owner, never a new editor.
    if (editSession.value === session && detailRouteGeneration === session.routeGeneration && procurementId.value === session.procurementId) {
      actionBusy.value = false;
      if (saveIsCurrent() && editVisible.value && !editSaveBlocked.value && effectiveSavedSignature !== editSignature()) queueEditSave();
    }
  }
}

const submitCoordinates = computed(() => detail.value?.currentVersion?.requestProtocolVersion === 2
  ? {expectedVersionId: detail.value.currentVersion.id, expectedDraftRevision: detail.value.currentVersion.draftRevision}
  : undefined);

function captureSubmitContext(): SubmitActionContext {
  return {
    procurementId: procurementId.value,
    routeGeneration: detailRouteGeneration,
    operationId: submitOperationId + 1,
    coordinates: submitCoordinates.value
  };
}

function submitContextIsCurrent(context: SubmitActionContext) {
  return Boolean(context.procurementId) &&
    context.procurementId === procurementId.value &&
    context.routeGeneration === detailRouteGeneration &&
    spotProcurementCapability.value?.procurement.id ===
      context.procurementId &&
    submitApprovalAction.value?.enabled === true;
}

function requireCurrentSubmitProcurementId(context: SubmitActionContext) {
  if (!submitContextIsCurrent(context)) {
    throw new Error("采购提交操作上下文已失效，请重新读取当前采购");
  }
  return context.procurementId;
}

function submitOperationIsCurrent(context: SubmitActionContext) {
  return context.procurementId === procurementId.value &&
    context.routeGeneration === detailRouteGeneration &&
    context.operationId === submitOperationId;
}

function submitResultCanWrite(context: SubmitActionContext) {
  return submitContextIsCurrent(context) &&
    submitOperationIsCurrent(context);
}

function completeSubmit(context: SubmitActionContext) {
  if (!submitResultCanWrite(context)) return;
  latestApprovalFlow.value = null;
  showSuccess("零星材料采购申请已提交审批。");
  return loadDetail().finally(() => {
    progressReloadNonce.value += 1;
  });
}

function failSubmit(error: unknown, context: SubmitActionContext) {
  if (!submitResultCanWrite(context)) return;
  showError(error, "提交失败");
}

function finishSubmit(context: SubmitActionContext) {
  if (!submitOperationIsCurrent(context)) return;
  actionBusy.value = false;
}

function runSubmit() {
  const context = captureSubmitContext();
  const request = submitSpotProcurement(
    requireCurrentSubmitProcurementId(context), context.coordinates
  );
  submitOperationId = context.operationId;
  actionBusy.value = true;
  return request
    .then(() => completeSubmit(context))
    .catch((error) => failSubmit(error, context))
    .finally(() => finishSubmit(context));
}

async function executeDraftAction(values: { reason: string; password: string }) {
  const current = detail.value;
  const action = draftLifecycleAction.value;
  if (!current || !action) return;
  actionBusy.value = true;
  draftLifecycleError.value = "";
  draftLifecycleErrorCode.value = null;
  try {
    await abandonSpotProcurementDraftWithCapability(current.procurement.id, {
      action,
      ...(values.reason.trim() ? { reason: values.reason.trim() } : {})
    });
    closeDraftLifecycleDialog();
    showSuccess(action === "delete_pristine_draft" ? "采购草稿已删除，历史审计仍保留。" : "采购申请已放弃，历史事实仍可追溯。");
    if (action === "delete_pristine_draft") await router.replace("/零星采购工作台");
    else {
      await loadDetail();
      progressReloadNonce.value += 1;
    }
  } catch (error) {
    draftLifecycleError.value = formatUnknownApiError(error, "操作未完成，请稍后重试");
    draftLifecycleErrorCode.value = readStructuredErrorCode(error);
  } finally {
    actionBusy.value = false;
  }
}

async function recreatePaymentDraft() {
  const current = detail.value;
  if (!current || !actionEnabled("create_payment_draft")) return;
  actionBusy.value = true;
  try {
    const result = await recreateSpotProcurementPaymentDraftWithCapability(
      current.procurement.id
    );
    showSuccess("新的付款草稿已创建，原付款草稿继续保留为历史记录。");
    await router.push(`/零星材料付款/${encodeURIComponent(result.id)}`);
  } catch (error) {
    showError(error, "重新创建付款申请失败");
  } finally {
    actionBusy.value = false;
  }
}

const MAX_CLOSE_ATTACHMENTS = 10;
const closeDialogVisible = ref(false);
const closeDialogProcurementId = ref("");
const closeDialogReason = ref("");
const closeDialogError = ref("");
const closeUploaderItems = ref<JgUploaderFileItem[]>([]);

function cleanupUncommittedCloseAttachments() {
  for (const item of closeUploaderItems.value) {
    if (item.uploadedInSession && item.fileId) {
      item.uploadedInSession = false;
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

const spotCloseAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const items = detail.value?.closeAttachments ?? [];
  return items.map((item) => ({
    id: `spot-close-attachment-${item.id}`,
    fileId: item.fileId,
    fileName: item.originalName,
    mimeType: item.mimeType,
    sizeBytes: Number(item.sizeBytes) || undefined,
    metaItems: [
      item.uploadedByName ? `上传人：${item.uploadedByName}` : "",
      item.createdAt ? dateTime(item.createdAt) : ""
    ].filter(Boolean),
    canDownload: Boolean(detail.value),
    onDownload: () => downloadSpotCloseAttachment(item.fileId)
  }));
});

const showSpotCloseInfoCard = computed(() => {
  const current = detail.value;
  if (!current || current.procurement.status !== "closed") return false;
  return Boolean(
    current.procurement.closedAt ||
    current.procurement.closedByName ||
    current.procurement.closeNote?.trim() ||
    (current.closeAttachments?.length ?? 0) > 0
  );
});

function openCloseDialog(procurementId: string) {
  invalidateWithdrawalDialog(false);
  cleanupUncommittedCloseAttachments();
  closeDialogProcurementId.value = procurementId;
  closeDialogReason.value = "";
  closeDialogError.value = "";
  closeUploaderItems.value = [];
  closeDialogVisible.value = true;
}

function cancelCloseDialog() {
  cleanupUncommittedCloseAttachments();
  closeDialogError.value = "";
  closeUploaderItems.value = [];
}

async function uploadCloseAttachmentFile(
  file: File,
  options: { idempotencyKey: string }
) {
  const current = detail.value;
  if (
    !current ||
    !closeDialogProcurementId.value ||
    current.procurement.id !== closeDialogProcurementId.value
  ) {
    throw new Error("采购记录已切换，本次上传未执行");
  }
  const uploaded = await uploadSpotProcurementCloseFileWithCapability(
    current.procurement.id,
    file,
    options.idempotencyKey
  );
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}

async function confirmSpotClose() {
  const current = detail.value;
  if (
    !current ||
    !closeDialogProcurementId.value ||
    current.procurement.id !== closeDialogProcurementId.value
  ) {
    closeDialogVisible.value = false;
    showError(new Error("采购记录已切换，本次确认未执行"), "操作失败");
    return;
  }
  if (actionBusy.value) return;
  if (closeUploaderItems.value.some((item) => item.uploadState === "uploading")) {
    closeDialogError.value = "完成附件正在上传，请等待上传完成后再确认完成。";
    return;
  }
  if (closeUploaderItems.value.some((item) => item.uploadState === "failed")) {
    closeDialogError.value = "有完成附件上传失败，请先重试或移除失败项后再确认完成。";
    return;
  }
  actionBusy.value = true;
  closeDialogError.value = "";
  try {
    const closeAttachmentFileIds: string[] = [];
    for (const item of closeUploaderItems.value) {
      let fileId = item.fileId;
      if (!fileId && item.localFile instanceof File) {
        const uploaded = await uploadSpotProcurementCloseFileWithCapability(
          current.procurement.id,
          item.localFile,
          crypto.randomUUID()
        );
        fileId = uploaded.id;
        item.fileId = fileId;
      }
      if (fileId) {
        closeAttachmentFileIds.push(fileId);
      }
    }
    await closeSpotProcurementWithCapability(
      current.procurement.id,
      closeDialogReason.value,
      closeAttachmentFileIds.length ? closeAttachmentFileIds : undefined
    );
    for (const item of closeUploaderItems.value) {
      item.uploadedInSession = false;
    }
    closeDialogVisible.value = false;
    closeDialogReason.value = "";
    closeUploaderItems.value = [];
    showSuccess("零星采购已标记完成。");
    await loadDetail();
  } catch (error) {
    closeDialogError.value = formatUnknownApiError(error, "标记零星采购完成失败");
  } finally {
    actionBusy.value = false;
  }
}

async function downloadSpotCloseAttachment(fileId: string) {
  if (actionBusy.value) return;
  actionBusy.value = true;
  try {
    await downloadPrivateFileByTicketWithCapability(fileId, {
      downloadReason: "核对零星采购完成附件"
    });
  } catch (error) {
    showError(error, "完成附件下载失败");
  } finally {
    actionBusy.value = false;
  }
}

function openConfirmation(kind: ActionKind) {
  const current = detail.value;
  if (!current) return;
  if (kind === "close") {
    openCloseDialog(current.procurement.id);
    return;
  }
  if (kind === "download") {
    void (async () => {
      if (actionBusy.value) return;
      actionBusy.value = true;
      try {
        await downloadSpotProcurementApprovalFormWithCapability(
          current.procurement.id,
          current.applicationPdf.businessType,
          current.applicationPdf.businessId,
          {}
        );
        showSuccess("零星采购审批单已开始下载。");
      } catch (error) {
        showError(error, "零星采购审批单下载失败，请稍后重试");
      } finally {
        actionBusy.value = false;
      }
    })();
    return;
  }
  if (kind === "withdraw") {
    const coordinates =
      spotProcurementCapability.value?.withdrawApprovalContext;
    if (
      !withdrawalApprovalEnabled.value ||
      spotProcurementCapability.value?.procurement.id !==
        current.procurement.id ||
      !coordinates
    ) {
      return;
    }
    withdrawalDialogGeneration += 1;
    withdrawalConfirmation.dialogGeneration =
      withdrawalDialogGeneration;
    withdrawalConfirmation.procurementId =
      spotProcurementCapability.value.procurement.id;
    withdrawalConfirmation.expectedVersionId =
      coordinates.expectedVersionId;
    withdrawalConfirmation.expectedApprovalInstanceId =
      coordinates.expectedApprovalInstanceId;
    withdrawalConfirmation.expectedNodeIndex =
      coordinates.expectedNodeIndex;
  } else {
    invalidateWithdrawalDialog(false);
  }
  const configurations: Record<
    Exclude<ActionKind, "download">,
    Omit<
      typeof confirmation,
      "visible" | "kind" | "procurementId" | "error" | "errorCode"
    >
  > = {
    withdraw: {
      title: "撤回采购审批",
      description: "仅申请人可撤回审批中的采购申请，撤回后回到可修改状态。",
      confirmText: "确认撤回",
      confirmTheme: "danger",
      requireReason: false,
      requirePassword: false,
      reasonLabel: "撤回说明"
    },
    close: {
      title: "标记采购完成",
      description: "确认完成后，本采购申请将转为「已完成」并退出待办清单，不再新增付款或报销；已生成的付款单及后续补传发票不受影响。",
      confirmText: "确认完成",
      confirmTheme: "primary",
      requireReason: false,
      requirePassword: false,
      reasonLabel: "完成说明（选填）"
    },
    void: {
      title: "撤销零星采购",
      description: "采购正式完成前可以撤销；撤销会保留完整审计历史。",
      confirmText: "确认撤销",
      confirmTheme: "danger",
      requireReason: true,
      requirePassword: false,
      reasonLabel: "撤销原因"
    }
  };
  Object.assign(confirmation, configurations[kind], {
    visible: true,
    kind,
    procurementId: current.procurement.id,
    error: "",
    errorCode: null
  });
}

function reviewCapabilityMatches(
  context: SpotProcurementReviewActionContext
) {
  const coordinates =
    spotProcurementCapability.value?.reviewApprovalContext;
  return (
    spotProcurementCapability.value?.procurement.id ===
      context.procurementId &&
    spotProcurementCapability.value.currentVersion.id ===
      context.expectedVersionId &&
    spotProcurementCapability.value.availableActions.some(
      (action) =>
        action.key === "review_approval" && action.enabled
    ) &&
    coordinates?.expectedVersionId === context.expectedVersionId &&
    coordinates.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    coordinates.expectedNodeIndex === context.expectedNodeIndex
  );
}

function reviewSelectionMatches(
  context: SpotProcurementReviewActionContext
) {
  return (
    reviewConfirmation.dialogGeneration === context.dialogGeneration &&
    reviewConfirmation.procurementId === context.procurementId &&
    reviewConfirmation.expectedVersionId === context.expectedVersionId &&
    reviewConfirmation.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    reviewConfirmation.expectedNodeIndex === context.expectedNodeIndex
  );
}

function reviewContextIsCurrent(
  context: SpotProcurementReviewActionContext
) {
  return (
    reviewComponentActive &&
    context.ownerScope === reviewOwnerScope &&
    context.routeGeneration === detailRouteGeneration &&
    context.detailEpoch === detailEpoch &&
    context.dialogGeneration === reviewDialogGeneration &&
    context.procurementId === procurementId.value &&
    reviewBusyOwnerId === context.operationId &&
    reviewSelectionMatches(context) &&
    reviewCapabilityMatches(context)
  );
}

const reviewComment = ref("");
const reviewError = ref("");
const reviewErrorCode = ref<string | null>(null);
const reviewSelfReviewReason = ref("");
const reviewConfirmationPassword = ref("");
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);
let lastProgressSyncKey = "";

function clearReviewError() {
  reviewError.value = "";
  reviewErrorCode.value = null;
}

const inlineApprovalViewportEnabled = computed(() =>
  Boolean(detail.value && reviewApprovalActionEnabled("review_approval"))
);
const inlineApprovalViewportResetKey = computed(
  () => `${procurementId.value}:${activeTab.value}:${detail.value?.currentVersion?.id ?? ""}`
);
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: inlineApprovalViewportEnabled,
  resetKey: inlineApprovalViewportResetKey
});

const inlineApprovalResetKey = computed(() => {
  const coords = spotProcurementCapability.value?.reviewApprovalContext ?? detail.value?.reviewApprovalContext;
  return [
    procurementId.value,
    detail.value?.currentVersion?.id ?? "",
    coords?.expectedApprovalInstanceId ?? "",
    coords?.expectedNodeIndex ?? "",
    detail.value?.approval?.currentNodeName ?? ""
  ].join(":");
});

function isApprovalFlowActive(flow: ApprovalProgress): boolean {
  return flow.status === "in_progress" || flow.status === "approval_pending";
}

function handleApprovalProgressLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (
    !flow ||
    !detail.value ||
    !reviewApprovalActionEnabled("review_approval") ||
    loading.value ||
    actionBusy.value
  ) {
    return;
  }
  const expectedApprovalInstanceId =
    spotProcurementCapability.value?.reviewApprovalContext?.expectedApprovalInstanceId ?? "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  const flowStaleForReview = !isApprovalFlowActive(flow) || !flow.canHandle;
  if (!flowStaleForReview) return;
  const syncKey = `${detail.value.procurement.id}:${detail.value.currentVersion?.id ?? ""}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.canHandle}:${flow.updatedAt ?? ""}`;
  if (lastProgressSyncKey === syncKey) return;
  lastProgressSyncKey = syncKey;
  void loadDetail();
}

const reviewRequiresSelfConfirmation = computed(() =>
  Boolean(
    detail.value?.availableActions.find(
      (action) => action.key === "review_approval"
    )?.requiresSelfReviewConfirmation
  )
);

async function scrollToInlineApproval() {
  await nextTick();
  const target =
    inlineApprovalSectionRef.value ??
    document.getElementById("spot-procurement-inline-approval");
  target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  target?.focus?.({ preventScroll: true });
}

function captureReviewContext(
  decision: SpotProcurementReviewActionDecision,
  payload: JgInlineApprovalActionPayload
): SpotProcurementReviewActionContext | null {
  if (actionBusy.value || reviewBusyOwnerId !== 0) {
    reviewError.value = "当前审批正在提交，请等待本次操作完成";
    return null;
  }
  const coordinates =
    spotProcurementCapability.value?.reviewApprovalContext;
  const capabilityProcurementId =
    spotProcurementCapability.value?.procurement.id ?? "";
  const comment = decision !== "approve" ? payload.comment.trim() : undefined;
  if (decision !== "approve" && !comment) {
    reviewError.value =
      decision === "reject" ? "请填写驳回原因" : "请填写退回原因";
    return null;
  }
  if (
    !reviewApprovalEnabled.value ||
    !capabilityProcurementId ||
    capabilityProcurementId !== procurementId.value ||
    detail.value?.procurement.id !== capabilityProcurementId ||
    !coordinates ||
    !coordinates.expectedVersionId ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0
  ) {
    reviewError.value = "审批上下文已失效，请刷新页面后重试";
    return null;
  }
  let selfReview: { selfReviewReason?: string; confirmationPassword?: string };
  try {
    selfReview = buildApprovalSelfReviewPayload(
      reviewRequiresSelfConfirmation.value,
      {
        selfReviewReason: payload.selfReviewReason,
        confirmationPassword: payload.confirmationPassword
      }
    );
  } catch (error) {
    reviewError.value = formatUnknownApiError(error, "请完成本人自审确认");
    return null;
  }
  invalidateWithdrawalDialog(false);
  reviewDialogGeneration += 1;
  reviewConfirmation.dialogGeneration = reviewDialogGeneration;
  reviewConfirmation.procurementId = capabilityProcurementId;
  reviewConfirmation.expectedVersionId = coordinates.expectedVersionId;
  reviewConfirmation.expectedApprovalInstanceId =
    coordinates.expectedApprovalInstanceId;
  reviewConfirmation.expectedNodeIndex = coordinates.expectedNodeIndex;
  const context = Object.freeze({
    ...(reviewRequiresSelfConfirmation.value
      ? { requiresSelfReviewConfirmation: true, ...selfReview }
      : {}),
    ownerScope: reviewOwnerScope,
    routeGeneration: detailRouteGeneration,
    detailEpoch,
    dialogGeneration: reviewConfirmation.dialogGeneration,
    operationId: ++reviewOperationSequence,
    procurementId: reviewConfirmation.procurementId,
    expectedVersionId: reviewConfirmation.expectedVersionId,
    expectedApprovalInstanceId:
      reviewConfirmation.expectedApprovalInstanceId,
    expectedNodeIndex: reviewConfirmation.expectedNodeIndex,
    decision,
    ...(decision !== "approve" ? { comment } : {})
  });
  reviewBusyOwnerId = context.operationId;
  actionBusy.value = true;
  clearReviewError();
  return context;
}

function sameReviewContext(
  left: SpotProcurementReviewActionContext,
  right: SpotProcurementReviewActionContext
) {
  return (
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.procurementId === right.procurementId &&
    left.expectedVersionId === right.expectedVersionId &&
    left.expectedApprovalInstanceId ===
      right.expectedApprovalInstanceId &&
    left.expectedNodeIndex === right.expectedNodeIndex &&
    left.decision === right.decision &&
    left.comment === right.comment
  );
}

function preparedReviewIsCurrent(
  context: SpotProcurementReviewActionContext,
  result: PrepareSpotProcurementReviewActionResult
) {
  return (
    result.status === "ready" &&
    sameReviewContext(context, result.context) &&
    reviewContextIsCurrent(context)
  );
}

async function completeReview(context: SpotProcurementReviewActionContext) {
  if (!reviewContextIsCurrent(context)) return;
  reviewComment.value = "";
  reviewSelfReviewReason.value = "";
  reviewConfirmationPassword.value = "";
  clearReviewError();
  inlineApprovalPanelRef.value?.completeDecision?.("succeeded");
  finishReview(context);
  latestApprovalFlow.value = null;
  showSuccess(
    context.decision === "approve"
      ? "采购审批已通过。"
      : context.decision === "reject"
        ? "采购申请已驳回。"
        : "采购申请已退回，并已生成新的修改草稿。"
  );
  try {
    await loadDetail();
  } catch (refreshError) {
    toastWarning(formatUnknownApiError(refreshError, "审批已提交成功，但页面刷新失败，请手动刷新核对"));
  }
  progressReloadNonce.value += 1;
  try {
    await notifySpotProcurementContinuousApprovalCompleted({
      action: context.decision,
      businessType: "spot_procurement_version",
      businessId: context.procurementId || procurementId.value
    });
  } catch {
    // 审批已成功提交，连续审批队列通知失败不回显假失败报错
  }
}

function staleReview(context: SpotProcurementReviewActionContext) {
  if (
    !reviewComponentActive ||
    context.ownerScope !== reviewOwnerScope ||
    context.routeGeneration !== detailRouteGeneration ||
    context.procurementId !== procurementId.value ||
    reviewBusyOwnerId !== context.operationId
  ) {
    return;
  }
  reviewError.value = "审批状态已变化，请刷新页面核对后重试";
  reviewErrorCode.value = null;
}

async function failReview(
  context: SpotProcurementReviewActionContext,
  error: unknown
) {
  if (!reviewContextIsCurrent(context)) return;
  const stolenCheck = await checkSpotProcurementStolenError(
    error,
    "采购审批操作失败",
    {
      action: context.decision,
      businessType: "spot_procurement_version",
      businessId: context.procurementId || procurementId.value
    }
  );
  if (!reviewContextIsCurrent(context)) return;
  if (stolenCheck.handledAsStolen) {
    reviewComment.value = "";
    reviewSelfReviewReason.value = "";
    reviewConfirmationPassword.value = "";
    clearReviewError();
    latestApprovalFlow.value = null;
    progressReloadNonce.value += 1;
    inlineApprovalPanelRef.value?.completeDecision?.("stolen");
    return;
  }
  reviewError.value = stolenCheck.errorMessage;
  reviewErrorCode.value = readStructuredErrorCode(error);
}

function finishReview(context: SpotProcurementReviewActionContext) {
  if (reviewBusyOwnerId !== context.operationId) return;
  reviewBusyOwnerId = 0;
  actionBusy.value = false;
}

function confirmReviewApprove(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementReviewAction({
    decision: "approve",
    capture: () => captureReviewContext("approve", payload),
    preflight: (context) =>
      prepareSpotProcurementReviewAction({
        ...context,
        decision: "approve",
        isCurrent: reviewContextIsCurrent
      }),
    current: preparedReviewIsCurrent,
    complete: completeReview,
    stale: staleReview,
    fail: failReview,
    finish: finishReview
  });
}

function confirmReviewReject(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementReviewAction({
    decision: resolveInlineApprovalReturnDecision("reject", payload.returnTarget),
    capture: () => captureReviewContext(resolveInlineApprovalReturnDecision("reject", payload.returnTarget), payload),
    preflight: (context) =>
      prepareSpotProcurementReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("reject", payload.returnTarget),
        isCurrent: reviewContextIsCurrent
      }),
    current: preparedReviewIsCurrent,
    complete: completeReview,
    stale: staleReview,
    fail: failReview,
    finish: finishReview
  });
}

function confirmReviewReturn(payload: JgInlineApprovalActionPayload) {
  return executeSpotProcurementReviewAction({
    decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
    capture: () => captureReviewContext(resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget), payload),
    preflight: (context) =>
      prepareSpotProcurementReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        isCurrent: reviewContextIsCurrent
      }),
    current: preparedReviewIsCurrent,
    complete: completeReview,
    stale: staleReview,
    fail: failReview,
    finish: finishReview
  });
}

function withdrawalCapabilityMatches(
  context: SpotProcurementWithdrawalActionContext
) {
  const coordinates =
    spotProcurementCapability.value?.withdrawApprovalContext;
  return (
    spotProcurementCapability.value?.procurement.form ===
      "real_application" &&
    spotProcurementCapability.value.procurement.id ===
      context.procurementId &&
    spotProcurementCapability.value.currentVersion.id ===
      context.expectedVersionId &&
    spotProcurementCapability.value.availableActions.some(
      (action) =>
        action.key === "withdraw_approval" && action.enabled
    ) &&
    coordinates?.expectedVersionId === context.expectedVersionId &&
    coordinates.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    coordinates.expectedNodeIndex === context.expectedNodeIndex
  );
}

function withdrawalSelectionMatches(
  context: SpotProcurementWithdrawalActionContext
) {
  return (
    confirmation.visible &&
    confirmation.kind === "withdraw" &&
    confirmation.procurementId === context.procurementId &&
    withdrawalConfirmation.dialogGeneration ===
      context.dialogGeneration &&
    withdrawalConfirmation.procurementId === context.procurementId &&
    withdrawalConfirmation.expectedVersionId ===
      context.expectedVersionId &&
    withdrawalConfirmation.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    withdrawalConfirmation.expectedNodeIndex ===
      context.expectedNodeIndex
  );
}

function withdrawalContextIsCurrent(
  context: SpotProcurementWithdrawalActionContext
) {
  return (
    withdrawalComponentActive &&
    context.ownerScope === withdrawalOwnerScope &&
    context.routeGeneration === detailRouteGeneration &&
    context.detailEpoch === detailEpoch &&
    context.dialogGeneration === withdrawalDialogGeneration &&
    context.procurementId === procurementId.value &&
    withdrawalBusyOwnerId === context.operationId &&
    withdrawalSelectionMatches(context) &&
    withdrawalCapabilityMatches(context)
  );
}

function captureWithdrawalContext():
  | SpotProcurementWithdrawalActionContext
  | null {
  const coordinates = withdrawalConfirmation;
  if (
    confirmation.kind !== "withdraw" ||
    !confirmation.visible ||
    coordinates.dialogGeneration !== withdrawalDialogGeneration ||
    !coordinates.procurementId ||
    !coordinates.expectedVersionId ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0
  ) {
    confirmation.error =
      "撤回上下文已失效，请重新打开撤回确认";
    confirmation.errorCode = null;
    return null;
  }
  if (actionBusy.value || withdrawalBusyOwnerId !== 0) {
    confirmation.error = "当前撤回正在提交，请等待本次操作完成";
    confirmation.errorCode = null;
    return null;
  }
  const context = Object.freeze({
    action: "withdraw" as const,
    ownerScope: withdrawalOwnerScope,
    routeGeneration: detailRouteGeneration,
    detailEpoch,
    dialogGeneration: coordinates.dialogGeneration,
    operationId: ++withdrawalOperationSequence,
    procurementId: coordinates.procurementId,
    expectedVersionId: coordinates.expectedVersionId,
    expectedApprovalInstanceId:
      coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: coordinates.expectedNodeIndex
  });
  withdrawalBusyOwnerId = context.operationId;
  actionBusy.value = true;
  confirmation.error = "";
  confirmation.errorCode = null;
  return context;
}

function sameWithdrawalContext(
  left: SpotProcurementWithdrawalActionContext,
  right: SpotProcurementWithdrawalActionContext
) {
  return (
    left.action === right.action &&
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.procurementId === right.procurementId &&
    left.expectedVersionId === right.expectedVersionId &&
    left.expectedApprovalInstanceId ===
      right.expectedApprovalInstanceId &&
    left.expectedNodeIndex === right.expectedNodeIndex
  );
}

function preparedWithdrawalIsCurrent(
  context: SpotProcurementWithdrawalActionContext,
  result: PrepareSpotProcurementWithdrawalActionResult
) {
  return (
    result.status === "ready" &&
    sameWithdrawalContext(context, result.context) &&
    withdrawalContextIsCurrent(context)
  );
}

function completeWithdrawal(
  context: SpotProcurementWithdrawalActionContext
) {
  if (!withdrawalContextIsCurrent(context)) return;
  confirmation.visible = false;
  confirmation.error = "";
  confirmation.errorCode = null;
  reviewComment.value = "";
  reviewSelfReviewReason.value = "";
  reviewConfirmationPassword.value = "";
  clearReviewError();
  latestApprovalFlow.value = null;
  inlineApprovalPanelRef.value?.reset?.();
  showSuccess(
    "采购审批已撤回，并已生成新的可修改采购草稿。"
  );
  return loadDetail().finally(() => {
    progressReloadNonce.value += 1;
  });
}

function failWithdrawal(
  context: SpotProcurementWithdrawalActionContext,
  error: unknown
) {
  if (!withdrawalContextIsCurrent(context)) return;
  confirmation.error =
    formatUnknownApiError(error, "采购审批撤回失败");
  confirmation.errorCode = readStructuredErrorCode(error);
}

function finishWithdrawal(
  context: SpotProcurementWithdrawalActionContext
) {
  if (withdrawalBusyOwnerId !== context.operationId) return;
  withdrawalBusyOwnerId = 0;
  actionBusy.value = false;
}

function confirmWithdrawal() {
  return executeSpotProcurementWithdrawalAction({
    action: "withdraw",
    capture: captureWithdrawalContext,
    preflight: (context) =>
      prepareSpotProcurementWithdrawalAction({
        ...context,
        isCurrent: withdrawalContextIsCurrent
      }),
    current: preparedWithdrawalIsCurrent,
    complete: completeWithdrawal,
    fail: failWithdrawal,
    finish: finishWithdrawal
  });
}

async function confirmAction(values: { reason: string; password: string }) {
  const current = detail.value;
  if (
    !current ||
    !confirmation.procurementId ||
    current.procurement.id !== confirmation.procurementId
  ) {
    confirmation.visible = false;
    showError(new Error("采购记录已切换，本次确认未执行"), "操作失败");
    return;
  }
  actionBusy.value = true;
  try {
    if (confirmation.kind === "close") {
      await closeSpotProcurementWithCapability(current.procurement.id, values.reason);
      showSuccess("零星采购已标记完成。");
    } else if (confirmation.kind === "void") {
      await voidSpotProcurementWithCapability(current.procurement.id, {
        reason: values.reason
      });
      showSuccess("零星采购已撤销。");
    } else {
      await downloadSpotProcurementApprovalFormWithCapability(
        current.procurement.id,
        current.applicationPdf.businessType,
        current.applicationPdf.businessId,
        { downloadReason: "零星采购审批单下载" }
      );
      showSuccess("采购审批单已开始下载。");
    }
    confirmation.visible = false;
    await loadDetail();
  } catch (error) {
    showError(error, "操作失败");
  } finally {
    actionBusy.value = false;
  }
}

async function updateSpotProcurementDraftWithCapability(
  procurementId: string,
  body: Parameters<typeof updateSpotProcurementDraft>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "edit_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购草稿不可编辑");
  return updateSpotProcurementDraft(procurementId, body);
}

async function createSpotProcurementVersionWithCapability(
  procurementId: string,
  body: Parameters<typeof createSpotProcurementVersion>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "create_version" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不可创建新版本");
  return createSpotProcurementVersion(procurementId, body);
}

async function abandonSpotProcurementDraftWithCapability(
  procurementId: string,
  body: Parameters<typeof abandonSpotProcurementDraft>[1]
) {
  return body.action === "delete_pristine_draft"
    ? deletePristineSpotProcurementDraftWithCapability(procurementId, body)
    : abandonSpotProcurementApplicationWithCapability(procurementId, body);
}

async function deletePristineSpotProcurementDraftWithCapability(
  procurementId: string,
  body: Parameters<typeof abandonSpotProcurementDraft>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "delete_pristine_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不是可删除的纯净草稿");
  return abandonSpotProcurementDraft(procurementId, {
    action: "delete_pristine_draft",
    reason: body.reason
  });
}

async function abandonSpotProcurementApplicationWithCapability(
  procurementId: string,
  body: Parameters<typeof abandonSpotProcurementDraft>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "abandon_application" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购申请不可放弃");
  return abandonSpotProcurementDraft(procurementId, {
    action: "abandon_application",
    reason: body.reason
  });
}

async function recreateSpotProcurementPaymentDraftWithCapability(
  procurementId: string
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "create_payment_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不可重新创建付款草稿");
  return recreateSpotProcurementPaymentDraft(procurementId);
}

async function uploadSpotProcurementCloseFileWithCapability(
  procurementId: string,
  file: File,
  idempotencyKey?: string
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "close_procurement" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不可上传完成附件，请刷新后重试");
  return uploadSpotProcurementCloseFile(procurementId, file, file.name, idempotencyKey);
}

async function downloadPrivateFileByTicketWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号不能下载该完成附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function closeSpotProcurementWithCapability(
  procurementId: string,
  reason?: string,
  closeAttachmentFileIds?: string[]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "close_procurement" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不可标记完成，请刷新后重试");
  return closeSpotProcurement(procurementId, reason, closeAttachmentFileIds);
}

async function voidSpotProcurementWithCapability(
  procurementId: string,
  body: Parameters<typeof voidSpotProcurement>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "void_procurement" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购不可作废");
  return voidSpotProcurement(procurementId, body);
}

async function downloadSpotProcurementApprovalFormWithCapability(
  procurementId: string,
  businessType: string,
  businessId: string,
  body: { confirmationPassword?: string; downloadReason?: string } = {}
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "download_application_pdf" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购审批单不可下载");
  return downloadApprovalForm(businessType, businessId, body);
}

async function uploadSpotProcurementDraftFileWithCapability(
  procurementId: string,
  file: File
) {
  const capability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) {
    throw new Error("零星采购坐标已变化，请刷新详情后重试");
  }
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "edit_draft" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购草稿不可上传附件");
  return uploadSpotProcurementDraftFile(
    procurementId,
    file,
    file.name
  );
}

function openAbnormalTerminationRequest() {
  const current = detail.value;
  const action = spotProcurementCapability.value?.availableActions.find(
    (item) => item.key === "request_abnormal_termination"
  );
  if (
    !current ||
    current.procurement.id !== spotProcurementCapability.value?.procurement.id ||
    !action?.enabled
  ) {
    return;
  }
  abnormalTerminationRequestProcurementId.value = current.procurement.id;
  abnormalTerminationRequestError.value = "";
  abnormalTerminationRequestErrorCode.value = null;
  abnormalTerminationRequestVisible.value = true;
}

function openAbnormalTerminationConfirm() {
  const current = detail.value;
  const action = spotProcurementCapability.value?.availableActions.find(
    (item) => item.key === "confirm_abnormal_termination"
  );
  if (
    !current ||
    current.procurement.id !== spotProcurementCapability.value?.procurement.id ||
    !action?.enabled
  ) {
    return;
  }
  abnormalTerminationConfirmProcurementId.value = current.procurement.id;
  abnormalTerminationConfirmError.value = "";
  abnormalTerminationConfirmErrorCode.value = null;
  abnormalTerminationConfirmVisible.value = true;
}

function openAbnormalTerminationReject() {
  const current = detail.value;
  const action = spotProcurementCapability.value?.availableActions.find(
    (item) => item.key === "reject_abnormal_termination"
  );
  if (
    !current ||
    current.procurement.id !== spotProcurementCapability.value?.procurement.id ||
    !action?.enabled
  ) {
    return;
  }
  abnormalTerminationRejectProcurementId.value = current.procurement.id;
  abnormalTerminationRejectError.value = "";
  abnormalTerminationRejectErrorCode.value = null;
  abnormalTerminationRejectVisible.value = true;
}

function openAbnormalTerminationWithdraw() {
  const current = detail.value;
  const action = spotProcurementCapability.value?.availableActions.find(
    (item) => item.key === "withdraw_abnormal_termination"
  );
  if (
    !current ||
    current.procurement.id !== spotProcurementCapability.value?.procurement.id ||
    !action?.enabled
  ) {
    return;
  }
  abnormalTerminationWithdrawProcurementId.value = current.procurement.id;
  abnormalTerminationWithdrawError.value = "";
  abnormalTerminationWithdrawErrorCode.value = null;
  abnormalTerminationWithdrawVisible.value = true;
}

function captureAbnormalTerminationContext(
  procurementIdValue: string
): AbnormalTerminationActionContext {
  return {
    procurementId: procurementIdValue,
    routeGeneration: detailRouteGeneration
  };
}

function abnormalTerminationContextIsCurrent(
  context: AbnormalTerminationActionContext,
  selectedProcurementId: string
) {
  return Boolean(context.procurementId) &&
    context.procurementId === procurementId.value &&
    context.procurementId === selectedProcurementId &&
    context.routeGeneration === detailRouteGeneration;
}

function requireCurrentAbnormalTerminationRequestProcurementId(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationRequestProcurementId.value
    )
  ) {
    throw new Error("异常终止操作上下文已失效，请重新打开发起确认");
  }
  return context.procurementId;
}

function requireCurrentAbnormalTerminationConfirmProcurementId(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationConfirmProcurementId.value
    )
  ) {
    throw new Error("异常终止操作上下文已失效，请重新打开终止确认");
  }
  return context.procurementId;
}

function requireCurrentAbnormalTerminationRejectProcurementId(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationRejectProcurementId.value
    )
  ) {
    throw new Error("异常终止驳回上下文已失效，请重新打开");
  }
  return context.procurementId;
}

function requireCurrentAbnormalTerminationWithdrawProcurementId(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationWithdrawProcurementId.value
    )
  ) {
    throw new Error("异常终止撤回上下文已失效，请重新打开");
  }
  return context.procurementId;
}

function completeAbnormalTerminationRequest(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationRequestProcurementId.value
    )
  ) {
    return;
  }
  abnormalTerminationRequestVisible.value = false;
  showSuccess("异常终止已发起，等待确认。");
  return loadDetail();
}

function failAbnormalTerminationRequest(
  error: unknown,
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationRequestProcurementId.value
    )
  ) {
    return;
  }
  abnormalTerminationRequestError.value =
    formatUnknownApiError(error, "异常终止发起失败");
  abnormalTerminationRequestErrorCode.value = readStructuredErrorCode(error);
}

async function completeAbnormalTerminationConfirm(
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationConfirmProcurementId.value
    )
  ) {
    return;
  }
  const terminationId = detail.value?.abnormalTermination?.id || "";
  abnormalTerminationConfirmVisible.value = false;
  showSuccess("零星采购已异常终止，历史事实继续保留。");
  await loadDetail();
  await notifySpotProcurementContinuousApprovalCompleted({
    action: "confirm_abnormal_termination",
    businessType: "spot_procurement_abnormal_termination",
    businessId: terminationId || detail.value?.abnormalTermination?.id || context.procurementId || procurementId.value
  });
}

async function failAbnormalTerminationConfirm(
  error: unknown,
  context: AbnormalTerminationActionContext
) {
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationConfirmProcurementId.value
    )
  ) {
    return;
  }
  const stolenCheck = await checkSpotProcurementStolenError(
    error,
    "异常终止确认失败",
    {
      action: "confirm_abnormal_termination",
      businessType: "spot_procurement_abnormal_termination",
      businessId: detail.value?.abnormalTermination?.id || context.procurementId || procurementId.value
    }
  );
  if (
    !abnormalTerminationContextIsCurrent(
      context,
      abnormalTerminationConfirmProcurementId.value
    )
  ) {
    return;
  }
  if (stolenCheck.handledAsStolen) {
    abnormalTerminationConfirmVisible.value = false;
    abnormalTerminationConfirmError.value = "";
    abnormalTerminationConfirmErrorCode.value = null;
    return;
  }
  abnormalTerminationConfirmError.value = stolenCheck.errorMessage;
  abnormalTerminationConfirmErrorCode.value = readStructuredErrorCode(error);
}

function finishAbnormalTerminationAction(
  context: AbnormalTerminationActionContext,
  selectedProcurementId: string
) {
  if (!abnormalTerminationContextIsCurrent(context, selectedProcurementId)) {
    return;
  }
  actionBusy.value = false;
}

function requestAbnormalTerminationAction(values: { reason: string }) {
  const context = captureAbnormalTerminationContext(
    abnormalTerminationRequestProcurementId.value
  );
  const request = requestSpotProcurementAbnormalTermination(
    requireCurrentAbnormalTerminationRequestProcurementId(context),
    { reason: values.reason }
  );
  actionBusy.value = true;
  abnormalTerminationRequestError.value = "";
  abnormalTerminationRequestErrorCode.value = null;
  return request
    .then(() => completeAbnormalTerminationRequest(context))
    .catch((error) => failAbnormalTerminationRequest(error, context))
    .finally(() =>
      finishAbnormalTerminationAction(
        context,
        abnormalTerminationRequestProcurementId.value
      )
    );
}

function confirmAbnormalTerminationAction() {
  const context = captureAbnormalTerminationContext(
    abnormalTerminationConfirmProcurementId.value
  );
  const request = confirmSpotProcurementAbnormalTermination(
    requireCurrentAbnormalTerminationConfirmProcurementId(context)
  );
  actionBusy.value = true;
  abnormalTerminationConfirmError.value = "";
  abnormalTerminationConfirmErrorCode.value = null;
  return request
    .then(() => completeAbnormalTerminationConfirm(context))
    .catch((error) => failAbnormalTerminationConfirm(error, context))
    .finally(() =>
      finishAbnormalTerminationAction(
        context,
        abnormalTerminationConfirmProcurementId.value
      )
    );
}

function rejectAbnormalTerminationAction(values: { reason: string }) {
  const context = captureAbnormalTerminationContext(
    abnormalTerminationRejectProcurementId.value
  );
  const request = rejectSpotProcurementAbnormalTermination(
    requireCurrentAbnormalTerminationRejectProcurementId(context),
    { reason: values.reason }
  );
  actionBusy.value = true;
  abnormalTerminationRejectError.value = "";
  abnormalTerminationRejectErrorCode.value = null;
  return request
    .then(() => {
      if (
        !abnormalTerminationContextIsCurrent(
          context,
          abnormalTerminationRejectProcurementId.value
        )
      ) {
        return;
      }
      abnormalTerminationRejectVisible.value = false;
      showSuccess("已驳回异常终止申请，采购可继续正常办理或关单。");
      return loadDetail();
    })
    .catch((error) => {
      if (
        !abnormalTerminationContextIsCurrent(
          context,
          abnormalTerminationRejectProcurementId.value
        )
      ) {
        return;
      }
      abnormalTerminationRejectError.value = formatUnknownApiError(
        error,
        "驳回异常终止失败"
      );
      abnormalTerminationRejectErrorCode.value = readStructuredErrorCode(error);
    })
    .finally(() =>
      finishAbnormalTerminationAction(
        context,
        abnormalTerminationRejectProcurementId.value
      )
    );
}

function withdrawAbnormalTerminationAction(values: { reason?: string }) {
  const context = captureAbnormalTerminationContext(
    abnormalTerminationWithdrawProcurementId.value
  );
  const request = withdrawSpotProcurementAbnormalTermination(
    requireCurrentAbnormalTerminationWithdrawProcurementId(context),
    { reason: values.reason }
  );
  actionBusy.value = true;
  abnormalTerminationWithdrawError.value = "";
  abnormalTerminationWithdrawErrorCode.value = null;
  return request
    .then(() => {
      if (
        !abnormalTerminationContextIsCurrent(
          context,
          abnormalTerminationWithdrawProcurementId.value
        )
      ) {
        return;
      }
      abnormalTerminationWithdrawVisible.value = false;
      showSuccess("已撤回异常终止申请，采购恢复正常办理。");
      return loadDetail();
    })
    .catch((error) => {
      if (
        !abnormalTerminationContextIsCurrent(
          context,
          abnormalTerminationWithdrawProcurementId.value
        )
      ) {
        return;
      }
      abnormalTerminationWithdrawError.value = formatUnknownApiError(
        error,
        "撤回异常终止失败"
      );
      abnormalTerminationWithdrawErrorCode.value =
        readStructuredErrorCode(error);
    })
    .finally(() =>
      finishAbnormalTerminationAction(
        context,
        abnormalTerminationWithdrawProcurementId.value
      )
    );
}

function runPrimaryAction() {
  const key = primaryAction.value?.key;
  if (key === "submit_approval") void runSubmit();
  else if (key === "review_approval") void scrollToInlineApproval();
  else if (key === "withdraw_approval") openConfirmation("withdraw");
  else if (key === "create_direct_payment") directPaymentVisible.value = true;
  else if (key === "close_procurement") openConfirmation("close");
  else if (key === "create_version") openEdit("version");
  else if (key === "create_payment_draft") void recreatePaymentDraft();
}

function openEmployeeAdvanceReimbursement() {
  if (!detail.value) return;
  openRouteInNewTab(router, {
    path: "/费用与报销工作台/新建",
    query: {
      spotProcurementId: detail.value.procurement.id,
      projectId: detail.value.procurement.project.id
    }
  });
}

function openBorrowPettyCash() {
  if (!detail.value) return;
  openRouteInNewTab(router, {
    path: "/费用与报销工作台/新建",
    query: {
      type: "loan",
      projectId: detail.value.procurement.project.id
    }
  });
}

async function onDirectPaymentCreated(created: { id: string; code: string; status: string }) {
  showSuccess(
    created.status === "approval_pending"
      ? `付款申请 ${created.code} 已直接提交审批。`
      : `付款草稿 ${created.code} 已保存。`
  );
  activeTab.value = "payments";
  await loadDetail();
}

function showSuccess(message: string) {
  actionState.value = "success";
  actionMessage.value = message;
}

function showError(error: unknown, fallback: string) {
  actionState.value = "error";
  actionMessage.value = formatUnknownApiError(error, fallback);
}

function requiredText(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label}不能为空`);
  return normalized;
}

function requiredQuantity(value: string) {
  const normalized = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(normalized) || Number(normalized) <= 0) {
    throw new Error("采购数量必须大于 0，最多4位小数");
  }
  return normalized;
}

function optionalText(value: string) {
  const normalized = value.trim();
  return normalized || null;
}

function extractEditUploadFile(entry: JgUploaderFileItem & { raw?: File }): File | null {
  if (entry.localFile instanceof File) return entry.localFile;
  if (entry.raw instanceof File) return entry.raw;
  return null;
}

function clearDetailRouteContext() {
  discardEdit();
  cleanupUncommittedCloseAttachments();
  closeUploaderItems.value = [];
  activeTab.value = "overview";
  detailRouteGeneration += 1;
  detailLoadRequestId += 1;
  submitOperationId += 1;
  detailEpoch += 1;
  lastProgressSyncKey = "";
  latestApprovalFlow.value = null;
  invalidateReviewDialog(true);
  invalidateWithdrawalDialog(true);
  reviewComment.value = "";
  reviewSelfReviewReason.value = "";
  reviewConfirmationPassword.value = "";
  clearReviewError();
  inlineApprovalPanelRef.value?.reset?.();
  reviewBusyOwnerId = 0;
  withdrawalBusyOwnerId = 0;
  spotProcurementCapability.value = null;
  detail.value = null;
  loading.value = false;
  actionBusy.value = false;
  loadError.value = "";
  actionMessage.value = "";
  directPaymentVisible.value = false;
  confirmation.visible = false;
  confirmation.procurementId = "";
  confirmation.error = "";
  confirmation.errorCode = null;
  abnormalTerminationRequestVisible.value = false;
  abnormalTerminationRequestError.value = "";
  abnormalTerminationRequestErrorCode.value = null;
  abnormalTerminationRequestProcurementId.value = "";
  abnormalTerminationConfirmVisible.value = false;
  abnormalTerminationConfirmError.value = "";
  abnormalTerminationConfirmErrorCode.value = null;
  abnormalTerminationConfirmProcurementId.value = "";
  abnormalTerminationRejectVisible.value = false;
  abnormalTerminationRejectError.value = "";
  abnormalTerminationRejectErrorCode.value = null;
  abnormalTerminationRejectProcurementId.value = "";
  abnormalTerminationWithdrawVisible.value = false;
  abnormalTerminationWithdrawError.value = "";
  abnormalTerminationWithdrawErrorCode.value = null;
  abnormalTerminationWithdrawProcurementId.value = "";
  editProjectSwitchRequestId += 1;
  editAutosaveSaver.cancel();
}

const isMobile = useCompactViewport();

let unregisterContinuousDraftHandler: (() => void) | null = null;

watch(procurementId, () => {
  clearDetailRouteContext();
  void loadDetail();
});
onMounted(() => {
  unregisterContinuousDraftHandler = registerApprovalDraftHandler({
    isDirty: () => Boolean(editVisible.value && hasUnsavedEdit.value),
    discard: () => {
      discardEdit();
    }
  });
  if (typeof window !== "undefined") window.addEventListener("beforeunload", beforeEditUnload);
  void loadDetail();
});
onBeforeUnmount(() => {
  unregisterContinuousDraftHandler?.();
  unregisterContinuousDraftHandler = null;
  if (typeof window !== "undefined") window.removeEventListener("beforeunload", beforeEditUnload);
  editProjectSwitchRequestId += 1;
  editAutosaveSaver.cancel();
  reviewComponentActive = false;
  withdrawalComponentActive = false;
  clearDetailRouteContext();
});
</script>

<template>
  <JgApprovalDetailShell class="spot-procurement-detail jg-responsive-detail">
    <router-link
      class="procurement-detail-back"
      to="/零星采购工作台"
    >
      返回零星采购工作台
    </router-link>
    <BusinessFeedback
      v-if="loading && !detail"
      state="loading"
      title="正在读取零星采购详情"
      description="正在核对采购申请、审批、付款、收货与附件事实。"
    />
    <BusinessFeedback
      v-else-if="loadError"
      state="permission"
      title="零星采购详情暂不可用"
      :description="loadError"
      action-label="重新加载"
      @action="loadDetail"
    />

    <template v-if="detail">
      <JgDetailHeader
        :business-code="detail.procurement.code"
        :title="spotProcurementHeaderTitle"
        :status="detail.procurement.statusLabel"
        :status-tone="statusTone(detail.procurement.status)"
        :owner="detail.currentVersion.purchaserName ?? detail.procurement.handler.name"
        :current-node="detail.approval.currentNodeName"
        :next-step="spotNextStepLabel"
        :requested-amount="spotHeaderAmountDisplay"
        :amount-label="detail.currentVersion.requestProtocolVersion === 2 ? '申请预计金额' : '申请/关联金额'"
        :primary-action-label="primaryAction?.label ?? ''"
        :primary-action-disabled="actionBusy"
        @primary-action="runPrimaryAction"
      >
        <template #actions>
          <t-button
            v-if="detail.procurement.status === 'draft' && submitApprovalAction?.enabled && primaryAction?.key !== 'submit_approval'"
            theme="primary"
            size="medium"
            :loading="actionBusy"
            @click="runSubmit"
          >
            {{ submitApprovalAction.label || "提交采购审批" }}
          </t-button>
          <t-button
            v-if="detail.procurement.status === 'draft' && actionEnabled('edit_draft')"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openEdit()"
          >
            {{ actionLabel("edit_draft") || "编辑草稿" }}
          </t-button>
          <t-button
            v-if="actionEnabled('delete_pristine_draft')"
            theme="danger"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openDraftLifecycleDialog('delete_pristine_draft')"
          >
            {{ actionLabel("delete_pristine_draft") || "删除草稿" }}
          </t-button>
          <t-button
            v-if="actionEnabled('abandon_application')"
            theme="danger"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openDraftLifecycleDialog('abandon_application')"
          >
            {{ actionLabel("abandon_application") || "放弃申请" }}
          </t-button>
          <t-button
            v-if="withdrawalApprovalEnabled && primaryAction?.key !== 'withdraw_approval'"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openConfirmation('withdraw')"
          >
            {{ actionLabel("withdraw_approval") || "撤回审批" }}
          </t-button>
          <t-button
            v-if="actionEnabled('create_version')"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openEdit('version')"
          >
            {{ actionLabel("create_version") }}
          </t-button>
          <t-button
            v-if="actionEnabled('download_application_pdf')"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openConfirmation('download')"
          >
            {{ actionLabel("download_application_pdf") }}
          </t-button>
          <t-button
            v-if="actionEnabled('void_procurement')"
            theme="danger"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openConfirmation('void')"
          >
            {{ actionLabel("void_procurement") }}
          </t-button>
          <t-button
            v-if="actionEnabled('request_abnormal_termination')"
            theme="danger"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openAbnormalTerminationRequest"
          >
            {{ actionLabel("request_abnormal_termination") }}
          </t-button>
          <t-button
            v-if="actionEnabled('confirm_abnormal_termination')"
            theme="danger"
            size="medium"
            :disabled="actionBusy"
            @click="openAbnormalTerminationConfirm"
          >
            {{ actionLabel("confirm_abnormal_termination") }}
          </t-button>
          <t-button
            v-if="actionEnabled('reject_abnormal_termination')"
            theme="danger"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openAbnormalTerminationReject"
          >
            {{ actionLabel("reject_abnormal_termination") }}
          </t-button>
          <t-button
            v-if="actionEnabled('withdraw_abnormal_termination')"
            variant="outline"
            size="medium"
            :disabled="actionBusy"
            @click="openAbnormalTerminationWithdraw"
          >
            {{ actionLabel("withdraw_abnormal_termination") }}
          </t-button>
        </template>
      </JgDetailHeader>
      <details
        v-if="detail.procurement.status === 'draft'"
        class="detail-risk-collapse"
      >
        <summary>查看审批风控摘要</summary>
        <JgApprovalRiskSummaryCard
          business-type="spot_procurement"
          :business-id="detail.procurement.id"
          :refresh-key="`${detail.currentVersion.id}:${detail.procurement.status}`"
        />
      </details>
      <JgApprovalRiskSummaryCard
        v-else
        business-type="spot_procurement"
        :business-id="detail.procurement.id"
        :refresh-key="`${detail.currentVersion.id}:${detail.procurement.status}`"
      />
      <MultiDutySmsStatusPanel
        v-if="auth.user?.id && detail.procurement.id === procurementId && detail.currentVersion.requestProtocolVersion === 2 && (actionEnabled('review_approval') || detail.purchaseTask?.canHandle || (detail.procurement.status === 'draft' && detail.currentVersion.versionNo > 1 && actionEnabled('edit_draft')))"
        :key="`${auth.user.id}:${detail.procurement.id}:${detail.currentVersion.id}:${detail.procurement.status}`"
        domain="spot-procurements"
        :business-id="detail.procurement.id"
      />

      <BusinessFeedback
        v-if="actionMessage"
        :state="actionState"
        :title="actionState === 'success' ? '操作已完成' : '操作未完成'"
        :description="actionMessage"
      />

      <ApprovalRejectionBanner
        business-type="spot_procurement_version"
        :business-id="detail.currentVersion.id"
        :active="['draft', 'rejected', 'returned'].includes(detail.procurement.status)"
        :refresh-key="`${detail.currentVersion.id}:${detail.procurement.status}:${progressReloadNonce}`"
      />

      <JgDetailTabs
        v-model="activeTab"
        :tabs="detailTabs"
      />

      <section
        v-if="activeTab === 'overview'"
        class="detail-panel"
      >
        <t-alert
          v-if="spotPostApprovalGuidance"
          theme="info"
          :title="spotPostApprovalGuidance.title"
          :message="spotPostApprovalGuidance.message"
        />
        <div
          v-if="hasOverviewPostApprovalActions"
          class="action-buttons"
        >
          <t-button
            v-if="actionEnabled('create_direct_payment')"
            theme="primary"
            @click="directPaymentVisible = true"
          >
            发起零星材料付款审批
          </t-button>
          <t-button
            v-if="detail.canAdvanceReimburse !== false"
            variant="outline"
            @click="openEmployeeAdvanceReimbursement"
          >
            员工垫付报销
          </t-button>
          <t-button
            v-if="detail.canAdvanceReimburse !== false || actionEnabled('create_direct_payment')"
            variant="outline"
            @click="openBorrowPettyCash"
          >
            先借备用金
          </t-button>
          <t-button
            v-if="actionEnabled('close_procurement')"
            variant="outline"
            @click="openConfirmation('close')"
          >
            标记采购完成
          </t-button>
        </div>
        <section
          v-if="showSpotSettlementSummaryCard && spotSettlementSummary"
          class="spot-settlement-summary-card"
          aria-label="采购结算占用与关联单据"
        >
          <div class="spot-settlement-summary-card__head">
            <h3>采购结算占用汇总</h3>
            <t-tag
              v-if="spotSettlementSummary.overEstimated"
              size="small"
              theme="warning"
              variant="light"
            >
              总占用已超预估
            </t-tag>
            <t-tag
              v-else-if="spotSettlementSummary.inProgressCount > 0"
              size="small"
              theme="primary"
              variant="light"
            >
              进行中 {{ spotSettlementSummary.inProgressCount }} 笔
            </t-tag>
            <t-tag
              v-if="(spotSettlementSummary.draftTotalCount ?? 0) > 0"
              size="small"
              theme="default"
              variant="light"
            >
              另含 {{ spotSettlementSummary.draftTotalCount }} 笔未提交草稿（不计入占用额）
            </t-tag>
          </div>
          <div class="spot-settlement-kpi-grid">
            <div class="spot-settlement-kpi">
              <span class="spot-settlement-kpi__label">申请预估额</span>
              <strong class="spot-settlement-kpi__value jg-money">
                {{ spotSettlementSummary.estimatedAmountCents !== null ? formatCentsDisplay(spotSettlementSummary.estimatedAmountCents) : "待明确" }}
              </strong>
            </div>
            <div class="spot-settlement-kpi">
              <span class="spot-settlement-kpi__label">累计直付（{{ spotSettlementSummary.directPaymentCount }} 笔）</span>
              <strong class="spot-settlement-kpi__value jg-money">
                {{ formatCentsDisplay(spotSettlementSummary.directPaymentRequestedAmountCents) }}
              </strong>
              <span class="spot-settlement-kpi__meta">
                已实付 {{ formatCentsDisplay(spotSettlementSummary.directPaymentPaidAmountCents) }}
              </span>
            </div>
            <div class="spot-settlement-kpi">
              <span class="spot-settlement-kpi__label">累计报销（{{ spotSettlementSummary.reimbursementCount }} 笔）</span>
              <strong class="spot-settlement-kpi__value jg-money">
                {{ spotReimbursementSummaryDisplay.value }}
              </strong>
              <span
                v-if="spotReimbursementSummaryDisplay.meta"
                class="spot-settlement-kpi__meta"
              >
                {{ spotReimbursementSummaryDisplay.meta }}
              </span>
            </div>
            <div
              class="spot-settlement-kpi"
              :class="{ 'spot-settlement-kpi--warning': spotSettlementSummary.overEstimated }"
            >
              <span class="spot-settlement-kpi__label">总占用额（直付 + 报销）</span>
              <strong class="spot-settlement-kpi__value jg-money">
                {{ formatCentsDisplay(spotSettlementSummary.totalOccupiedAmountCents) }}
              </strong>
            </div>
          </div>
          <div
            v-if="detail.payments.length || (detail.advanceReimbursements?.length ?? 0) > 0"
            class="spot-settlement-links"
          >
            <div
              v-if="detail.payments.length"
              class="spot-settlement-links__group"
            >
              <span class="spot-settlement-links__label">关联付款单：</span>
              <div class="spot-settlement-links__items">
                <span
                  v-for="payment in detail.payments"
                  :key="payment.id"
                  class="spot-settlement-link-pill"
                >
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="paymentDetailUrl(payment.id)"
                    :label="payment.code"
                  />
                  <t-tag
                    size="small"
                    variant="light"
                  >
                    {{ payment.statusLabel }}
                  </t-tag>
                </span>
              </div>
            </div>
            <div
              v-if="detail.advanceReimbursements?.length"
              class="spot-settlement-links__group"
            >
              <span class="spot-settlement-links__label">关联报销单：</span>
              <div class="spot-settlement-links__items">
                <span
                  v-for="claim in detail.advanceReimbursements"
                  :key="claim.id"
                  class="spot-settlement-link-pill"
                >
                  <JgBusinessRecordLink
                    :new-tab="true"
                    business-type="expense_claim"
                    :record-id="claim.id"
                    :label="claim.code"
                  />
                  <t-tag
                    size="small"
                    variant="light"
                  >
                    {{ spotLinkedClaimStatusLabel(claim.status) }}
                  </t-tag>
                </span>
              </div>
            </div>
          </div>
        </section>
        <MergedReimbursementNoticeCard
          v-if="detail.mergedReimbursement || (detail.invoiceAttachments?.length ?? 0) > 0"
          :merged-reimbursement="detail.mergedReimbursement"
          :invoice-attachments="detail.invoiceAttachments"
          :busy="actionBusy"
        />
        <t-alert
          v-if="detail.procurement.status === 'closed'"
          theme="success"
          title="采购已完成"
          :message="`${detail.procurement.closedByName ? `本采购申请已由 ${detail.procurement.closedByName} 确认完成` : '本采购申请已确认完成'}，不再受理新增付款或报销申请；已生成的付款单可正常推进实付，审批单及关联凭证可随时查阅下载。发票资料可在付款详情页继续补传。`"
        />
        <section
          v-if="showSpotCloseInfoCard"
          class="spot-close-info-card"
        >
          <header class="spot-close-info-card__head">
            <h3>完成信息</h3>
            <span>记录本次采购完成经办信息与留存附件</span>
          </header>
          <dl class="detail-grid">
            <div v-if="detail.procurement.closedByName">
              <dt>完成人</dt><dd>{{ detail.procurement.closedByName }}</dd>
            </div>
            <div v-if="detail.procurement.closedAt">
              <dt>完成时间</dt><dd>{{ dateTime(detail.procurement.closedAt) }}</dd>
            </div>
            <div
              v-if="detail.procurement.closeNote"
              class="detail-grid__wide"
            >
              <dt>完成说明</dt><dd>{{ detail.procurement.closeNote }}</dd>
            </div>
          </dl>
          <div
            v-if="spotCloseAttachmentGalleryItems.length"
            class="spot-close-info-card__attachments"
          >
            <h4>完成附件（{{ spotCloseAttachmentGalleryItems.length }} 份）</h4>
            <JgInlineFileGallery
              :items="spotCloseAttachmentGalleryItems"
              :busy="actionBusy"
              preview-reason="零星采购完成附件在线预览"
              download-reason="核对零星采购完成附件"
            />
          </div>
        </section>
        <header class="spot-detail-section-head">
          <h2>
            零星/小额材料采购申请表
            <JgBusinessHelp
              title="申请预计与实际采购分开"
              text="预计数量与价格供采购核对，不限制实际采购与实际付款金额；审批通过后可直接发起付款审批或员工垫付报销。"
            />
          </h2>
          <p v-if="detail.procurement.status === 'draft'">
            填写生产零星材料需求，未知数量、单位、到位日和预计金额可留空。
          </p>
          <p v-else>
            采购申请单只读留档；预计数量与金额供核对参考，实际付款与报销以关联单据为准。
          </p>
        </header>
        <dl class="detail-grid">
          <div class="detail-grid__wide">
            <dt>项目名称</dt><dd>{{ detail.procurement.project.code }} · {{ detail.procurement.project.name }}</dd>
          </div>
          <div><dt>系统申请单编号</dt><dd>{{ detail.procurement.code }}</dd></div>
          <div><dt>申请部门</dt><dd>{{ cleanDepartmentDisplay(detail.currentVersion.applicationDepartment) }}</dd></div>
          <div><dt>申请人</dt><dd>{{ detail.currentVersion.applicationName ?? detail.procurement.applicant.name }}</dd></div>
          <div><dt>{{ detail.currentVersion.requestProtocolVersion === 2 ? "制单经办人" : "采购人" }}</dt><dd>{{ detail.currentVersion.purchaserName ?? detail.procurement.handler.name }}</dd></div>
          <div><dt>采购部门</dt><dd>{{ cleanDepartmentDisplay(detail.currentVersion.purchaserDepartment) }}</dd></div>
          <div><dt>申请预计总金额</dt><dd>{{ spotEffectiveEstimatedTotalDisplay }}</dd></div>
          <div><dt>要求采购到位日期</dt><dd>{{ dateOnly(detail.currentVersion.requestedArrivalAt) }}</dd></div>
          <div><dt>更新时间</dt><dd>{{ dateTime(detail.procurement.updatedAt) }}</dd></div>
          <div class="detail-grid__wide">
            <dt>物资用途及采购原因</dt><dd>{{ detail.currentVersion.reason }}</dd>
          </div>
          <div
            v-if="detail.currentVersion.note"
            class="detail-grid__wide"
          >
            <dt>备注</dt><dd>{{ detail.currentVersion.note }}</dd>
          </div>
        </dl>
        <section
          class="spot-detail-materials"
          aria-label="采购材料明细表"
        >
          <header class="spot-detail-materials__head">
            <h3>采购材料明细（共 {{ detail.lines.length }} 项）</h3>
            <span class="spot-detail-materials__total">
              {{ spotLinesEstimatedSummary.label }}：<strong>{{ spotLinesEstimatedSummary.totalDisplay }}</strong>
            </span>
          </header>
          <div
            v-if="!isMobile && detail.lines.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :columns="materialColumns"
              :data="detail.lines"
              :scroll="{ x: detail.currentVersion.requestProtocolVersion === 2 ? 1080 : 800 }"
            >
              <template
                v-for="field in materialFields"
                :key="field.colKey"
                #[field.colKey]="{ row }"
              >
                {{ formatSpotLineFieldCell(row, field.colKey) }}
              </template>
              <template #footerSummary>
                <div class="spot-table-summary">
                  <span>共 {{ detail.lines.length }} 项材料</span>
                  <strong>{{ spotLinesEstimatedSummary.label }}：{{ spotLinesEstimatedSummary.totalDisplay }}</strong>
                </div>
              </template>
            </t-table>
          </div>
          <div
            v-else-if="isMobile && detail.lines.length"
            class="material-cards jg-mobile-record-list"
          >
            <article
              v-for="line in detail.lines"
              :key="line.id"
              class="material-card"
            >
              <div class="version-card__head">
                <h4>{{ line.sortOrder }}. {{ line.materialName }}</h4>
                <strong>{{ formatSpotLineFieldCell(line, 'estimatedAmount') }}</strong>
              </div>
              <dl>
                <div
                  v-for="field in materialFields"
                  :key="field.colKey"
                >
                  <dt>{{ field.title }}</dt><dd>{{ formatSpotLineFieldCell(line, field.colKey) }}</dd>
                </div>
              </dl>
            </article>
            <div class="spot-table-summary spot-table-summary--mobile">
              <span>共 {{ detail.lines.length }} 项材料</span>
              <strong>{{ spotLinesEstimatedSummary.label }}：{{ spotLinesEstimatedSummary.totalDisplay }}</strong>
            </div>
          </div>
          <t-empty
            v-else
            description="暂无采购材料明细"
          />
        </section>
        <section
          v-if="detail.attachments.length"
          class="spot-detail-attachments"
          aria-label="申请附件与现场照片"
        >
          <h3>申请附件与现场照片（{{ detail.attachments.length }} 份）</h3>
          <EvidenceFileCards :files="detail.attachments" />
        </section>
        <section class="version-list">
          <h3>版本记录</h3>
          <div
            v-if="!isMobile && detail.versions.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :columns="[
                { colKey: 'versionNo', title: '版本' },
                { colKey: 'statusLabel', title: '状态' },
                { colKey: 'applicationName', title: '申请人' },
                { colKey: 'requestedArrivalAt', title: '要求到位日期' },
                { colKey: 'reason', title: '采购原因' },
                { colKey: 'updatedAt', title: '更新时间' }
              ]"
              :data="detail.versions.map((version) => ({
                ...version,
                versionNo: `V${version.versionNo}`,
                applicationName: version.applicationName ?? detail!.procurement.applicant.name,
                requestedArrivalAt: dateOnly(version.requestedArrivalAt),
                updatedAt: dateTime(version.updatedAt)
              }))"
            />
          </div>
          <div
            v-else-if="isMobile && detail.versions.length"
            class="version-cards jg-mobile-record-list"
            aria-label="移动端版本记录卡片"
          >
            <article
              v-for="version in detail.versions"
              :key="version.id"
              class="material-card"
            >
              <div class="version-card__head">
                <strong>V{{ version.versionNo }}</strong>
                <t-tag
                  size="small"
                  variant="light"
                >
                  {{ version.statusLabel }}
                </t-tag>
              </div>
              <dl>
                <div><dt>申请人</dt><dd>{{ version.applicationName ?? detail.procurement.applicant.name }}</dd></div>
                <div><dt>要求到位日期</dt><dd>{{ dateOnly(version.requestedArrivalAt) }}</dd></div>
                <div><dt>更新时间</dt><dd>{{ dateTime(version.updatedAt) }}</dd></div>
                <div class="version-card__wide">
                  <dt>采购原因</dt><dd>{{ version.reason || "—" }}</dd>
                </div>
              </dl>
            </article>
          </div>
          <t-empty
            v-else
            description="暂无版本记录"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'payments'"
        class="detail-panel"
      >
        <header>
          <h2>关联付款与垫付报销</h2>
          <p>审批通过后可直接发起 1 笔或多笔零星材料付款审批，或由员工垫付后直接关联本采购单报销；发票照片/PDF 可在付款后于付款详情页补传。</p>
        </header>
        <div
          v-if="detail.procurement.status === 'approved_in_progress'"
          class="action-buttons"
        >
          <t-button
            v-if="actionEnabled('create_direct_payment')"
            theme="primary"
            @click="directPaymentVisible = true"
          >
            发起零星材料付款审批
          </t-button>
          <t-button
            v-if="detail.canAdvanceReimburse !== false"
            variant="outline"
            @click="openEmployeeAdvanceReimbursement"
          >
            员工垫付报销
          </t-button>
          <t-button
            v-if="actionEnabled('close_procurement')"
            variant="outline"
            @click="openConfirmation('close')"
          >
            标记采购完成
          </t-button>
        </div>
        <t-alert
          v-if="detail.currentVersion.requestProtocolVersion !== 2"
          theme="info"
          title="付款事实"
          :message="
            detail.procurement.status === 'approved_in_progress'
              ? `${paymentSummaryLabel(detail)}；未提交的旧付款草稿不阻断直接发起新付款审批，历史付款单均保留在下表可查阅。`
              : paymentSummaryLabel(detail)
          "
        />
        <t-button
          v-if="detail.currentVersion.requestProtocolVersion !== 2 && linkedPayment"
          theme="primary"
          :variant="actionEnabled('create_direct_payment') ? 'outline' : 'base'"
          @click="openLinkedPayment"
        >
          {{ linkedPaymentActionLabel }}
        </t-button>
        <section>
          <h3>{{ detail.currentVersion.requestProtocolVersion === 2 ? "直接付款审批记录" : "关联付款审批记录" }}（{{ detail.payments.length }} 笔）</h3>
          <div
            v-if="detail.payments.length"
            class="jg-table-region jg-table-region--standard"
          >
            <t-table
              row-key="id"
              size="small"
              :columns="[
                { colKey: 'code', title: '付款申请编号' },
                { colKey: 'merchantName', title: '商家 / 收款对象' },
                { colKey: 'amount', title: '申请金额', align: 'right', width: 132 },
                { colKey: 'statusLabel', title: '状态', width: 128 },
                { colKey: 'handler', title: '经办人' },
                { colKey: 'updatedAt', title: '更新时间' },
                { colKey: 'operation', title: '操作', fixed: 'right', width: 96 }
              ]"
              :data="detail.payments.map((payment) => {
                const merchantPayee = resolveSpotPaymentMerchantPayeeDisplay(payment, '—');
                return {
                  ...payment,
                  merchantName: merchantPayee.combinedText,
                  merchantPayeePrimary: merchantPayee.primary,
                  merchantPayeeSubtext: merchantPayee.merchantSubtext,
                  amountDisplay: spotPaymentRowAmountDisplay(payment),
                  handler: payment.handler.name,
                  updatedAt: dateTime(payment.updatedAt)
                };
              })"
            >
              <template #merchantName="{ row }">
                <div class="payment-merchant-payee-cell">
                  <span>{{ row.merchantPayeePrimary }}</span>
                  <span
                    v-if="row.merchantPayeeSubtext"
                    class="payment-merchant-payee-cell__sub"
                  >
                    商户：{{ row.merchantPayeeSubtext }}
                  </span>
                </div>
              </template>
              <template #amount="{ row }">
                <span class="jg-money">{{ row.amountDisplay }}</span>
              </template>
              <template #statusLabel="{ row }">
                <JgStatusTag
                  :label="row.statusLabel"
                  :tone="statusSemanticToTone(spotPaymentStatusSemantic(row.status))"
                />
              </template>
              <template #operation="{ row }">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="paymentDetailUrl(row.id)"
                  :label="paymentActionLabel(row)"
                />
              </template>
            </t-table>
          </div>
          <t-empty
            v-else
            description="暂无零星材料直接付款申请；采购审批通过后可点击上方「发起零星材料付款审批」直接创建。"
          />
        </section>
        <MergedReimbursementNoticeCard
          v-if="detail.mergedReimbursement || (detail.invoiceAttachments?.length ?? 0) > 0"
          :merged-reimbursement="detail.mergedReimbursement"
          :invoice-attachments="detail.invoiceAttachments"
          :busy="actionBusy"
        />
        <section v-if="detail.advanceReimbursements?.length">
          <h3>关联的员工垫付报销（{{ detail.advanceReimbursements.length }} 笔）</h3>
          <div class="jg-table-region jg-table-region--standard">
            <t-table
              row-key="id"
              size="small"
              :columns="[
                { colKey: 'code', title: '报销单号' },
                { colKey: 'applicantName', title: '垫付报销人' },
                { colKey: 'amount', title: '报销金额', align: 'right', width: 132 },
                { colKey: 'status', title: '状态', width: 128 },
                { colKey: 'createdAt', title: '创建时间' },
                { colKey: 'operation', title: '操作', fixed: 'right', width: 96 }
              ]"
              :data="detail.advanceReimbursements.map((claim) => ({
                ...claim,
                code: claim.isMergedReimbursement ? `${claim.code}（合并 ${claim.linkedProcurementCount} 单）` : claim.code,
                amountDisplay: formatCentsDisplay(claim.requestedAmountCents),
                statusLabelText: spotLinkedClaimStatusLabel(claim.status),
                statusToneValue: spotLinkedClaimStatusTone(claim.status),
                createdAt: dateTime(claim.createdAt)
              }))"
            >
              <template #amount="{ row }">
                <span class="jg-money">{{ row.amountDisplay }}</span>
              </template>
              <template #status="{ row }">
                <JgStatusTag
                  :label="row.statusLabelText"
                  :tone="row.statusToneValue"
                />
              </template>
              <template #operation="{ row }">
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="expense_claim"
                  :record-id="row.id"
                  label="查看报销"
                />
              </template>
            </t-table>
          </div>
        </section>
      </section>

      <div
        v-if="reviewApprovalActionEnabled('review_approval')"
        id="spot-procurement-inline-approval"
        ref="inlineApprovalSectionRef"
        tabindex="-1"
        class="spot-procurement-inline-approval"
      >
        <JgInlineApprovalPanel
          ref="inlineApprovalPanelRef"
          :key="procurementId"
          :reset-key="inlineApprovalResetKey"
          v-model:comment="reviewComment"
          v-model:self-review-reason="reviewSelfReviewReason"
          v-model:confirmation-password="reviewConfirmationPassword"
          title="采购审批办理"
          :node-label="detail.approval.currentNodeName"
          next-step-hint="同意后保留本职责的手写签名，全部必需职责完成后审批才通过；退回将生成新的可修改草稿；驳回将中止当前审批。"
          :busy="actionBusy"
          :error="reviewError"
          :error-code="reviewErrorCode"
          approve-label="同意通过"
          approve-confirm-text="同意后保留本职责的手写签名，全部必需职责完成后审批才通过。确认通过？"
          approve-confirm-btn="确认通过"
          :show-return="true"
          return-label="退回申请人"
          :show-reject="true"
          reject-label="驳回"
          :reject-require-confirm="true"
          reject-confirm-text="驳回将中止当前审批，确认驳回该零星采购申请？"
          reject-confirm-btn="确认驳回"
          :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
          :requires-self-review="reviewRequiresSelfConfirmation"
          test-id="spot-procurement-inline-approval"
          @clear-error="clearReviewError"
          @approve="confirmReviewApprove"
          @return="confirmReviewReturn"
          @reject="confirmReviewReject"
        />
      </div>

      <DirectSpotPaymentDialog
        v-model:visible="directPaymentVisible"
        :procurement-id="detail.procurement.id"
        :procurement-code="detail.procurement.code"
        :project-name="`${detail.procurement.project.code} · ${detail.procurement.project.name}`"
        :lines="detail.lines"
        :settlement-summary="spotSettlementSummary"
        @created="onDirectPaymentCreated"
      />
    </template>



    <t-dialog
      attach="body"
      :visible="editVisible"
      :header="editMode === 'version' ? '创建采购变更草稿' : '编辑零星材料采购草稿'"
      width="min(1180px, 94vw)"
      :close-on-esc-keydown="!actionBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      :confirm-btn="{ content: editMode === 'version' ? '创建变更草稿' : '保存草稿', loading: actionBusy, disabled: editSaveBlocked }"
      @confirm="() => saveDraft()"
      @close="closeEdit"
    >
      <div class="edit-form">
        <p role="status">{{ editSaveStatus }}</p>
        <t-button v-if="editSaveBlocked" variant="outline" @click="checkServerDraft">核对服务器最新草稿</t-button>
        <p v-if="serverDraftCheck">{{ serverDraftCheck }}</p>
        <t-alert
          theme="info"
          title="修改采购需求内容"
          :message="detail?.currentVersion.requestProtocolVersion === 2 ? '填写材料需求和预计数值，未知可留空；保存不会提交审批。批准后由项目物资员采购。' : '旧版申请仍须完整日期、单位和数量，保留原有业务资料。'"
        />
        <label v-if="editMode === 'version'"><span>版本变更原因</span><t-textarea
          v-model="editForm.changeReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="说明为什么需要修订本次采购"
        /></label>
        <label v-if="canEditProjectInDraft">
          <span>所属项目</span>
          <t-select
            :model-value="editForm.projectId"
            :options="editProjectSelectOptions"
            filterable
            :disabled="actionBusy"
            placeholder="请选择所属项目"
            aria-label="所属项目"
            data-testid="spot-edit-project-select"
            @update:model-value="handleEditProjectSelectChange"
          />
        </label>
        <div class="edit-form__grid">
          <label><span>申请部门</span><t-input v-model="editForm.applicationDepartment" /></label>
          <label><span>申请人</span><t-input v-model="editForm.applicationName" /></label>
          <label><span>要求采购到位日期</span><t-date-picker
            v-model="editForm.requestedArrivalAt"
            value-type="YYYY-MM-DD"
          /></label>
        </div>
        <label><span>物资用途及采购原因</span><t-textarea
          v-model="editForm.reason"
          :autosize="{ minRows: 2, maxRows: 5 }"
        /></label>
        <label><span>备注（可选）</span><t-textarea
          v-model="editForm.note"
          :autosize="{ minRows: 2, maxRows: 4 }"
        /></label>
        <div>
          <span>已有附件</span>
          <small>点击附件「移除」将从本次保存结果中移除该附件；已失效附件不会带入草稿或变更草稿。</small>
          <JgInlineFileGallery
            v-if="retainedAttachmentGalleryItems.length"
            :items="retainedAttachmentGalleryItems"
            :busy="actionBusy"
            :confirm-remove="false"
            pdf-preview-mode="dialog"
            preview-reason="核对零星采购已有附件"
            download-reason="下载零星采购已有附件"
            @remove="removeRetainedAttachment"
          />
          <small v-else-if="activeEditAttachments.length">本次保存将移除全部已有有效附件。</small>
          <small v-else>暂无已有附件</small>
          <t-button
            v-if="removedActiveAttachmentCount > 0"
            size="small"
            variant="text"
            :disabled="actionBusy"
            @click="restoreRetainedAttachments"
          >
            恢复已移除的 {{ removedActiveAttachmentCount }} 份附件
          </t-button>
          <small v-if="inactiveEditAttachments.length">
            已过滤 {{ inactiveEditAttachments.length }} 份已失效附件（不带入本次保存）。
          </small>
        </div>
        <div>
          <span>补充报价单、材料清单或说明附件（可选）</span>
          <small>可补充 {{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText }}。</small>
          <JgFileUploader
            v-model="editQuotationFiles"
            variant="compact"
            multiple
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementQuotationFileError"
            :upload="uploadEditQuotationFile"
            :disabled="actionBusy"
            select-button-text="选择或拖入报价单/附件"
            preview-reason="核对零星采购补充报价附件"
            download-reason="下载零星采购补充报价附件"
            @uploaded="queueEditSave()"
            @error="(msg) => { editError = msg; }"
          />
        </div>
        <div>
          <span>补充现场参考照片（可选）</span>
          <small>{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitText }}；仅作申请参考，不作为实际采购凭证。</small>
          <JgFileUploader
            v-model="editReferencePhotoFiles"
            variant="compact"
            multiple
            :accept="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementReferencePhotoFileError"
            :upload="uploadEditReferencePhotoFile"
            :disabled="actionBusy"
            select-button-text="选择或拖入现场照片"
            preview-reason="核对零星采购现场参考照片"
            download-reason="下载零星采购现场参考照片"
            @uploaded="queueEditSave()"
            @error="(msg) => { editError = msg; }"
          />
        </div>
        <label v-if="detail?.currentVersion.requestProtocolVersion === 2">
          <span>申请预计总金额（元，可空）</span>
          <JgMoneyInput
            v-model="editForm.estimatedTotalAmount"
            unit="yuan"
            :max-decimals="4"
            placeholder="未确定请留空；仅供采购核对"
          />
        </label>
        <ProcurementLineEditor ref="editLineEditorRef" :key="editGridSession" v-model="editForm.lines" @editor-input="editEditorInput" />
        <t-alert
          v-if="editError"
          theme="error"
          title="暂时无法保存"
          :message="editError"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      :visible="editProjectSwitchVisible"
      header="确认切换所属项目"
      width="min(92vw, 480px)"
      :close-on-overlay-click="false"
      destroy-on-close
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      data-testid="spot-edit-project-switch-dialog"
      @confirm="confirmEditProjectSwitch"
      @cancel="cancelEditProjectSwitch"
      @close="cancelEditProjectSwitch"
    >切换所属项目后，系统将按目标项目重新校验采购权限并刷新项目填写定义，已填材料与附件将继续保留，确认切换？</t-dialog>

    <t-dialog
      attach="body"
      :visible="editCloseConfirm"
      header="当前填写尚未保存"
      :close-on-overlay-click="false"
      destroy-on-close
      :confirm-btn="{ content: '放弃未保存改动并关闭', theme: 'danger' }"
      cancel-btn="保留当前填写"
      @confirm="discardEdit"
      @cancel="keepEdit"
      @close="keepEdit"
    >当前单元格或草稿还有未保存的修改。点击「保留当前填写」可继续编辑并保存到服务器。</t-dialog>

    <SensitiveActionDialog
      v-if="withdrawalApprovalActionEnabled('withdraw_approval') && confirmation.kind === 'withdraw'"
      v-model="confirmation.visible"
      :title="confirmation.title"
      :description="confirmation.description"
      :confirm-text="confirmation.confirmText"
      :confirm-theme="confirmation.confirmTheme"
      :require-reason="confirmation.requireReason"
      :require-password="confirmation.requirePassword"
      :reason-label="confirmation.reasonLabel"
      :loading="actionBusy"
      :error="confirmation.error"
      :error-code="confirmation.errorCode"
      @confirm="confirmWithdrawal"
    />
    <SensitiveActionDialog
      v-if="confirmation.kind !== 'withdraw'"
      v-model="confirmation.visible"
      :title="confirmation.title"
      :description="confirmation.description"
      :confirm-text="confirmation.confirmText"
      :confirm-theme="confirmation.confirmTheme"
      :require-reason="confirmation.requireReason"
      :require-password="confirmation.requirePassword"
      :reason-label="confirmation.reasonLabel"
      :loading="actionBusy"
      :error="confirmation.error"
      :error-code="confirmation.errorCode"
      @confirm="confirmAction"
    />
    <t-dialog
      attach="body"
      v-model:visible="closeDialogVisible"
      header="标记零星采购完成"
      width="min(92vw, 600px)"
      :confirm-btn="{ content: '确认完成', loading: actionBusy }"
      :close-on-esc-keydown="!actionBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="cancelCloseDialog"
      @close="cancelCloseDialog"
      @confirm="confirmSpotClose"
    >
      <div class="spot-close-dialog">
        <t-alert
          v-if="closeDialogError"
          theme="error"
          :message="closeDialogError"
        />
        <p class="spot-close-dialog__desc">
          确认完成后，本采购申请将转为「已完成」并退出待办清单，不再新增付款或报销；已生成的付款单及后续补传发票不受影响。
        </p>
        <t-textarea
          v-model="closeDialogReason"
          placeholder="完成说明（选填）"
          :maxlength="500"
        />
        <div class="spot-close-dialog__upload">
          <span>完成附件（选填，最多 {{ MAX_CLOSE_ATTACHMENTS }} 份）</span>
          <JgFileUploader
            v-model="closeUploaderItems"
            variant="compact"
            multiple
            :max="MAX_CLOSE_ATTACHMENTS"
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementQuotationFileError"
            :upload="uploadCloseAttachmentFile"
            :disabled="actionBusy"
            select-button-text="选择或拖入完成附件（可选）"
            preview-reason="核对零星采购完成附件"
            download-reason="下载零星采购完成附件"
            @error="(msg) => { closeDialogError = msg; }"
          />
        </div>
      </div>
    </t-dialog>
    <SensitiveActionDialog
      v-if="draftLifecycleAction"
      v-model="draftLifecycleDialogVisible"
      :title="draftLifecycleAction === 'delete_pristine_draft' ? '确认删除采购草稿' : '确认放弃采购申请'"
      :description="draftLifecycleAction === 'delete_pristine_draft' ? '删除后草稿将结束，历史审计继续保留。' : '放弃后本采购申请将移出待办，历史审批与附件事实仍可追溯。'"
      :facts="draftLifecycleFacts"
      :confirm-text="draftLifecycleAction === 'delete_pristine_draft' ? '确认删除' : '确认放弃'"
      confirm-theme="danger"
      :require-reason="draftLifecycleAction === 'abandon_application'"
      reason-label="放弃原因"
      :loading="actionBusy"
      :error="draftLifecycleError"
      :error-code="draftLifecycleErrorCode"
      @confirm="executeDraftAction"
      @cancel="closeDraftLifecycleDialog"
    />
    <SensitiveActionDialog
      v-if="abnormalTerminationRequestAction?.enabled"
      v-model="abnormalTerminationRequestVisible"
      title="发起异常终止"
      description="仅在采购已发生实际付款但无法继续履约时使用。提交后等待财务主管确认，所有付款、收货与审计事实继续保留。"
      confirm-text="确认发起"
      confirm-theme="danger"
      :require-reason="true"
      :require-password="false"
      reason-label="异常终止原因"
      :loading="actionBusy"
      :error="abnormalTerminationRequestError"
      :error-code="abnormalTerminationRequestErrorCode"
      @confirm="requestAbnormalTerminationAction"
    />
    <SensitiveActionDialog
      v-if="abnormalTerminationConfirmAction?.enabled"
      v-model="abnormalTerminationConfirmVisible"
      title="确认异常终止"
      :description="abnormalTerminationConfirmDescription"
      confirm-text="确认终止"
      confirm-theme="danger"
      :require-reason="false"
      :require-password="false"
      :loading="actionBusy"
      :error="abnormalTerminationConfirmError"
      :error-code="abnormalTerminationConfirmErrorCode"
      @confirm="confirmAbnormalTerminationAction"
    />
    <SensitiveActionDialog
      v-if="abnormalTerminationRejectAction?.enabled"
      v-model="abnormalTerminationRejectVisible"
      title="驳回异常终止"
      description="驳回后该异常终止申请失效，零星采购恢复正常办理与关单流程。"
      confirm-text="确认驳回"
      confirm-theme="danger"
      :require-reason="true"
      :require-password="false"
      reason-label="驳回原因"
      :loading="actionBusy"
      :error="abnormalTerminationRejectError"
      :error-code="abnormalTerminationRejectErrorCode"
      @confirm="rejectAbnormalTerminationAction"
    />
    <SensitiveActionDialog
      v-if="abnormalTerminationWithdrawAction?.enabled"
      v-model="abnormalTerminationWithdrawVisible"
      title="撤回异常终止"
      description="撤回后该异常终止申请失效，零星采购恢复正常办理与关单流程。"
      confirm-text="确认撤回"
      confirm-theme="primary"
      :require-reason="false"
      :require-password="false"
      reason-label="撤回说明（选填）"
      :loading="actionBusy"
      :error="abnormalTerminationWithdrawError"
      :error-code="abnormalTerminationWithdrawErrorCode"
      @confirm="withdrawAbnormalTerminationAction"
    />
    <ApprovalProgressPanel
      business-type="spot_procurement_version"
      :business-id="detail?.currentVersion.id"
      :refresh-key="`${detail?.currentVersion.id ?? ''}:${detail?.procurement.status ?? ''}:${detail?.procurement.updatedAt ?? ''}:${progressReloadNonce}`"
      @loaded="handleApprovalProgressLoaded"
    />
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(detail && reviewApprovalActionEnabled('review_approval'))"
        :hidden-by-target="inlineApprovalInView"
        summary-label="零星采购审批办理"
        primary-label="前往审批办理"
        :show-secondary="false"
        :primary-loading="actionBusy"
        @primary="scrollToInlineApproval"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<style scoped>
.procurement-detail-back {
  justify-self: start;
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.spot-procurement-detail :deep(.jg-detail-header__title-row) { flex-wrap: wrap; }
.spot-procurement-detail :deep(.jg-detail-header h1) { overflow-wrap: anywhere; }

.detail-grid { grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); }
.detail-grid__wide { grid-column: 1 / -1; }
.detail-grid dd { margin: 0; white-space: pre-wrap; }

.spot-detail-materials {
  display: grid;
  gap: var(--jg-space-sm);
}
.spot-detail-materials__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.spot-detail-materials__head h3 { margin: 0; }
.spot-detail-materials__total {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}
.spot-detail-materials__total strong,
.spot-table-summary strong {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}
.spot-table-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}
.spot-table-summary--mobile {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.material-card {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}
.material-card dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: var(--jg-space-sm) 0 0;
}
.material-card dt { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.material-card dd { margin: 0; }
.version-card__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); }
.version-card__wide { grid-column: 1 / -1; }
.detail-risk-collapse {
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-surface);
}
.detail-risk-collapse summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}
.detail-risk-collapse[open] summary {
  margin-bottom: var(--jg-space-sm);
}

.edit-form__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); }
.edit-form__grid label:last-child { grid-column: 1 / -1; }
.payment-merchant-payee-cell { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.payment-merchant-payee-cell__sub { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); overflow-wrap: anywhere; }

.spot-settlement-summary-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}
.spot-close-info-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}
.spot-close-info-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.spot-close-info-card__head h3 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}
.spot-close-info-card__head span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.spot-close-info-card__attachments {
  display: grid;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.spot-close-info-card__attachments h4 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.spot-close-dialog {
  display: grid;
  gap: var(--jg-space-md);
}
.spot-close-dialog__desc {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}
.spot-close-dialog__upload {
  display: grid;
  gap: var(--jg-space-sm);
}
.spot-settlement-summary-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.spot-settlement-summary-card__head h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
}
.spot-settlement-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--jg-space-sm);
}
.spot-settlement-kpi {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.spot-settlement-kpi--warning {
  border-color: var(--jg-color-warning);
}
.spot-settlement-kpi__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.spot-settlement-kpi__value {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-subtitle);
  font-variant-numeric: tabular-nums;
}
.spot-settlement-kpi--warning .spot-settlement-kpi__value {
  color: var(--jg-color-warning);
}
.spot-settlement-kpi__meta {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.spot-settlement-links {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.spot-settlement-links__group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.spot-settlement-links__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.spot-settlement-links__items {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}
.spot-settlement-link-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.spot-procurement-inline-approval { min-width: 0; outline: none; scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }

@media (max-width: 767px) {
  .material-cards,
  .version-cards { display: grid; gap: var(--jg-space-sm); }
  .detail-grid { grid-template-columns: minmax(0, 1fr); }
  .edit-form__grid { grid-template-columns: 1fr; }
  .edit-form__grid label:last-child { grid-column: auto; }
}
</style>
