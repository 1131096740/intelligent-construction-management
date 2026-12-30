<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS,
  type TemporaryAdvanceExpenseCategoryCode,
  type TemporaryContractAdvanceCreateOptionsReadModel,
  type TemporaryContractAdvanceDetailReadModel,
  type TemporaryContractAdvancePendingDutyReadModel
} from "@jiangkong/shared-domain";
import {
  abandonTemporaryContractAdvance,
  abandonTemporaryContractAdvanceExpenseConversion,
  bindTemporaryContractAdvanceToContract,
  fetchTemporaryContractAdvanceCreateOptions,
  fetchTemporaryContractAdvanceDetail,
  recordTemporaryContractAdvanceExecution,
  voidTemporaryContractAdvanceRemaining,
  recordTemporaryContractAdvanceRefund,
  requestTemporaryContractAdvanceExpenseConversion,
  resubmitTemporaryContractAdvanceExpenseConversion,
  reviewTemporaryContractAdvanceApproval,
  reviewTemporaryContractAdvanceExpenseConversion,
  reviseTemporaryContractAdvance,
  saveTemporaryContractAdvanceDraft,
  updateTemporaryContractAdvanceExpenseConversionDraft,
  uploadTemporaryContractAdvanceAttachment,
  uploadTemporaryContractAdvanceVoucher,
  withdrawTemporaryContractAdvanceApproval,
  withdrawTemporaryContractAdvanceExpenseConversion
} from "../../api/temporary-contract-advance.api";
import { listBusinessParties } from "../../api/contract-workbench.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { useAuthStore } from "../../auth/auth.store";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgFileUploader from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import JgVoidRemainingAfterPayField from "../../components/JgVoidRemainingAfterPayField.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { useElementInViewport } from "../../composables/useElementInViewport";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { smartCompressFiles } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { centsTextToYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import {
  canActorExecuteCompanyAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyAdvanceContinuousApprovalCompleted(
  action: string,
  businessType: "temporary_contract_advance" | "temporary_contract_advance_expense_conversion",
  businessId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType,
      businessId,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkAdvanceStolenError(
  error: unknown,
  fallbackMessage: string,
  action: string,
  businessType: "temporary_contract_advance" | "temporary_contract_advance_expense_conversion",
  businessId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    action,
    businessType,
    businessId,
    routeFullPath: route.fullPath
  });
}

const advanceId = computed(() => String(route.params.advanceId ?? ""));
const loading = ref(false);
const loadError = ref("");
const feedbackSuccess = ref("");
const feedbackError = ref("");
const detail = ref<TemporaryContractAdvanceDetailReadModel | null>(null);

const item = computed(() => detail.value?.item ?? null);
usePageTitle(
  () =>
    item.value
      ? buildRecordPageTitle({
          code: item.value.code,
          name: item.value.payeeNameSnapshot,
          fallback: "待补合同暂付款详情"
        })
      : "待补合同暂付款详情",
  { fallback: "待补合同暂付款详情" }
);
const approval = computed(() => detail.value?.approval ?? null);
const capabilities = computed(() => detail.value?.capabilities ?? null);
const hasOpenClosureBalance = computed(() => {
  if (!item.value) return false;
  return BigInt(item.value.availableForClosureCents) > 0n;
});
const hasPaidAmount = computed(() => {
  if (!item.value) return false;
  return BigInt(item.value.paidAmountCents) > 0n;
});
const remainingPayableCents = computed(() => {
  if (!item.value) return "0";
  const approved = BigInt(item.value.approvedAmountCents ?? item.value.requestedAmountCents);
  const voided = BigInt(item.value.voidedRemainingAmountCents ?? "0");
  const paid = BigInt(item.value.paidAmountCents);
  const effective = approved > voided ? approved - voided : 0n;
  return (effective > paid ? effective - paid : 0n).toString();
});
const isFinalApprovalNode = computed(() => {
  if (!approval.value) return false;
  return approval.value.currentNodeIndex + 1 >= approval.value.nodes.length;
});
const isMainApprovalParallel = computed(() => Boolean(approval.value?.isParallel));
const selectedMainDutyNodeIndex = ref<number | undefined>(undefined);
const mainPendingDuties = computed<TemporaryContractAdvancePendingDutyReadModel[]>(() => {
  const current = approval.value;
  if (!current) return [];
  if (Array.isArray(current.pendingDuties)) {
    return current.pendingDuties;
  }
  if (!current.canApprove) return [];
  return [
    {
      nodeIndex: current.currentNodeIndex,
      name: current.currentNodeName || "待审批节点",
      roleKeys: current.nodes[current.currentNodeIndex]?.roleKeys ?? [],
      canAdjustApprovedAmount: current.currentNodeIndex + 1 >= current.nodes.length,
      requiresSelfReviewConfirmation: current.requiresSelfReviewConfirmation
    }
  ];
});
const selectedMainDuty = computed<TemporaryContractAdvancePendingDutyReadModel | null>(() => {
  if (!mainPendingDuties.value.length) return null;
  return (
    mainPendingDuties.value.find((duty) => duty.nodeIndex === selectedMainDutyNodeIndex.value) ??
    mainPendingDuties.value[0]
  );
});
const canAdjustMainApprovedAmount = computed(() => {
  if (selectedMainDuty.value && typeof selectedMainDuty.value.canAdjustApprovedAmount === "boolean") {
    return selectedMainDuty.value.canAdjustApprovedAmount;
  }
  return !isMainApprovalParallel.value && isFinalApprovalNode.value;
});
const mainRequiresSelfReview = computed(() =>
  selectedMainDuty.value
    ? selectedMainDuty.value.requiresSelfReviewConfirmation
    : Boolean(approval.value?.requiresSelfReviewConfirmation)
);
const mainTargetNodeIndex = computed(
  () => selectedMainDuty.value?.nodeIndex ?? approval.value?.currentNodeIndex ?? 0
);
const mainTargetNodeName = computed(
  () => selectedMainDuty.value?.name ?? approval.value?.currentNodeName ?? "待审批节点"
);

const mainApprovalSectionRef = ref<HTMLElement | null>(null);
const mainApprovalStickyVisible = computed(() =>
  Boolean(item.value && approval.value?.canApprove)
);
const mainApprovalViewportResetKey = computed(
  () =>
    `${advanceId.value}:${item.value?.status ?? ""}:${approval.value?.instanceId ?? ""}:${approval.value?.currentNodeIndex ?? ""}:${approval.value?.updatedAt ?? ""}`
);
const { isInViewport: mainApprovalSectionInView } = useElementInViewport(mainApprovalSectionRef, {
  enabled: mainApprovalStickyVisible,
  resetKey: mainApprovalViewportResetKey
});

const headerEyebrowItems = computed<string[]>(() => {
  const row = item.value;
  if (!row) return [];
  return [
    `${row.projectCode} ${row.projectName}`.trim(),
    row.isOverdue ? `超期 ${row.overdueDays} 天未补签` : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = item.value;
  if (!row) return [];
  return [
    { label: "所属项目", value: `${row.projectCode} ${row.projectName}`.trim() },
    { label: "付款方（我方主体）", value: row.payerCompanyNameSnapshot },
    { label: "收款方", value: row.payeeNameSnapshot },
    { label: "发起经办人", value: row.applicantName },
    ...(approval.value?.currentNodeName
      ? [{ label: "当前进度", value: mainTargetNodeName.value }]
      : [])
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = item.value;
  if (!row) return [];
  return [
    {
      label: row.approvedAmountCents ? "批准暂付金额" : "申请暂付金额",
      cents: row.approvedAmountCents ?? row.requestedAmountCents,
      isHero: true,
      tone: "outflow"
    },
    { label: "财务已实付", cents: row.paidAmountCents },
    {
      label: "未核销余额",
      cents: row.openBalanceCents,
      tone: row.isOverdue && row.openBalanceCents !== "0" ? "risk" : "neutral"
    },
    { label: "预计补签日期", value: row.expectedSignDate }
  ];
});

const headerCurrentNode = computed(() => {
  const row = item.value;
  if (!row) return "";
  if (row.status === "approval_pending") return mainTargetNodeName.value;
  return row.statusLabel;
});

const headerNextStep = computed(() => {
  const row = item.value;
  if (!row) return "";
  if (row.status === "approval_pending") return `等待${mainTargetNodeName.value}审批`;
  if (row.status === "approved_pending_payment" || row.status === "partially_paid") return "由财务人员登记银行实付及回单";
  if (row.status === "paid_open") return "请通过补签合同转挂、对方退款或审批转无合同费用完成核销";
  if (row.status === "closed") return "暂付款已全部核销闭环";
  if (row.status === "draft" || row.status === "returned_for_revision") return "修改内容后重新提交审批或放弃";
  return "历史记录已保留完整留痕";
});

function centsToPlainYuan(cents: string): string {
  return centsTextToYuanText(cents).replaceAll(",", "");
}

function statusTagTheme(status: string): "default" | "primary" | "warning" | "danger" | "success" {
  switch (status) {
    case "approval_pending":
      return "primary";
    case "draft":
    case "returned_for_revision":
    case "approved_pending_payment":
    case "partially_paid":
      return "warning";
    case "paid_open":
      return "primary";
    case "closed":
    case "approved":
      return "success";
    case "rejected":
    case "abandoned":
    case "withdrawn":
      return "danger";
    default:
      return "default";
  }
}

function clearFeedback() {
  feedbackSuccess.value = "";
  feedbackError.value = "";
}

let detailRequestSeq = 0;

async function loadDetail() {
  const requestSeq = ++detailRequestSeq;
  const requestedAdvanceId = advanceId.value;
  if (!requestedAdvanceId) {
    loading.value = false;
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    const data = await fetchTemporaryContractAdvanceDetail(advanceId.value);
    if (requestSeq !== detailRequestSeq || requestedAdvanceId !== advanceId.value) return;
    detail.value = data;
    syncFormDefaults(data);
    if (data.capabilities?.canRevise && !reviseCreateOptionsLoaded.value) {
      void loadReviseReferenceOptions();
    }
  } catch (error) {
    if (requestSeq !== detailRequestSeq || requestedAdvanceId !== advanceId.value) return;
    loadError.value = formatUnknownApiError(error, "加载待补合同暂付款详情失败");
  } finally {
    if (requestSeq === detailRequestSeq) {
      loading.value = false;
    }
  }
}

function syncFormDefaults(data: TemporaryContractAdvanceDetailReadModel) {
  const today = formatBeijingDate(new Date());
  // Revise defaults (all fields editable in draft / returned_for_revision)
  reviseProjectId.value = data.item.projectId;
  revisePayerCompanyId.value = data.item.payerCompanyEntityId;
  revisePayeePartyId.value = data.item.payeeBusinessPartyId ?? "";
  revisePayeeName.value = data.item.payeeNameSnapshot;
  revisePayeeCreditCode.value = data.item.payeeCreditCodeSnapshot ?? "";
  revisePayeeBankName.value = data.payeeBankName ?? "";
  revisePayeeBankAccount.value = data.payeeBankAccount ?? "";
  reviseSummary.value = data.item.expectedContractSummary;
  reviseUrgencyReason.value = data.item.urgencyReason;
  reviseExpectedSignDate.value = data.item.expectedSignDate;
  reviseAmountYuan.value = centsToPlainYuan(data.item.requestedAmountCents);
  reviseAttachments.value = data.attachments.map((a) => ({
    id: a.fileId,
    originalName: a.originalName
  }));
  reviseAttachmentLocalFiles.value = {};
  reviseSessionUploadedIds.value = {};

  // Approval defaults
  approveAmountYuan.value = centsToPlainYuan(
    data.item.approvedAmountCents ?? data.item.requestedAmountCents
  );
  const nextMainDuties = data.approval?.pendingDuties ?? [];
  if (nextMainDuties.length > 0) {
    if (!nextMainDuties.some((duty) => duty.nodeIndex === selectedMainDutyNodeIndex.value)) {
      selectedMainDutyNodeIndex.value = nextMainDuties[0].nodeIndex;
    }
  } else {
    selectedMainDutyNodeIndex.value = data.approval?.currentNodeIndex;
  }
  const nextExpenseDutySelection: Record<string, number> = {};
  for (const conv of data.expenseConversions) {
    const duties = conv.approval?.pendingDuties ?? [];
    if (duties.length > 0) {
      const existingChoice = selectedExpenseDutyNodeIndexes.value[conv.id];
      nextExpenseDutySelection[conv.id] = duties.some((duty) => duty.nodeIndex === existingChoice)
        ? existingChoice
        : duties[0].nodeIndex;
    } else if (conv.approval) {
      nextExpenseDutySelection[conv.id] = conv.approval.currentNodeIndex;
    }
  }
  selectedExpenseDutyNodeIndexes.value = nextExpenseDutySelection;

  // Execution defaults
  const approved = BigInt(data.item.approvedAmountCents ?? data.item.requestedAmountCents);
  const paid = BigInt(data.item.paidAmountCents);
  const unpaid = approved > paid ? approved - paid : 0n;
  execAmountYuan.value = unpaid > 0n ? centsToPlainYuan(unpaid.toString()) : "";
  if (!execPaidAt.value) execPaidAt.value = today;

  // Bind contract defaults
  if (data.bindableContracts.length && !data.bindableContracts.some((c) => c.contractId === bindContractId.value)) {
    bindContractId.value = data.bindableContracts[0].contractId;
  }
  defaultBindContractId.value = bindContractId.value;
  const available = BigInt(data.item.availableForClosureCents);
  bindAmountYuan.value = available > 0n ? centsToPlainYuan(available.toString()) : "";

  // Refund defaults
  const refundableExec = data.executions.find((e) => BigInt(e.refundableAmountCents) > 0n);
  refundExecutionId.value = refundableExec?.id ?? "";
  defaultRefundExecutionId.value = refundExecutionId.value;
  refundAmountYuan.value = refundableExec
    ? centsToPlainYuan(refundableExec.refundableAmountCents)
    : "";
  if (!refundReceivedAt.value) refundReceivedAt.value = today;

  // Expense conversion defaults
  expenseAmountYuan.value = available > 0n ? centsToPlainYuan(available.toString()) : "";
}

async function downloadTemporaryAdvanceFileWithCapability(
  fileId: string,
  downloadReason: string
): Promise<void> {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权下载该文件");
  await downloadPrivateFileByTicket(fileId, { downloadReason });
}

const attachmentGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (detail.value?.attachments ?? []).map((att) => ({
    id: att.id || att.fileId,
    fileId: att.fileId,
    fileName: att.originalName,
    mimeType: att.mimeType || undefined,
    sizeBytes: att.sizeBytes,
    metaItems: [
      att.uploadedByName ? `上传人：${att.uploadedByName}` : "",
      att.createdAt ? formatBeijingDateTime(att.createdAt) : ""
    ].filter(Boolean),
    onDownload: () =>
      downloadTemporaryAdvanceFileWithCapability(
        att.fileId,
        `下载待补合同暂付款 ${item.value?.code ?? ""} 依据附件`
      )
  }))
);

const executionVoucherGalleryMap = computed<Record<string, InlineFileGalleryItem[]>>(() => {
  const map: Record<string, InlineFileGalleryItem[]> = {};
  for (const exec of detail.value?.executions ?? []) {
    if (!exec.voucherFileId) continue;
    const voucherFileId = exec.voucherFileId;
    map[exec.id] = [
      {
        id: `exec-${exec.id}`,
        fileId: voucherFileId,
        fileName: exec.voucherFileName || `打款凭证-${exec.paidAt}`,
        metaItems: [`付款日 ${exec.paidAt}`, `出纳 ${exec.executedByName}`],
        onDownload: () =>
          downloadTemporaryAdvanceFileWithCapability(
            voucherFileId,
            `下载暂付款 ${item.value?.code ?? ""} 打款凭证`
          )
      }
    ];
  }
  return map;
});

const refundVoucherGalleryMap = computed<Record<string, InlineFileGalleryItem[]>>(() => {
  const map: Record<string, InlineFileGalleryItem[]> = {};
  for (const refund of detail.value?.refunds ?? []) {
    if (!refund.voucherFileId) continue;
    const voucherFileId = refund.voucherFileId;
    map[refund.id] = [
      {
        id: `refund-${refund.id}`,
        fileId: voucherFileId,
        fileName: refund.voucherFileName || `退款回单-${refund.receivedAt}`,
        metaItems: [`到账日 ${refund.receivedAt}`, `登记人 ${refund.recordedByName}`],
        onDownload: () =>
          downloadTemporaryAdvanceFileWithCapability(
            voucherFileId,
            `下载暂付款 ${item.value?.code ?? ""} 退款回单`
          )
      }
    ];
  }
  return map;
});

// ------------------------------------------------------------------
// Revise, Save Draft & Abandon (when draft or returned_for_revision)
// ------------------------------------------------------------------
const reviseCreateOptions = ref<TemporaryContractAdvanceCreateOptionsReadModel>({ projects: [] });
const reviseCreateOptionsLoaded = ref(false);
const revisePartyOptions = ref<Array<{ id: string; name: string; unifiedSocialCreditCode?: string | null }>>([]);
const reviseProjectId = ref("");
const revisePayerCompanyId = ref("");
const revisePayeePartyId = ref("");
const revisePayeeName = ref("");
const revisePayeeCreditCode = ref("");
const revisePayeeBankName = ref("");
const revisePayeeBankAccount = ref("");
const reviseSummary = ref("");
const reviseUrgencyReason = ref("");
const reviseExpectedSignDate = ref("");
const reviseAmountYuan = ref("");
const reviseAttachments = ref<Array<{ id: string; originalName: string }>>([]);
const reviseUploading = ref(false);
const reviseSavingDraft = ref(false);
const reviseSubmitting = ref(false);
const projectSwitchDialogVisible = ref(false);
const pendingReviseProjectId = ref("");

const reviseProjectOptions = computed(() => {
  const options = reviseCreateOptions.value.projects.map((project) => ({
    label: `${project.code} ${project.name}`,
    value: project.id
  }));
  if (item.value && !options.some((opt) => opt.value === item.value!.projectId)) {
    options.unshift({
      label: `${item.value.projectCode} ${item.value.projectName}`.trim(),
      value: item.value.projectId
    });
  }
  return options;
});

const reviseCompanyOptions = computed(() => {
  const targetProject = reviseCreateOptions.value.projects.find(
    (project) => project.id === reviseProjectId.value
  );
  const options = (targetProject?.participatingCompanies ?? []).map((company) => ({
    label: company.name,
    value: company.companyEntityId
  }));
  if (
    item.value &&
    reviseProjectId.value === item.value.projectId &&
    !options.some((opt) => opt.value === item.value!.payerCompanyEntityId)
  ) {
    options.unshift({
      label: item.value.payerCompanyNameSnapshot,
      value: item.value.payerCompanyEntityId
    });
  }
  return options;
});

async function loadReviseReferenceOptions() {
  try {
    const [optionsRes, partiesRes] = await Promise.all([
      fetchTemporaryContractAdvanceCreateOptions().catch(() => ({ projects: [] })),
      listBusinessParties().catch(() => [])
    ]);
    reviseCreateOptions.value = optionsRes;
    revisePartyOptions.value = Array.isArray(partiesRes)
      ? partiesRes.flatMap((row) => {
          if (!row || typeof row !== "object") return [];
          const record = row as Record<string, unknown>;
          if (typeof record.id !== "string" || typeof record.name !== "string") return [];
          return [{
            id: record.id,
            name: record.name,
            unifiedSocialCreditCode:
              typeof record.unifiedSocialCreditCode === "string"
                ? record.unifiedSocialCreditCode
                : null
          }];
        })
      : [];
    reviseCreateOptionsLoaded.value = true;
  } catch {
    // 静默兜底，保留当前字段快照可编辑
  }
}

function handleReviseProjectChange(nextValue: string | number | boolean) {
  const nextProjectId = String(nextValue ?? "");
  if (!nextProjectId || nextProjectId === reviseProjectId.value) return;
  pendingReviseProjectId.value = nextProjectId;
  projectSwitchDialogVisible.value = true;
}

function cancelReviseProjectSwitch() {
  projectSwitchDialogVisible.value = false;
  pendingReviseProjectId.value = "";
}

function confirmReviseProjectSwitch() {
  const nextProjectId = pendingReviseProjectId.value;
  projectSwitchDialogVisible.value = false;
  pendingReviseProjectId.value = "";
  if (!nextProjectId) return;
  reviseProjectId.value = nextProjectId;
  const targetProject = reviseCreateOptions.value.projects.find(
    (project) => project.id === nextProjectId
  );
  const companies = targetProject?.participatingCompanies ?? [];
  if (!companies.some((c) => c.companyEntityId === revisePayerCompanyId.value)) {
    revisePayerCompanyId.value = companies[0]?.companyEntityId ?? "";
  }
}

function handleRevisePartySelect(value: string | number | boolean) {
  const nextId = String(value ?? "");
  revisePayeePartyId.value = nextId;
  if (!nextId) return;
  const party = revisePartyOptions.value.find((item) => item.id === nextId);
  if (party) {
    revisePayeeName.value = party.name;
    if (party.unifiedSocialCreditCode) {
      revisePayeeCreditCode.value = party.unifiedSocialCreditCode;
    }
  }
}

const TEMP_ADVANCE_ATTACHMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx";
const reviseAttachmentLocalFiles = ref<Record<string, File>>({});
const reviseSessionUploadedIds = ref<Record<string, boolean>>({});
const reviseAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  reviseAttachments.value.map((att) => {
    const localFile = reviseAttachmentLocalFiles.value[att.id] ?? null;
    const isSessionNew = Boolean(reviseSessionUploadedIds.value[att.id]);
    return {
      id: att.id,
      fileId: att.id,
      fileName: att.originalName,
      mimeType: localFile?.type || undefined,
      sizeBytes: localFile?.size,
      localFile,
      uploadState: "uploaded",
      canDownload: Boolean(localFile || !isSessionNew),
      canRemove: !reviseUploading.value,
      loadPreviewBlob:
        !localFile && !isSessionNew
          ? async (signal) => {
              const res = await downloadPrivateFileByTicket(
                att.id,
                { downloadReason: "急付依据附件在线预览", accessMode: "preview" },
                "preview-blob",
                { signal }
              );
              if (!res) throw new Error("读取预览内容失败");
              return res;
            }
          : undefined
    };
  })
);

async function handleReviseAttachmentSelectFiles(files: File[]) {
  if (!files.length) return;
  const compressed = await smartCompressFiles(files);
  await handleReviseAttachmentUpload(
    compressed.map((entry) => ({
      raw: entry.file,
      name: entry.file.name
    }))
  );
}

async function handleReviseAttachmentUpload(files: UploadFile[]) {
  if (!capabilities.value?.canRevise || !files.length || !item.value) return;
  const targetAdvanceId = item.value.id;
  const seqAtStart = detailRequestSeq;
  reviseUploading.value = true;
  clearFeedback();
  try {
    const uploadProjectId = reviseProjectId.value || item.value.projectId;
    for (const file of files) {
      if (!file.raw) continue;
      const uploaded = await uploadTemporaryContractAdvanceAttachment(
        uploadProjectId,
        file.raw,
        file.name || file.raw.name || "急付附件"
      );
      if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) {
        void discardUnlinkedPrivateFileWithCapability(uploaded.id);
        return;
      }
      if (!reviseAttachments.value.some((a) => a.id === uploaded.id)) {
        reviseAttachments.value.push({ id: uploaded.id, originalName: uploaded.originalName });
      }
      reviseAttachmentLocalFiles.value = {
        ...reviseAttachmentLocalFiles.value,
        [uploaded.id]: file.raw
      };
      reviseSessionUploadedIds.value = {
        ...reviseSessionUploadedIds.value,
        [uploaded.id]: true
      };
    }
  } catch (error) {
    if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) return;
    feedbackError.value = formatUnknownApiError(error, "上传附件失败");
  } finally {
    if (seqAtStart === detailRequestSeq) {
      reviseUploading.value = false;
    }
  }
}

function removeReviseAttachment(fileId: string) {
  const wasSessionNew = Boolean(reviseSessionUploadedIds.value[fileId]);
  reviseAttachments.value = reviseAttachments.value.filter((a) => a.id !== fileId);
  const nextLocal = { ...reviseAttachmentLocalFiles.value };
  delete nextLocal[fileId];
  reviseAttachmentLocalFiles.value = nextLocal;
  const nextSession = { ...reviseSessionUploadedIds.value };
  delete nextSession[fileId];
  reviseSessionUploadedIds.value = nextSession;
  if (wasSessionNew) {
    void discardUnlinkedPrivateFileWithCapability(fileId);
  }
}

function buildRevisePayload(): {
  expectedUpdatedAt: string;
  projectId: string;
  payerCompanyEntityId: string;
  payeeBusinessPartyId: string | null;
  payeeName: string;
  payeeCreditCode: string | null;
  payeeBankName: string | null;
  payeeBankAccount: string | null;
  expectedContractSummary: string;
  urgencyReason: string;
  expectedSignDate: string;
  requestedAmountCents: string;
  attachmentFileIds: string[];
} | null {
  if (!item.value) return null;
  let requestedAmountCents: string;
  try {
    requestedAmountCents = yuanTextToCentsText(reviseAmountYuan.value.trim());
    if (BigInt(requestedAmountCents) <= 0n) throw new Error("申请金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的申请金额");
    return null;
  }
  const projectId = reviseProjectId.value.trim() || item.value.projectId;
  const payerCompanyEntityId = revisePayerCompanyId.value.trim() || item.value.payerCompanyEntityId;
  const payeeName = revisePayeeName.value.trim();
  if (!payerCompanyEntityId) {
    feedbackError.value = "请选择我方付款主体公司";
    return null;
  }
  if (!payeeName) {
    feedbackError.value = "请填写收款方名称";
    return null;
  }
  return {
    expectedUpdatedAt: item.value.updatedAt,
    projectId,
    payerCompanyEntityId,
    payeeBusinessPartyId: revisePayeePartyId.value.trim() || null,
    payeeName,
    payeeCreditCode: revisePayeeCreditCode.value.trim() || null,
    payeeBankName: revisePayeeBankName.value.trim() || null,
    payeeBankAccount: revisePayeeBankAccount.value.trim() || null,
    expectedContractSummary: reviseSummary.value.trim(),
    urgencyReason: reviseUrgencyReason.value.trim(),
    expectedSignDate: reviseExpectedSignDate.value.trim(),
    requestedAmountCents,
    attachmentFileIds: reviseAttachments.value.map((a) => a.id)
  };
}

async function saveDraftRevision() {
  if (!capabilities.value?.canRevise || !item.value) return;
  clearFeedback();
  const payload = buildRevisePayload();
  if (!payload) return;
  reviseSavingDraft.value = true;
  try {
    await saveTemporaryContractAdvanceDraft(item.value.id, payload);
    reviseSessionUploadedIds.value = {};
    feedbackSuccess.value = "待补合同暂付款草稿已保存。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "保存草稿失败");
  } finally {
    reviseSavingDraft.value = false;
  }
}

async function submitRevision() {
  if (!capabilities.value?.canRevise || !item.value) return;
  clearFeedback();
  const payload = buildRevisePayload();
  if (!payload) return;
  reviseSubmitting.value = true;
  try {
    await reviseTemporaryContractAdvance(item.value.id, payload);
    reviseSessionUploadedIds.value = {};
    feedbackSuccess.value = "已重新提交审批（按「项目经理 → 合同部主管 → 财务主管 → 董事长/总经理」依次审批）。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "重新提交失败");
  } finally {
    reviseSubmitting.value = false;
  }
}

const abandonDialogVisible = ref(false);
const abandonLoading = ref(false);
const abandonError = ref("");

async function confirmAbandon(values: { reason: string }) {
  if (!capabilities.value?.canAbandon || !item.value) return;
  abandonLoading.value = true;
  abandonError.value = "";
  try {
    await abandonTemporaryContractAdvance(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      reason: values.reason
    });
    abandonDialogVisible.value = false;
    feedbackSuccess.value = "已放弃本次未签合同急付申请。";
    await loadDetail();
  } catch (error) {
    abandonError.value = formatUnknownApiError(error, "放弃申请失败");
  } finally {
    abandonLoading.value = false;
  }
}

// ------------------------------------------------------------------
// Void Approved Unpaid Advance (status = approved_pending_payment, paid = 0)
// ------------------------------------------------------------------
let voidApprovedRequestSeq = 0;
const voidApprovedDialogVisible = ref(false);
const voidApprovedLoading = ref(false);
const voidApprovedError = ref("");
const voidApprovedErrorCode = ref<string | null>(null);

const voidApprovedDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!item.value) return [];
  return [
    { label: "急付单号", value: item.value.code },
    { label: "所属项目", value: `${item.value.projectCode} ${item.value.projectName}`.trim() },
    { label: "收款方", value: item.value.payeeNameSnapshot },
    {
      label: "批准金额",
      value: formatCentsDisplay(item.value.approvedAmountCents ?? item.value.requestedAmountCents),
      emphasis: true
    },
    { label: "财务已实付", value: formatCentsDisplay(item.value.paidAmountCents) }
  ];
});

function clearVoidApprovedError() {
  voidApprovedError.value = "";
  voidApprovedErrorCode.value = null;
}

function openVoidApprovedDialog() {
  if (
    !capabilities.value?.canVoidApproved ||
    !item.value ||
    execSubmitting.value ||
    voidApprovedLoading.value
  ) {
    return;
  }
  clearFeedback();
  clearVoidApprovedError();
  voidApprovedDialogVisible.value = true;
}

async function confirmVoidApproved(values: { reason: string; password: string }) {
  if (!capabilities.value?.canVoidApproved || !item.value || voidApprovedLoading.value) return;
  const targetAdvanceId = item.value.id;
  const requestedRouteAdvanceId = advanceId.value;
  const requestSeq = ++voidApprovedRequestSeq;
  voidApprovedLoading.value = true;
  clearVoidApprovedError();
  try {
    if (capabilities.value?.canVoidRemaining) {
      await voidTemporaryContractAdvanceRemaining(targetAdvanceId, {
        reason: values.reason.trim(),
        confirmationPassword: values.password
      });
    } else {
      await abandonTemporaryContractAdvance(targetAdvanceId, {
        expectedUpdatedAt: item.value.updatedAt,
        reason: values.reason.trim(),
        confirmationPassword: values.password
      });
    }
    if (
      requestSeq !== voidApprovedRequestSeq ||
      advanceId.value !== requestedRouteAdvanceId ||
      item.value?.id !== targetAdvanceId
    ) {
      return;
    }
    voidApprovedDialogVisible.value = false;
    feedbackSuccess.value = "已作废该笔未实付待补合同暂付款，已移出待付款队列。";
    await loadDetail();
  } catch (error) {
    if (
      requestSeq !== voidApprovedRequestSeq ||
      advanceId.value !== requestedRouteAdvanceId ||
      item.value?.id !== targetAdvanceId
    ) {
      return;
    }
    voidApprovedErrorCode.value = extractApiErrorCode(error);
    voidApprovedError.value = formatUnknownApiError(error, "作废待补合同暂付款失败");
  } finally {
    if (requestSeq === voidApprovedRequestSeq) {
      voidApprovedLoading.value = false;
    }
  }
}

// ------------------------------------------------------------------
// 4-Node Main Approval & Withdraw
// ------------------------------------------------------------------
const approveComment = ref("");
const approveAmountYuan = ref("");
const approveSelfReason = ref("");
const approveSelfPassword = ref("");
const approveSubmitting = ref(false);
const mainCanReturnToPrevious = ref(false);
const mainApprovalDialogDecision = ref<"approve" | "return_to_applicant" | "return_to_previous" | "reject" | null>(null);
const mainApprovalDialogError = ref("");

const mainApprovalDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!item.value || !approval.value || !mainApprovalDialogDecision.value) return [];
  const facts: SensitiveActionFact[] = [
    { label: "急付单号", value: item.value.code },
    { label: "所属项目", value: `${item.value.projectCode} ${item.value.projectName}` },
    { label: "收款方", value: item.value.payeeNameSnapshot },
    {
      label: isMainApprovalParallel.value ? "办理审批岗位" : "当前审批节点",
      value: mainTargetNodeName.value
    },
    {
      label: mainApprovalDialogDecision.value === "approve" && canAdjustMainApprovedAmount.value && approveAmountYuan.value.trim()
        ? "本次批准金额"
        : "申请金额",
      value: mainApprovalDialogDecision.value === "approve" && canAdjustMainApprovedAmount.value && approveAmountYuan.value.trim()
        ? `¥${approveAmountYuan.value.trim()}`
        : formatCentsDisplay(item.value.approvedAmountCents ?? item.value.requestedAmountCents),
      emphasis: true
    }
  ];
  if (approveComment.value.trim()) {
    facts.push({ label: "审批意见", value: approveComment.value.trim() });
  }
  return facts;
});

function openMainApprovalConfirm(decision: "approve" | "return_to_applicant" | "return_to_previous" | "reject") {
  if (!item.value || !approval.value || !approval.value.canApprove || approveSubmitting.value) return;
  clearFeedback();
  if (decision === "approve" && canAdjustMainApprovedAmount.value && approveAmountYuan.value.trim()) {
    try {
      const cents = yuanTextToCentsText(approveAmountYuan.value.trim());
      if (BigInt(cents) <= 0n) throw new Error("批准金额必须大于 0 元");
    } catch (error) {
      feedbackError.value = formatUnknownApiError(error, "批准金额格式不正确");
      return;
    }
  }
  mainApprovalDialogError.value = "";
  mainApprovalDialogDecision.value = decision;
}

function closeMainApprovalConfirm() {
  if (approveSubmitting.value) return;
  mainApprovalDialogError.value = "";
  mainApprovalDialogDecision.value = null;
}

async function submitMainApproval(values: { reason: string; password: string }) {
  if (!item.value || !approval.value || !approval.value.canApprove) return;
  const decision = mainApprovalDialogDecision.value;
  if (!decision || approveSubmitting.value) return;
  clearFeedback();
  mainApprovalDialogError.value = "";
  const comment = decision === "approve"
    ? approveComment.value.trim()
    : (values.reason.trim() || approveComment.value.trim());
  if ((decision === "return_to_applicant" || decision === "return_to_previous" || decision === "reject") && !comment) {
    mainApprovalDialogError.value = decision === "return_to_previous"
      ? "退回上一审批节点时请填写明确的审批意见。"
      : "退回修订或驳回时请填写明确的审批意见。";
    return;
  }
  let approvedAmountCents: string | undefined;
  if (decision === "approve" && canAdjustMainApprovedAmount.value && approveAmountYuan.value.trim()) {
    try {
      approvedAmountCents = yuanTextToCentsText(approveAmountYuan.value.trim());
    } catch (error) {
      mainApprovalDialogError.value = formatUnknownApiError(error, "批准金额格式不正确");
      return;
    }
  }
  const requiresSelfReview = mainRequiresSelfReview.value;
  const finalSelfReason =
    values.reason.trim() || approveSelfReason.value.trim() || comment;
  const finalSelfPassword = values.password || approveSelfPassword.value;
  if (requiresSelfReview && (!finalSelfReason || !finalSelfPassword)) {
    mainApprovalDialogError.value = "自审时请填写原因并输入当前登录密码确认。";
    return;
  }
  approveSubmitting.value = true;
  const reviewedAdvanceId = item.value.id;
  try {
    await reviewTemporaryContractAdvanceApproval(reviewedAdvanceId, {
      decision,
      expectedUpdatedAt: item.value.updatedAt,
      expectedApprovalInstanceId: approval.value.instanceId,
      expectedNodeIndex: mainTargetNodeIndex.value,
      expectedApprovalUpdatedAt: approval.value.updatedAt,
      ...(approvedAmountCents ? { approvedAmountCents } : {}),
      ...(comment ? { comment } : {}),
      ...(requiresSelfReview && finalSelfReason
        ? { selfReviewReason: finalSelfReason }
        : {}),
      ...(requiresSelfReview && finalSelfPassword
        ? { confirmationPassword: finalSelfPassword }
        : {})
    });
    mainApprovalDialogDecision.value = null;
    approveComment.value = "";
    approveSelfReason.value = "";
    approveSelfPassword.value = "";
    feedbackSuccess.value =
      decision === "approve"
        ? "已办理审批同意。"
        : decision === "return_to_previous"
          ? "已退回上一审批节点重审。"
          : decision === "return_to_applicant"
            ? "已退回经办人修订。"
            : "已驳回本次申请。";
    await loadDetail();
    await notifyAdvanceContinuousApprovalCompleted(
      decision,
      "temporary_contract_advance",
      reviewedAdvanceId
    );
  } catch (error) {
    const stolenCheck = await checkAdvanceStolenError(
      error,
      "办理审批失败",
      decision,
      "temporary_contract_advance",
      reviewedAdvanceId
    );
    if (stolenCheck.handledAsStolen) {
      mainApprovalDialogDecision.value = null;
      mainApprovalDialogError.value = "";
      return;
    }
    mainApprovalDialogError.value = stolenCheck.errorMessage;
  } finally {
    approveSubmitting.value = false;
  }
}

const withdrawSubmitting = ref(false);
const withdrawDialogVisible = ref(false);
const withdrawReason = ref("");

function openWithdrawApprovalDialog() {
  if (!approval.value?.canWithdraw || withdrawSubmitting.value) return;
  withdrawReason.value = "";
  withdrawDialogVisible.value = true;
}

async function handleWithdrawApproval() {
  if (!item.value || !approval.value || !approval.value.canWithdraw) return;
  clearFeedback();
  withdrawSubmitting.value = true;
  try {
    await withdrawTemporaryContractAdvanceApproval(
      item.value.id,
      approval.value.instanceId,
      withdrawReason.value.trim() || undefined
    );
    withdrawDialogVisible.value = false;
    withdrawReason.value = "";
    feedbackSuccess.value = "已撤回审批并退回草稿，可修改后重新提交。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "撤回审批失败");
  } finally {
    withdrawSubmitting.value = false;
  }
}

type ExpenseConversionItemWithDraftFlags = ExpenseConversionItem & {
  canWithdrawApproval?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandonDraft?: boolean;
  approval?: (NonNullable<ExpenseConversionItem["approval"]> & { canWithdraw?: boolean }) | undefined;
};

const expenseWithdrawDialogVisible = ref(false);
const expenseWithdrawTarget = ref<ExpenseConversionItemWithDraftFlags | null>(null);
const expenseWithdrawReason = ref("");
const expenseDraftDialogVisible = ref(false);
const expenseDraftTarget = ref<ExpenseConversionItemWithDraftFlags | null>(null);
const expenseDraftAmountYuan = ref("");
const expenseDraftCategoryCode = ref<TemporaryAdvanceExpenseCategoryCode>(
  TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS[0].value
);
const expenseDraftReason = ref("");
const expenseAbandonDialogVisible = ref(false);
const expenseAbandonTarget = ref<ExpenseConversionItemWithDraftFlags | null>(null);
const expenseAbandonReason = ref("");
const expenseDraftActionBusy = ref(false);

function canWithdrawExpenseConversion(conv: ExpenseConversionItem): boolean {
  const extended = conv as ExpenseConversionItemWithDraftFlags;
  return Boolean(extended.canWithdrawApproval ?? extended.approval?.canWithdraw);
}

function canEditExpenseConversionDraft(conv: ExpenseConversionItem): boolean {
  const extended = conv as ExpenseConversionItemWithDraftFlags;
  return Boolean(extended.canEditDraft);
}

function canAbandonExpenseConversionDraft(conv: ExpenseConversionItem): boolean {
  const extended = conv as ExpenseConversionItemWithDraftFlags;
  return Boolean(extended.canAbandonDraft);
}

function openExpenseWithdrawDialog(conv: ExpenseConversionItem) {
  expenseWithdrawTarget.value = conv as ExpenseConversionItemWithDraftFlags;
  expenseWithdrawReason.value = "";
  expenseWithdrawDialogVisible.value = true;
}

async function confirmExpenseWithdraw() {
  if (!item.value || !expenseWithdrawTarget.value?.canWithdrawApproval || expenseDraftActionBusy.value) return;
  clearFeedback();
  expenseDraftActionBusy.value = true;
  try {
    await withdrawTemporaryContractAdvanceExpenseConversion(
      item.value.id,
      expenseWithdrawTarget.value.id,
      expenseWithdrawReason.value.trim() ? { reason: expenseWithdrawReason.value.trim() } : {}
    );
    expenseWithdrawDialogVisible.value = false;
    expenseWithdrawTarget.value = null;
    expenseWithdrawReason.value = "";
    feedbackSuccess.value = "已撤回转无合同费用审批并退回草稿。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "撤回转无合同费用审批失败");
  } finally {
    expenseDraftActionBusy.value = false;
  }
}

function openExpenseDraftDialog(conv: ExpenseConversionItem) {
  expenseDraftTarget.value = conv as ExpenseConversionItemWithDraftFlags;
  expenseDraftAmountYuan.value = centsToPlainYuan(conv.amountCents);
  expenseDraftCategoryCode.value = conv.costCategoryCode as TemporaryAdvanceExpenseCategoryCode;
  expenseDraftReason.value = conv.reason;
  expenseDraftDialogVisible.value = true;
}

function buildValidatedExpenseDraftPayload() {
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(expenseDraftAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转费用金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的转费用金额");
    return null;
  }
  const reason = expenseDraftReason.value.trim();
  if (!reason) {
    feedbackError.value = "请填写转为无合同费用的原因";
    return null;
  }
  return {
    amountCents,
    costCategoryCode: expenseDraftCategoryCode.value,
    reason
  };
}

async function saveExpenseDraftEdit() {
  if (!item.value || !expenseDraftTarget.value?.canEditDraft || expenseDraftActionBusy.value) return;
  clearFeedback();
  const payload = buildValidatedExpenseDraftPayload();
  if (!payload) return;
  expenseDraftActionBusy.value = true;
  try {
    await updateTemporaryContractAdvanceExpenseConversionDraft(
      item.value.id,
      expenseDraftTarget.value.id,
      {
        expectedConversionUpdatedAt: expenseDraftTarget.value.updatedAt,
        ...payload
      }
    );
    feedbackSuccess.value = "转无合同费用草稿已保存。";
    expenseDraftDialogVisible.value = false;
    expenseDraftTarget.value = null;
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "保存转无合同费用草稿失败");
  } finally {
    expenseDraftActionBusy.value = false;
  }
}

async function resubmitExpenseDraftEdit() {
  if (!item.value || !expenseDraftTarget.value?.canResubmit || expenseDraftActionBusy.value) return;
  clearFeedback();
  const payload = buildValidatedExpenseDraftPayload();
  if (!payload) return;
  expenseDraftActionBusy.value = true;
  try {
    await resubmitTemporaryContractAdvanceExpenseConversion(
      item.value.id,
      expenseDraftTarget.value.id,
      {
        expectedConversionUpdatedAt: expenseDraftTarget.value.updatedAt,
        ...payload
      }
    );
    feedbackSuccess.value = "转无合同费用草稿已重新提交审批。";
    expenseDraftDialogVisible.value = false;
    expenseDraftTarget.value = null;
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "重新提交转无合同费用失败");
  } finally {
    expenseDraftActionBusy.value = false;
  }
}

function submitExpenseDraftEdit(resubmit: boolean) {
  return resubmit ? resubmitExpenseDraftEdit() : saveExpenseDraftEdit();
}

function openExpenseAbandonDialog(conv: ExpenseConversionItem) {
  expenseAbandonTarget.value = conv as ExpenseConversionItemWithDraftFlags;
  expenseAbandonReason.value = "";
  expenseAbandonDialogVisible.value = true;
}

async function confirmExpenseAbandon() {
  if (!item.value || !expenseAbandonTarget.value?.canAbandonDraft || expenseDraftActionBusy.value) return;
  clearFeedback();
  expenseDraftActionBusy.value = true;
  try {
    await abandonTemporaryContractAdvanceExpenseConversion(
      item.value.id,
      expenseAbandonTarget.value.id,
      {
        expectedConversionUpdatedAt: expenseAbandonTarget.value.updatedAt,
        ...(expenseAbandonReason.value.trim() ? { reason: expenseAbandonReason.value.trim() } : {})
      }
    );
    expenseAbandonDialogVisible.value = false;
    expenseAbandonTarget.value = null;
    expenseAbandonReason.value = "";
    feedbackSuccess.value = "已放弃该转无合同费用草稿。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "放弃转无合同费用草稿失败");
  } finally {
    expenseDraftActionBusy.value = false;
  }
}

// ------------------------------------------------------------------
// Finance Payment Execution
// ------------------------------------------------------------------
const execPaidAt = ref("");
const execAmountYuan = ref("");
const execVoucher = ref<{ id: string; originalName: string } | null>(null);
const execNote = ref("");
const execDirectorProxyReason = ref("");
const execUploading = ref(false);
const execDialogVisible = ref(false);
const execSubmitting = ref(false);
const execDialogError = ref("");

const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const canExecuteAdvance = computed(() =>
  Boolean(capabilities.value?.canExecute) && canActorExecuteCompanyAccount(effectiveRoles.value)
);
const isDirectorProxyExecution = computed(() =>
  requiresDirectorProxyReason("company", effectiveRoles.value)
);
const execSubmitLabel = computed(() =>
  resolvePaymentSubmitLabel("登记实际付款", isDirectorProxyExecution.value)
);
const execConfirmButtonLabel = computed(() =>
  resolvePaymentSubmitLabel("确认登记实付", isDirectorProxyExecution.value)
);

const execVoucherLocalFile = ref<File | null>(null);
const execVoucherGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  if (!execVoucher.value) return [];
  return [{
    id: execVoucher.value.id,
    fileId: execVoucher.value.id,
    fileName: execVoucher.value.originalName,
    mimeType: execVoucherLocalFile.value?.type || undefined,
    sizeBytes: execVoucherLocalFile.value?.size,
    localFile: execVoucherLocalFile.value,
    uploadState: "uploaded",
    canDownload: Boolean(execVoucher.value.id),
    canRemove: !execUploading.value && !execSubmitting.value
  }];
});

async function handleExecVoucherSelectFiles(files: File[]) {
  const first = files[0];
  if (!first) return;
  const compressed = await smartCompressFiles([first]);
  const target = compressed[0]?.file ?? first;
  await handleExecVoucherUpload([{ raw: target, name: target.name }]);
}

function removeExecVoucher() {
  const staleId = execVoucher.value?.id;
  execVoucher.value = null;
  execVoucherLocalFile.value = null;
  if (staleId) {
    void discardUnlinkedPrivateFileWithCapability(staleId);
  }
}

async function handleExecVoucherUpload(files: UploadFile[]) {
  const first = files[0];
  if (!capabilities.value?.canExecute || !first?.raw || !item.value) return;
  const targetAdvanceId = item.value.id;
  const seqAtStart = detailRequestSeq;
  execUploading.value = true;
  clearFeedback();
  try {
    const uploaded = await uploadTemporaryContractAdvanceVoucher(
      targetAdvanceId,
      first.raw,
      first.name || first.raw.name || "银行打款回单"
    );
    if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) {
      void discardUnlinkedPrivateFileWithCapability(uploaded.id);
      return;
    }
    const prevId = execVoucher.value?.id;
    if (prevId && prevId !== uploaded.id) {
      void discardUnlinkedPrivateFileWithCapability(prevId);
    }
    execVoucher.value = { id: uploaded.id, originalName: uploaded.originalName };
    execVoucherLocalFile.value = first.raw;
  } catch (error) {
    if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) return;
    feedbackError.value = formatUnknownApiError(error, "上传银行打款凭证失败");
  } finally {
    if (seqAtStart === detailRequestSeq) {
      execUploading.value = false;
    }
  }
}

const execVoidRemainingAfterPay = ref(false);
const execVoidRemainingReason = ref("");
const voidRemainingDialogVisible = ref(false);
const voidRemainingLoading = ref(false);
const voidRemainingError = ref<string | null>(null);

const execRemainingAfterEnterCents = computed(() => {
  const totalRem = BigInt(remainingPayableCents.value || "0");
  if (totalRem <= 0n) return 0n;
  try {
    const entered = BigInt(yuanTextToCentsText(execAmountYuan.value.trim()));
    if (entered <= 0n || entered >= totalRem) return 0n;
    return totalRem - entered;
  } catch {
    return 0n;
  }
});

const canVoidAdvanceRemainingInline = computed(() =>
  canExecuteAdvance.value && Boolean(capabilities.value?.canVoidRemaining)
);

const advanceShortClosedNotice = computed(() => {
  const row = item.value;
  if (!row) return null;
  let voidedCents = 0n;
  try {
    voidedCents = BigInt(row.voidedRemainingAmountCents ?? "0");
  } catch {
    voidedCents = 0n;
  }
  if (voidedCents <= 0n && !row.closedShortAt) return null;
  const parts: string[] = [];
  if (voidedCents > 0n) {
    parts.push(`已作废余款 ${formatCentsDisplay(voidedCents.toString())}`);
  }
  if (row.closedShortReason?.trim()) {
    parts.push(`原因：${row.closedShortReason.trim()}`);
  }
  if (row.closedShortAt) {
    parts.push(`时间：${formatBeijingDateTime(row.closedShortAt, { seconds: true })}`);
  }
  return {
    title: row.status === "abandoned" ? "本待补合同暂付款已整单作废" : "本待补合同暂付款已按实结清（余款已作废）",
    message: parts.join(" · ") || "已完成剩余未付金额作废处理。"
  };
});

watch([execRemainingAfterEnterCents, canVoidAdvanceRemainingInline], ([rem, allowed]) => {
  if (rem <= 0n || !allowed) {
    execVoidRemainingAfterPay.value = false;
    execVoidRemainingReason.value = "";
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

async function voidTemporaryContractAdvanceRemainingWithCapability(
  advanceId: string,
  payload: Parameters<typeof voidTemporaryContractAdvanceRemaining>[1]
) {
  const fresh = await fetchTemporaryContractAdvanceDetail(advanceId);
  const operationAllowed = fresh.capabilities.canVoidRemaining;
  if (!operationAllowed) throw new Error("当前暂付款单不可作废未付金额或权限已变化，请刷新页面");
  return voidTemporaryContractAdvanceRemaining(advanceId, payload);
}

async function confirmVoidAdvanceRemaining(payload: { reason: string; confirmationPassword: string }) {
  if (!item.value || voidRemainingLoading.value) return;
  voidRemainingLoading.value = true;
  voidRemainingError.value = null;
  try {
    await voidTemporaryContractAdvanceRemainingWithCapability(item.value.id, payload);
    voidRemainingDialogVisible.value = false;
    feedbackSuccess.value =
      BigInt(item.value.paidAmountCents) === 0n
        ? "已整单作废该未付暂付款申请单。"
        : "已按实结清并作废剩余未付额度。";
    await loadDetail();
  } catch (err) {
    voidRemainingError.value = formatUnknownApiError(err, "作废剩余未付金额失败");
  } finally {
    voidRemainingLoading.value = false;
  }
}

function openExecConfirmDialog() {
  if (execSubmitting.value || voidApprovedLoading.value) return;
  clearFeedback();
  execDialogError.value = "";
  if (!execPaidAt.value.trim()) {
    feedbackError.value = "请选择实际付款日期。";
    return;
  }
  if (!execVoucher.value) {
    feedbackError.value = "请先上传银行打款回单凭证。";
    return;
  }
  try {
    const cents = yuanTextToCentsText(execAmountYuan.value.trim());
    if (BigInt(cents) <= 0n) throw new Error("实付金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的实付金额");
    return;
  }
    const proxyError = validateDirectorProxyReason(
    execDirectorProxyReason.value,
    isDirectorProxyExecution.value
  );
  if (proxyError) {
    feedbackError.value = proxyError;
    return;
  }
  if (
    canVoidAdvanceRemainingInline.value &&
    execVoidRemainingAfterPay.value &&
    execRemainingAfterEnterCents.value > 0n &&
    (execVoidRemainingReason.value.trim().length < 2 || execVoidRemainingReason.value.trim().length > 500)
  ) {
    feedbackError.value = "勾选作废剩余未付金额时，请填写作废原因（2-500字）。";
    return;
  }
  execDialogVisible.value = true;
}

async function confirmRecordExecution(values: { password: string }) {
  if (!capabilities.value?.canExecute || !item.value || !execVoucher.value) return;
  if (!canExecuteAdvance.value) return;
  execSubmitting.value = true;
  execDialogError.value = "";
  try {
    const amountCents = yuanTextToCentsText(execAmountYuan.value.trim());
    const normalizedProxyReason = normalizeDirectorProxyReason(
      execDirectorProxyReason.value,
      isDirectorProxyExecution.value
    );
    const shouldVoidRemaining =
      canVoidAdvanceRemainingInline.value &&
      execVoidRemainingAfterPay.value &&
      execRemainingAfterEnterCents.value > 0n;
    await recordTemporaryContractAdvanceExecution(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      amountCents,
      paidAt: execPaidAt.value.trim(),
      voucherFileId: execVoucher.value.id,
      confirmationPassword: values.password,
      ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
      ...(execNote.value.trim() ? { note: execNote.value.trim() } : {}),
      ...(shouldVoidRemaining
        ? {
            voidRemainingAfterPayment: true,
            voidRemainingReason: execVoidRemainingReason.value.trim()
          }
        : {})
    });
    execDialogVisible.value = false;
    execVoucher.value = null;
    execVoucherLocalFile.value = null;
    execNote.value = "";
    execDirectorProxyReason.value = "";
    execVoidRemainingAfterPay.value = false;
    execVoidRemainingReason.value = "";
    feedbackSuccess.value = "已登记暂付款实际支出（扣减项目资金，计入待补合同暂付往来，不提前确认项目成本）。";
    await loadDetail();
  } catch (error) {
    execDialogError.value = formatUnknownApiError(error, "登记实际付款失败");
  } finally {
    execSubmitting.value = false;
  }
}

// ------------------------------------------------------------------
// Three Closure Exits
// ------------------------------------------------------------------
const activeClosureTab = ref<"bind" | "refund" | "expense">("bind");

// Exit 1: Bind to Effective Contract
const bindContractId = ref("");
const defaultBindContractId = ref("");
const bindAmountYuan = ref("");
const bindNote = ref("");
const bindSubmitting = ref(false);
const bindDialogVisible = ref(false);
const bindDialogError = ref("");

const selectedBindContract = computed(() =>
  detail.value?.bindableContracts.find((c) => c.contractId === bindContractId.value) ?? null
);

const bindWarningPreview = computed(() => {
  const contract = selectedBindContract.value;
  if (!contract || contract.unlimitedTotal || !contract.contractAmountCents) return null;
  let incomingCents = 0n;
  try {
    incomingCents = bindAmountYuan.value.trim()
      ? BigInt(yuanTextToCentsText(bindAmountYuan.value.trim()))
      : 0n;
  } catch {
    return null;
  }
  if (incomingCents <= 0n) return null;
  const total = BigInt(contract.contractAmountCents);
  const existingAdvance = BigInt(contract.existingAdvanceOccupiedCents);
  const projectedAdvance = existingAdvance + incomingCents;
  const threshold = contract.warningThresholdAmountCents
    ? BigInt(contract.warningThresholdAmountCents)
    : (total * 30n) / 100n;
  const ratioPct = total > 0n ? Number((projectedAdvance * 10000n) / total) / 100 : 0;
  return {
    exceeds: projectedAdvance > threshold,
    ratioText: `${ratioPct.toFixed(2)}%`,
    projectedAdvanceText: formatCentsDisplay(projectedAdvance.toString()),
    thresholdText: formatCentsDisplay(threshold.toString())
  };
});

const bindDialogFacts = computed<SensitiveActionFact[]>(() => {
  const target = selectedBindContract.value;
  if (!item.value || !target) return [];
  const facts: SensitiveActionFact[] = [
    { label: "急付单号", value: item.value.code },
    { label: "转挂正式合同", value: `${target.code} ${target.name}` },
    { label: "收款方", value: item.value.payeeNameSnapshot },
    { label: "本次转挂金额", value: `¥${bindAmountYuan.value.trim()}`, emphasis: true },
    { label: "转挂说明", value: bindNote.value.trim() }
  ];
  if (bindWarningPreview.value?.exceeds) {
    facts.push({
      label: "预付款红警提示",
      value: `累计占比将达 ${bindWarningPreview.value.ratioText}（超 30% 红警线）`,
      emphasis: true
    });
  }
  return facts;
});

function openBindConfirmDialog() {
  if (!capabilities.value?.canBindContract || !item.value || bindSubmitting.value) return;
  clearFeedback();
  bindDialogError.value = "";
  const target = selectedBindContract.value;
  if (!target) {
    feedbackError.value = "请选择已生效的同项目正式合同。";
    return;
  }
  if (!bindNote.value.trim()) {
    feedbackError.value = "请填写补签合同转挂核销说明。";
    return;
  }
  try {
    const amountCents = yuanTextToCentsText(bindAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转挂金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的转挂金额");
    return;
  }
  bindDialogVisible.value = true;
}

async function submitBindContract(values: { password: string }) {
  if (!capabilities.value?.canBindContract || !item.value) return;
  if (bindSubmitting.value) return;
  const target = selectedBindContract.value;
  if (!target) {
    bindDialogError.value = "请选择已生效的同项目正式合同。";
    return;
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(bindAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转挂金额必须大于 0 元");
  } catch (error) {
    bindDialogError.value = formatUnknownApiError(error, "请填写正确的转挂金额");
    return;
  }
  bindSubmitting.value = true;
  bindDialogError.value = "";
  try {
    await auth.verifyUnlockPassword(values.password);
    const result = await bindTemporaryContractAdvanceToContract(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      contractId: target.contractId,
      contractVersionId: target.contractVersionId,
      amountCents,
      note: bindNote.value.trim()
    });
    bindDialogVisible.value = false;
    bindNote.value = "";
    feedbackSuccess.value = result.advanceWarningExceeded
      ? "已完成补签合同转挂（累计合同预付款已超过合同额 30% 红警线，后续正式结算将自动优先抵扣）。"
      : "已完成补签合同转挂，沿用原打款凭证且不重复扣款，后续正式结算将自动优先抵扣。";
    await loadDetail();
  } catch (error) {
    bindDialogError.value = formatUnknownApiError(error, "补签合同转挂失败");
  } finally {
    bindSubmitting.value = false;
  }
}

// Exit 2: Counterparty Refund
const refundExecutionId = ref("");
const defaultRefundExecutionId = ref("");
const refundReceivedAt = ref("");
const refundAmountYuan = ref("");
const refundVoucher = ref<{ id: string; originalName: string } | null>(null);
const refundReason = ref("");
const refundUploading = ref(false);
const refundDialogVisible = ref(false);
const refundSubmitting = ref(false);
const refundDialogError = ref("");

const refundVoucherLocalFile = ref<File | null>(null);
const refundVoucherGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  if (!refundVoucher.value) return [];
  return [{
    id: refundVoucher.value.id,
    fileId: refundVoucher.value.id,
    fileName: refundVoucher.value.originalName,
    mimeType: refundVoucherLocalFile.value?.type || undefined,
    sizeBytes: refundVoucherLocalFile.value?.size,
    localFile: refundVoucherLocalFile.value,
    uploadState: "uploaded",
    canDownload: Boolean(refundVoucher.value.id),
    canRemove: !refundUploading.value && !refundSubmitting.value
  }];
});

async function handleRefundVoucherSelectFiles(files: File[]) {
  const first = files[0];
  if (!first) return;
  const compressed = await smartCompressFiles([first]);
  const target = compressed[0]?.file ?? first;
  await handleRefundVoucherUpload([{ raw: target, name: target.name }]);
}

function removeRefundVoucher() {
  const staleId = refundVoucher.value?.id;
  refundVoucher.value = null;
  refundVoucherLocalFile.value = null;
  if (staleId) {
    void discardUnlinkedPrivateFileWithCapability(staleId);
  }
}

async function handleRefundVoucherUpload(files: UploadFile[]) {
  const first = files[0];
  if (!capabilities.value?.canRefund || !first?.raw || !item.value) return;
  const targetAdvanceId = item.value.id;
  const seqAtStart = detailRequestSeq;
  refundUploading.value = true;
  clearFeedback();
  try {
    const uploaded = await uploadTemporaryContractAdvanceVoucher(
      targetAdvanceId,
      first.raw,
      first.name || first.raw.name || "银行退款回单"
    );
    if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) {
      void discardUnlinkedPrivateFileWithCapability(uploaded.id);
      return;
    }
    const prevId = refundVoucher.value?.id;
    if (prevId && prevId !== uploaded.id) {
      void discardUnlinkedPrivateFileWithCapability(prevId);
    }
    refundVoucher.value = { id: uploaded.id, originalName: uploaded.originalName };
    refundVoucherLocalFile.value = first.raw;
  } catch (error) {
    if (seqAtStart !== detailRequestSeq || advanceId.value !== targetAdvanceId) return;
    feedbackError.value = formatUnknownApiError(error, "上传银行退款回单失败");
  } finally {
    if (seqAtStart === detailRequestSeq) {
      refundUploading.value = false;
    }
  }
}

function openRefundConfirmDialog() {
  clearFeedback();
  refundDialogError.value = "";
  if (!refundExecutionId.value) {
    feedbackError.value = "请选择对应的原实付记录。";
    return;
  }
  if (!refundReceivedAt.value.trim()) {
    feedbackError.value = "请选择退款到账日期。";
    return;
  }
  if (!refundVoucher.value) {
    feedbackError.value = "请上传银行退款回单凭证。";
    return;
  }
  if (!refundReason.value.trim()) {
    feedbackError.value = "请填写对方退款核销原因。";
    return;
  }
  try {
    const cents = yuanTextToCentsText(refundAmountYuan.value.trim());
    if (BigInt(cents) <= 0n) throw new Error("退款金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的退款金额");
    return;
  }
  refundDialogVisible.value = true;
}

async function confirmRecordRefund(values: { password: string }) {
  if (!capabilities.value?.canRefund || !item.value || !refundVoucher.value) return;
  refundSubmitting.value = true;
  refundDialogError.value = "";
  try {
    const amountCents = yuanTextToCentsText(refundAmountYuan.value.trim());
    await recordTemporaryContractAdvanceRefund(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      executionId: refundExecutionId.value,
      amountCents,
      receivedAt: refundReceivedAt.value.trim(),
      voucherFileId: refundVoucher.value.id,
      reason: refundReason.value.trim(),
      confirmationPassword: values.password
    });
    refundDialogVisible.value = false;
    refundVoucher.value = null;
    refundVoucherLocalFile.value = null;
    refundReason.value = "";
    feedbackSuccess.value = "已登记对方退款核销，项目可用资金已同步恢复。";
    await loadDetail();
  } catch (error) {
    refundDialogError.value = formatUnknownApiError(error, "登记退款核销失败");
  } finally {
    refundSubmitting.value = false;
  }
}

// Exit 3: Convert to Non-Contract Project Expense
const expenseCategory = ref<TemporaryAdvanceExpenseCategoryCode>("temporary_service");
const expenseAmountYuan = ref("");
const expenseReason = ref("");
const expenseRequestSubmitting = ref(false);
const expenseRequestDialogVisible = ref(false);
const expenseRequestDialogError = ref("");
const expenseReviewComments = ref<Record<string, string>>({});
const expenseReviewSelfReasons = ref<Record<string, string>>({});
const expenseReviewPasswords = ref<Record<string, string>>({});
const selectedExpenseDutyNodeIndexes = ref<Record<string, number>>({});
const expenseReviewBusyId = ref("");
type ExpenseConversionItem = TemporaryContractAdvanceDetailReadModel["expenseConversions"][number];
type PendingExpenseConversionReview = {
  conv: ExpenseConversionItem;
  decision: "approve" | "reject" | "return_to_previous";
};
const pendingExpenseReview = ref<PendingExpenseConversionReview | null>(null);
const expenseReviewDialogError = ref("");
const expenseCanReturnToPreviousById = ref<Record<string, boolean>>({});
function onExpenseApprovalLoaded(convId: string, progress: ApprovalProgress | null) {
  expenseCanReturnToPreviousById.value = {
    ...expenseCanReturnToPreviousById.value,
    [convId]: Boolean(progress?.canReturnToPrevious)
  };
}

function isExpenseApprovalParallel(conv: ExpenseConversionItem): boolean {
  return Boolean(conv.approval?.isParallel);
}

function getExpensePendingDuties(
  conv: ExpenseConversionItem
): TemporaryContractAdvancePendingDutyReadModel[] {
  const convApproval = conv.approval;
  if (!convApproval) return [];
  if (Array.isArray(convApproval.pendingDuties)) {
    return convApproval.pendingDuties;
  }
  if (!convApproval.canApprove) return [];
  return [
    {
      nodeIndex: convApproval.currentNodeIndex,
      name: convApproval.currentNodeName || "待审批节点",
      roleKeys: convApproval.nodes[convApproval.currentNodeIndex]?.roleKeys ?? [],
      requiresSelfReviewConfirmation: convApproval.requiresSelfReviewConfirmation
    }
  ];
}

function getSelectedExpenseDuty(
  conv: ExpenseConversionItem
): TemporaryContractAdvancePendingDutyReadModel | null {
  const duties = getExpensePendingDuties(conv);
  if (!duties.length) return null;
  const chosenIndex = selectedExpenseDutyNodeIndexes.value[conv.id];
  return duties.find((duty) => duty.nodeIndex === chosenIndex) ?? duties[0];
}

function expenseRequiresSelfReview(conv: ExpenseConversionItem): boolean {
  const selected = getSelectedExpenseDuty(conv);
  if (selected) return selected.requiresSelfReviewConfirmation;
  return Boolean(conv.approval?.requiresSelfReviewConfirmation);
}

useUnsavedChangesGuard({
  isDirty: computed(() =>
    Boolean(
      approveComment.value.trim() ||
      approveSelfReason.value.trim() ||
      execVoucher.value ||
      execNote.value.trim() ||
      bindContractId.value !== defaultBindContractId.value ||
      bindNote.value.trim() ||
      refundExecutionId.value !== defaultRefundExecutionId.value ||
      refundVoucher.value ||
      refundReason.value.trim() ||
      expenseReason.value.trim()
    )
  ),
  discardChanges: () => {
    approveComment.value = "";
    approveSelfReason.value = "";
    approveSelfPassword.value = "";
    removeExecVoucher();
    execNote.value = "";
    execDirectorProxyReason.value = "";
    bindContractId.value = defaultBindContractId.value;
    bindNote.value = "";
    refundExecutionId.value = defaultRefundExecutionId.value;
    removeRefundVoucher();
    refundReason.value = "";
    expenseReason.value = "";
    expenseReviewComments.value = {};
    expenseReviewSelfReasons.value = {};
    expenseReviewPasswords.value = {};
  },
  message: "当前待补合同暂付款办理表单有尚未提交的内容，离开后已填写的信息将丢失，确定要离开吗？"
});

const execDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!item.value) return [];
  const facts: SensitiveActionFact[] = [
    { label: "急付单号", value: item.value.code },
    { label: "收款方", value: item.value.payeeNameSnapshot },
    { label: "实际打款日期", value: execPaidAt.value.trim() || "—" },
    { label: "本次实际付款金额", value: `¥${execAmountYuan.value.trim()}`, emphasis: true }
  ];
  if (isDirectorProxyExecution.value && execDirectorProxyReason.value.trim()) {
    facts.push({ label: "财务主管代办原因", value: execDirectorProxyReason.value.trim() });
  }
  if (
    canVoidAdvanceRemainingInline.value &&
    execVoidRemainingAfterPay.value &&
    execRemainingAfterEnterCents.value > 0n
  ) {
    facts.push({
      label: "结清处理",
      value: `同步永久作废剩余未付 ${formatCentsDisplay(execRemainingAfterEnterCents.value.toString())}（原因：${execVoidRemainingReason.value.trim()}）`,
      emphasis: true
    });
  }
  return facts;
});

const refundDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!item.value) return [];
  return [
    { label: "急付单号", value: item.value.code },
    { label: "退款方", value: item.value.payeeNameSnapshot },
    { label: "退款到账日期", value: refundReceivedAt.value.trim() || "—" },
    { label: "本次退款金额", value: `¥${refundAmountYuan.value.trim()}`, emphasis: true }
  ];
});

const expenseRequestDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!item.value) return [];
  const categoryLabel = TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS.find(
    (option) => option.value === expenseCategory.value
  )?.label ?? sanitizeLedgerDisplayText(expenseCategory.value, "其他费用");
  const facts: SensitiveActionFact[] = [
    { label: "急付单号", value: item.value.code },
    { label: "所属项目", value: `${item.value.projectCode} ${item.value.projectName}` },
    { label: "无合同费用类别", value: categoryLabel },
    { label: "转无合同费用金额", value: `¥${expenseAmountYuan.value.trim()}`, emphasis: true }
  ];
  if (expenseReason.value.trim()) {
    facts.push({ label: "不再补签原因", value: expenseReason.value.trim() });
  }
  return facts;
});

const expenseReviewDialogFacts = computed<SensitiveActionFact[]>(() => {
  const pending = pendingExpenseReview.value;
  if (!pending || !item.value) return [];
  const { conv } = pending;
  const facts: SensitiveActionFact[] = [
    { label: "转费用单号", value: conv.code },
    { label: "关联合同暂付款", value: item.value.code },
    { label: "费用类别", value: conv.costCategoryLabel },
    { label: "转无合同费用金额", value: formatCentsDisplay(conv.amountCents), emphasis: true },
    { label: "申请人", value: conv.requestedByName }
  ];
  const selectedDuty = getSelectedExpenseDuty(conv);
  const dutyLabel = selectedDuty?.name ?? conv.approval?.currentNodeName;
  if (dutyLabel) {
    facts.push({
      label: isExpenseApprovalParallel(conv) ? "办理审批岗位" : "审批节点",
      value: dutyLabel
    });
  }
  const comment = (expenseReviewComments.value[conv.id] ?? "").trim();
  if (comment) {
    facts.push({ label: "审批意见", value: comment });
  }
  return facts;
});

function openExpenseRequestConfirm() {
  if (!capabilities.value?.canRequestExpenseConversion || !item.value || expenseRequestSubmitting.value) return;
  clearFeedback();
  expenseRequestDialogError.value = "";
  try {
    const amountCents = yuanTextToCentsText(expenseAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转费用金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的转费用金额");
    return;
  }
  expenseRequestDialogVisible.value = true;
}

async function submitExpenseConversionRequest(values: { reason: string }) {
  if (!capabilities.value?.canRequestExpenseConversion || !item.value) return;
  if (expenseRequestSubmitting.value) return;
  const finalReason = expenseReason.value.trim() || values.reason.trim();
  if (!finalReason) {
    expenseRequestDialogError.value = "请填写不再补签合同、转为无合同项目费用的原因。";
    return;
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(expenseAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转费用金额必须大于 0 元");
  } catch (error) {
    expenseRequestDialogError.value = formatUnknownApiError(error, "请填写正确的转费用金额");
    return;
  }
  expenseRequestSubmitting.value = true;
  expenseRequestDialogError.value = "";
  try {
    await requestTemporaryContractAdvanceExpenseConversion(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      amountCents,
      costCategoryCode: expenseCategory.value,
      reason: finalReason
    });
    expenseRequestDialogVisible.value = false;
    expenseReason.value = "";
    feedbackSuccess.value = "已发起转为无合同费用申请，将按「财务主管 → 董事长/总经理（任一人审批）」依次审批。";
    await loadDetail();
  } catch (error) {
    expenseRequestDialogError.value = formatUnknownApiError(error, "发起转无合同费用申请失败");
  } finally {
    expenseRequestSubmitting.value = false;
  }
}

function openExpenseConversionApprovalConfirm(
  conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number],
  decision: "approve" | "reject" | "return_to_previous"
) {
  if (!item.value || !conv.approval || !conv.approval.canApprove || expenseReviewBusyId.value) return;
  clearFeedback();
  expenseReviewDialogError.value = "";
  pendingExpenseReview.value = { conv, decision };
}

function closeExpenseConversionApprovalConfirm() {
  if (expenseReviewBusyId.value) return;
  expenseReviewDialogError.value = "";
  pendingExpenseReview.value = null;
}

async function submitExpenseConversionApproval(values: { reason: string; password: string }) {
  const pending = pendingExpenseReview.value;
  if (!pending || expenseReviewBusyId.value) return;
  const { conv, decision } = pending;
  if (!item.value || !conv.approval || !conv.approval.canApprove) return;
  const convApproval = conv.approval;
  const selectedDuty = getSelectedExpenseDuty(conv);
  const targetNodeIndex = selectedDuty?.nodeIndex ?? convApproval.currentNodeIndex;
  const requiresSelfReview = expenseRequiresSelfReview(conv);
  const inlineComment = (expenseReviewComments.value[conv.id] ?? "").trim();
  const comment = decision === "approve" ? inlineComment : (values.reason.trim() || inlineComment);
  if ((decision === "reject" || decision === "return_to_previous") && !comment) {
    expenseReviewDialogError.value = decision === "return_to_previous"
      ? "退回上一审批节点时请填写审批意见。"
      : "驳回转无合同费用申请时请填写审批意见。";
    return;
  }
  const selfReason =
    values.reason.trim() || (expenseReviewSelfReasons.value[conv.id] ?? "").trim() || comment;
  const selfPassword = values.password || expenseReviewPasswords.value[conv.id] || "";
  if (requiresSelfReview && (!selfReason || !selfPassword)) {
    expenseReviewDialogError.value = "自审时请填写原因并输入当前登录密码确认。";
    return;
  }
  expenseReviewBusyId.value = conv.id;
  expenseReviewDialogError.value = "";
  const reviewedConvId = conv.id;
  try {
    if (decision === "approve" && !requiresSelfReview) {
      await auth.verifyUnlockPassword(values.password);
    }
    await reviewTemporaryContractAdvanceExpenseConversion(item.value.id, reviewedConvId, {
      decision,
      expectedConversionUpdatedAt: conv.updatedAt,
      expectedApprovalInstanceId: convApproval.instanceId,
      expectedNodeIndex: targetNodeIndex,
      expectedApprovalUpdatedAt: convApproval.updatedAt,
      ...(comment ? { comment } : {}),
      ...(requiresSelfReview && selfReason
        ? { selfReviewReason: selfReason }
        : {}),
      ...(requiresSelfReview && selfPassword
        ? { confirmationPassword: selfPassword }
        : {})
    });
    pendingExpenseReview.value = null;
    expenseReviewComments.value[reviewedConvId] = "";
    expenseReviewSelfReasons.value[reviewedConvId] = "";
    expenseReviewPasswords.value[reviewedConvId] = "";
    feedbackSuccess.value =
      decision === "approve"
        ? "已办理转无合同费用审批同意。"
        : decision === "return_to_previous"
          ? "已退回上一审批节点重审。"
          : "已驳回转无合同费用申请，金额已释放回未核销余额。";
    await loadDetail();
    await notifyAdvanceContinuousApprovalCompleted(
      decision,
      "temporary_contract_advance_expense_conversion",
      reviewedConvId
    );
  } catch (error) {
    const stolenCheck = await checkAdvanceStolenError(
      error,
      "办理转费用审批失败",
      decision,
      "temporary_contract_advance_expense_conversion",
      reviewedConvId
    );
    if (stolenCheck.handledAsStolen) {
      pendingExpenseReview.value = null;
      expenseReviewDialogError.value = "";
      return;
    }
    expenseReviewDialogError.value = stolenCheck.errorMessage;
  } finally {
    expenseReviewBusyId.value = "";
  }
}

function discardUncommittedTemporaryAdvanceSessionFiles() {
  const pendingReviseIds = Object.keys(reviseSessionUploadedIds.value).filter(
    (id) => reviseSessionUploadedIds.value[id]
  );
  reviseSessionUploadedIds.value = {};
  for (const fileId of pendingReviseIds) {
    void discardUnlinkedPrivateFileWithCapability(fileId);
  }
  removeExecVoucher();
  removeRefundVoucher();
}

function resetTemporaryAdvanceTransientState() {
  detailRequestSeq += 1;
  loadError.value = "";
  feedbackError.value = "";
  feedbackSuccess.value = "";
  discardUncommittedTemporaryAdvanceSessionFiles();
  reviseAttachments.value = [];
  reviseAttachmentLocalFiles.value = {};
  reviseUploading.value = false;
  approveComment.value = "";
  approveAmountYuan.value = "";
  approveSelfReason.value = "";
  approveSelfPassword.value = "";
  mainCanReturnToPrevious.value = false;
  mainApprovalDialogDecision.value = null;
  mainApprovalDialogError.value = "";
  abandonDialogVisible.value = false;
  abandonError.value = "";
  voidApprovedRequestSeq += 1;
  voidApprovedDialogVisible.value = false;
  voidApprovedLoading.value = false;
  voidApprovedError.value = "";
  voidApprovedErrorCode.value = null;
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  projectSwitchDialogVisible.value = false;
  execPaidAt.value = "";
  execAmountYuan.value = "";
  execUploading.value = false;
  execDialogVisible.value = false;
  execDialogError.value = "";
  execNote.value = "";
  execDirectorProxyReason.value = "";
  execVoidRemainingAfterPay.value = false;
  execVoidRemainingReason.value = "";
  voidRemainingDialogVisible.value = false;
  voidRemainingError.value = null;
  activeClosureTab.value = "bind";
  bindContractId.value = "";
  defaultBindContractId.value = "";
  bindAmountYuan.value = "";
  bindDialogVisible.value = false;
  bindDialogError.value = "";
  bindNote.value = "";
  refundExecutionId.value = "";
  defaultRefundExecutionId.value = "";
  refundReceivedAt.value = "";
  refundAmountYuan.value = "";
  refundUploading.value = false;
  refundDialogVisible.value = false;
  refundDialogError.value = "";
  refundReason.value = "";
  expenseCategory.value = "temporary_service";
  expenseAmountYuan.value = "";
  expenseRequestDialogVisible.value = false;
  expenseRequestDialogError.value = "";
  expenseReason.value = "";
  expenseReviewComments.value = {};
  expenseReviewSelfReasons.value = {};
  expenseReviewPasswords.value = {};
  selectedExpenseDutyNodeIndexes.value = {};
  expenseCanReturnToPreviousById.value = {};
  pendingExpenseReview.value = null;
  expenseReviewDialogError.value = "";
  expenseWithdrawDialogVisible.value = false;
  expenseWithdrawReason.value = "";
  expenseDraftDialogVisible.value = false;
  expenseDraftReason.value = "";
  expenseAbandonDialogVisible.value = false;
  expenseAbandonReason.value = "";
}

watch(advanceId, () => {
  resetTemporaryAdvanceTransientState();
  detail.value = null;
  void loadDetail();
});

onMounted(() => {
  void loadDetail();
});

onBeforeUnmount(() => {
  detailRequestSeq += 1;
  voidApprovedRequestSeq += 1;
  discardUncommittedTemporaryAdvanceSessionFiles();
});
</script>

<template>
  <div class="temp-detail-page jg-responsive-detail">
    <JgDetailHeader
      :business-code="item?.code ?? String(route.params.advanceId ?? '待补合同暂付款')"
      :title="item ? `${item.payeeNameSnapshot} · 待补合同暂付款` : '待补合同暂付款详情'"
      :status="item?.statusLabel ?? (loadError ? '加载失败' : '加载中')"
      :status-tone="item ? (item.isOverdue ? 'danger' : statusTagTheme(item.status)) : 'default'"
      :eyebrow-items="headerEyebrowItems"
      :subtitle="item?.expectedContractSummary || (loadError ? '' : loading ? '正在加载暂付款详情...' : '')"
      :party-facts="headerPartyFacts"
      :kpi-items="headerKpiItems"
      :owner="item?.applicantName || '经办人'"
      :current-node="headerCurrentNode"
      :next-step="headerNextStep"
      back-to="/待补合同暂付款"
      back-label="返回暂付款台账"
    >
      <template #actions>
        <t-button
          variant="outline"
          size="small"
          @click="router.push('/待补合同暂付款')"
        >
          返回暂付款台账
        </t-button>
      </template>
    </JgDetailHeader>

    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="feedbackSuccess"
      theme="success"
      :message="feedbackSuccess"
      close
      @close="feedbackSuccess = ''"
    />
    <t-alert
      v-if="feedbackError"
      theme="error"
      :message="feedbackError"
      close
      @close="feedbackError = ''"
    />

    <template v-if="detail && item">
      <!-- Overdue Red Alert Banner -->
      <t-alert
        v-if="item.isOverdue || detail.sameProjectOverdueWarning?.hasOverdue"
        theme="error"
        title="超期未补签合同红警（本项目同收款方已触发拦截）"
        :message="
          item.isOverdue
            ? `本笔暂付款预计补签合同日为 ${item.expectedSignDate}，已超期 ${item.overdueDays} 天，当前未核销余额 ${formatCentsDisplay(item.openBalanceCents)}。在未通过「补签合同转挂 / 对方退款 / 转无合同费用」彻底核销前，系统将拦截本项目对「${item.payeeNameSnapshot}」的新增未签合同急付。`
            : detail.sameProjectOverdueWarning?.message
        "
      />
      <t-alert
        v-if="advanceShortClosedNotice"
        theme="info"
        :title="advanceShortClosedNotice.title"
        :message="advanceShortClosedNotice.message"
      />

      <!-- 6-Metric Financial Summary -->
      <section class="temp-detail-metrics">
        <t-card :bordered="true">
          <div class="metric__label">
            申请 / 批准金额
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.approvedAmountCents ?? item.requestedAmountCents) }}
          </div>
          <div
            v-if="item.approvedAmountCents && item.approvedAmountCents !== item.requestedAmountCents"
            class="metric__sub"
          >
            原申请 {{ formatCentsDisplay(item.requestedAmountCents) }}
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            财务已实付
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.paidAmountCents) }}
          </div>
          <div class="metric__sub">
            实付计往来，不提前计成本
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            已转挂正式合同
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.convertedAmountCents) }}
          </div>
          <div class="metric__sub">
            后续结算自动优先抵扣
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            对方已退款核销
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.refundedAmountCents) }}
          </div>
          <div class="metric__sub">
            已恢复项目可用资金
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            已转无合同费用
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.expenseConvertedAmountCents) }}
          </div>
          <div
            v-if="item.pendingExpenseConversionAmountCents !== '0'"
            class="metric__sub"
          >
            审批中 {{ formatCentsDisplay(item.pendingExpenseConversionAmountCents) }}
          </div>
        </t-card>

        <t-card
          :bordered="true"
          :class="{ 'metric-card--danger': item.isOverdue && item.openBalanceCents !== '0' }"
        >
          <div class="metric__label">
            未核销余额
          </div>
          <div
            class="metric__value"
            :class="{ 'text-danger': item.isOverdue && item.openBalanceCents !== '0' }"
          >
            {{ formatCentsDisplay(item.openBalanceCents) }}
          </div>
          <div class="metric__sub">
            当前可办理核销 {{ formatCentsDisplay(item.availableForClosureCents) }}
          </div>
        </t-card>
      </section>

      <!-- Basic Info & Attachments -->
      <t-card
        :bordered="true"
        title="急付基本资料与依据附件"
      >
        <div class="info-grid">
          <div class="info-cell">
            <span class="info-cell__label">所属项目</span>
            <span class="info-cell__value">{{ item.projectCode }} {{ item.projectName }}</span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">我方付款主体</span>
            <span class="info-cell__value">{{ item.payerCompanyNameSnapshot }}</span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">收款方</span>
            <span class="info-cell__value">
              {{ item.payeeNameSnapshot }}
              <template v-if="item.payeeCreditCodeSnapshot">
                （{{ item.payeeCreditCodeSnapshot }}）
              </template>
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">预计补签合同日期</span>
            <span
              class="info-cell__value"
              :class="{ 'text-danger': item.isOverdue }"
            >
              {{ item.expectedSignDate }}
              <template v-if="item.isOverdue">（已超期 {{ item.overdueDays }} 天）</template>
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">收款账户信息</span>
            <span class="info-cell__value">
              {{ detail.payeeBankName || "未填开户行" }} / {{ detail.payeeBankAccount || "未填账号" }}
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">发起经办人</span>
            <span class="info-cell__value">{{ item.applicantName }}</span>
          </div>
          <div class="info-cell info-cell--full">
            <span class="info-cell__label">拟签合同事项</span>
            <span class="info-cell__value">{{ item.expectedContractSummary }}</span>
          </div>
          <div class="info-cell info-cell--full">
            <span class="info-cell__label">未签合同急付原因</span>
            <span class="info-cell__value">{{ item.urgencyReason }}</span>
          </div>
        </div>

        <div class="attachments-section">
          <div class="section-subtitle">
            急付依据附件（{{ detail.attachments.length }} 份）
          </div>
          <JgInlineFileGallery
            :items="attachmentGalleryItems"
            empty-message="暂无急付依据附件"
            :preview-reason="`在线预览待补合同暂付款 ${item.code} 依据附件`"
            :download-reason="`下载待补合同暂付款 ${item.code} 依据附件`"
          />
        </div>
      </t-card>

      <!-- Draft / Returned for Revision Panel (Full-Field Editable) -->
      <t-card
        v-if="capabilities?.canRevise || capabilities?.canAbandon"
        :bordered="true"
        :title="String(item.status) === 'draft' ? '草稿编辑与重新提交' : '退回修订与重新提交'"
      >
        <div class="panel-form">
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">所属项目 <b aria-hidden="true">*</b></span>
              <t-select
                :model-value="reviseProjectId"
                :options="reviseProjectOptions"
                :disabled="reviseSavingDraft || reviseSubmitting"
                @change="handleReviseProjectChange"
              />
            </div>
            <div class="field-group">
              <span class="field-label">我方付款主体公司 <b aria-hidden="true">*</b></span>
              <t-select
                v-model="revisePayerCompanyId"
                :options="reviseCompanyOptions"
                :disabled="reviseSavingDraft || reviseSubmitting"
              />
            </div>
          </div>
          <div class="field-group">
            <span class="field-label">从合作单位档案选择收款方（可选）</span>
            <t-select
              :model-value="revisePayeePartyId"
              filterable
              clearable
              placeholder="可搜索合作单位自动带出，或直接在下方手填"
              :options="revisePartyOptions.map((party) => ({ label: party.name, value: party.id }))"
              :disabled="reviseSavingDraft || reviseSubmitting"
              @change="handleRevisePartySelect"
            />
          </div>
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">收款方名称 <b aria-hidden="true">*</b></span>
              <t-input
                v-model="revisePayeeName"
                :maxlength="120"
              />
            </div>
            <div class="field-group">
              <span class="field-label">统一社会信用代码（可选）</span>
              <t-input
                v-model="revisePayeeCreditCode"
                :maxlength="64"
              />
            </div>
          </div>
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">收款开户行（可选）</span>
              <t-input
                v-model="revisePayeeBankName"
                :maxlength="120"
              />
            </div>
            <div class="field-group">
              <span class="field-label">收款银行账号（可选）</span>
              <t-input
                v-model="revisePayeeBankAccount"
                :maxlength="64"
              />
            </div>
          </div>
          <div class="field-group">
            <span class="field-label">拟签合同事项</span>
            <t-input v-model="reviseSummary" />
          </div>
          <div class="field-group">
            <span class="field-label">急付原因</span>
            <t-textarea
              v-model="reviseUrgencyReason"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </div>
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">预计补签合同日期</span>
              <t-date-picker
                v-model="reviseExpectedSignDate"
                value-type="YYYY-MM-DD"
              />
            </div>
            <div class="field-group">
              <span class="jg-field-label">修订后申请金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
              <JgMoneyInput
                v-model="reviseAmountYuan"
                unit="yuan"
                aria-label="修订后申请金额"
                required
              />
            </div>
          </div>
          <div class="field-group">
            <span class="field-label">急付依据附件</span>
            <JgFileUploader
              :model-value="[]"
              variant="compact"
              multiple
              :max="10"
              :accept="TEMP_ADVANCE_ATTACHMENT_ACCEPT"
              :disabled="reviseUploading"
              :defer-upload="true"
              :show-gallery="false"
              select-button-text="补充上传附件"
              hint="支持 PDF、图片、Word、Excel，支持拖拽或粘贴上传"
              @select-files="handleReviseAttachmentSelectFiles"
            />
            <JgInlineFileGallery
              v-if="reviseAttachmentGalleryItems.length"
              :items="reviseAttachmentGalleryItems"
              :confirm-remove="false"
              pdf-preview-mode="dialog"
              :busy="reviseUploading"
              preview-reason="急付依据附件在线预览"
              @remove="removeReviseAttachment"
            />
          </div>
          <div class="action-row">
            <t-button
              v-if="capabilities?.canRevise"
              variant="outline"
              :loading="reviseSavingDraft"
              :disabled="reviseSubmitting"
              @click="saveDraftRevision"
            >
              保存草稿
            </t-button>
            <t-button
              v-if="capabilities?.canRevise"
              theme="primary"
              :loading="reviseSubmitting"
              :disabled="reviseSavingDraft"
              @click="submitRevision"
            >
              保存修改并重新提交审批
            </t-button>
            <t-button
              v-if="capabilities?.canAbandon"
              theme="danger"
              variant="outline"
              @click="abandonDialogVisible = true"
            >
              放弃本次申请
            </t-button>
          </div>
        </div>
      </t-card>

      <!-- Approval Action Card (placed above ApprovalProgressPanel for mobile-first action ergonomics) -->
      <div
        v-if="approval && (approval.canApprove || approval.canWithdraw)"
        ref="mainApprovalSectionRef"
        class="main-approval-section"
      >
        <t-card
          :bordered="true"
          :title="
            isMainApprovalParallel
              ? '办理审批（多人特批）'
              : '办理审批'
          "
        >
          <div class="approval-action-box">
            <template v-if="approval.canApprove">
              <div
                v-if="mainPendingDuties.length > 1"
                class="field-group"
              >
                <span class="field-label">选择本次办理的审批岗位 *</span>
                <t-radio-group
                  v-model="selectedMainDutyNodeIndex"
                  variant="default-filled"
                >
                  <t-radio-button
                    v-for="duty in mainPendingDuties"
                    :key="duty.nodeIndex"
                    :value="duty.nodeIndex"
                  >
                    {{ duty.name }}
                  </t-radio-button>
                </t-radio-group>
              </div>
              <div
                v-else
                class="section-subtitle"
              >
                {{ isMainApprovalParallel ? '当前审批岗位' : '当前待办人' }}：{{ mainTargetNodeName }}
                <JgStatusTag
                  v-if="isMainApprovalParallel"
                  label="多人审批"
                  tone="primary"
                  size="small"
                  class="inline-link"
                />
              </div>
              <div
                v-if="canAdjustMainApprovedAmount"
                class="two-col"
              >
                <div class="field-group">
                  <span class="jg-field-label">最终批准金额（可调减，不可高于申请额）</span>
                  <JgMoneyInput
                    v-model="approveAmountYuan"
                    unit="yuan"
                    aria-label="最终批准金额（可调减，不可高于申请额）"
                  />
                </div>
              </div>
              <div class="field-group">
                <span class="field-label">审批意见（同意可选，退回或驳回必填）</span>
                <t-textarea
                  v-model="approveComment"
                  placeholder="填写审批意见或补签管控要求"
                  :autosize="{ minRows: 2, maxRows: 4 }"
                />
              </div>
              <t-alert
                v-if="mainRequiresSelfReview"
                theme="warning"
                title="自审确认要求"
                message="您同时是本单发起人与当前审批岗位办理人，执行「同意通过」「退回」或「驳回」时均将在确认弹窗中填写原因并输入登录密码确认。"
              />
              <div class="action-row">
                <t-button
                  theme="primary"
                  :loading="approveSubmitting"
                  @click="openMainApprovalConfirm('approve')"
                >
                  同意通过
                </t-button>
                <t-button
                  v-if="approval.canReturn"
                  variant="outline"
                  :loading="approveSubmitting"
                  @click="openMainApprovalConfirm('return_to_applicant')"
                >
                  退回修订
                </t-button>
                <t-button
                  v-if="mainCanReturnToPrevious"
                  variant="outline"
                  :loading="approveSubmitting"
                  @click="openMainApprovalConfirm('return_to_previous')"
                >
                  退回上一审批节点重审
                </t-button>
                <t-button
                  v-if="approval.canReject"
                  theme="danger"
                  variant="outline"
                  :loading="approveSubmitting"
                  @click="openMainApprovalConfirm('reject')"
                >
                  驳回申请
                </t-button>
              </div>
            </template>

            <div
              v-if="approval.canWithdraw"
              class="action-row"
            >
              <t-button
                variant="outline"
                :loading="withdrawSubmitting"
                @click="openWithdrawApprovalDialog"
              >
                撤回审批
              </t-button>
            </div>
          </div>
        </t-card>
      </div>

      <ApprovalProgressPanel
        business-type="temporary_contract_advance"
        :business-id="item.id"
        :hide-document-download="item.status === 'abandoned'"
        :refresh-key="`${item.id}:${item.status}:${item.updatedAt}:${approval?.instanceId ?? ''}:${approval?.updatedAt ?? ''}`"
        @loaded="mainCanReturnToPrevious = Boolean($event?.canReturnToPrevious)"
      />

      <!-- Finance Payment Execution Card -->
      <t-card
        v-if="canExecuteAdvance || detail.executions.length > 0 || capabilities?.canVoidApproved"
        :bordered="true"
        title="财务实付登记与银行回单"
      >
        <div
          v-if="canExecuteAdvance"
          class="panel-form temp-detail-gap-bottom"
        >
          <t-alert
            theme="info"
            :message="`本单剩余可实付金额 ${formatCentsDisplay(remainingPayableCents)}。财务登记实付将扣减项目可用资金并形成待补合同暂付往来，不会提前确认项目成本。`"
          />
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">实际打款日期 *</span>
              <t-date-picker
                v-model="execPaidAt"
                value-type="YYYY-MM-DD"
              />
            </div>
            <div class="field-group">
              <span class="jg-field-label">本次实际付款金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
              <JgMoneyInput
                v-model="execAmountYuan"
                unit="yuan"
                aria-label="本次实际付款金额"
                required
              />
            </div>
          </div>
          <div class="field-group">
            <span class="field-label">银行打款回单凭证 *</span>
            <JgFileUploader
              :model-value="[]"
              variant="compact"
              :max="1"
              :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
              :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
              :disabled="execUploading"
              :defer-upload="true"
              :show-gallery="false"
              select-button-text="上传银行打款回单"
              hint="支持 PDF、JPG、PNG、WEBP，支持拖拽或粘贴上传；可在线预览或点击 × 删除重传"
              @select-files="handleExecVoucherSelectFiles"
            />
            <JgInlineFileGallery
              v-if="execVoucherGalleryItems.length"
              :items="execVoucherGalleryItems"
              :confirm-remove="false"
              pdf-preview-mode="dialog"
              :busy="execUploading || execSubmitting"
              preview-reason="银行打款回单在线预览"
              @remove="removeExecVoucher"
            />
          </div>
          <div class="field-group">
            <span class="field-label">打款备注（可选）</span>
            <t-input
              v-model="execNote"
              placeholder="例如：工行网银加急汇款"
              :maxlength="300"
            />
          </div>
          <DirectorProxyPaymentField
            v-model="execDirectorProxyReason"
            :visible="isDirectorProxyExecution"
            :disabled="execSubmitting"
          />
          <JgVoidRemainingAfterPayField
            v-if="canVoidAdvanceRemainingInline && execRemainingAfterEnterCents > 0n"
            v-model:checked="execVoidRemainingAfterPay"
            v-model:reason="execVoidRemainingReason"
            :remaining-after-pay-yuan-text="formatPlainYuanFromCentsBig(execRemainingAfterEnterCents)"
            :disabled="execSubmitting"
          />
          <div class="action-row">
            <t-button
              theme="primary"
              :loading="execSubmitting"
              :disabled="voidApprovedLoading"
              @click="openExecConfirmDialog"
            >
              {{ execSubmitLabel }}
            </t-button>
            <t-button
              v-if="capabilities?.canVoidRemaining && BigInt(item.paidAmountCents) > 0n"
              theme="danger"
              variant="outline"
              :disabled="execSubmitting || voidRemainingLoading"
              @click="openVoidRemainingDialog"
            >
              作废剩余未付
            </t-button>
            <t-button
              v-if="capabilities?.canVoidApproved"
              theme="danger"
              variant="outline"
              :disabled="execSubmitting || voidApprovedLoading"
              @click="openVoidApprovedDialog"
            >
              作废本急付单
            </t-button>
          </div>
          <JgVoidRemainingPaymentDialog
            v-model:visible="voidRemainingDialogVisible"
            :loading="voidRemainingLoading"
            :code="item.code"
            title-label="待补合同暂付款"
            :approved-yuan-text="formatPlainYuanFromCentsBig(BigInt(item.approvedAmountCents ?? item.requestedAmountCents))"
            :paid-yuan-text="formatPlainYuanFromCentsBig(BigInt(item.paidAmountCents))"
            :remaining-yuan-text="formatPlainYuanFromCentsBig(BigInt(remainingPayableCents || '0'))"
            :is-zero-paid="BigInt(item.paidAmountCents) === 0n"
            :error-message="voidRemainingError"
            @update:visible="(v) => { if (!v) voidRemainingError = null; }"
            @confirm="confirmVoidAdvanceRemaining"
          />
        </div>

        <div
          v-else-if="capabilities?.canVoidApproved"
          class="panel-form"
          :class="{ 'temp-detail-gap-bottom': detail.executions.length > 0 }"
        >
          <t-alert
            theme="warning"
            message="本急付单已审批通过，当前财务已实付 ¥0.00。如属重复单或不再打款，可直接作废本急付单并移出财务待付款队列。"
          />
          <div class="action-row">
            <t-button
              theme="danger"
              variant="outline"
              :disabled="voidApprovedLoading"
              @click="openVoidApprovedDialog"
            >
              作废本急付单
            </t-button>
          </div>
        </div>

        <div
          v-if="detail.executions.length"
          class="history-list"
        >
          <div class="section-subtitle">
            已登记银行实付（{{ detail.executions.length }} 笔）
          </div>
          <div
            v-for="exec in detail.executions"
            :key="exec.id"
            class="history-voucher-card"
          >
            <div class="history-voucher-card__header">
              <strong>{{ formatCentsDisplay(exec.amountCents) }}</strong>
              <span class="history-row__meta">
                · 付款日 {{ exec.paidAt }} · 出纳 {{ exec.executedByName }} · 付款公司 {{ exec.companyEntityNameSnapshot }}
                <template v-if="exec.note"> · {{ exec.note }}</template>
              </span>
            </div>
            <JgInlineFileGallery
              v-if="exec.voucherFileId"
              :items="executionVoucherGalleryMap[exec.id] ?? []"
              :preview-reason="`在线预览暂付款 ${item.code} 打款凭证`"
              :download-reason="`下载暂付款 ${item.code} 打款凭证`"
            />
          </div>
        </div>
      </t-card>

      <!-- Three Closure Exits Card -->
      <t-card
        v-if="hasPaidAmount"
        :bordered="true"
        title="暂付款核销处理（支持补签合同转挂、对方退款、审批转无合同费用）"
      >
        <div
          v-if="hasOpenClosureBalance && (capabilities?.canBindContract || capabilities?.canRefund || capabilities?.canRequestExpenseConversion)"
          class="closure-box temp-detail-gap-bottom"
        >
          <t-tabs v-model="activeClosureTab">
            <t-tab-panel
              value="bind"
              label="出口一：补签合同转挂（主出口）"
            >
              <div
                v-if="capabilities?.canBindContract"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="info"
                  message="正式合同盖章生效后，可将未核销暂付款全部或部分转挂为该合同的合同预付款：沿用原银行打款凭证，绝不重复扣减资金，后续正式结算自动优先抵扣。"
                />
                <div class="field-group">
                  <span class="field-label">选择本项目同我方主体的已生效正式合同 *</span>
                  <t-select
                    v-model="bindContractId"
                    placeholder="请选择已生效合同"
                    :options="detail.bindableContracts.map((c) => ({
                      label: `${c.code} ${c.name}（相对方：${c.counterparty}，剩余可付 ${c.unlimitedTotal ? '敞口不限' : formatCentsDisplay(c.contractRemainingCents)}）`,
                      value: c.contractId
                    }))"
                  />
                </div>
                <t-alert
                  v-if="!detail.bindableContracts.length"
                  theme="warning"
                  message="当前项目下尚无同付款主体公司的已生效正式合同，请先完成正式合同签约归档生效后再回来转挂。"
                />
                <t-alert
                  v-if="bindWarningPreview?.exceeds"
                  theme="error"
                  title="合同预付款 30% 红警提示"
                  :message="`本次转挂后该合同累计预付款将达 ${bindWarningPreview.projectedAdvanceText}（占合同总额 ${bindWarningPreview.ratioText}，高于 30% 红警线 ${bindWarningPreview.thresholdText}）。系统允许在合同总额内继续转挂，但会留痕标记红警。`"
                />
                <div class="field-group">
                  <span class="jg-field-label">本次转挂金额（可全额或分批转挂）<span class="jg-required-mark" aria-hidden="true">*</span></span>
                  <JgMoneyInput
                    v-model="bindAmountYuan"
                    unit="yuan"
                    aria-label="本次转挂金额（可全额或分批转挂）"
                    required
                  />
                </div>
                <div class="field-group">
                  <span class="field-label">转挂核销说明 *</span>
                  <t-textarea
                    v-model="bindNote"
                    placeholder="例如：正式钢材采购合同已双签归档生效，将原急付款转挂为合同预付款"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <JgActionButton
                    theme="primary"
                    :loading="bindSubmitting"
                    :disabled="!selectedBindContract"
                    :disabled-reason="!selectedBindContract ? (detail.bindableContracts.length ? '请先在上方选择目标已生效正式合同' : '当前项目下尚无同付款主体公司的已生效正式合同，暂不可转挂') : ''"
                    @click="openBindConfirmDialog"
                  >
                    确认转挂为合同预付款
                  </JgActionButton>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权执行补签合同转挂（须合同部主管、财务主管或综合部主管办理）。"
              />
            </t-tab-panel>

            <t-tab-panel
              value="refund"
              label="出口二：对方退款核销"
            >
              <div
                v-if="capabilities?.canRefund"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="info"
                  message="合同取消或发生多付且对方已退回银行账户时，财务凭银行退款回单登记核销，系统同步恢复项目可用资金并冲减暂付余额。"
                />
                <div class="field-group">
                  <span class="field-label">对应原实付记录 *</span>
                  <t-select
                    v-model="refundExecutionId"
                    placeholder="选择原银行打款记录"
                    :options="detail.executions
                      .filter((e) => BigInt(e.refundableAmountCents) > 0n)
                      .map((e) => ({
                        label: `${e.paidAt} 实付 ${formatCentsDisplay(e.amountCents)}（当前可退 ${formatCentsDisplay(e.refundableAmountCents)}）`,
                        value: e.id
                      }))"
                  />
                </div>
                <div class="two-col">
                  <div class="field-group">
                    <span class="field-label">退款到账日期 *</span>
                    <t-date-picker
                      v-model="refundReceivedAt"
                      value-type="YYYY-MM-DD"
                    />
                  </div>
                  <div class="field-group">
                    <span class="jg-field-label">本次退款金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
                    <JgMoneyInput
                      v-model="refundAmountYuan"
                      unit="yuan"
                      aria-label="本次退款金额"
                      required
                    />
                  </div>
                </div>
                <div class="field-group">
                  <span class="field-label">银行退款回单凭证 *</span>
                  <JgFileUploader
                    :model-value="[]"
                    variant="compact"
                    :max="1"
                    :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                    :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
                    :disabled="refundUploading"
                    :defer-upload="true"
                    :show-gallery="false"
                    select-button-text="上传银行退款回单"
                    hint="支持 PDF、JPG、PNG、WEBP，支持拖拽或粘贴上传；可在线预览或点击 × 删除重传"
                    @select-files="handleRefundVoucherSelectFiles"
                  />
                  <JgInlineFileGallery
                    v-if="refundVoucherGalleryItems.length"
                    :items="refundVoucherGalleryItems"
                    :confirm-remove="false"
                    pdf-preview-mode="dialog"
                    :busy="refundUploading || refundSubmitting"
                    preview-reason="银行退款回单在线预览"
                    @remove="removeRefundVoucher"
                  />
                </div>
                <div class="field-group">
                  <span class="field-label">退款核销原因 *</span>
                  <t-textarea
                    v-model="refundReason"
                    placeholder="说明取消采购或退回多付款项的具体原因"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    @click="openRefundConfirmDialog"
                  >
                    确认登记退款核销
                  </t-button>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权登记退款核销（须财务人员、财务主管或综合部主管办理）。"
              />
            </t-tab-panel>

            <t-tab-panel
              value="expense"
              label="出口三：转为无合同费用"
            >
              <div
                v-if="capabilities?.canRequestExpenseConversion"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="warning"
                  message="确系临时机械台班、零星服务或点工不再补签正式合同时，可申请转为无合同项目费用。须按「财务主管 → 董事长/总经理（任一人审批）」依次审批通过后一次性确认项目成本，不重复扣减现金。"
                />
                <div class="two-col">
                  <div class="field-group">
                    <span class="field-label">无合同项目费用类别 *</span>
                    <t-select
                      v-model="expenseCategory"
                      :options="TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS.map((o) => ({ label: o.label, value: o.value }))"
                    />
                  </div>
                  <div class="field-group">
                    <span class="jg-field-label">转无合同费用金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
                    <JgMoneyInput
                      v-model="expenseAmountYuan"
                      unit="yuan"
                      aria-label="转无合同费用金额"
                      required
                    />
                  </div>
                </div>
                <div class="field-group">
                  <span class="field-label">不再补签合同原因 *</span>
                  <t-textarea
                    v-model="expenseReason"
                    placeholder="说明为何不再补签正式合同，以及对应的实际施工/服务发生情况"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    :loading="expenseRequestSubmitting"
                    @click="openExpenseRequestConfirm"
                  >
                    提交转无合同费用审批
                  </t-button>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权发起转为无合同费用申请。"
              />
            </t-tab-panel>
          </t-tabs>
        </div>

        <!-- Closure History Lists -->
        <div class="closure-history-grid">
          <div class="history-list">
            <div class="section-subtitle">
              一、已转挂正式合同记录（{{ detail.contractConversions.length }} 笔）
            </div>
            <div
              v-if="!detail.contractConversions.length"
              class="empty-note"
            >
              暂无转挂记录
            </div>
            <div
              v-for="conv in detail.contractConversions"
              :key="conv.id"
              class="history-row"
            >
              <div>
                <strong>{{ formatCentsDisplay(conv.amountCents) }}</strong>
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="contract"
                  :record-id="conv.contractId"
                  class="inline-link"
                  :label="`${conv.contractCode} ${conv.contractName}`"
                />
                <JgStatusTag
                  v-if="conv.advanceWarningExceeded"
                  label="超 30% 红警"
                  tone="danger"
                  size="small"
                />
                <div class="history-row__meta">
                  {{ conv.convertedByName }} 于 {{ formatBeijingDate(conv.convertedAt) }} 转挂 · {{ conv.note }}
                </div>
              </div>
            </div>
          </div>

          <div class="history-list">
            <div class="section-subtitle">
              二、已登记对方退款核销（{{ detail.refunds.length }} 笔）
            </div>
            <div
              v-if="!detail.refunds.length"
              class="empty-note"
            >
              暂无退款核销记录
            </div>
            <div
              v-for="refund in detail.refunds"
              :key="refund.id"
              class="history-voucher-card"
            >
              <div class="history-voucher-card__header">
                <strong>{{ formatCentsDisplay(refund.amountCents) }}</strong>
                <span class="history-row__meta">
                  · 到账日 {{ refund.receivedAt }} · 登记人 {{ refund.recordedByName }} · {{ refund.reason }}
                </span>
              </div>
              <JgInlineFileGallery
                v-if="refund.voucherFileId"
                :items="refundVoucherGalleryMap[refund.id] ?? []"
                :preview-reason="`在线预览暂付款 ${item.code} 退款回单`"
                :download-reason="`下载暂付款 ${item.code} 退款回单`"
              />
            </div>
          </div>

          <div class="history-list">
            <div class="section-subtitle">
              三、转为无合同费用申请（{{ detail.expenseConversions.length }} 笔）
            </div>
            <div
              v-if="!detail.expenseConversions.length"
              class="empty-note"
            >
              暂无转无合同费用记录
            </div>
            <div
              v-for="conv in detail.expenseConversions"
              :key="conv.id"
              class="expense-conv-card"
            >
              <div class="history-row">
                <div>
                  <strong>{{ conv.code }} · {{ formatCentsDisplay(conv.amountCents) }}</strong>
                  <JgStatusTag
                    :label="conv.statusLabel"
                    :tone="statusTagTheme(conv.status)"
                    size="small"
                    class="inline-link"
                  />
                  <div class="history-row__meta">
                    类别：{{ conv.costCategoryLabel }} · 申请人：{{ conv.requestedByName }} · 原因：{{ conv.reason }}
                  </div>
                </div>
              </div>

              <ApprovalProgressPanel
                v-if="conv.status !== 'draft' || Boolean(conv.approval)"
                business-type="temporary_contract_advance_expense_conversion"
                :business-id="conv.id"
                :refresh-key="`${conv.id}:${conv.status}:${conv.updatedAt}:${conv.approval?.instanceId ?? ''}:${conv.approval?.updatedAt ?? ''}`"
                @loaded="onExpenseApprovalLoaded(conv.id, $event)"
              />

              <div
                v-if="conv.approval?.canApprove"
                class="expense-review-box"
              >
                <div
                  v-if="getExpensePendingDuties(conv).length > 1"
                  class="field-group"
                >
                  <span class="field-label">选择本次办理的审批岗位 *</span>
                  <t-radio-group
                    v-model="selectedExpenseDutyNodeIndexes[conv.id]"
                    variant="default-filled"
                  >
                    <t-radio-button
                      v-for="duty in getExpensePendingDuties(conv)"
                      :key="duty.nodeIndex"
                      :value="duty.nodeIndex"
                    >
                      {{ duty.name }}
                    </t-radio-button>
                  </t-radio-group>
                </div>
                <div
                  v-else
                  class="section-subtitle"
                >
                  {{ isExpenseApprovalParallel(conv) ? '待办审批岗位' : '待办审批节点' }}：{{ getSelectedExpenseDuty(conv)?.name ?? conv.approval.currentNodeName }}
                  <JgStatusTag
                    v-if="isExpenseApprovalParallel(conv)"
                    label="多人审批"
                    tone="primary"
                    size="small"
                    class="inline-link"
                  />
                </div>
                <t-input
                  v-model="expenseReviewComments[conv.id]"
                  placeholder="填写审批意见（驳回必填）"
                />
                <t-alert
                  v-if="expenseRequiresSelfReview(conv)"
                  theme="warning"
                  message="当前岗位为本人自审，执行「同意转费用」「退回」或「驳回」时均将在确认弹窗中填写原因并输入登录密码确认。"
                />
                <div class="action-row">
                  <t-button
                    theme="primary"
                    size="small"
                    :loading="expenseReviewBusyId === conv.id"
                    @click="openExpenseConversionApprovalConfirm(conv, 'approve')"
                  >
                    同意转费用
                  </t-button>
                  <t-button
                    v-if="expenseCanReturnToPreviousById[conv.id]"
                    variant="outline"
                    size="small"
                    :loading="expenseReviewBusyId === conv.id"
                    @click="openExpenseConversionApprovalConfirm(conv, 'return_to_previous')"
                  >
                    退回上一审批节点重审
                  </t-button>
                  <t-button
                    theme="danger"
                    variant="outline"
                    size="small"
                    :loading="expenseReviewBusyId === conv.id"
                    @click="openExpenseConversionApprovalConfirm(conv, 'reject')"
                  >
                    驳回
                  </t-button>
                </div>
              </div>

              <div
                v-if="canWithdrawExpenseConversion(conv) || canEditExpenseConversionDraft(conv) || canAbandonExpenseConversionDraft(conv)"
                class="action-row"
              >
                <t-button
                  v-if="canWithdrawExpenseConversion(conv)"
                  variant="outline"
                  size="small"
                  :disabled="expenseDraftActionBusy"
                  @click="openExpenseWithdrawDialog(conv)"
                >
                  撤回审批
                </t-button>
                <t-button
                  v-if="canEditExpenseConversionDraft(conv)"
                  theme="primary"
                  variant="outline"
                  size="small"
                  :disabled="expenseDraftActionBusy"
                  @click="openExpenseDraftDialog(conv)"
                >
                  编辑草稿
                </t-button>
                <t-button
                  v-if="canAbandonExpenseConversionDraft(conv)"
                  theme="danger"
                  variant="outline"
                  size="small"
                  :disabled="expenseDraftActionBusy"
                  @click="openExpenseAbandonDialog(conv)"
                >
                  放弃申请
                </t-button>
              </div>
            </div>
          </div>
        </div>
      </t-card>
    </template>

    <!-- Sensitive Confirmation Dialogs -->
    <t-dialog
      attach="body"
      v-model:visible="projectSwitchDialogVisible"
      header="确认切换所属项目"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      @confirm="confirmReviseProjectSwitch"
      @close="cancelReviseProjectSwitch"
      @cancel="cancelReviseProjectSwitch"
    >
      <p>切换所属项目将重置我方付款主体公司并按新项目重验权限，原已上传的急付依据附件将保留，确认切换？</p>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="withdrawDialogVisible"
      header="撤回待补合同暂付款审批"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: withdrawSubmitting }"
      cancel-btn="取消"
      @confirm="handleWithdrawApproval"
      @close="withdrawDialogVisible = false"
      @cancel="withdrawDialogVisible = false"
    >
      <div class="panel-form">
        <p>撤回后本申请将退回草稿状态，您可修改项目、收款方、金额等全部信息后重新提交。</p>
        <div class="field-group">
          <span class="field-label">撤回原因（选填）</span>
          <t-textarea
            v-model="withdrawReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可留空"
          />
        </div>
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="expenseWithdrawDialogVisible"
      header="撤回转无合同费用审批"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: expenseDraftActionBusy }"
      cancel-btn="取消"
      @confirm="confirmExpenseWithdraw"
      @close="expenseWithdrawDialogVisible = false"
      @cancel="expenseWithdrawDialogVisible = false"
    >
      <div class="panel-form">
        <p>撤回后该转无合同费用申请将退回草稿状态，释放占用的可核销余额，可编辑后重新提交或放弃。</p>
        <div class="field-group">
          <span class="field-label">撤回原因（选填）</span>
          <t-textarea
            v-model="expenseWithdrawReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可留空"
          />
        </div>
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="expenseDraftDialogVisible"
      header="编辑转无合同费用草稿"
      :footer="false"
      @close="expenseDraftDialogVisible = false"
    >
      <div class="panel-form">
        <div class="field-group">
          <span class="field-label">转费用金额（元） <b aria-hidden="true">*</b></span>
          <JgMoneyInput
            v-model="expenseDraftAmountYuan"
            unit="yuan"
            aria-label="转费用金额"
            required
          />
        </div>
        <div class="field-group">
          <span class="field-label">无合同项目费用类别 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="expenseDraftCategoryCode"
            :options="TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS"
          />
        </div>
        <div class="field-group">
          <span class="field-label">转无合同费用原因 <b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="expenseDraftReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </div>
        <div class="action-row">
          <t-button
            variant="outline"
            :loading="expenseDraftActionBusy"
            @click="submitExpenseDraftEdit(false)"
          >
            保存草稿
          </t-button>
          <t-button
            theme="primary"
            :loading="expenseDraftActionBusy"
            @click="submitExpenseDraftEdit(true)"
          >
            保存并重新提交
          </t-button>
          <t-button
            variant="text"
            :disabled="expenseDraftActionBusy"
            @click="expenseDraftDialogVisible = false"
          >
            取消
          </t-button>
        </div>
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="expenseAbandonDialogVisible"
      header="放弃转无合同费用草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: expenseDraftActionBusy }"
      cancel-btn="取消"
      @confirm="confirmExpenseAbandon"
      @close="expenseAbandonDialogVisible = false"
      @cancel="expenseAbandonDialogVisible = false"
    >
      <div class="panel-form">
        <p>放弃后该转无合同费用草稿将终结，不可再编辑或重新提交，确认放弃？</p>
        <div class="field-group">
          <span class="field-label">放弃原因（选填）</span>
          <t-textarea
            v-model="expenseAbandonReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可留空"
          />
        </div>
      </div>
    </t-dialog>

    <SensitiveActionDialog
      v-model="abandonDialogVisible"
      title="确认放弃未签合同急付申请"
      description="确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。"
      confirm-text="确认放弃"
      confirm-theme="danger"
      require-reason
      reason-label="放弃原因"
      :loading="abandonLoading"
      :error="abandonError"
      @confirm="confirmAbandon"
    />

    <SensitiveActionDialog
      v-model="voidApprovedDialogVisible"
      title="确认作废已批准未实付急付单"
      description="本单据已审批通过但财务尚未实付（已付 ¥0.00）。确认作废后，单据状态将变更为「已放弃」并移出财务待付款队列，不可再登记实付或恢复，作废原因与操作记录将永久留痕。请填写作废原因并输入本人登录密码二次确认。"
      :facts="voidApprovedDialogFacts"
      confirm-text="确认作废本急付单"
      confirm-theme="danger"
      require-reason
      require-password
      reason-label="作废原因"
      :loading="voidApprovedLoading"
      :error="voidApprovedError"
      :error-code="voidApprovedErrorCode"
      @confirm="confirmVoidApproved"
      @cancel="clearVoidApprovedError"
      @clear-error="clearVoidApprovedError"
    />

    <SensitiveActionDialog
      :model-value="mainApprovalDialogDecision !== null"
      :title="
        mainApprovalDialogDecision === 'approve'
          ? '确认同意通过未签合同急付审批'
          : mainApprovalDialogDecision === 'return_to_previous'
            ? '确认退回上一审批节点重审'
            : mainApprovalDialogDecision === 'return_to_applicant'
              ? '确认退回经办人修订'
              : '确认驳回未签合同急付申请'
      "
      :description="
        mainApprovalDialogDecision === 'approve'
          ? isMainApprovalParallel
            ? '同意后将完成您当前所选岗位的多人审批，四岗位全部通过后进入待实付状态，请核对申请金额与收款方信息。'
            : '同意后将流转至下一审批节点或进入待实付状态，请核对申请金额与收款方信息。'
          : mainApprovalDialogDecision === 'return_to_previous'
            ? '退回后将交由上一审批节点重新核对审批，不退回草稿。'
            : mainApprovalDialogDecision === 'return_to_applicant'
              ? '退回后经办人需按审批意见修改并重新提交审批。'
              : '驳回后本申请将终结，不再进入实付流程。'
      "
      :facts="mainApprovalDialogFacts"
      :confirm-text="
        mainApprovalDialogDecision === 'approve'
          ? '确认同意通过'
          : mainApprovalDialogDecision === 'return_to_previous'
            ? '确认退回上一节点'
            : mainApprovalDialogDecision === 'return_to_applicant'
              ? '确认退回修订'
              : '确认驳回申请'
      "
      :confirm-theme="mainApprovalDialogDecision === 'approve' ? 'primary' : 'danger'"
      :require-reason="
        mainApprovalDialogDecision === 'approve'
          ? mainRequiresSelfReview && !approveSelfReason.trim()
          : !approveComment.trim()
      "
      :require-password="mainRequiresSelfReview"
      :reason-label="
        mainApprovalDialogDecision === 'approve'
          ? '自审原因'
          : mainApprovalDialogDecision === 'return_to_previous'
            ? '退回上一节点原因'
            : mainApprovalDialogDecision === 'return_to_applicant'
              ? '退回修订原因'
              : '驳回原因'
      "
      :loading="approveSubmitting"
      :error="mainApprovalDialogError"
      @update:model-value="(visible) => { if (!visible) closeMainApprovalConfirm(); }"
      @cancel="closeMainApprovalConfirm"
      @confirm="submitMainApproval"
    />

    <SensitiveActionDialog
      v-model="bindDialogVisible"
      title="确认转挂为合同预付款"
      description="转挂后将把本次未核销暂付款永久转挂为所选正式合同的预付款，后续正式结算将自动优先抵扣。请输入当前登录密码确认。"
      :facts="bindDialogFacts"
      confirm-text="确认转挂为合同预付款"
      confirm-theme="primary"
      require-password
      :loading="bindSubmitting"
      :error="bindDialogError"
      @confirm="submitBindContract"
      @cancel="bindDialogError = ''"
    />

    <SensitiveActionDialog
      v-model="expenseRequestDialogVisible"
      title="确认提交转无合同费用审批"
      description="提交后将按「财务主管 → 董事长/总经理（任一人审批）」依次审批，通过后将直接确认为无合同项目成本。请核对以下信息。"
      :facts="expenseRequestDialogFacts"
      confirm-text="确认提交审批"
      confirm-theme="primary"
      :require-reason="!expenseReason.trim()"
      reason-label="不再补签合同原因"
      :loading="expenseRequestSubmitting"
      :error="expenseRequestDialogError"
      @confirm="submitExpenseConversionRequest"
      @cancel="expenseRequestDialogError = ''"
    />

    <SensitiveActionDialog
      :model-value="pendingExpenseReview !== null"
      :title="
        pendingExpenseReview?.decision === 'approve'
          ? '确认同意转为无合同费用'
          : pendingExpenseReview?.decision === 'return_to_previous'
            ? '确认退回上一审批节点重审'
            : '确认驳回转无合同费用申请'
      "
      :description="
        pendingExpenseReview?.decision === 'approve'
          ? isExpenseApprovalParallel(pendingExpenseReview.conv)
            ? '同意后将完成您当前所选岗位的多人审批，财务主管与董事长/总经理全部同意后正式确认项目无合同成本，请输入当前登录密码确认。'
            : '同意后将按二级审批推进并在终审时正式确认项目无合同成本，请输入当前登录密码确认。'
          : pendingExpenseReview?.decision === 'return_to_previous'
            ? '退回后将交由上一审批节点重新核对审批，不终止当前转费用申请。'
            : '驳回后本笔转费用申请将终止，金额释放回未核销余额。'
      "
      :facts="expenseReviewDialogFacts"
      :confirm-text="
        pendingExpenseReview?.decision === 'approve'
          ? '确认同意转费用'
          : pendingExpenseReview?.decision === 'return_to_previous'
            ? '确认退回上一节点'
            : '确认驳回'
      "
      :confirm-theme="pendingExpenseReview?.decision === 'approve' ? 'primary' : 'danger'"
      :require-reason="
        pendingExpenseReview
          ? pendingExpenseReview.decision !== 'approve'
            ? !(expenseReviewComments[pendingExpenseReview.conv.id] ?? '').trim()
            : expenseRequiresSelfReview(pendingExpenseReview.conv) &&
              !(expenseReviewSelfReasons[pendingExpenseReview.conv.id] ?? '').trim()
          : false
      "
      :require-password="
        pendingExpenseReview
          ? pendingExpenseReview.decision === 'approve' ||
            expenseRequiresSelfReview(pendingExpenseReview.conv)
          : false
      "
      :reason-label="
        pendingExpenseReview?.decision === 'return_to_previous'
          ? '退回上一节点原因'
          : pendingExpenseReview?.decision === 'reject'
            ? '驳回原因'
            : '自审原因'
      "
      :loading="Boolean(expenseReviewBusyId)"
      :error="expenseReviewDialogError"
      @update:model-value="(visible) => { if (!visible) closeExpenseConversionApprovalConfirm(); }"
      @cancel="closeExpenseConversionApprovalConfirm"
      @confirm="submitExpenseConversionApproval"
    />

    <SensitiveActionDialog
      v-model="execDialogVisible"
      title="确认登记实际付款"
      :description="`即将登记实付 ¥${execAmountYuan}（打款日 ${execPaidAt}）。系统将扣减项目可用资金并记录待补合同暂付往来，不提前确认项目成本。请输入当前登录密码确认。`"
      :facts="execDialogFacts"
      :confirm-text="execConfirmButtonLabel"
      confirm-theme="primary"
      require-password
      :loading="execSubmitting"
      :error="execDialogError"
      @confirm="confirmRecordExecution"
    />

    <SensitiveActionDialog
      v-model="refundDialogVisible"
      title="确认登记对方退款核销"
      :description="`即将登记对方退款 ¥${refundAmountYuan}（到账日 ${refundReceivedAt}）。系统将同步恢复项目可用资金并冲减本笔暂付款未核销余额。请输入当前登录密码确认。`"
      :facts="refundDialogFacts"
      confirm-text="确认登记退款"
      confirm-theme="primary"
      require-password
      :loading="refundSubmitting"
      :error="refundDialogError"
      @confirm="confirmRecordRefund"
    />
    <JgMobileStickyActionBar
      :visible="mainApprovalStickyVisible"
      :hidden-by-target="mainApprovalSectionInView"
      :summary-label="`暂付款审批 · ${mainTargetNodeName}`"
      primary-label="同意通过"
      :secondary-label="approval?.canReturn ? '退回修订' : '驳回申请'"
      :show-secondary="Boolean(approval?.canReturn || approval?.canReject)"
      :primary-loading="approveSubmitting"
      :secondary-loading="approveSubmitting"
      :primary-disabled="approveSubmitting || mainApprovalDialogDecision !== null"
      :secondary-disabled="approveSubmitting || mainApprovalDialogDecision !== null"
      @primary="openMainApprovalConfirm('approve')"
      @secondary="openMainApprovalConfirm(approval?.canReturn ? 'return_to_applicant' : 'reject')"
    />
  </div>
</template>

<style scoped>
.temp-detail-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}

.temp-detail-page > * {
  min-width: 0;
}

.temp-detail-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
  gap: var(--jg-space-md);
}

.metric-card--danger {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.metric__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.metric__value {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.metric__sub {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.text-danger {
  color: var(--jg-color-danger);
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: var(--jg-space-md);
}

.info-cell {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.info-cell--full {
  grid-column: 1 / -1;
}

.info-cell__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.info-cell__value {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.attachments-section {
  margin-top: var(--jg-space-lg);
  padding-top: var(--jg-space-md);
  border-top: 1px solid var(--jg-color-border);
}

.section-subtitle {
  font-size: var(--jg-font-size-subtitle);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  margin-bottom: var(--jg-space-sm);
}

.file-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.panel-form {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.field-group {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.field-label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.two-col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  gap: var(--jg-space-md);
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.approval-action-box {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.history-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.history-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.history-voucher-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.history-voucher-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
}

.history-row__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.upload-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.temp-detail-gap-bottom {
  margin-bottom: var(--jg-space-lg);
}

.closure-box {
  min-width: 0;
  max-width: 100%;
}

.closure-panel-body {
  margin-top: var(--jg-space-md);
}

.closure-history-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}

.empty-note {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.inline-link {
  margin-left: var(--jg-space-sm);
}

.expense-conv-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.expense-review-box {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-control);
}

@media (max-width: 767px) {
  .info-grid,
  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }

  .temp-detail-page :deep(.t-tabs) {
    max-width: 100%;
    min-width: 0;
  }

  .temp-detail-page :deep(.t-radio-group--filled) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    height: auto;
    gap: var(--jg-space-xs);
  }

  .temp-detail-page :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }

  .temp-detail-page :deep(.t-radio-group--filled .t-radio-button) {
    width: 100%;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    white-space: normal;
    line-height: var(--jg-line-height-body);
    justify-content: flex-start;
    text-align: left;
  }

  .temp-detail-page :deep(.t-radio-group--filled .t-radio-button__label) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .temp-detail-page :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-panel);
    color: var(--jg-color-brand);
    border-radius: var(--jg-radius-control);
    box-shadow: var(--jg-shadow-segment-thumb);
  }
}
</style>
