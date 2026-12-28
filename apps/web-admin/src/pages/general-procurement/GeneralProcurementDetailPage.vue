<script setup lang="ts">
import { useAuthStore } from "../../auth/auth.store";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { abandonProcurement, closeProcurement, deleteProcurementDraft, cancelProcurementPayment, archiveProcurement, fetchProcurementDetail, reviewProcurement, submitProcurement, uploadProcurementArchive, uploadProcurementCloseFile, withdrawProcurement, type GeneralProcurementSettlementSummary, type ProcurementDetail } from "../../api/general-procurement.api";
import { fetchActiveCompanyEntities, type CompanyEntityModel } from "../../api/company-entity.api";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { businessAmountToPaymentCents, calculateBusinessLineAmount } from "@jiangkong/shared-domain";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, sumDecimalYuanTexts } from "../../lib/money";
import { toastSuccess, toastWarning } from "../../lib/feedback-toast";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgImageCompressToggle from "../../components/JgImageCompressToggle.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import { useElementInViewport } from "../../composables/useElementInViewport";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgResultState from "../../components/JgResultState.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import MergedReimbursementNoticeCard from "../../components/MergedReimbursementNoticeCard.vue";
import GeneralProcurementRequestGrid from "./components/GeneralProcurementRequestGrid.vue";
import ProcurementDraftDrawer from "./components/ProcurementDraftDrawer.vue";
import GeneralProcurementPaymentDialog from "./components/GeneralProcurementPaymentDialog.vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import { smartCompressImage } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const detail = ref<ProcurementDetail>();
let loadRequestId = 0;

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyGeneralProcurementContinuousApprovalCompleted(
  action: string,
  targetProcurementId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "general_procurement",
      businessId: targetProcurementId,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkGeneralProcurementStolenError(
  cause: unknown,
  fallbackMessage: string,
  action: string,
  targetProcurementId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(cause, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(cause, {
    action,
    businessType: "general_procurement",
    businessId: targetProcurementId,
    routeFullPath: route.fullPath
  });
}
usePageTitle(
  () =>
    detail.value
      ? buildRecordPageTitle({
          code: detail.value.code,
          name: detail.value.projectName || "综合采购申请",
          fallback: "综合采购申请详情"
        })
      : "综合采购申请详情",
  { fallback: "综合采购申请详情" }
);
const loading = ref(true);
const loadError = ref("");
const error = ref("");
const dialogError = ref("");
const busy = ref(false);
const editing = ref(false);
const submitVisible = ref(false);
const reviewError = ref("");
const reviewErrorCode = ref<string | null>(null);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);
let lastProgressSyncKey = "";

function readStructuredErrorCode(cause: unknown): string | null {
  if (!cause || typeof cause !== "object" || !("code" in cause)) return null;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

function clearReviewError() {
  reviewError.value = "";
  reviewErrorCode.value = null;
}

const inlineApprovalViewportEnabled = computed(() => Boolean(detail.value?.canReview));
const inlineApprovalViewportResetKey = computed(
  () => `${String(route.params.procurementId ?? detail.value?.id ?? "")}:${detail.value?.revision ?? ""}`
);
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: inlineApprovalViewportEnabled,
  resetKey: inlineApprovalViewportResetKey
});

const inlineApprovalResetKey = computed(() => {
  const row = detail.value;
  const latestRoundId = row?.approvals?.[row.approvals.length - 1]?.id ?? "";
  return [
    String(route.params.procurementId ?? row?.id ?? ""),
    latestRoundId,
    row?.currentNodeName ?? "",
    row?.revision ?? ""
  ].join(":");
});

function isApprovalFlowActive(flow: ApprovalProgress): boolean {
  return flow.status === "in_progress" || flow.status === "approval_pending";
}

function handleApprovalProgressLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow || !detail.value?.canReview || loading.value || busy.value) return;
  const flowStaleForReview = !isApprovalFlowActive(flow) || !flow.canHandle;
  if (!flowStaleForReview) return;
  const syncKey = `${detail.value.id}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.canHandle}:${flow.updatedAt ?? ""}`;
  if (lastProgressSyncKey === syncKey) return;
  lastProgressSyncKey = syncKey;
  void refreshDetailSilently();
}
const withdrawVisible = ref(false);
const abandonVisible = ref(false);
const closeVisible = ref(false);
const archiveVisible = ref(false);
const paymentVisible = ref(false);
const MAX_CLOSE_ATTACHMENTS = 10;
const review = ref({ comment: "", selfReviewReason: "", confirmationPassword: "" });
const withdrawReason = ref("");
const abandonReason = ref("");
const closeReason = ref("");
const pendingCloseFiles = ref<Array<{ id: string; file: File; idempotencyKey: string; uploadedFileId?: string }>>([]);
const closeCompressionFeedback = ref("");
const archiveNote = ref("");
const archiveFiles = ref<UploadFile[]>([]);
const archiveCompressionFeedback = ref("");
const uploadKey = ref("");
const uploadedArchive = ref<{ file: File; id: string }>();
const archiveGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const archive = detail.value?.archive;
  if (!archive) return [];
  const serverCanDownload = (archive as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : true;
  return [{
    id: `procurement-archive-${archive.fileId}`,
    fileId: archive.fileId,
    fileName: archive.fileName,
    metaItems: [archive.note, date(archive.archivedAt)].filter(Boolean),
    canDownload,
    disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该历史补充资料",
    onDownload: canDownload ? downloadArchive : undefined
  }];
});
const closeAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const row = detail.value;
  const items = row?.closeAttachments ?? [];
  return items.map((item) => {
    const serverCanDownload = (item as { canDownload?: boolean }).canDownload;
    const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : Boolean(row);
    return {
      id: `procurement-close-attachment-${item.id}`,
      fileId: item.fileId,
      fileName: item.originalName,
      mimeType: item.mimeType,
      sizeBytes: Number(item.sizeBytes) || undefined,
      metaItems: [
        item.uploadedByName ? `上传人：${item.uploadedByName}` : "",
        item.createdAt ? date(item.createdAt) : ""
      ].filter(Boolean),
      canDownload,
      onDownload: canDownload ? () => downloadCloseAttachment(item.fileId) : undefined
    };
  });
});
const showCloseInfoCard = computed(() => {
  const row = detail.value;
  if (!row || row.status !== "closed") return false;
  return Boolean(
    row.closedAt ||
    row.closedByName ||
    row.closeNote?.trim() ||
    (row.closeAttachments?.length ?? 0) > 0
  );
});
const pendingClosePreviewItems = computed<InlineFileGalleryItem[]>(() =>
  pendingCloseFiles.value.map((item) => ({
    id: item.id,
    fileName: item.file.name,
    mimeType: item.file.type,
    sizeBytes: item.file.size,
    localFile: item.file,
    uploadState: item.uploadedFileId ? "uploaded" : "pending",
    uploadProgressText: item.uploadedFileId ? "已上传" : "确认完成时上传",
    canDownload: false,
    removable: !busy.value
  }))
);
const pendingArchivePreviewItems = computed<InlineFileGalleryItem[]>(() => {
  const raw = archiveFiles.value[0]?.raw;
  if (!(raw instanceof File)) return [];
  return [{
    id: `local-procurement-archive-${raw.name}-${raw.size}`,
    fileName: raw.name,
    mimeType: raw.type,
    sizeBytes: raw.size,
    localFile: raw,
    uploadState: "pending",
    uploadProgressText: archiveCompressionFeedback.value || "待归档上传",
    canDownload: false
  }];
});
const activeCompanies = ref<CompanyEntityModel[]>([]);
const cancelVisible = ref(false);
const cancelClaimId = ref("");
const cancelReason = ref("");
const reviewDutyIndex = ref<number>();
const reviewDutyOptions = computed(() =>
  (detail.value?.reviewDuties ?? []).map((duty) => ({ value: duty.nodeIndex, label: duty.name }))
);
const selectedReviewDuty = computed(() =>
  (detail.value?.reviewDuties ?? []).find((duty) => duty.nodeIndex === reviewDutyIndex.value)
);
const canSubmitReview = computed(() => {
  const row = detail.value;
  if (!row?.canReview) return false;
  if (row.requestProtocolVersion === 2 && (row.reviewDuties?.length ?? 0) > 0) {
    return selectedReviewDuty.value !== undefined;
  }
  return true;
});
const reviewSubmitDisabledReason = computed(() => {
  const row = detail.value;
  if (!row?.canReview) return "当前审批节点已办理或无办理权限";
  if (row.requestProtocolVersion === 2 && (row.reviewDuties?.length ?? 0) > 0 && !selectedReviewDuty.value) {
    return "请先选择本次办理职责";
  }
  return "";
});
const reviewExtraValidationError = computed(() => {
  const row = detail.value;
  if (row?.requestProtocolVersion === 2 && (row.reviewDuties?.length ?? 0) > 0 && reviewDutyIndex.value === undefined) {
    return "请选择本次办理职责";
  }
  return "";
});
const inlineApprovalNodeLabel = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.requestProtocolVersion === 2 && selectedReviewDuty.value) {
    return selectedReviewDuty.value.name;
  }
  return row.currentNodeName ?? "";
});
const inlineApprovalHint = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.requestProtocolVersion === 2) {
    return selectedReviewDuty.value
      ? `本次将办理「${selectedReviewDuty.value.name}」职责；退回修改时请填写原因。`
      : "请先选择本次办理职责后再同意通过或退回修改。";
  }
  return "核对申请内容后直接完成本次审批；退回修改时须填写原因。";
});

watch(
  () => detail.value,
  (row) => {
    reviewError.value = "";
    if (!row?.canReview) {
      reviewDutyIndex.value = undefined;
      return;
    }
    const duties = row.reviewDuties ?? [];
    if (duties.length === 0) {
      reviewDutyIndex.value = undefined;
    } else if (
      reviewDutyIndex.value === undefined ||
      !duties.some((duty) => duty.nodeIndex === reviewDutyIndex.value)
    ) {
      reviewDutyIndex.value = duties[0]?.nodeIndex;
    }
  },
  { immediate: true }
);

const generalHeaderAmountDisplay = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.requestProtocolVersion !== 2) {
    return money(row.requestedAmountCents);
  }
  const explicit = row.estimatedAmount !== null && row.estimatedAmount !== undefined
    ? String(row.estimatedAmount).trim()
    : "";
  if (explicit) return formatYuanDisplay(explicit);
  const subtotal = row.lineSummary?.knownLineEstimatedSubtotal !== null && row.lineSummary?.knownLineEstimatedSubtotal !== undefined
    ? String(row.lineSummary.knownLineEstimatedSubtotal).trim()
    : "";
  if (subtotal) return formatYuanDisplay(subtotal);
  const summed = sumDecimalYuanTexts(
    (row.lines ?? []).map((line) => {
      if (line.estimatedAmount?.trim()) return line.estimatedAmount.trim();
      try {
        return calculateBusinessLineAmount(line.quantity || null, line.unitPrice || null);
      } catch {
        return null;
      }
    })
  );
  if (summed) return formatYuanDisplay(summed);
  return "预计金额待采购核价";
});

const paymentSubjectOptions = computed(() => [
  ...(detail.value?.projectId ? [{ label: "待付款时确定", value: "pending" }] : []),
  { label: "公共现金（现金账户）", value: "public_cash" },
  ...activeCompanies.value.map((company) => ({ label: company.name, value: `company:${company.id}` }))
]);

function openEmployeeAdvanceReimbursement() {
  if (!detail.value) return;
  openRouteInNewTab(router, {
    path: "/费用与报销工作台/新建",
    query: {
      generalProcurementId: detail.value.id,
      ...(detail.value.projectId ? { projectId: detail.value.projectId } : {})
    }
  });
}

const statusTone = computed<"default" | "primary" | "warning" | "danger" | "success">(() => {
  const status = detail.value?.status;
  if (!status) return "default";
  if (status === "closed" || status === "paid") return "success";
  if (status === "approval_pending") return "warning";
  if (status === "approved_pending_procurement" || status === "approved_pending_archive" || status === "archived") return "primary";
  if (status === "returned" || status === "rejected") return "danger";
  if (status === "voided" || status === "abandoned") return "default";
  return "default";
});

type GeneralProcurementSettlementSummaryExtended = GeneralProcurementSettlementSummary & {
  reimbursementPaidAmountCents?: string;
  mergedReimbursementCount?: number;
  mergedReimbursementTotalAmountCents?: string;
  mergedReimbursementPaidAmountCents?: string;
};

type GeneralProcurementDetailWithSettlement = ProcurementDetail & {
  settlementSummary?: GeneralProcurementSettlementSummaryExtended;
  nextStepLabel?: string | null;
  nextStepNote?: string | null;
};

function parseGeneralSafeCents(value?: string | null): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

const detailWithSettlement = computed<GeneralProcurementDetailWithSettlement | undefined>(() =>
  detail.value as GeneralProcurementDetailWithSettlement | undefined
);

const generalSettlementSummary = computed<GeneralProcurementSettlementSummaryExtended | null>(() => {
  const row = detailWithSettlement.value;
  if (!row) return null;

  const draftPayments = (row.payments ?? []).filter((item) => item.status === "draft");
  let fallbackDraftPaymentCount = 0;
  let fallbackDraftReimbursementCount = 0;
  let fallbackDraftAmount = 0n;
  for (const item of draftPayments) {
    const isMerged = Boolean(item.isMergedReimbursement) || (item.linkedProcurementCount ?? 1) > 1;
    if (item.claimType === "reimbursement") {
      fallbackDraftReimbursementCount += 1;
    } else {
      fallbackDraftPaymentCount += 1;
    }
    if (!isMerged) {
      fallbackDraftAmount += parseGeneralSafeCents(item.requestedAmountCents);
    }
  }
  const fallbackDraftTotalCount = fallbackDraftPaymentCount + fallbackDraftReimbursementCount;

  const activePayments = (row.payments ?? []).filter(
    (item) => !["draft", "rejected", "voided", "withdrawn", "returned", "abandoned"].includes(item.status)
  );
  let fallbackSingleReimbPaid = 0n;
  let fallbackMergedReimbCount = 0;
  let fallbackMergedReimbTotal = 0n;
  let fallbackMergedReimbPaid = 0n;
  for (const item of activePayments) {
    if (item.claimType !== "reimbursement") continue;
    const isMerged = Boolean(item.isMergedReimbursement) || (item.linkedProcurementCount ?? 1) > 1;
    if (isMerged) {
      fallbackMergedReimbCount += 1;
      fallbackMergedReimbTotal += parseGeneralSafeCents(item.requestedAmountCents);
      fallbackMergedReimbPaid += parseGeneralSafeCents(item.fundedAmountCents);
    } else {
      fallbackSingleReimbPaid += parseGeneralSafeCents(item.fundedAmountCents);
    }
  }

  if (row.settlementSummary) {
    const server = row.settlementSummary;
    const est = server.estimatedAmountCents !== null && server.estimatedAmountCents !== undefined
      ? parseGeneralSafeCents(server.estimatedAmountCents)
      : null;
    const occ = parseGeneralSafeCents(server.totalOccupiedAmountCents);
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

  let directCount = 0;
  let directReq = 0n;
  let directPaid = 0n;
  let reimbCount = 0;
  let reimbAmount = 0n;
  let inProgress = 0;
  for (const item of activePayments) {
    const req = parseGeneralSafeCents(item.requestedAmountCents);
    const paid = parseGeneralSafeCents(item.fundedAmountCents);
    const isMerged = Boolean(item.isMergedReimbursement) || (item.linkedProcurementCount ?? 1) > 1;
    if (item.claimType === "reimbursement") {
      reimbCount += 1;
      if (!isMerged) {
        reimbAmount += req;
      }
    } else {
      directCount += 1;
      if (!isMerged) {
        directReq += req;
        directPaid += paid;
      }
    }
    if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(item.status)) {
      inProgress += 1;
    }
  }
  let estimatedAmountCents: string | null = null;
  const rawEstimated = row.estimatedAmount != null ? String(row.estimatedAmount).trim() : "";
  if (rawEstimated) {
    try {
      estimatedAmountCents = businessAmountToPaymentCents(rawEstimated);
    } catch {
      estimatedAmountCents = null;
    }
  } else if (row.lineSummary?.knownLineEstimatedSubtotal != null) {
    try {
      estimatedAmountCents = businessAmountToPaymentCents(String(row.lineSummary.knownLineEstimatedSubtotal).trim());
    } catch {
      estimatedAmountCents = null;
    }
  } else if (row.requestProtocolVersion !== 2 && row.requestedAmountCents) {
    estimatedAmountCents = row.requestedAmountCents;
  }
  const totalOccupied = directReq + reimbAmount;
  const estimatedCents = estimatedAmountCents !== null ? parseGeneralSafeCents(estimatedAmountCents) : null;
  const remainingAmountCents =
    estimatedCents !== null ? (estimatedCents > totalOccupied ? estimatedCents - totalOccupied : 0n).toString() : null;
  const overEstimated = estimatedCents !== null && totalOccupied > estimatedCents;
  return {
    estimatedAmountCents,
    directPaymentCount: directCount,
    directPaymentRequestedAmountCents: directReq.toString(),
    directPaymentPaidAmountCents: directPaid.toString(),
    reimbursementCount: reimbCount,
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
    hasActiveDirectPayment: directCount > 0,
    hasActiveReimbursement: reimbCount > 0
  };
});

const generalReimbursementSummaryText = computed(() => {
  const s = generalSettlementSummary.value;
  if (!s) return formatCentsDisplay("0");
  const singleCents = parseGeneralSafeCents(s.reimbursementAmountCents);
  const mergedCount = s.mergedReimbursementCount ?? 0;
  const mergedTotalText = formatCentsDisplay(s.mergedReimbursementTotalAmountCents ?? "0");
  if (mergedCount > 0 && singleCents === 0n) {
    return `多单合并报销（整单合计 ${mergedTotalText}，未拆单）`;
  }
  if (mergedCount > 0) {
    return `${formatCentsDisplay(s.reimbursementAmountCents)}（另含 ${mergedCount} 笔合并整单 ${mergedTotalText}，未拆单）`;
  }
  return formatCentsDisplay(s.reimbursementAmountCents ?? "0");
});

function openBorrowPettyCash() {
  if (!detail.value) return;
  openRouteInNewTab(router, {
    path: "/费用与报销工作台/新建",
    query: {
      type: "loan",
      ...(detail.value.projectId ? { projectId: detail.value.projectId } : {})
    }
  });
}

const nextStep = computed(() => {
  const row = detailWithSettlement.value;
  if (!row) return "";
  if (row.nextStepLabel?.trim()) return row.nextStepLabel.trim();
  if (row.status === "abandoned") {
    return "本采购申请已放弃并移出主台账，历史记录保留在「已结束」视图中仅供查阅";
  }
  if (row.status === "closed") {
    const inProgress = generalSettlementSummary.value?.inProgressCount ?? 0;
    return inProgress > 0
      ? `已完成（待实付/结算中 ${inProgress} 笔），审批单及关联凭证可随时查阅下载`
      : "采购已完成，审批单及关联凭证可随时查阅下载";
  }
  if (row.status === "approved_pending_procurement") {
    const inProgress = generalSettlementSummary.value?.inProgressCount ?? 0;
    if (inProgress > 0) return `采购结算中（进行中 ${inProgress} 笔）`;
    return "已通过申请审批，可直接发起付款审批或由垫付员工关联报销；采购全部完成后可标记完成";
  }
  if (row.status === "archived") {
    const inProgress = generalSettlementSummary.value?.inProgressCount ?? 0;
    if (inProgress > 0) return `采购结算中（进行中 ${inProgress} 笔）`;
    return "已通过申请审批，可直接发起付款审批或由垫付员工关联报销；采购全部完成后可标记完成";
  }
  if (row.status === "approved_pending_archive") {
    return "综合部上传资料并归档";
  }
  if (row.status === "approval_pending") {
    const nodeName = (row.currentNodeName ?? "").trim();
    if (!nodeName) return "等待审批";
    return nodeName.endsWith("审批") ? `等待${nodeName}` : `等待${nodeName}审批`;
  }
  return "核对内容后提交审批";
});

const generalHeaderEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    row.projectName || (row.projectId ? "项目采购" : "公司日常"),
    row.categoryLabel
  ].filter(Boolean);
});

const generalHeaderPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const facts: JgDetailHeaderPartyFact[] = [
    { label: "所属项目", value: row.projectName || "公司日常" },
    { label: "成本归属", value: row.projectId ? "归属本项目" : (row.companyName ?? "待明确") },
    { label: "申请人", value: row.applicantName }
  ];
  if (row.currentNodeName && row.currentNodeName !== row.statusLabel) {
    facts.push({ label: "当前进度", value: row.currentNodeName });
  }
  if (nextStep.value) {
    facts.push({ label: "下一步", value: nextStep.value });
  }
  return facts;
});

const generalHeaderKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  const items: JgDetailHeaderKpiItem[] = [
    {
      label: row.requestProtocolVersion === 2 ? "预计采购金额" : "原申请金额（参考）",
      value: generalHeaderAmountDisplay.value,
      isHero: true
    }
  ];
  if (row.requestProtocolVersion === 2 && (row.lines?.length ?? 0) > 0) {
    items.push({
      label: "采购清单项数",
      value: `${row.lines!.length} 项`
    });
  }
  const summary = generalSettlementSummary.value;
  if (summary && parseGeneralSafeCents(summary.totalOccupiedAmountCents) > 0n) {
    items.push({
      label: "已发起直付/报销占额",
      cents: summary.totalOccupiedAmountCents
    });
  }
  return items;
});

const money = (value: string | null | undefined) =>
  value == null ? "预计金额待明确" : `${centsTextToYuanText(value)} 元`;
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const paymentStatus = (value: string) =>
  ({
    draft: "付款草稿",
    approval_pending: "付款审批中",
    approved_pending_payment: "待财务付款",
    approved_pending_disbursement: "待放款",
    partially_disbursed: "部分放款",
    disbursed: "已放款",
    partially_paid: "部分已付",
    paid: "已付清",
    offset_completed: "已冲账结清",
    returned: "已退回",
    withdrawn: "已撤回",
    abandoned: "已放弃",
    rejected: "已驳回或撤销",
    voided: "已作废"
  } as Record<string, string>)[value] ?? "处理中";

const canShowRequestPaymentButton = computed(() => Boolean(detail.value?.canRequestPayment));
const canShowPaymentsCard = computed(() => {
  const row = detail.value;
  if (!row) return false;
  return ["archived", "approved_pending_procurement", "closed"].includes(row.status) || row.payments.length > 0;
});
const approvalProgressRefreshKey = computed(() => {
  const row = detail.value;
  if (!row) return "";
  const actionCount = row.approvals.reduce((sum, round) => sum + round.actions.length, 0);
  const approvedNodeCount = row.approvals.reduce(
    (sum, round) => sum + round.nodes.filter((node) => node.approved).length,
    0
  );
  return `${row.id}:${row.revision}:${row.status}:${row.currentNodeName ?? ""}:${row.approvals.length}:${actionCount}:${approvedNodeCount}`;
});

function resetGeneralProcurementTransientState() {
  error.value = "";
  dialogError.value = "";
  reviewError.value = "";
  reviewErrorCode.value = null;
  lastProgressSyncKey = "";
  editing.value = false;
  submitVisible.value = false;
  withdrawVisible.value = false;
  abandonVisible.value = false;
  closeVisible.value = false;
  archiveVisible.value = false;
  paymentVisible.value = false;
  cancelVisible.value = false;
  review.value = { comment: "", selfReviewReason: "", confirmationPassword: "" };
  inlineApprovalPanelRef.value?.reset?.();
  reviewDutyIndex.value = undefined;
  latestApprovalFlow.value = null;
  withdrawReason.value = "";
  abandonReason.value = "";
  closeReason.value = "";
  cancelReason.value = "";
  pendingCloseFiles.value = [];
  closeCompressionFeedback.value = "";
  archiveNote.value = "";
  archiveFiles.value = [];
  archiveCompressionFeedback.value = "";
  uploadedArchive.value = undefined;
}

async function load() {
  const requestId = ++loadRequestId;
  const targetProcurementId = String(route.params.procurementId ?? "");
  loading.value = true;
  loadError.value = "";
  try {
    const loaded = await fetchProcurementDetail(targetProcurementId);
    if (requestId !== loadRequestId || String(route.params.procurementId ?? "") !== targetProcurementId) return;
    detail.value = loaded;
  } catch (cause) {
    if (requestId !== loadRequestId) return;
    const message = formatUnknownApiError(cause, "采购申请读取失败");
    if (detail.value && detail.value.id === targetProcurementId) {
      error.value = message;
      toastWarning(message);
    } else {
      loadError.value = message;
    }
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function refreshDetailSilently() {
  const targetProcurementId = String(route.params.procurementId ?? "");
  if (!targetProcurementId) return;
  const requestId = ++loadRequestId;
  try {
    const latest = await fetchProcurementDetail(targetProcurementId);
    if (
      requestId !== loadRequestId ||
      String(route.params.procurementId ?? "") !== targetProcurementId
    ) {
      return;
    }
    detail.value = latest;
  } catch (cause) {
    if (
      requestId !== loadRequestId ||
      String(route.params.procurementId ?? "") !== targetProcurementId
    ) {
      return;
    }
    const message = formatUnknownApiError(cause, "最新采购详情刷新失败，请刷新页面核对");
    error.value = message;
    toastWarning(message);
  }
}

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const procurementId = route.params.procurementId;
    await action();
    if (route.params.procurementId === procurementId) await load();
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "操作未完成，请核对后重试");
  } finally {
    busy.value = false;
  }
}

async function runDialogAction(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  dialogError.value = "";
  try {
    const procurementId = route.params.procurementId;
    await action();
    if (route.params.procurementId === procurementId) await load();
  } catch (cause) {
    dialogError.value = formatUnknownApiError(cause, "操作未完成，请核对后重试");
  } finally {
    busy.value = false;
  }
}

function clearDialogError() {
  dialogError.value = "";
}

async function deleteProcurementDraftWithCapability(procurementId: string, revision: number) {
  const capability = await fetchProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.id === procurementId;
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedProcurement || !matchesRequestedRevision) throw new Error("当前草稿已变化，请刷新后核对");
  const operationAllowed = capability.canDeleteDraft;
  if (!operationAllowed) throw new Error("当前草稿不能删除，请刷新后核对");
  return deleteProcurementDraft(procurementId, revision);
}

async function deleteDraft() {
  if (!detail.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const row = detail.value;
    await deleteProcurementDraftWithCapability(row.id, row.revision);
    toastSuccess("采购草稿已删除");
    await router.replace("/综合采购申请");
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "删除草稿失败，请刷新后重试");
  } finally {
    busy.value = false;
  }
}

async function abandonProcurementWithCapability(procurementId: string, revision: number, reason: string) {
  const capability = await fetchProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.id === procurementId;
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedProcurement || !matchesRequestedRevision) throw new Error("当前申请已变化，请刷新后核对");
  const operationAllowed = capability.canAbandon;
  if (!operationAllowed) throw new Error("当前采购申请不可放弃，请刷新后核对");
  return abandonProcurement(procurementId, revision, reason);
}

function openAbandon() {
  error.value = "";
  dialogError.value = "";
  abandonReason.value = "";
  abandonVisible.value = true;
}

async function confirmAbandon() {
  if (!detail.value || busy.value) return;
  const reason = abandonReason.value.trim();
  if (!reason) {
    dialogError.value = "请填写放弃原因";
    return;
  }
  busy.value = true;
  dialogError.value = "";
  try {
    const row = detail.value;
    await abandonProcurementWithCapability(row.id, row.revision, reason);
    abandonVisible.value = false;
    toastSuccess("综合采购申请已放弃，原记录已移至「已结束」视图保留留痕");
    await router.replace("/综合采购申请");
  } catch (cause) {
    dialogError.value = formatUnknownApiError(cause, "放弃采购申请失败，请刷新后重试");
  } finally {
    busy.value = false;
  }
}

function openSubmit() {
  error.value = "";
  dialogError.value = "";
  submitVisible.value = true;
}

async function submit() {
  await runDialogAction(async () => {
    await submitProcurementWithCapability(detail.value!.id, detail.value!.revision);
    submitVisible.value = false;
    toastSuccess("综合采购申请已提交审批");
  });
}

async function scrollToInlineApproval() {
  if (!detail.value?.canReview) return;
  await nextTick();
  const container = inlineApprovalSectionRef.value;
  if (!container) return;
  container.scrollIntoView?.({ behavior: "smooth", block: "start" });
  container.focus?.({ preventScroll: true });
}

async function decide(
  decision: "approve" | "return",
  payload?: JgInlineApprovalActionPayload
) {
  if (!detail.value || busy.value) return;
  const effectiveDecision =
    decision === "return" && payload?.returnTarget === "previous"
      ? "return_to_previous"
      : decision;
  const comment = (payload ? payload.comment : review.value.comment).trim();
  const selfReviewReason = (payload ? payload.selfReviewReason : review.value.selfReviewReason).trim();
  const confirmationPassword = payload ? payload.confirmationPassword : review.value.confirmationPassword;

  if (effectiveDecision !== "approve" && !comment) {
    reviewError.value = "请填写退回原因";
    reviewErrorCode.value = null;
    return;
  }
  if (
    detail.value.requestProtocolVersion === 2 &&
    (detail.value.reviewDuties?.length ?? 0) > 0 &&
    reviewDutyIndex.value === undefined
  ) {
    reviewError.value = "请选择本次办理职责";
    reviewErrorCode.value = null;
    return;
  }

  busy.value = true;
  clearReviewError();
  const reviewedProcurementId = detail.value.id;
  const procurementId = route.params.procurementId;
  try {
    const selfReview = buildApprovalSelfReviewPayload(
      Boolean(detail.value.requiresSelfReviewConfirmation),
      { selfReviewReason, confirmationPassword }
    );
    await reviewProcurementWithCapability(reviewedProcurementId, {
      revision: detail.value.revision,
      ...(detail.value.requestProtocolVersion === 2 ? { expectedNodeIndex: reviewDutyIndex.value } : {}),
      decision: effectiveDecision,
      ...(comment ? { comment } : {}),
      ...selfReview
    });
  } catch (cause) {
    const stolenCheck = await checkGeneralProcurementStolenError(
      cause,
      "操作未完成，请核对后重试",
      effectiveDecision,
      reviewedProcurementId
    );
    if (stolenCheck.handledAsStolen) {
      review.value = { comment: "", selfReviewReason: "", confirmationPassword: "" };
      clearReviewError();
      inlineApprovalPanelRef.value?.completeDecision?.("stolen");
      return;
    }
    reviewError.value = stolenCheck.errorMessage;
    reviewErrorCode.value = readStructuredErrorCode(cause);
    return;
  } finally {
    busy.value = false;
  }

  review.value = { comment: "", selfReviewReason: "", confirmationPassword: "" };
  clearReviewError();
  inlineApprovalPanelRef.value?.completeDecision?.("succeeded");
  toastSuccess(
    effectiveDecision === "approve"
      ? "审批已通过"
      : effectiveDecision === "return_to_previous"
        ? "已退回上一审批节点重审"
        : "已退回修改"
  );
  if (route.params.procurementId === procurementId) {
    try {
      await load();
    } catch (refreshError) {
      toastWarning(formatUnknownApiError(refreshError, "审批已提交成功，但页面刷新失败，请手动刷新核对"));
    }
  }
  try {
    await notifyGeneralProcurementContinuousApprovalCompleted(
      effectiveDecision,
      reviewedProcurementId
    );
  } catch {
    // 审批已成功落库，连续审批队列通知失败不覆盖为假失败报错
  }
}
function openWithdraw() {
  error.value = "";
  dialogError.value = "";
  withdrawReason.value = "";
  withdrawVisible.value = true;
}

async function withdraw() {
  await runDialogAction(async () => {
    const trimmedReason = withdrawReason.value.trim();
    await withdrawProcurementWithCapability(detail.value!.id, detail.value!.revision, trimmedReason || undefined);
    withdrawVisible.value = false;
    review.value = { comment: "", selfReviewReason: "", confirmationPassword: "" };
    clearReviewError();
    inlineApprovalPanelRef.value?.reset?.();
    toastSuccess("综合采购申请已撤回，单据已退回草稿状态");
  });
}

function openArchive() {
  error.value = "";
  dialogError.value = "";
  archiveFiles.value = [];
  archiveNote.value = "";
  archiveCompressionFeedback.value = "";
  uploadKey.value = crypto.randomUUID();
  uploadedArchive.value = undefined;
  archiveVisible.value = true;
}

async function archive() {
  const targetId = detail.value?.id ?? String(route.params.procurementId ?? "");
  let archived = false;
  await runDialogAction(async () => {
    const selectedFile = archiveFiles.value[0]?.raw;
    if (!selectedFile || !archiveNote.value.trim()) throw new Error("请上传采购依据并填写归档说明");
    const compressed = await smartCompressImage(selectedFile);
    archiveCompressionFeedback.value = compressed.summaryText;
    const file = compressed.file;
    if (uploadedArchive.value?.file !== selectedFile) {
      if (uploadedArchive.value) uploadKey.value = crypto.randomUUID();
      const uploaded = await uploadProcurementArchiveWithCapability(detail.value!.id, file, uploadKey.value);
      uploadedArchive.value = { file: selectedFile, id: uploaded.id };
    }
    await archiveProcurementWithCapability(
      detail.value!.id,
      detail.value!.revision,
      uploadedArchive.value!.id,
      archiveNote.value.trim()
    );
    archiveVisible.value = false;
    archived = true;
    toastSuccess("采购资料已归档");
  });
  if (archived) {
    await notifyGeneralProcurementContinuousApprovalCompleted("archive", targetId);
  }
}
function openPayment() {
  error.value = "";
  dialogError.value = "";
  paymentVisible.value = true;
  if (!activeCompanies.value.length) {
    void fetchActiveCompanyEntities()
      .then((rows) => {
        activeCompanies.value = rows;
      })
      .catch(() => {
        /* keep public_cash & pending options available */
      });
  }
}

function openExpenseClaimDetail(claimId: string) {
  void router.push(`/费用与报销/${encodeURIComponent(claimId)}`);
}

function openClose() {
  error.value = "";
  dialogError.value = "";
  closeReason.value = "";
  pendingCloseFiles.value = [];
  closeCompressionFeedback.value = "";
  closeVisible.value = true;
}

function handleCloseFilesSelect(files: UploadFile[]) {
  dialogError.value = "";
  const incoming = files
    .map((item) => item.raw)
    .filter((raw): raw is File => raw instanceof File);
  if (!incoming.length) return;
  const remainingSlots = MAX_CLOSE_ATTACHMENTS - pendingCloseFiles.value.length;
  if (remainingSlots <= 0) {
    dialogError.value = `完成附件最多上传 ${MAX_CLOSE_ATTACHMENTS} 份。`;
    return;
  }
  const accepted = incoming.slice(0, remainingSlots);
  if (incoming.length > remainingSlots) {
    dialogError.value = `完成附件最多上传 ${MAX_CLOSE_ATTACHMENTS} 份，已自动保留前 ${remainingSlots} 份。`;
  }
  pendingCloseFiles.value = [
    ...pendingCloseFiles.value,
    ...accepted.map((file) => ({
      id: crypto.randomUUID(),
      file,
      idempotencyKey: crypto.randomUUID()
    }))
  ];
}

function removePendingCloseFile(id: string) {
  if (busy.value) return;
  pendingCloseFiles.value = pendingCloseFiles.value.filter((item) => item.id !== id);
}

async function confirmClose() {
  await runDialogAction(async () => {
    const currentDetail = detail.value!;
    const closeAttachmentFileIds: string[] = [];
    for (const item of pendingCloseFiles.value) {
      if (!item.uploadedFileId) {
        const compressed = await smartCompressImage(item.file);
        closeCompressionFeedback.value = compressed.summaryText;
        const uploaded = await uploadProcurementCloseFileWithCapability(
          currentDetail.id,
          compressed.file,
          item.idempotencyKey
        );
        item.uploadedFileId = uploaded.id;
      }
      closeAttachmentFileIds.push(item.uploadedFileId);
    }
    await closeProcurementWithCapability(
      currentDetail.id,
      currentDetail.revision,
      closeReason.value,
      closeAttachmentFileIds.length ? closeAttachmentFileIds : undefined
    );
    closeVisible.value = false;
    closeReason.value = "";
    pendingCloseFiles.value = [];
    closeCompressionFeedback.value = "";
    toastSuccess("综合采购已标记完成");
  });
}

async function downloadArchive() {
  await run(async () => {
    await downloadPrivateFileByTicketWithCapability(detail.value!.archive!.fileId, {
      downloadReason: "核对综合采购历史补充资料"
    });
  });
}

async function downloadCloseAttachment(fileId: string) {
  await run(async () => {
    await downloadPrivateFileByTicketWithCapability(fileId, {
      downloadReason: "核对综合采购完成附件"
    });
  });
}

function openCancelPayment(claimId: string) {
  error.value = "";
  dialogError.value = "";
  cancelClaimId.value = claimId;
  cancelReason.value = "";
  cancelVisible.value = true;
}

async function cancelPayment() {
  await runDialogAction(async () => {
    if (!cancelReason.value.trim()) throw new Error("请填写撤销原因");
    await cancelProcurementPaymentWithCapability(detail.value!.id, cancelClaimId.value, cancelReason.value.trim());
    cancelVisible.value = false;
    toastSuccess("已撤销付款草稿");
  });
}

async function submitProcurementWithCapability(id: string, revision: number) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return submitProcurement(id, revision);
}

async function reviewProcurementWithCapability(id: string, body: Parameters<typeof reviewProcurement>[1]) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return reviewProcurement(id, body);
}

async function withdrawProcurementWithCapability(id: string, revision: number, reason?: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return withdrawProcurement(id, revision, reason);
}

async function archiveProcurementWithCapability(id: string, revision: number, fileId: string, note: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canArchive;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return archiveProcurement(id, revision, fileId, note);
}

async function uploadProcurementArchiveWithCapability(id: string, file: File, key: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canArchive;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return uploadProcurementArchive(id, file, key);
}

async function cancelProcurementPaymentWithCapability(id: string, claimId: string, reason: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canCancelPayment;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return cancelProcurementPayment(id, claimId, reason);
}

async function uploadProcurementCloseFileWithCapability(id: string, file: File, key: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canClose;
  if (!operationAllowed) throw new Error("当前综合采购单不可上传完成附件，请刷新后重试");
  return uploadProcurementCloseFile(id, file, key);
}

async function closeProcurementWithCapability(
  id: string,
  revision: number,
  reason?: string,
  closeAttachmentFileIds?: string[]
) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canClose;
  if (!operationAllowed) throw new Error("当前综合采购单不可标记完成，请刷新后重试");
  return closeProcurement(id, revision, reason, closeAttachmentFileIds);
}

async function downloadPrivateFileByTicketWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号不能下载该文件");
  return downloadPrivateFileByTicket(fileId, body);
}

watch(
  () => route.params.procurementId,
  (nextId, prevId) => {
    if (nextId === prevId) return;
    loadRequestId += 1;
    resetGeneralProcurementTransientState();
    detail.value = undefined;
    void load();
  }
);

onMounted(load);
onBeforeUnmount(() => {
  loadRequestId += 1;
});
</script>
<template>
  <section class="procurement-detail jg-responsive-detail">
    <div class="detail-back-bar">
      <t-button
        variant="text"
        size="small"
        @click="router.push('/综合采购申请')"
      >
        ← 返回综合采购申请
      </t-button>
    </div>
    <JgResultState
      :loading="loading"
      :error="loadError"
      :has-results="Boolean(detail)"
      @retry="load"
    >
      <template v-if="detail">
        <JgDetailHeader
          collapsible
          :business-code="detail.code"
          title="综合采购申请"
          :status="detail.statusLabel"
          :status-tone="statusTone"
          :eyebrow-items="generalHeaderEyebrowItems"
          :subtitle="detail.reason || ''"
          :party-facts="generalHeaderPartyFacts"
          :kpi-items="generalHeaderKpiItems"
          :owner="detail.applicantName"
          :current-node="detail.currentNodeName ?? detail.statusLabel"
          :next-step="nextStep"
          :requested-amount="generalHeaderAmountDisplay"
          :amount-label="detail.requestProtocolVersion === 2 ? '预计采购金额' : '原申请金额（参考）'"
          back-to="/综合采购申请"
          back-label="返回综合采购申请"
        >
          <template #actions>
            <ApprovalDocumentDownload
              business-type="general_procurement"
              :business-id="detail.id"
              :refresh-key="`${detail.id}:${detail.status}:${detail.revision}`"
            />
            <t-space size="small" break-line>
              <t-popconfirm
                v-if="detail.canDeleteDraft"
                theme="danger"
                content="彻底删除此未提交的采购草稿？删除后无法恢复。"
                :confirm-btn="{ content: '确认删除', theme: 'danger' }"
                cancel-btn="保留草稿"
                @confirm="deleteDraft"
              >
                <t-button
                  size="small"
                  theme="danger"
                  variant="outline"
                  :disabled="busy"
                >
                  删除草稿
                </t-button>
              </t-popconfirm>
              <t-button
                v-if="detail.canAbandon"
                size="small"
                theme="danger"
                variant="outline"
                :disabled="busy"
                @click="openAbandon"
              >
                放弃申请
              </t-button>
              <t-button
                v-if="detail.canEdit"
                size="small"
                theme="default"
                variant="outline"
                :disabled="busy"
                @click="editing = true"
              >
                修改申请
              </t-button><t-button
                v-if="detail.canSubmit"
                size="small"
                :theme="detail.canReview ? 'default' : 'primary'"
                :variant="detail.canReview ? 'outline' : 'base'"
                :disabled="busy"
                @click="openSubmit"
              >
                提交审批
              </t-button><t-button
                v-if="detail.canReview"
                size="small"
                theme="primary"
                :disabled="busy"
                @click="scrollToInlineApproval"
              >
                办理审批
              </t-button><t-button
                v-if="detail.canWithdraw"
                size="small"
                theme="default"
                variant="outline"
                :disabled="busy"
                @click="openWithdraw"
              >
                撤回申请
              </t-button><t-button
                v-if="detail.canArchive"
                size="small"
                variant="outline"
                :disabled="busy"
                @click="openArchive"
              >
                综合部归档
              </t-button><t-button
                v-if="canShowRequestPaymentButton"
                size="small"
                :theme="detail.canReview || detail.canSubmit ? 'default' : 'primary'"
                :variant="detail.canReview || detail.canSubmit ? 'outline' : 'base'"
                :disabled="busy"
                @click="openPayment"
              >
                发起付款审批
              </t-button><t-button
                v-if="detail.canAdvanceReimburse"
                size="small"
                variant="outline"
                :disabled="busy"
                @click="openEmployeeAdvanceReimbursement"
              >
                员工垫付报销
              </t-button><t-button
                v-if="detail.canAdvanceReimburse || canShowRequestPaymentButton"
                size="small"
                variant="outline"
                :disabled="busy"
                @click="openBorrowPettyCash"
              >
                先借备用金
              </t-button><t-button
                v-if="detail.canClose"
                size="small"
                variant="outline"
                :disabled="busy"
                @click="openClose"
              >
                标记采购完成
              </t-button>
            </t-space>
          </template>
        </JgDetailHeader>
        <details
          v-if="detail.status === 'draft'"
          class="detail-risk-collapse"
        >
          <summary>查看审批风控摘要</summary>
          <JgApprovalRiskSummaryCard
            business-type="general_procurement"
            :business-id="detail.id"
            :refresh-key="`${detail.revision}:${detail.status}`"
          />
        </details>
        <JgApprovalRiskSummaryCard
          v-else
          business-type="general_procurement"
          :business-id="detail.id"
          :refresh-key="`${detail.revision}:${detail.status}`"
        />
        <MultiDutySmsStatusPanel
          v-if="auth.user?.id && detail.id === route.params.procurementId && detail.requestProtocolVersion === 2 && (detail.canReview || detail.canProcure || (detail.status === 'returned' && detail.canEdit))"
          :key="`${auth.user.id}:${detail.id}:${detail.revision}`"
          domain="general-procurements"
          :business-id="detail.id"
        />
        <t-alert
          v-if="detail.status === 'abandoned'"
          theme="info"
          message="本综合采购申请已放弃并移出主台账，历史填写与审批记录仅作留痕查看。"
        />
        <t-alert
          v-else-if="detail.status === 'approved_pending_procurement' || detail.status === 'archived'"
          theme="info"
          :message="detailWithSettlement?.nextStepNote || '审批已通过，支持同一采购单自由混用分批结算：可发起对公付款审批、员工垫付或备用金报销，全部买完后可标记采购完成（不阻断已发起付款单的出纳实付）。'"
        />
        <t-alert
          v-else-if="detail.status === 'closed'"
          theme="success" title="采购已完成"
          :message="`${detail.closedByName ? `本采购申请已由 ${detail.closedByName} 确认完成` : '本采购申请已确认完成'}，不再受理新增付款或报销申请；已生成的付款单可正常推进实付，审批单及关联凭证可随时查阅下载。`"
        />
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <ApprovalRejectionBanner
          business-type="general_procurement"
          :business-id="detail.id"
          :active="['draft', 'rejected', 'returned'].includes(detail.status)"
          :refresh-key="`${detail.id}:${detail.status}`"
        />
        <t-card class="procurement-panel">
          <template #title>
            <h2>申请内容</h2>
          </template>
          <dl class="procurement-facts">
            <div><dt>所属项目</dt><dd>{{ detail.projectName }}</dd></div>
            <div><dt>成本归属</dt><dd>{{ detail.projectId ? "归属本项目" : (detail.companyName ?? "待明确") }}</dd></div>
            <div><dt>类别</dt><dd>{{ detail.categoryLabel }}</dd></div>
            <div v-if="detail.createdAt || detail.submissions.length">
              <dt>{{ detail.submissions.length ? "提交时间" : "申请时间" }}</dt>
              <dd>{{ date(detail.submissions.at(-1)?.submittedAt ?? detail.createdAt ?? detail.updatedAt) }}</dd>
            </div>
            <div v-if="detail.currentNodeName">
              <dt>当前审批环节</dt><dd>{{ detail.currentNodeName }}</dd>
            </div>
            <div class="procurement-facts__wide">
              <dt>用途</dt><dd>{{ detail.reason || "未填写" }}</dd>
            </div>
          </dl>
        </t-card>
        <t-card
          v-if="detail.requestProtocolVersion === 2"
          class="procurement-panel"
          data-testid="general-procurement-items-card"
        >
          <template #title>
            <h2>采购需求清单</h2>
          </template>
          <p class="procurement-panel__description">
            预计内容供核对，未定项可留空。审批通过后可直接发起 1 笔或多笔对公付款审批，或由垫付员工关联本采购单报销。
          </p>
          <dl class="procurement-facts procurement-facts--summary">
            <div><dt>已填金额小计</dt><dd>{{ detail.lineSummary?.knownLineEstimatedSubtotal == null ? "待明确" : formatYuanDisplay(detail.lineSummary.knownLineEstimatedSubtotal) }}</dd></div>
            <div><dt>未填金额项数</dt><dd>{{ detail.lineSummary?.unknownLineCount ?? "待核对" }}</dd></div>
          </dl>
          <GeneralProcurementRequestGrid
            :definition="detail.entryDefinition"
            :lines="detail.lines ?? []"
            readonly
          />
        </t-card>
        <div
          v-if="detail.canReview"
          id="general-procurement-inline-approval"
          ref="inlineApprovalSectionRef"
          tabindex="-1"
          class="procurement-inline-approval"
        >
          <JgInlineApprovalPanel
            ref="inlineApprovalPanelRef"
            :key="String(route.params.procurementId ?? detail.id)"
            :reset-key="inlineApprovalResetKey"
            title="审批办理"
            :node-label="inlineApprovalNodeLabel"
            :next-step-hint="inlineApprovalHint"
            :comment="review.comment"
            :self-review-reason="review.selfReviewReason"
            :confirmation-password="review.confirmationPassword"
            :requires-self-review="Boolean(detail.requiresSelfReviewConfirmation)"
            :busy="busy"
            :error="reviewError"
            :error-code="reviewErrorCode"
            :extra-validation-error="reviewExtraValidationError"
            :show-approve="true"
            approve-label="同意通过"
            :approve-confirm-text="selectedReviewDuty ? `确认同意通过「${selectedReviewDuty.name}」职责审批？` : '确认同意通过本综合采购申请？'"
            approve-confirm-btn="确认通过"
            :approve-disabled="!canSubmitReview"
            :approve-disabled-reason="reviewSubmitDisabledReason"
            :show-return="true"
            return-label="驳回（退回修改）"
            :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
            :return-disabled="!canSubmitReview"
            :return-disabled-reason="reviewSubmitDisabledReason"
            comment-placeholder="审批意见；退回修改时必填"
            @update:comment="(value: string) => { review.comment = value; clearReviewError(); }"
            @update:self-review-reason="(value: string) => { review.selfReviewReason = value; clearReviewError(); }"
            @update:confirmation-password="(value: string) => { review.confirmationPassword = value; clearReviewError(); }"
            @clear-error="clearReviewError"
            @approve="(payload) => decide('approve', payload)"
            @return="(payload) => decide('return', payload)"
          >
            <template
              v-if="detail.requestProtocolVersion === 2"
              #extra
            >
              <div class="procurement-inline-approval__duty">
                <label
                  for="general-procurement-review-duty"
                  class="procurement-inline-approval__duty-label"
                >
                  本次办理职责
                </label>
                <t-select
                  id="general-procurement-review-duty"
                  :model-value="reviewDutyIndex"
                  :options="reviewDutyOptions"
                  :disabled="busy"
                  aria-label="本次办理职责"
                  placeholder="请选择本次办理职责"
                  @update:model-value="(value: unknown) => { reviewDutyIndex = typeof value === 'number' ? value : undefined; clearReviewError(); }"
                />
              </div>
            </template>
          </JgInlineApprovalPanel>
        </div>
        <t-card
          v-if="showCloseInfoCard"
          class="procurement-panel"
        >
          <template #title>
            <h2>完成信息</h2>
          </template>
          <p class="procurement-panel__description">
            记录本次采购完成经办信息与留存附件
          </p>
          <dl class="procurement-facts">
            <div v-if="detail.closedByName">
              <dt>完成人</dt><dd>{{ detail.closedByName }}</dd>
            </div>
            <div v-if="detail.closedAt">
              <dt>完成时间</dt><dd>{{ date(detail.closedAt) }}</dd>
            </div>
            <div
              v-if="detail.closeNote"
              class="procurement-facts__wide"
            >
              <dt>完成说明</dt><dd>{{ detail.closeNote }}</dd>
            </div>
          </dl>
          <div
            v-if="closeAttachmentGalleryItems.length"
            class="procurement-close-attachments"
          >
            <h3 class="procurement-close-attachments__title">
              完成附件（{{ closeAttachmentGalleryItems.length }} 份）
            </h3>
            <JgInlineFileGallery
              :items="closeAttachmentGalleryItems"
              :busy="busy"
              preview-reason="综合采购完成附件在线预览"
              download-reason="核对综合采购完成附件"
            />
          </div>
        </t-card>
        <t-card
          v-if="detail.archive"
          class="procurement-panel"
        >
          <template #title>
            <h2>历史补充资料</h2>
          </template>
          <JgInlineFileGallery
            :items="archiveGalleryItems"
            :busy="busy"
            preview-reason="综合采购历史补充资料在线预览"
            download-reason="核对综合采购历史补充资料"
          />
        </t-card>
        <MergedReimbursementNoticeCard
          v-if="detail.mergedReimbursement || (detail.invoiceAttachments?.length ?? 0) > 0"
          :merged-reimbursement="detail.mergedReimbursement"
          :invoice-attachments="detail.invoiceAttachments"
          :busy="busy"
        />
        <t-card
          v-if="canShowPaymentsCard"
          class="procurement-panel"
        >
          <template #title>
            <div class="procurement-settlement-head">
              <h2>关联付款与报销（{{ (detail.payments ?? []).length }} 笔）</h2>
              <JgStatusTag
                v-if="generalSettlementSummary?.overEstimated"
                label="总占用已超预估"
                tone="warning"
                size="small"
              />
            </div>
          </template>
          <dl class="procurement-facts procurement-facts--summary">
            <div><dt>预估金额</dt><dd class="jg-money">{{ generalSettlementSummary?.estimatedAmountCents != null ? formatCentsDisplay(generalSettlementSummary.estimatedAmountCents) : "待明确" }}</dd></div>
            <div><dt>累计直付（{{ generalSettlementSummary?.directPaymentCount ?? 0 }} 笔）</dt><dd class="jg-money">{{ formatCentsDisplay(generalSettlementSummary?.directPaymentRequestedAmountCents ?? "0") }}</dd></div>
            <div>
              <dt>累计报销（{{ generalSettlementSummary?.reimbursementCount ?? 0 }} 笔）</dt>
              <dd class="jg-money">
                {{ generalReimbursementSummaryText }}
              </dd>
            </div>
            <div :class="{ 'procurement-facts__warning': generalSettlementSummary?.overEstimated }"><dt>总占用额（直付 + 报销）</dt><dd class="jg-money">{{ formatCentsDisplay(generalSettlementSummary?.totalOccupiedAmountCents ?? detail.paymentSummary?.totalRequestedAmountCents ?? detail.paymentSummary?.reservedAmountCents ?? "0") }}</dd></div>
            <div><dt>累计已实付</dt><dd class="jg-money">{{ money(detail.paymentSummary?.totalPaidAmountCents ?? generalSettlementSummary?.directPaymentPaidAmountCents ?? "0") }}</dd></div>
          </dl>
          <p>付款或报销审批通过后（含副总经理节点），由财务登记实付与凭证，后续可在对应单据页补传发票。</p>
          <p v-if="!(detail.payments ?? []).length">
            暂无关联付款或报销记录。
          </p>
          <div
            v-for="item in detail.payments ?? []"
            :key="item.id"
            class="procurement-payment-row"
          >
            <span>{{ item.code }} · {{ item.claimType === 'reimbursement' ? '员工垫付报销' : '综合采购付款' }}{{ item.isMergedReimbursement ? `（合并 ${item.linkedProcurementCount} 单）` : '' }}{{ item.payeeName || item.applicantName ? ` · ${item.payeeName || item.applicantName}` : '' }} · {{ paymentStatus(item.status) }}</span>
            <span>申请 {{ money(item.requestedAmountCents) }} · 已付 {{ money(item.fundedAmountCents) }}</span>
            <JgBusinessRecordLink
              v-if="item.canOpen"
              business-type="expense_claim"
              :record-id="item.id"
              label="查看单据"
              :new-tab="true"
            /><t-button
              v-if="item.canCancel"
              theme="default"
              variant="text"
              @click="openCancelPayment(item.id)"
            >
              撤销付款草稿
            </t-button>
          </div>
        </t-card>
        <ApprovalProgressPanel
          v-if="detail.approvals.length > 0 || detail.status !== 'draft'"
          business-type="general_procurement"
          :business-id="detail.id"
          :refresh-key="approvalProgressRefreshKey"
          @loaded="handleApprovalProgressLoaded"
        />
        <ProcurementDraftDrawer
          v-model:visible="editing"
          :detail="detail"
          @saved="load"
        />
        <GeneralProcurementPaymentDialog
          v-model:visible="paymentVisible"
          :detail="detail"
          :settlement-summary="generalSettlementSummary"
          :payment-subject-options="paymentSubjectOptions"
          @draft-created="refreshDetailSilently"
          @open-draft="openExpenseClaimDetail"
          @completed="openExpenseClaimDetail"
        />
      </template>
    </JgResultState>
    <t-dialog
      attach="body"
      v-model:visible="cancelVisible"
      header="撤销付款草稿"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认撤销', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="cancelPayment"
    >
      <t-alert
        v-if="dialogError"
        theme="error"
        :message="dialogError"
      /><p>撤销后该付款草稿作废并保留操作记录，不再计入已发起申请合计。</p><t-textarea
        v-model="cancelReason"
        placeholder="填写撤销原因"
      />
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="submitVisible"
      header="提交采购申请"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认提交', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="submit"
    >
      <p>{{ detail?.requestProtocolVersion === 2 ? (detail.scope === "company_daily" ? "将交公司综合部主管审批，通过后交综合部采购。" : "将按「项目经理 → 综合部主管」依次审批，通过后交综合部采购。") : "将按此历史申请的审批流程办理，通过后由综合部归档。" }}发起人兼任审批岗位时，须填写自审原因、验证当前密码并使用当前签名。</p><t-alert
        v-if="dialogError"
        theme="error"
        :message="dialogError"
      />
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="withdrawVisible"
      header="撤回采购申请"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认撤回', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '继续审批', disabled: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="withdraw"
    >
      <div class="procurement-form">
        <t-alert
          v-if="dialogError"
          theme="error"
          :message="dialogError"
        />
        <p>撤回后申请将退回草稿，可修改后重新提交审批（原因选填，免密码）。</p>
        <t-textarea
          v-model="withdrawReason"
          placeholder="填写撤回原因（选填，例如：填写有误需修改后重提）"
          :maxlength="500"
        />
      </div>
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="abandonVisible"
      header="放弃综合采购申请（移出主台账）"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '暂不放弃', disabled: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="confirmAbandon"
    >
      <div class="procurement-form">
        <t-alert
          v-if="dialogError"
          theme="error"
          :message="dialogError"
        />
        <p>放弃后，本单据将移出主台账和首页待办，原审批留痕仍可在「已结束」视图按权限查看。</p>
        <t-textarea
          v-model="abandonReason"
          placeholder="请填写放弃原因（必填）"
          :maxlength="500"
        />
      </div>
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="archiveVisible"
      header="归档采购资料"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认归档', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="archive"
    >
      <div class="procurement-form">
        <t-alert
          v-if="dialogError"
          theme="error"
          :message="dialogError"
        /><p>上传报价、采购清单或费用凭证。归档后保留审批内容，综合部可继续请款。</p><t-upload
          v-model="archiveFiles"
          :auto-upload="false"
          :multiple="false"
          :max="1"
          :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
        /><JgImageCompressToggle
          :disabled="busy"
          :feedback="archiveCompressionFeedback"
        /><JgInlineFileGallery
          v-if="pendingArchivePreviewItems.length"
          :items="pendingArchivePreviewItems"
          :busy="busy"
        /><t-textarea
          v-model="archiveNote"
          placeholder="说明已核实的采购内容和凭证"
        />
      </div>
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="closeVisible"
      header="标记综合采购完成"
      width="min(92vw, 600px)"
      :confirm-btn="{ content: '确认完成', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @cancel="clearDialogError"
      @close="clearDialogError"
      @confirm="confirmClose"
    >
      <div class="procurement-form">
        <t-alert
          v-if="dialogError"
          theme="error"
          :message="dialogError"
        />
        <p>确认完成后，本采购申请将转为「已完成」并退出待办清单，不再新增付款或报销；已生成的付款单及后续补传发票不受影响。</p>
        <t-textarea
          v-model="closeReason"
          placeholder="完成说明（选填）"
          :maxlength="500"
        />
        <div class="procurement-close-upload">
          <div class="procurement-close-upload__head">
            <span>完成附件（选填，最多 {{ MAX_CLOSE_ATTACHMENTS }} 份）</span>
            <t-upload
              :model-value="[]"
              theme="custom"
              :auto-upload="false"
              multiple
              :disabled="busy || pendingCloseFiles.length >= MAX_CLOSE_ATTACHMENTS"
              :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
              @change="handleCloseFilesSelect"
            >
              <t-button
                size="small"
                variant="outline"
                :disabled="busy || pendingCloseFiles.length >= MAX_CLOSE_ATTACHMENTS"
              >
                上传完成附件（可选）
              </t-button>
            </t-upload>
          </div>
          <JgImageCompressToggle
            :disabled="busy"
            :feedback="closeCompressionFeedback"
          />
          <JgInlineFileGallery
            v-if="pendingClosePreviewItems.length"
            :items="pendingClosePreviewItems"
            :busy="busy"
            @remove="removePendingCloseFile"
          />
        </div>
      </div>
    </t-dialog>
    <JgMobileStickyActionBar
      :visible="Boolean(detail?.canReview)"
      :hidden-by-target="inlineApprovalInView"
      summary-label="综合采购审批办理"
      primary-label="办理审批"
      :show-secondary="false"
      :primary-disabled="busy"
      @primary="scrollToInlineApproval"
    />
  </section>
</template>
<style scoped>
.procurement-detail, .procurement-form { display: grid; min-width: 0; gap: 16px; }
.procurement-detail { grid-template-columns: minmax(0, 1fr); max-width: 1320px; }
.procurement-detail > * { min-width: 0; max-width: 100%; }
.procurement-detail :deep(.jg-detail-header__title-row) { flex-wrap: wrap; }
.procurement-detail :deep(.jg-detail-header dd) { overflow-wrap: anywhere; }
.procurement-detail :deep(.jg-result-state) { grid-template-columns: minmax(0, 1fr); width: 100%; max-width: 100%; }
.procurement-detail :deep(.jg-result-state > *) { min-width: 0; max-width: 100%; }
.procurement-detail p { overflow-wrap: anywhere; }
.procurement-panel :deep(.t-card__header) {
  padding: 16px 24px 12px;
  border-bottom: 1px solid var(--jg-color-border);
}
.procurement-panel :deep(.t-card__body) {
  padding: 18px 24px 20px;
}
.procurement-panel h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
}
.procurement-panel__description {
  margin: 0 0 14px;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}
.detail-back-bar {
  display: flex;
  align-items: center;
}
.procurement-facts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px 24px;
  margin: 0;
}
.procurement-facts--summary { margin-bottom: 16px; }
.procurement-settlement-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.procurement-settlement-head h2 { margin: 0; }
.procurement-facts__warning dd { color: var(--jg-color-warning); }
.procurement-facts > div {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  padding: 0;
}
.procurement-facts__wide {
  grid-column: 1 / -1;
  padding-top: 14px;
  border-top: 1px solid var(--jg-color-border);
}
.procurement-facts dt { color: var(--jg-color-text-muted); font-size: 12px; }
.procurement-facts dd { margin: 0; color: var(--jg-color-text-primary); font-size: 14px; font-weight: 500; overflow-wrap: anywhere; white-space: pre-wrap; line-height: 1.5; }
.procurement-form label { display: grid; gap: var(--jg-space-xs); }
.procurement-close-upload { display: grid; gap: var(--jg-space-sm); }
.procurement-close-upload__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.procurement-close-attachments { display: grid; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); padding-top: var(--jg-space-md); border-top: var(--jg-border-width-base) solid var(--jg-color-border); }
.procurement-close-attachments__title { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); }
.procurement-round, .procurement-payment-row { padding-block: 10px; border-bottom: 1px solid var(--jg-color-border); overflow-wrap: anywhere; }
.procurement-round:last-child, .procurement-payment-row:last-child { border-bottom: 0; }
.procurement-round h3 { margin: 0 0 6px; font-size: 14px; font-weight: 600; color: var(--jg-color-text-primary); }
.procurement-round__collapse summary { cursor: pointer; font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); color: var(--jg-color-text-secondary); padding-block: var(--jg-space-xs); }
.procurement-round__collapse[open] summary { margin-bottom: var(--jg-space-xs); }
.procurement-payment-row { display: flex; justify-content: space-between; gap: var(--jg-space-sm); flex-wrap: wrap; }
.procurement-inline-approval { min-width: 0; outline: none; scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }
.procurement-inline-approval__duty { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); min-width: 0; }
.procurement-inline-approval__duty-label { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-body); }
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
@container jg-page (max-width: 840px) {
  .procurement-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container jg-page (max-width: 560px) {
  .procurement-facts { grid-template-columns: minmax(0, 1fr); }
  .procurement-panel :deep(.t-card__header),
  .procurement-panel :deep(.t-card__body) { padding-inline: 16px; }
}
@media (max-width: 767px) {
  .procurement-facts { grid-template-columns: minmax(0, 1fr); }
  .procurement-panel :deep(.t-card__header),
  .procurement-panel :deep(.t-card__body) { padding-inline: var(--jg-space-md); }
}
</style>
