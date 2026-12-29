<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { toastSuccess } from "../../lib/feedback-toast";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import {
  abandonOutboundLoanDraft,
  actOutboundLoanApproval,
  attachOutboundLoanDisbursementVoucher,
  attachOutboundLoanEvidenceFile,
  fetchOutboundLoanDetail,
  fetchOutboundLoanOptions,
  fetchOutboundLoanWriteOffs,
  reverseOutboundLoanDisbursement,
  voidOutboundLoanRemaining,
  uploadOutboundLoanDisbursementVoucherFile,
  uploadOutboundLoanEvidenceFile,
  type OutboundLoanAccountOption,
  type OutboundLoanDisbursementRecord,
  type OutboundLoanPrivateFile,
  type OutboundLoanRecord,
  type OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import { useElementInViewport } from "../../composables/useElementInViewport";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatCentsDisplay } from "../../lib/money";
import {
  borrowerKindLabel,
  formatLoanLedgerYuan,
  fundingChannelLabel,
  isPositiveYuan,
  outboundStatusTagTheme
} from "./loan-ledger.helpers";
import OutboundLoanApprovalPanel, {
  type OutboundLoanApprovalSubmitPayload
} from "./components/OutboundLoanApprovalPanel.vue";
import OutboundLoanDisbursementPanel from "./components/OutboundLoanDisbursementPanel.vue";
import OutboundLoanWriteOffModal, {
  type OutboundLoanWriteOffTarget
} from "./components/OutboundLoanWriteOffModal.vue";

const WRITE_OFF_INITIATOR_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "finance_director",
  "finance_staff",
  "comprehensive_director"
]);

const EVIDENCE_UPLOAD_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "comprehensive_director",
  "finance_director",
  "finance_staff"
]);
const EVIDENCE_ATTACHABLE_STATUSES = new Set<string>([
  "approval_pending",
  "approved_pending_disbursement",
  "partially_disbursed",
  "disbursed"
]);

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const approvalError = ref("");
const approvalErrorCode = ref<string | null>(null);
const approvalBusy = ref(false);
const actionBusy = ref(false);
const detail = ref<OutboundLoanRecord | null>(null);
const accounts = ref<OutboundLoanAccountOption[]>([]);
const writeOffs = ref<OutboundLoanWriteOffRecord[]>([]);
const approvalPanelRef = ref<InstanceType<typeof OutboundLoanApprovalPanel> | null>(null);
const approvalSectionRef = ref<HTMLElement | null>(null);

const evidenceDialogVisible = ref(false);
const evidenceUploadFiles = ref<JgUploaderFileItem[]>([]);
let evidenceCommitted = false;
const uploadedEvidenceFile = computed<OutboundLoanPrivateFile | null>(() => {
  const item = evidenceUploadFiles.value.find(
    (entry) => entry.fileId && entry.uploadState !== "failed"
  );
  if (!item?.fileId) return null;
  return {
    id: item.fileId,
    originalName: item.fileName,
    mimeType: item.mimeType || "application/octet-stream",
    sizeBytes: item.sizeBytes ?? 0
  };
});
const uploadingEvidence = computed(() =>
  evidenceUploadFiles.value.some((entry) => entry.uploadState === "uploading")
);

const voucherDialogVisible = ref(false);
const voucherTargetDisbursement = ref<OutboundLoanDisbursementRecord | null>(null);
const voucherUploadFiles = ref<JgUploaderFileItem[]>([]);
let voucherCommitted = false;
const uploadedVoucherFile = computed<OutboundLoanPrivateFile | null>(() => {
  const item = voucherUploadFiles.value.find(
    (entry) => entry.fileId && entry.uploadState !== "failed"
  );
  if (!item?.fileId) return null;
  return {
    id: item.fileId,
    originalName: item.fileName,
    mimeType: item.mimeType || "application/octet-stream",
    sizeBytes: item.sizeBytes ?? 0
  };
});
const uploadingVoucher = computed(() =>
  voucherUploadFiles.value.some((entry) => entry.uploadState === "uploading")
);

function cleanupUncommittedFiles(list: JgUploaderFileItem[]) {
  for (const item of list) {
    if (item.fileId && item.uploadedInSession) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

watch(evidenceDialogVisible, (open, wasOpen) => {
  if (!open && wasOpen) {
    if (!evidenceCommitted) {
      cleanupUncommittedFiles(evidenceUploadFiles.value);
    }
    evidenceUploadFiles.value = [];
    evidenceCommitted = false;
  }
});

watch(voucherDialogVisible, (open, wasOpen) => {
  if (!open && wasOpen) {
    if (!voucherCommitted) {
      cleanupUncommittedFiles(voucherUploadFiles.value);
    }
    voucherUploadFiles.value = [];
    voucherCommitted = false;
  }
});

const reverseDialogVisible = ref(false);
const reverseTargetDisbursement = ref<OutboundLoanDisbursementRecord | null>(null);
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const writeOffModalVisible = ref(false);
const writeOffTarget = ref<OutboundLoanWriteOffTarget | null>(null);
const abandonDialogVisible = ref(false);
const abandonReason = ref("");

const userRoleKeys = computed<RoleKey[]>(() => [
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]);

const canInitiateWriteOff = computed(() =>
  userRoleKeys.value.some((role) => WRITE_OFF_INITIATOR_ROLES.has(role))
);

const canAttachLoanEvidence = computed(() => {
  const row = detail.value;
  if (!row) return false;
  if (typeof row.canAttachEvidence === "boolean") return row.canAttachEvidence;
  if (
    row.entryMode !== "approval" ||
    Boolean(row.evidenceFile) ||
    !EVIDENCE_ATTACHABLE_STATUSES.has(row.status)
  ) {
    return false;
  }
  if (auth.user?.id && row.createdBy?.id === auth.user.id) return true;
  return userRoleKeys.value.some((role) => EVIDENCE_UPLOAD_ROLES.has(role));
});

const showDisbursementPanel = computed(
  () =>
    Boolean(detail.value?.canDisburse) &&
    isPositiveYuan(detail.value?.remainingToDisburseYuan)
);

const approvalRefreshKey = computed(() => {
  const row = detail.value;
  if (!row) return "";
  const dutiesSig = (row.approvalDuties ?? [])
    .map((duty) => `${duty.nodeIndex}:${duty.requiresSelfPassword ? 1 : 0}`)
    .join(",");
  return `${row.id}:${row.approvalInstanceId ?? ""}:${row.status}:${row.canApprove ? 1 : 0}:${row.canWithdraw ? 1 : 0}:${dutiesSig}`;
});

const showMobileApprovalStickyBar = computed(() =>
  Boolean(!loading.value && detail.value?.canApprove)
);

const { isInViewport: approvalSectionInView } = useElementInViewport(approvalSectionRef, {
  enabled: showMobileApprovalStickyBar,
  resetKey: computed(() => `${recordId.value}:${approvalRefreshKey.value}`)
});

function clearApprovalError() {
  approvalError.value = "";
  approvalErrorCode.value = null;
}

function scrollToApprovalSection() {
  const panelEl = approvalPanelRef.value?.$el as HTMLElement | undefined;
  const target = panelEl && typeof panelEl.scrollIntoView === "function"
    ? panelEl
    : approvalSectionRef.value;
  target?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    "审批型对外出借",
    row.preferredFundingChannel ? `预计渠道：${fundingChannelLabel(row.preferredFundingChannel)}` : "",
    row.overdue?.isOverdue ? `已逾期 ${row.overdue.overdueDays} 天` : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "关联项目", value: row.projectNameSnapshot || "公司层面出借（未挂项目）" },
    { label: "借款人", value: `${row.borrowerNameSnapshot}（${borrowerKindLabel(row.borrowerKind)}）` },
    { label: "发起人", value: row.createdBy?.name || "—" },
    { label: "约定归还日期", value: row.expectedRepayOn || "未约定" }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "申请 / 批准金额", value: row.amountYuan, isHero: true, tone: "outflow" },
    { label: "累计已放款", value: row.disbursedYuan },
    { label: "剩余可放款", value: row.remainingToDisburseYuan },
    ...(row.borrowerRollingSummary
      ? [{ label: "借款人净待还", value: row.borrowerRollingSummary.netRemainingPrincipalYuan }]
      : [])
  ];
});

const headerCurrentNode = computed(() => {
  const status = detail.value?.status;
  if (status === "approval_pending") return "对外出借审批中";
  if (status === "approved_pending_disbursement" || status === "partially_disbursed") return "待财务放款执行";
  if (status === "disbursed") return "已全额放款";
  if (status === "draft") return "草稿待提交";
  return detail.value?.statusLabel || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "approval_pending") return "等待当前审批岗位办理并留存签名";
  if (status === "approved_pending_disbursement" || status === "partially_disbursed") return "由财务人员登记实际放款与回单";
  if (status === "disbursed") return "已放款计入往来台账，可跟踪收回或坏账核销";
  if (status === "draft") return "完善内容后重新提交审批或放弃";
  return "历史记录已保留完整留痕";
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

function originByDisbursementId(disbursementId: string) {
  return (
    detail.value?.origins.find(
      (origin) =>
        origin.originKind === "approved_disbursement" && origin.originId === disbursementId
    ) ?? null
  );
}

function writeOffStatusTheme(
  status: OutboundLoanWriteOffRecord["status"]
): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "approved") return "success";
  if (status === "approval_pending") return "warning";
  if (status === "rejected") return "danger";
  return "default";
}

function lossAttributionLabel(scope: OutboundLoanWriteOffRecord["lossAttributionScope"]): string {
  if (scope === "project_and_company_subledger") return "项目经营成本 + 原出款公司分账";
  if (scope === "project_consolidated_only") return "项目合并经营成本";
  return "公司日常坏账损失";
}

const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const hasLoanLedgerRole = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);
const canReadLoanEvidence = computed(() => {
  const row = detail.value;
  if (!row) return false;
  if (hasLoanLedgerRole.value) return true;
  if (auth.user?.id && row.createdBy?.id === auth.user.id) return true;
  if (row.canResubmitApproval || row.canResubmitBackfill || row.canWithdraw || row.canCancelBackfill) return true;
  return row.entryMode === "approval" && (auth.user?.roleKeys ?? []).includes("project_manager");
});
const canReadDisbursementVoucher = computed(() => {
  const row = detail.value;
  if (!row) return false;
  if (hasLoanLedgerRole.value) return true;
  if (auth.user?.id && row.createdBy?.id === auth.user.id) return true;
  return Boolean(row.canResubmitApproval || row.canResubmitBackfill || row.canWithdraw || row.canCancelBackfill);
});

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadLoanEvidence.value;
  return [
    {
      id: `outbound-loan-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该附件",
      onDownload: canDownload ? () => downloadLoanFile(file, "对外出借协议或借条附件下载") : undefined
    }
  ];
});

function disbursementVoucherItems(disb: OutboundLoanDisbursementRecord): InlineFileGalleryItem[] {
  if (!disb.voucherFile) return [];
  const file = disb.voucherFile;
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadDisbursementVoucher.value;
  return [
    {
      id: `outbound-loan-disb-voucher-${disb.id}-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该放款回单",
      onDownload: canDownload ? () => downloadLoanFile(file, `对外出借放款回单 ${disb.code} 下载`) : undefined
    }
  ];
}

async function downloadLoanFile(file: OutboundLoanPrivateFile, downloadReason: string) {
  actionError.value = "";
  try {
    await downloadOutboundLoanFileWithCapability(file.id, { downloadReason });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "附件下载失败");
  }
}

let loadRequestSeq = 0;

async function load() {
  const requestSeq = ++loadRequestSeq;
  const targetId = recordId.value;
  if (!targetId) {
    loading.value = false;
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    const [loanDetail, writeOffList] = await Promise.all([
      fetchOutboundLoanDetail(targetId),
      fetchOutboundLoanWriteOffs({ outboundLoanId: targetId }).catch(() => ({ items: [] }))
    ]);
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    detail.value = loanDetail;
    writeOffs.value = writeOffList.items;

    if (loanDetail.canDisburse && isPositiveYuan(loanDetail.remainingToDisburseYuan)) {
      const opts = await fetchOutboundLoanOptions().catch(() => null);
      if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
      accounts.value = opts?.accounts ?? [];
    } else {
      accounts.value = [];
    }
  } catch (failure) {
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    loadError.value = formatUnknownApiError(failure, "读取对外出借详情失败");
  } finally {
    if (requestSeq === loadRequestSeq) {
      loading.value = false;
    }
  }
}

async function approveOrRejectOutboundLoanWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanApproval>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canApprove;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权执行该审批动作");
  return actOutboundLoanApproval(id, payload);
}

async function withdrawOutboundLoanWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanApproval>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回该申请");
  return actOutboundLoanApproval(id, payload);
}

async function uploadLoanEvidenceByApplicantWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canApplyApproval;
  if (!operationAllowed) throw new Error("当前岗位无权上传对外出借协议附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function uploadLoanEvidenceByDisburserWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位无权上传对外出借协议附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function attachLoanEvidenceByApplicantWithCapability(id: string, evidenceFileId: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canApplyApproval;
  if (!operationAllowed) throw new Error("当前岗位无权补传对外出借协议附件");
  return attachOutboundLoanEvidenceFile(id, { evidenceFileId });
}

async function attachLoanEvidenceByDisburserWithCapability(id: string, evidenceFileId: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位无权补传对外出借协议附件");
  return attachOutboundLoanEvidenceFile(id, { evidenceFileId });
}

async function uploadDisbursementVoucherWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位无权补传放款回单");
  return uploadOutboundLoanDisbursementVoucherFile(file, idempotencyKey);
}

async function attachDisbursementVoucherWithCapability(
  loanId: string,
  disbursementId: string,
  voucherFileId: string
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位无权补传放款回单");
  return attachOutboundLoanDisbursementVoucher(loanId, disbursementId, { voucherFileId });
}

async function reverseDisbursementWithCapability(
  loanId: string,
  disbursementId: string,
  payload: Parameters<typeof reverseOutboundLoanDisbursement>[2]
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位或放款状态无权冲销该笔放款");
  return reverseOutboundLoanDisbursement(loanId, disbursementId, payload);
}

async function abandonOutboundLoanDraftWithCapability(
  id: string,
  payload: Parameters<typeof abandonOutboundLoanDraft>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canAbandonDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃该草稿");
  return abandonOutboundLoanDraft(id, payload);
}

async function submitAbandonDraft() {
  if (!detail.value) return;
  actionBusy.value = true;
  actionError.value = "";
  try {
    detail.value = await abandonOutboundLoanDraftWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(abandonReason.value.trim() ? { reason: abandonReason.value.trim() } : {})
    });
    abandonDialogVisible.value = false;
    abandonReason.value = "";
    toastSuccess("已放弃该对外出借草稿");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放弃对外出借草稿失败");
  } finally {
    actionBusy.value = false;
  }
}

async function handleApprovalSubmit(payload: OutboundLoanApprovalSubmitPayload) {
  if (!detail.value) return;
  approvalBusy.value = true;
  clearApprovalError();
  try {
    const actionPayload = {
      action: payload.action,
      expectedRevision: detail.value.revision,
      ...(payload.nodeIndex !== undefined ? { nodeIndex: payload.nodeIndex } : {}),
      ...(payload.reason ? { reason: payload.reason } : {}),
      ...(payload.confirmationPassword
        ? { confirmationPassword: payload.confirmationPassword }
        : {})
    };
    const updated =
      payload.action === "withdraw"
        ? await withdrawOutboundLoanWithCapability(detail.value.id, actionPayload)
        : await approveOrRejectOutboundLoanWithCapability(detail.value.id, actionPayload);
    detail.value = updated;
    approvalPanelRef.value?.completeDecision("succeeded");
    if (updated.canDisburse && isPositiveYuan(updated.remainingToDisburseYuan)) {
      const opts = await fetchOutboundLoanOptions().catch(() => null);
      accounts.value = opts?.accounts ?? [];
    }
    toastSuccess(
      payload.action === "approve"
        ? "已同意通过并留存本人手写签名"
        : payload.action === "return_to_previous"
          ? "已退回上一审批节点重新审核"
          : payload.action === "reject"
            ? "已驳回该对外出借申请"
            : "已撤回该对外出借申请，单据已退回草稿状态"
    );
    if (payload.action !== "withdraw" && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: payload.action,
          businessType: "outbound_loan",
          businessId: updated.id,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  } catch (failure) {
    if (payload.action !== "withdraw" && getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: payload.action,
        businessType: "outbound_loan",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        clearApprovalError();
        approvalPanelRef.value?.completeDecision("stolen");
        await load();
        return;
      }
    }
    approvalErrorCode.value = extractApiErrorCode(failure);
    approvalError.value = formatUnknownApiError(failure, "审批动作执行失败");
  } finally {
    approvalBusy.value = false;
  }
}

async function handleDisbursed(updatedLoan: OutboundLoanRecord) {
  detail.value = updatedLoan;
  toastSuccess("放款登记已生效，借款人滚动往来余额已同步更新");
  if (updatedLoan.canDisburse && isPositiveYuan(updatedLoan.remainingToDisburseYuan)) {
    const opts = await fetchOutboundLoanOptions().catch(() => null);
    accounts.value = opts?.accounts ?? [];
  } else {
    accounts.value = [];
  }
}

function openEvidenceDialog() {
  actionError.value = "";
  evidenceCommitted = false;
  evidenceUploadFiles.value = [];
  evidenceDialogVisible.value = true;
}

async function handleSupplementEvidenceUpload(
  file: File,
  { idempotencyKey }: { idempotencyKey: string }
) {
  actionError.value = "";
  const uploaded = detail.value?.canDisburse
    ? await uploadLoanEvidenceByDisburserWithCapability(file, idempotencyKey)
    : await uploadLoanEvidenceByApplicantWithCapability(file, idempotencyKey);
  return {
    fileId: uploaded.id,
    fileName: uploaded.originalName,
    mimeType: uploaded.mimeType,
    sizeBytes: uploaded.sizeBytes
  };
}

async function submitAttachEvidence() {
  if (!detail.value || !uploadedEvidenceFile.value) {
    actionError.value = "请先上传借款协议或借条附件";
    return;
  }
  actionBusy.value = true;
  actionError.value = "";
  try {
    detail.value = detail.value.canDisburse
      ? await attachLoanEvidenceByDisburserWithCapability(
          detail.value.id,
          uploadedEvidenceFile.value.id
        )
      : await attachLoanEvidenceByApplicantWithCapability(
          detail.value.id,
          uploadedEvidenceFile.value.id
        );
    evidenceCommitted = true;
    evidenceDialogVisible.value = false;
    toastSuccess("已补传对外出借协议附件");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "补传协议附件失败");
  } finally {
    actionBusy.value = false;
  }
}

function openVoucherDialog(disb: OutboundLoanDisbursementRecord) {
  actionError.value = "";
  voucherTargetDisbursement.value = disb;
  voucherCommitted = false;
  voucherUploadFiles.value = [];
  voucherDialogVisible.value = true;
}

async function handleSupplementVoucherUpload(
  file: File,
  { idempotencyKey }: { idempotencyKey: string }
) {
  actionError.value = "";
  if (!detail.value || !voucherTargetDisbursement.value) {
    throw new Error("未找到对应的放款记录，请关闭弹窗重试");
  }
  const uploaded = await uploadDisbursementVoucherWithCapability(file, idempotencyKey);
  return {
    fileId: uploaded.id,
    fileName: uploaded.originalName,
    mimeType: uploaded.mimeType,
    sizeBytes: uploaded.sizeBytes
  };
}

async function submitAttachVoucher() {
  if (!detail.value || !voucherTargetDisbursement.value || !uploadedVoucherFile.value) {
    actionError.value = "请先上传放款回单文件";
    return;
  }
  actionBusy.value = true;
  actionError.value = "";
  try {
    detail.value = await attachDisbursementVoucherWithCapability(
      detail.value.id,
      voucherTargetDisbursement.value.id,
      uploadedVoucherFile.value.id
    );
    voucherCommitted = true;
    voucherDialogVisible.value = false;
    toastSuccess("放款回单补传成功");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "补传放款回单失败");
  } finally {
    actionBusy.value = false;
  }
}

function openReverseDialog(disb: OutboundLoanDisbursementRecord) {
  actionError.value = "";
  reverseTargetDisbursement.value = disb;
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseDialogVisible.value = true;
}

async function submitReverseDisbursement() {
  if (!detail.value || !reverseTargetDisbursement.value) return;
  if (!reverseForm.reason.trim() || !reverseForm.confirmationPassword.trim()) {
    actionError.value = "请填写冲销原因并输入本人当前登录密码";
    return;
  }
  const password = reverseForm.confirmationPassword;
  reverseForm.confirmationPassword = "";

  actionBusy.value = true;
  actionError.value = "";
  try {
    detail.value = await reverseDisbursementWithCapability(
      detail.value.id,
      reverseTargetDisbursement.value.id,
      {
        idempotencyKey: reverseForm.idempotencyKey,
        reason: reverseForm.reason.trim(),
        confirmationPassword: password,
        ...(reverseTargetDisbursement.value.currentAccountRegistrationId
          ? { expectedRegistrationId: reverseTargetDisbursement.value.currentAccountRegistrationId }
          : {})
      }
    );
    reverseDialogVisible.value = false;
    toastSuccess("放款记录已冲销，账户余额与借款人滚动本金已自动重算");
    if (detail.value.canDisburse && isPositiveYuan(detail.value.remainingToDisburseYuan)) {
      const opts = await fetchOutboundLoanOptions().catch(() => null);
      accounts.value = opts?.accounts ?? [];
    }
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放款冲销失败");
  } finally {
    actionBusy.value = false;
  }
}

function openWriteOffModalForDisbursement(disb: OutboundLoanDisbursementRecord) {
  if (!detail.value) return;
  const origin = originByDisbursementId(disb.id);
  if (!origin || !isPositiveYuan(origin.availableForWriteOffYuan)) return;
  writeOffTarget.value = {
    outboundLoanId: detail.value.id,
    outboundLoanCode: detail.value.code,
    originKind: "approved_disbursement",
    outboundLoanDisbursementId: disb.id,
    originCode: disb.code,
    borrowerName: detail.value.borrowerNameSnapshot,
    projectId: detail.value.projectId,
    projectName: detail.value.projectNameSnapshot,
    fundingChannel: disb.fundingChannel,
    fundingChannelLabel: disb.fundingChannelLabel,
    availableForWriteOffYuan: origin.availableForWriteOffYuan
  };
  writeOffModalVisible.value = true;
}

async function handleWriteOffCreated(record: OutboundLoanWriteOffRecord) {
  toastSuccess(`坏账核销申请 ${record.code} 已提交多人审批`);
  await load();
}

const voidLoanDialogVisible = ref(false);
const voidLoanLoading = ref(false);
const voidLoanError = ref<string | null>(null);

const loanShortClosedNotice = computed(() => {
  const row = detail.value;
  if (!row) return null;
  const hasVoidedAmount = isPositiveYuan(row.voidedRemainingYuan);
  if (!hasVoidedAmount && !row.closedShortAt) return null;
  const parts: string[] = [];
  if (hasVoidedAmount) {
    parts.push(`已作废未放款额度 ${formatLoanLedgerYuan(row.voidedRemainingYuan)}`);
  }
  if (row.closedShortReason?.trim()) {
    parts.push(`原因：${row.closedShortReason.trim()}`);
  }
  if (row.closedShortAt) {
    parts.push(`时间：${formatTime(row.closedShortAt)}`);
  }
  return {
    title: row.status === "abandoned" ? "本对外出借单已整单作废" : "本对外出借单已按实结清（余款已作废）",
    message: parts.join(" · ") || "已完成剩余未放款额度作废处理。"
  };
});

function openVoidLoanDialog() {
  voidLoanError.value = null;
  voidLoanDialogVisible.value = true;
}

async function voidOutboundLoanRemainingWithCapability(
  id: string,
  payload: Parameters<typeof voidOutboundLoanRemaining>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canVoidRemaining;
  if (!operationAllowed) throw new Error("当前对外出借单不可作废未放款金额或权限已变化，请刷新详情");
  return voidOutboundLoanRemaining(id, payload);
}

async function confirmVoidLoanRemaining(payload: { reason: string; confirmationPassword: string }) {
  if (!detail.value || voidLoanLoading.value) return;
  voidLoanLoading.value = true;
  voidLoanError.value = null;
  try {
    const updated = await voidOutboundLoanRemainingWithCapability(detail.value.id, payload);
    detail.value = updated;
    voidLoanDialogVisible.value = false;
    toastSuccess(
      isPositiveYuan(updated.disbursedYuan)
        ? "已按实结清并作废剩余未放款额度"
        : "已整单作废该未放款对外出借单"
    );
    accounts.value = [];
  } catch (err) {
    voidLoanError.value = formatUnknownApiError(err, "作废对外出借未放款额度失败");
  } finally {
    voidLoanLoading.value = false;
  }
}

function resetTransientState() {
  loadRequestSeq += 1;
  detail.value = null;
  writeOffs.value = [];
  accounts.value = [];
  loadError.value = "";
  actionError.value = "";
  clearApprovalError();
  approvalPanelRef.value?.reset();
  evidenceDialogVisible.value = false;
  if (!evidenceCommitted) {
    cleanupUncommittedFiles(evidenceUploadFiles.value);
  }
  evidenceUploadFiles.value = [];
  evidenceCommitted = false;
  voucherDialogVisible.value = false;
  voucherTargetDisbursement.value = null;
  if (!voucherCommitted) {
    cleanupUncommittedFiles(voucherUploadFiles.value);
  }
  voucherUploadFiles.value = [];
  voucherCommitted = false;
  reverseDialogVisible.value = false;
  reverseTargetDisbursement.value = null;
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = "";
  writeOffModalVisible.value = false;
  writeOffTarget.value = null;
  abandonDialogVisible.value = false;
  abandonReason.value = "";
  voidLoanDialogVisible.value = false;
  voidLoanError.value = null;
}

watch(recordId, () => {
  resetTransientState();
  void load();
});

onMounted(load);
onBeforeUnmount(() => {
  loadRequestSeq += 1;
});
</script>

<template>
  <JgActionPageShell
    :class="{ 'detail-shell--unified-header': Boolean(!loading && detail) }"
    title="对外出借详情"
    subtitle="查看对外出借多人审批进度、滚动本金摘要、分次实付放款、放款冲销与坏账核销留痕。"
    :business-code="detail?.code"
    back-to="/借款总台账"
    back-label="返回借款总台账"
  >
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="actionError"
      theme="error"
      :message="actionError"
    />

    <div
      v-if="!loading && detail"
      class="outbound-loan-detail"
    >
      <JgDetailHeader
        :business-code="detail.code"
        :title="`对外出借 · ${detail.borrowerNameSnapshot}`"
        :status="detail.statusLabel"
        :status-tone="outboundStatusTagTheme(detail.status)"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.reason"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.createdBy?.name || '经办人'"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/借款总台账"
        back-label="返回借款总台账"
      >
        <template #actions>
          <JgBusinessRecordLink
            :to="{ path: '/借款总台账', query: { tab: 'outbound', counterpartyKey: detail.counterpartyKey } }"
            appearance="button-outline"
            size="small"
            label="查看借款人汇总台账"
          />
          <t-button
            v-if="detail.canResubmitApproval"
            theme="primary"
            size="small"
            @click="router.push(`/借款总台账/对外出借/${encodeURIComponent(detail.id)}/修改`)"
          >
            {{ detail.status === "draft" ? "编辑草稿 / 重提审批" : "修改并重新提交" }}
          </t-button>
          <t-button
            v-if="detail.canAbandonDraft"
            theme="danger"
            variant="outline"
            size="small"
            :disabled="actionBusy"
            @click="abandonReason = ''; actionError = ''; abandonDialogVisible = true"
          >
            放弃申请
          </t-button>
          <t-button
            v-if="detail.canVoidRemaining && isPositiveYuan(detail.remainingToDisburseYuan)"
            theme="danger"
            variant="outline"
            size="small"
            :disabled="actionBusy || voidLoanLoading"
            @click="openVoidLoanDialog"
          >
            {{ isPositiveYuan(detail.disbursedYuan) ? "作废剩余未放款" : "作废待放款单" }}
          </t-button>
        </template>
      </JgDetailHeader>
      <JgVoidRemainingPaymentDialog
        v-model:visible="voidLoanDialogVisible"
        :loading="voidLoanLoading"
        :code="detail.code"
        title-label="对外出借单"
        :approved-yuan-text="detail.amountYuan"
        :paid-yuan-text="detail.disbursedYuan"
        :remaining-yuan-text="detail.remainingToDisburseYuan"
        :is-zero-paid="!isPositiveYuan(detail.disbursedYuan)"
        :error-message="voidLoanError"
        @update:visible="(v) => { if (!v) voidLoanError = null; }"
        @confirm="confirmVoidLoanRemaining"
      />
      <t-alert
        v-if="loanShortClosedNotice"
        theme="info"
        :title="loanShortClosedNotice.title"
        :message="loanShortClosedNotice.message"
      />

      <t-card :bordered="true">
        <dl class="outbound-loan-detail__kv">
          <div>
            <dt>借款人</dt>
            <dd>{{ detail.borrowerNameSnapshot }}（{{ borrowerKindLabel(detail.borrowerKind) }}）</dd>
          </div>
          <div>
            <dt>关联项目</dt>
            <dd>{{ detail.projectNameSnapshot || "公司层面出借（未挂项目）" }}</dd>
          </div>
          <div>
            <dt>申请 / 批准金额</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.amountYuan) }}
            </dd>
          </div>
          <div>
            <dt>累计已放款 / 剩余可放款</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.disbursedYuan) }} / {{ formatLoanLedgerYuan(detail.remainingToDisburseYuan) }}
            </dd>
          </div>
          <div v-if="isPositiveYuan(detail.voidedRemainingYuan)">
            <dt>已作废未放款额度</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.voidedRemainingYuan) }}
            </dd>
          </div>
          <div>
            <dt>约定归还日期</dt>
            <dd class="jg-mono-code">
              {{ detail.expectedRepayOn || "未约定" }}
            </dd>
          </div>
          <div>
            <dt>发起人 / 发起时间</dt>
            <dd>{{ detail.createdBy?.name || "—" }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div class="outbound-loan-detail__kv-wide">
            <dt>借款事由</dt>
            <dd>{{ detail.reason }}</dd>
          </div>
          <div
            v-if="detail.interestNote"
            class="outbound-loan-detail__kv-wide"
          >
            <dt>利息约定说明</dt>
            <dd>{{ detail.interestNote }}</dd>
          </div>
          <div
            v-if="detail.note"
            class="outbound-loan-detail__kv-wide"
          >
            <dt>补充备注</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        v-if="detail.borrowerRollingSummary"
        :title="`借款人当前滚动余额摘要（${detail.borrowerNameSnapshot}）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借出本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalPrincipalYuan) },
            { label: '已直接收回', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedRepaymentYuan) },
            { label: '合同实付抵扣', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedContractOffsetYuan) },
            { label: '双向显式互抵', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedBilateralOffsetYuan) },
            { label: '已核销坏账', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedWriteOffYuan) },
            { label: '当前净待还本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.netRemainingPrincipalYuan) }
          ]"
          appearance="metrics"
        />
        <p
          v-if="isPositiveYuan(detail.borrowerRollingSummary.excessReceivedYuan)"
          class="outbound-loan-detail__hint"
        >
          另含超收 / 待核对差额 {{ formatLoanLedgerYuan(detail.borrowerRollingSummary.excessReceivedYuan) }}。
        </p>
      </t-card>

      <t-card
        title="借款协议 / 借条附件"
        :bordered="true"
      >
        <template
          v-if="canAttachLoanEvidence"
          #actions
        >
          <t-button
            variant="outline"
            size="small"
            @click="openEvidenceDialog"
          >
            {{ detail.evidenceFile ? "更换/补传附件" : "补传协议附件" }}
          </t-button>
        </template>
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="对外出借协议附件在线预览"
          download-reason="对外出借协议附件下载"
          empty-message="暂未上传借款协议或借条附件"
        />
      </t-card>

      <div
        ref="approvalSectionRef"
        id="outbound-loan-approval-section"
        class="outbound-loan-detail__approval-anchor"
      >
        <OutboundLoanApprovalPanel
          ref="approvalPanelRef"
          :key="detail.id"
          business-type="outbound_loan"
          :business-id="detail.id"
          :approval-instance-id="detail.approvalInstanceId"
          :refresh-key="approvalRefreshKey"
          :can-approve="detail.canApprove"
          :can-withdraw="detail.canWithdraw"
          :approval-duties="detail.approvalDuties"
          :busy="approvalBusy"
          :error="approvalError"
          :error-code="approvalErrorCode"
          @submit="handleApprovalSubmit"
          @clear-error="clearApprovalError"
        />
      </div>

      <OutboundLoanDisbursementPanel
        v-if="showDisbursementPanel"
        :loan="detail"
        :accounts="accounts"
        @disbursed="handleDisbursed"
      />

      <t-card
        title="实际放款记录与坏账核销入口"
        :bordered="true"
      >
        <p
          v-if="detail.disbursements.length === 0"
          class="outbound-loan-detail__empty"
        >
          暂无实际放款记录。
        </p>

        <div
          v-else
          class="outbound-loan-detail__disb-list"
        >
          <article
            v-for="disb in detail.disbursements"
            :key="disb.id"
            class="outbound-loan-detail__disb-card"
          >
            <div class="outbound-loan-detail__disb-head">
              <div class="outbound-loan-detail__tags">
                <strong class="jg-mono-code">{{ disb.code }}</strong>
                <JgStatusTag
                  :label="disb.status === 'confirmed' ? '已放款生效' : '已冲销'"
                  :tone="disb.status === 'confirmed' ? 'success' : 'danger'"
                  size="small"
                />
                <JgStatusTag
                  :label="disb.openingTreatmentLabel"
                  tone="default"
                  size="small"
                />
                <JgStatusTag
                  :label="`${disb.accountNameSnapshot}（${disb.fundingChannelLabel}）`"
                  tone="default"
                  size="small"
                />
              </div>

              <div class="outbound-loan-detail__actions">
                <t-button
                  v-if="disb.canAttachVoucher"
                  variant="outline"
                  size="small"
                  @click="openVoucherDialog(disb)"
                >
                  {{ disb.voucherFile ? "更换回单" : "补传放款回单" }}
                </t-button>

                <t-button
                  v-if="
                    canInitiateWriteOff &&
                      disb.status === 'confirmed' &&
                      isPositiveYuan(originByDisbursementId(disb.id)?.availableForWriteOffYuan)
                  "
                  variant="outline"
                  size="small"
                  @click="openWriteOffModalForDisbursement(disb)"
                >
                  发起坏账核销
                </t-button>

                <JgActionButton
                  v-if="disb.status === 'confirmed' && (disb.canReverse || disb.reversalBlockedReason)"
                  theme="danger"
                  variant="outline"
                  size="small"
                  :disabled="actionBusy || !disb.canReverse"
                  :disabled-reason="
                    actionBusy
                      ? '正在处理，请稍候'
                      : !disb.canReverse
                        ? (disb.reversalBlockedReason || '当前放款记录暂不可冲销')
                        : ''
                  "
                  @click="openReverseDialog(disb)"
                >
                  冲销放款
                </JgActionButton>
              </div>
            </div>

            <dl class="outbound-loan-detail__kv">
              <div>
                <dt>放款金额</dt>
                <dd class="jg-amount">
                  {{ formatLoanLedgerYuan(disb.amountYuan) }}
                </dd>
              </div>
              <div>
                <dt>放款日期 / 方式</dt>
                <dd>
                  <span class="jg-mono-code">{{ disb.paidOn }}</span> · {{ disb.paymentMethod }}
                </dd>
              </div>
              <div>
                <dt>经办人 / 时间</dt>
                <dd>{{ disb.executedBy?.name || "—" }} · {{ formatTime(disb.executedAt) }}</dd>
              </div>
              <div v-if="originByDisbursementId(disb.id)">
                <dt>本笔剩余待还 / 可核销上限</dt>
                <dd class="jg-amount">
                  {{ formatLoanLedgerYuan(originByDisbursementId(disb.id)?.remainingPrincipalYuan) }}
                  / {{ formatLoanLedgerYuan(originByDisbursementId(disb.id)?.availableForWriteOffYuan) }}
                </dd>
              </div>
              <div>
                <dt>核对依据</dt>
                <dd>{{ disb.evidenceReference }}</dd>
              </div>
              <div v-if="disb.directorProxyReason">
                <dt>财务主管代办原因</dt>
                <dd>{{ disb.directorProxyReason }}</dd>
              </div>
              <div v-if="disb.attachedBankFee">
                <dt>随单银行手续费</dt>
                <dd class="jg-amount">
                  {{ formatCentsDisplay(disb.attachedBankFee.amountCents) }}（{{ disb.attachedBankFee.code }}，不计入借款人本金）
                </dd>
              </div>
              <div v-if="disb.reversedAt">
                <dt>冲销记录</dt>
                <dd>{{ disb.reversedBy?.name || "—" }} · {{ formatTime(disb.reversedAt) }}（{{ disb.reversalReason }}）</dd>
              </div>
            </dl>

            <div
              v-if="disb.sourceAllocations.length"
              class="outbound-loan-detail__allocs"
            >
              <span class="outbound-loan-detail__hint">来源批次分摊：</span>
              <span
                v-for="alloc in disb.sourceAllocations"
                :key="alloc.id"
                class="outbound-loan-detail__alloc-chip"
              >
                {{ alloc.sourceBatch?.sourceName || "资金来源批次" }} {{ formatLoanLedgerYuan(alloc.amountYuan) }}
              </span>
            </div>

            <JgInlineFileGallery
              v-if="disb.voucherFile"
              :items="disbursementVoucherItems(disb)"
              preview-reason="对外出借放款回单预览"
              download-reason="对外出借放款回单下载"
              empty-message=""
            />
          </article>
        </div>
      </t-card>

      <t-card
        v-if="writeOffs.length > 0"
        title="坏账核销申请记录"
        :bordered="true"
      >
        <div class="outbound-loan-detail__wo-list">
          <article
            v-for="wo in writeOffs"
            :key="wo.id"
            class="outbound-loan-detail__wo-item"
          >
            <div class="outbound-loan-detail__tags">
              <strong class="jg-mono-code">{{ wo.code }}</strong>
              <JgStatusTag
                :label="wo.statusLabel"
                :tone="writeOffStatusTheme(wo.status)"
                size="small"
              />
              <span class="jg-amount">{{ formatLoanLedgerYuan(wo.amountYuan) }}</span>
              <span class="outbound-loan-detail__hint">损失归属：{{ lossAttributionLabel(wo.lossAttributionScope) }}</span>
            </div>
            <p class="outbound-loan-detail__wo-reason">
              核销原因：{{ wo.reason }}
            </p>
            <JgBusinessRecordLink
              :to="`/借款总台账/坏账核销/${encodeURIComponent(wo.id)}`"
              label="查看坏账核销详情"
              size="small"
            />
          </article>
        </div>
      </t-card>
    </div>

    <t-dialog
      attach="body"
      v-model:visible="evidenceDialogVisible"
      header="补传借款协议 / 借条附件"
      :confirm-btn="{ content: '确认提交锁定', loading: actionBusy, disabled: uploadingEvidence || !uploadedEvidenceFile }"
      :close-on-esc-keydown="!(actionBusy || uploadingEvidence)"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitAttachEvidence"
      @closed="() => { if (!evidenceDialogVisible) { actionError = ''; } }"
    >
      <div class="outbound-loan-detail__dialog">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <JgFileUploader
          v-model="evidenceUploadFiles"
          variant="dropzone"
          :max="1"
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          :max-bytes="20 * 1024 * 1024"
          :upload="handleSupplementEvidenceUpload"
          :disabled="actionBusy"
          hint="选入、拖入或粘贴截图后将立即上传并预览；核对无误后点击「确认提交锁定」，锁定后不可删除。"
          preview-reason="对外出借协议补传预览"
          download-reason="对外出借协议补传下载"
          @error="(msg) => { actionError = msg; }"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="voucherDialogVisible"
      header="补传放款回单凭证"
      :confirm-btn="{ content: '确认提交锁定', loading: actionBusy, disabled: uploadingVoucher || !uploadedVoucherFile }"
      :close-on-esc-keydown="!(actionBusy || uploadingVoucher)"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitAttachVoucher"
      @closed="() => { if (!voucherDialogVisible) { actionError = ''; } }"
    >
      <div class="outbound-loan-detail__dialog">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <JgFileUploader
          v-model="voucherUploadFiles"
          variant="dropzone"
          :max="1"
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          :max-bytes="20 * 1024 * 1024"
          :upload="handleSupplementVoucherUpload"
          :disabled="actionBusy"
          hint="选入、拖入或粘贴截图后将立即上传并预览；核对无误后点击「确认提交锁定」，锁定后不可删除。"
          preview-reason="对外出借放款回单补传预览"
          download-reason="对外出借放款回单补传下载"
          @error="(msg) => { actionError = msg; }"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="reverseDialogVisible"
      header="冲销放款记录"
      :confirm-btn="{ content: '确认冲销放款', theme: 'danger', loading: actionBusy }"
      :close-on-esc-keydown="!actionBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReverseDisbursement"
      @closed="() => { if (!reverseDialogVisible) { reverseForm.reason = ''; reverseForm.confirmationPassword = ''; actionError = ''; } }"
    >
      <div class="outbound-loan-detail__dialog">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          冲销放款为不可逆高危操作：将精确回补原资金账户余额与来源批次，并同步重算借款人滚动待还本金，必须输入本人当前登录密码二次确认。
        </p>
        <t-textarea
          v-model="reverseForm.reason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请填写冲销原因（必填）"
        />
        <t-input
          v-model="reverseForm.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="请输入本人当前登录密码"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="abandonDialogVisible"
      header="确认放弃对外出借草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: actionBusy }"
      :close-on-esc-keydown="!actionBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitAbandonDraft"
      @closed="() => { if (!abandonDialogVisible) { abandonReason = ''; actionError = ''; } }"
    >
      <div class="outbound-loan-detail__dialog">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="abandonReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填）"
        />
      </div>
    </t-dialog>

    <OutboundLoanWriteOffModal
      v-model:visible="writeOffModalVisible"
      :target="writeOffTarget"
      @created="handleWriteOffCreated"
    />

    <JgMobileStickyActionBar
      :visible="showMobileApprovalStickyBar"
      :hidden-by-target="approvalSectionInView"
      :summary-label="detail ? `对外出借审批 · ${formatLoanLedgerYuan(detail.amountYuan)}` : '对外出借审批'"
      primary-label="前往审批办理"
      :show-secondary="false"
      :primary-loading="approvalBusy"
      :primary-disabled="approvalBusy"
      @primary="scrollToApprovalSection"
    />
  </JgActionPageShell>
</template>

<style scoped>
.detail-shell--unified-header :deep(.jg-action-page__header) {
  display: none;
}

.outbound-loan-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-detail__disb-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-detail__tags,
.outbound-loan-detail__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}

.outbound-loan-detail__kv-wide {
  grid-column: 1 / -1;
}

.outbound-loan-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.outbound-loan-detail__kv dd {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.outbound-loan-detail__disb-list,
.outbound-loan-detail__wo-list,
.outbound-loan-detail__dialog {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-detail__disb-card,
.outbound-loan-detail__wo-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.outbound-loan-detail__allocs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.outbound-loan-detail__alloc-chip {
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-detail__hint {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-detail__empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.outbound-loan-detail__wo-reason,
.outbound-loan-detail__dialog p {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .outbound-loan-detail :deep(.t-card__header) {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--jg-space-sm);
  }

  .outbound-loan-detail :deep(.t-card__title) {
    overflow-wrap: anywhere;
  }

  .outbound-loan-detail :deep(.t-card__actions) {
    flex-wrap: wrap;
    max-width: 100%;
  }
}
</style>
