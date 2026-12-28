<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute } from "vue-router";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import type { UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import {
  abandonOutboundLoanWriteOff,
  actOutboundLoanWriteOffApproval,
  fetchOutboundLoanWriteOffDetail,
  fetchOutboundLoanWriteOffOptions,
  resubmitOutboundLoanWriteOff,
  updateOutboundLoanWriteOffDraft,
  uploadOutboundLoanWriteOffEvidenceFile,
  type OutboundLoanOriginKind,
  type OutboundLoanPrivateFile,
  type OutboundLoanWriteOffEligibleOrigin,
  type OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { useElementInViewport } from "../../composables/useElementInViewport";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { borrowerKindLabel, formatLoanLedgerYuan } from "./loan-ledger.helpers";
import { formatOutboundLoanRoleLabel } from "./components/OutboundLoanFormHelpers";
import OutboundLoanApprovalPanel, {
  type OutboundLoanApprovalSubmitPayload
} from "./components/OutboundLoanApprovalPanel.vue";

const route = useRoute();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const approvalError = ref("");
const approvalErrorCode = ref<string | null>(null);
const approvalBusy = ref(false);
const draftBusy = ref(false);
const draftError = ref("");
const detail = ref<OutboundLoanWriteOffRecord | null>(null);
const eligibleOrigins = ref<OutboundLoanWriteOffEligibleOrigin[]>([]);
const abandonDialogVisible = ref(false);
const abandonReason = ref("");
const approvalPanelRef = ref<InstanceType<typeof OutboundLoanApprovalPanel> | null>(null);
const approvalSectionRef = ref<HTMLElement | null>(null);

const draftEvidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const draftStagedFiles = ref<UploadFile[]>([]);
const draftEvidenceScope = `outbound-loan-write-off-draft:${crypto.randomUUID()}`;
const draftUploading = ref(false);
const draftEvidenceFile = ref<OutboundLoanPrivateFile | null>(null);
const runDraftAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const draftForm = reactive({
  originSelectionKey: "",
  amountYuan: "",
  reason: "",
  note: ""
});

function originKeyOf(originKind: OutboundLoanOriginKind, loanId: string, disbId: string | null) {
  return `${originKind}:${loanId}:${disbId ?? ""}`;
}

function syncDraftFormFromDetail(row: OutboundLoanWriteOffRecord) {
  draftForm.originSelectionKey = originKeyOf(
    row.originKind,
    row.outboundLoanId,
    row.outboundLoanDisbursementId
  );
  draftForm.amountYuan = row.amountYuan;
  draftForm.reason = row.reason;
  draftForm.note = row.note ?? "";
  draftEvidenceFile.value = row.evidenceFile;
  draftStagedFiles.value = [];
  draftError.value = "";
}

const originSelectOptions = computed(() => {
  const map = new Map<string, { value: string; label: string; origin: OutboundLoanWriteOffEligibleOrigin | null }>();
  for (const item of eligibleOrigins.value) {
    if (!item.outboundLoanId) continue;
    const key = originKeyOf(item.originKind, item.outboundLoanId, item.outboundLoanDisbursementId);
    map.set(key, {
      value: key,
      label: `${item.borrowerName} · ${item.code || item.originId} · 可核销上限 ${formatLoanLedgerYuan(item.availableForWriteOffYuan)}`,
      origin: item
    });
  }
  if (detail.value) {
    const currentKey = originKeyOf(
      detail.value.originKind,
      detail.value.outboundLoanId,
      detail.value.outboundLoanDisbursementId
    );
    if (!map.has(currentKey)) {
      map.set(currentKey, {
        value: currentKey,
        label: `${detail.value.borrowerName} · ${detail.value.outboundLoanDisbursementCode || detail.value.outboundLoanCode}（当前草稿来源）`,
        origin: null
      });
    }
  }
  return [...map.values()];
});

const selectedDraftOrigin = computed(() =>
  originSelectOptions.value.find((opt) => opt.value === draftForm.originSelectionKey)?.origin ?? null
);

const backTarget = computed(() =>
  detail.value?.canViewBorrowerLedger === false ? "/审批中心" : "/借款总台账"
);
const backLabel = computed(() =>
  detail.value?.canViewBorrowerLedger === false ? "返回审批中心" : "返回借款总台账"
);

const sourceLoanPath = computed(() => {
  if (!detail.value) return "";
  const id = encodeURIComponent(detail.value.outboundLoanId);
  return detail.value.originKind === "backfill_loan"
    ? `/借款总台账/补录已出借/${id}`
    : `/借款总台账/对外出借/${id}`;
});

const statusTheme = computed<"default" | "primary" | "success" | "warning" | "danger">(() => {
  const s = detail.value?.status;
  if (s === "approved") return "success";
  if (s === "draft") return "primary";
  if (s === "approval_pending") return "warning";
  if (s === "rejected") return "danger";
  return "default";
});

const lossAttributionTitle = computed(() => {
  const scope = detail.value?.lossAttributionScope;
  if (scope === "project_and_company_subledger") return "项目经营成本（坏账损失）+ 原出款公司分账";
  if (scope === "project_consolidated_only") return "项目合并经营成本（坏账损失）";
  return "公司日常 / 坏账损失（不计入项目成本）";
});

const lossAttributionMessage = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.lossAttributionScope === "project_and_company_subledger") {
    return `原出借关联项目「${row.projectName || "所属项目"}」且由「${row.sourceCompanyEntityName || "我方公司"}」对公户出款：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，并将损失计入该项目经营成本与该公司分账。日后如追回款项请单独登记为「营业外收入」。`;
  }
  if (row.lossAttributionScope === "project_consolidated_only") {
    return `原出借关联项目「${row.projectName || "所属项目"}」且由「${row.fundingChannelLabel}」出款：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，并将损失计入该项目合并经营成本（不强挂单一公司分账）。日后如追回款项请单独登记为「营业外收入」。`;
  }
  return "原出借未关联具体项目：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，损失归集至「公司日常 / 坏账损失」统计，绝不污染任何项目成本。日后如追回款项请单独登记为「营业外收入」。";
});

const approvalRefreshKey = computed(() => {
  const row = detail.value;
  if (!row) return "";
  const dutiesSig = (row.approvalDuties ?? [])
    .map((duty) => `${duty.nodeIndex}:${duty.requiresSelfPassword ? 1 : 0}`)
    .join(",");
  return `${row.id}:${row.approvalInstanceId ?? ""}:${row.status}:${row.canApprove ? 1 : 0}:${row.canWithdraw ? 1 : 0}:${dutiesSig}:${row.approvalLogs?.length ?? 0}`;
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
    lossAttributionTitle.value,
    `原出款渠道：${row.fundingChannelLabel}`,
    row.status === "approved"
      ? (row.operatingFactId ? "已过账项目坏账损失事实" : "已归集公司日常坏账损失")
      : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "关联项目", value: row.projectName || "公司层面出借（未挂项目）" },
    { label: "借款人", value: `${row.borrowerName}（${borrowerKindLabel(row.borrowerKind)}）` },
    ...(row.sourceCompanyEntityName ? [{ label: "原出款公司", value: row.sourceCompanyEntityName }] : []),
    { label: "原出借单", value: row.outboundLoanCode },
    { label: "发起人", value: row.requestedBy?.name || "—" }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    {
      label: row.status === "approved" ? "已核销坏账金额" : "拟核销坏账金额",
      value: row.amountYuan,
      isHero: true,
      tone: "risk"
    },
    { label: "损失归属", value: lossAttributionTitle.value }
  ];
});

const headerCurrentNode = computed(() => {
  const status = detail.value?.status;
  if (status === "approval_pending") return "坏账核销审批中";
  if (status === "draft") return "草稿待提交";
  if (status === "approved") return "已终审生效";
  if (status === "rejected") return "已驳回";
  return detail.value?.statusLabel || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "approval_pending") return "等待审批链全部通过并留存手写签名";
  if (status === "draft") return "核对核销来源与佐证材料后重新提交或放弃";
  if (status === "approved") return "已扣减待还本金并按口径归集坏账损失";
  return "历史记录已保留完整留痕";
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

function formatRole(roleKey: string | null | undefined): string {
  return formatOutboundLoanRoleLabel(roleKey);
}

function formatAction(action: string): string {
  if (action === "approve") return "同意通过";
  if (action === "return_to_applicant") return "退回修改";
  if (action === "returned") return "已退回";
  if (action === "reject") return "驳回";
  if (action === "withdraw") return "撤回";
  if (action === "remind") return "催办提醒";
  if (action === "transfer") return "转办";
  if (action === "delegate") return "委托代办";
  return formatLedgerStatusToken(action, "审批操作");
}

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadWriteOffEvidence = computed(() => {
  const row = detail.value;
  if (!row) return false;
  const roles = [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])];
  if (roles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role))) return true;
  if (auth.user?.id && row.requestedByUserId === auth.user.id) return true;
  return Boolean(row.projectId && (auth.user?.roleKeys ?? []).includes("project_manager"));
});

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadWriteOffEvidence.value;
  return [
    {
      id: `outbound-loan-wo-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该佐证材料",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    }
  ];
});

async function downloadFile(file: OutboundLoanPrivateFile) {
  actionError.value = "";
  try {
    await downloadOutboundLoanFileWithCapability(file.id, {
      downloadReason: `坏账核销单 ${detail.value?.code ?? ""} 佐证材料下载`
    });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "佐证材料下载失败");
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
    const loaded = await fetchOutboundLoanWriteOffDetail(targetId);
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    detail.value = loaded;
    if (loaded.status === "draft" && loaded.canEditDraft) {
      syncDraftFormFromDetail(loaded);
      const opts = await fetchOutboundLoanWriteOffOptions().catch(() => ({ eligibleOrigins: [] }));
      if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
      eligibleOrigins.value = opts.eligibleOrigins;
    } else {
      eligibleOrigins.value = [];
    }
  } catch (failure) {
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    loadError.value = formatUnknownApiError(failure, "读取坏账核销详情失败");
  } finally {
    if (requestSeq === loadRequestSeq) {
      loading.value = false;
    }
  }
}

async function onDraftEvidenceFilesChange(files: UploadFile[]) {
  draftStagedFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  draftUploading.value = true;
  draftError.value = "";
  try {
    draftEvidenceFile.value = await uploadWriteOffDraftEvidenceWithCapability(
      detail.value!.id,
      raw,
      crypto.randomUUID()
    );
    toastSuccess(`已上传佐证材料：${draftEvidenceFile.value.originalName}`);
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "坏账核销佐证材料上传失败");
  } finally {
    if (requestKey) await draftEvidencePickerRef.value?.removeConfirmed([requestKey]);
    draftUploading.value = false;
  }
}

function buildValidatedDraftPayload() {
  if (!detail.value) return null;
  let normalizedAmount = "";
  try {
    normalizedAmount = normalizeBusinessAmount(draftForm.amountYuan.trim()) ?? "";
  } catch {
    normalizedAmount = "";
  }
  if (!normalizedAmount || normalizedAmount === "0.0000") {
    draftError.value = "请填写大于 0 的拟核销金额（最多保留四位小数）";
    return null;
  }
  if (!draftForm.reason.trim()) {
    draftError.value = "请填写坏账核销原因";
    return null;
  }
  const [originKindPart, outboundLoanIdPart, disbIdPart] = draftForm.originSelectionKey.split(":");
  const originKind = (originKindPart || detail.value.originKind) as OutboundLoanOriginKind;
  const outboundLoanId = outboundLoanIdPart || detail.value.outboundLoanId;
  const outboundLoanDisbursementId =
    originKind === "approved_disbursement"
      ? (disbIdPart || detail.value.outboundLoanDisbursementId)
      : null;

  return {
    outboundLoanId,
    originKind,
    outboundLoanDisbursementId,
    amountYuan: normalizedAmount,
    reason: draftForm.reason.trim(),
    note: draftForm.note.trim() || null,
    evidenceFileId: draftEvidenceFile.value?.id ?? null
  };
}

async function saveDraft() {
  if (!detail.value || !detail.value.canEditDraft) return;
  draftError.value = "";
  const payload = buildValidatedDraftPayload();
  if (!payload) return;
  draftBusy.value = true;
  try {
    const updated = await updateWriteOffDraftWithCapability(detail.value.id, payload);
    detail.value = updated;
    syncDraftFormFromDetail(updated);
    toastSuccess("坏账核销草稿已保存");
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "保存坏账核销草稿失败");
  } finally {
    draftBusy.value = false;
  }
}

async function resubmitDraft() {
  if (!detail.value || !detail.value.canResubmit) return;
  draftError.value = "";
  const payload = buildValidatedDraftPayload();
  if (!payload) return;
  draftBusy.value = true;
  try {
    const updated = await resubmitWriteOffWithCapability(detail.value.id, payload);
    detail.value = updated;
    toastSuccess(`坏账核销申请 ${updated.code} 已重新提交多人审批`);
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "重新提交坏账核销审批失败");
  } finally {
    draftBusy.value = false;
  }
}

async function confirmAbandonDraft() {
  if (!detail.value || !detail.value.canAbandon) return;
  draftBusy.value = true;
  draftError.value = "";
  try {
    const abandonPayload = abandonReason.value.trim()
      ? { reason: abandonReason.value.trim() }
      : {};
    const updated = await abandonWriteOffWithCapability(detail.value.id, abandonPayload);
    detail.value = updated;
    abandonDialogVisible.value = false;
    abandonReason.value = "";
    toastSuccess(`已放弃坏账核销草稿 ${updated.code}`);
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "放弃坏账核销草稿失败");
  } finally {
    draftBusy.value = false;
  }
}

async function uploadWriteOffDraftEvidenceWithCapability(
  id: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权上传坏账核销佐证材料");
  return uploadOutboundLoanWriteOffEvidenceFile(file, idempotencyKey);
}

async function updateWriteOffDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateOutboundLoanWriteOffDraft>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权编辑坏账核销草稿");
  return updateOutboundLoanWriteOffDraft(id, payload);
}

async function resubmitWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof resubmitOutboundLoanWriteOff>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交坏账核销申请");
  return resubmitOutboundLoanWriteOff(id, payload);
}

async function abandonWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof abandonOutboundLoanWriteOff>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canAbandon;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃坏账核销草稿");
  return abandonOutboundLoanWriteOff(id, payload);
}

async function approveOrRejectWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanWriteOffApproval>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canApprove;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权执行坏账核销审批动作");
  return actOutboundLoanWriteOffApproval(id, payload);
}

async function withdrawWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanWriteOffApproval>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回坏账核销申请");
  return actOutboundLoanWriteOffApproval(id, payload);
}

async function handleApprovalSubmit(payload: OutboundLoanApprovalSubmitPayload) {
  if (!detail.value) return;
  approvalBusy.value = true;
  clearApprovalError();
  try {
    const actionPayload = {
      action: payload.action,
      ...(payload.reason ? { reason: payload.reason } : {}),
      ...(payload.nodeIndex !== undefined ? { nodeIndex: payload.nodeIndex } : {}),
      ...(payload.confirmationPassword
        ? { confirmationPassword: payload.confirmationPassword }
        : {})
    };
    const updated =
      payload.action === "withdraw"
        ? await withdrawWriteOffWithCapability(detail.value.id, actionPayload)
        : await approveOrRejectWriteOffWithCapability(detail.value.id, actionPayload);
    detail.value = updated;
    approvalPanelRef.value?.completeDecision("succeeded");
    if (updated.status === "draft" && updated.canEditDraft) {
      syncDraftFormFromDetail(updated);
      const opts = await fetchOutboundLoanWriteOffOptions().catch(() => ({ eligibleOrigins: [] }));
      eligibleOrigins.value = opts.eligibleOrigins;
    }
    toastSuccess(
      payload.action === "approve"
        ? "坏账核销审批已通过并留存本人手写签名"
        : payload.action === "return_to_previous"
          ? "已退回上一审批节点重新审核"
          : payload.action === "reject"
            ? "已驳回该坏账核销申请"
            : "已撤回该坏账核销申请，单据已退回草稿状态并释放核销占额"
    );
    if (payload.action !== "withdraw" && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: payload.action,
          businessType: "outbound_loan_write_off",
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
        businessType: "outbound_loan_write_off",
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
    approvalError.value = formatUnknownApiError(failure, "坏账核销审批执行失败");
  } finally {
    approvalBusy.value = false;
  }
}

function resetTransientState() {
  loadRequestSeq += 1;
  detail.value = null;
  eligibleOrigins.value = [];
  loadError.value = "";
  actionError.value = "";
  clearApprovalError();
  approvalPanelRef.value?.reset();
  draftError.value = "";
  abandonDialogVisible.value = false;
  abandonReason.value = "";
  draftStagedFiles.value = [];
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
    title="对外出借坏账核销详情"
    subtitle="核对坏账核销原因、原出借与损失归属说明、多人审批进度与手写签名签批留痕。"
    :business-code="detail?.code"
    :back-to="backTarget"
    :back-label="backLabel"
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
      class="outbound-loan-write-off-detail"
    >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`对外出借坏账核销 · ${detail.borrowerName}`"
        :status="detail.statusLabel"
        :status-tone="statusTheme"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.reason"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.requestedBy?.name || '经办人'"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        :back-to="backTarget"
        :back-label="backLabel"
      >
        <template #actions>
          <ApprovalDocumentDownload
            business-type="outbound_loan_write_off"
            :business-id="detail.id"
            :approval-instance-id="detail.approvalInstanceId"
            :refresh-key="approvalRefreshKey"
          />
          <JgBusinessRecordLink
            v-if="sourceLoanPath"
            :to="sourceLoanPath"
            appearance="button-outline"
            size="small"
            label="查看原出借单"
            :new-tab="true"
          />
          <JgBusinessRecordLink
            v-if="detail.canViewBorrowerLedger"
            :to="{ path: '/借款总台账', query: { tab: 'outbound', counterpartyKey: detail.counterpartyKey } }"
            appearance="button-outline"
            size="small"
            label="查看借款人台账"
          />
        </template>
      </JgDetailHeader>

      <t-card :bordered="true">
        <t-alert
          theme="warning"
          :title="`损失归属口径：${lossAttributionTitle}`"
          :message="lossAttributionMessage"
          class="outbound-loan-write-off-detail__alert"
        />

        <dl class="outbound-loan-write-off-detail__kv">
          <div>
            <dt>借款人</dt>
            <dd>{{ detail.borrowerName }}（{{ borrowerKindLabel(detail.borrowerKind) }}）</dd>
          </div>
          <div>
            <dt>拟核销 / 已核销金额</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.amountYuan) }}
            </dd>
          </div>
          <div>
            <dt>原出借单号 / 来源</dt>
            <dd class="jg-mono-code">
              {{ detail.outboundLoanCode }}
              <span v-if="detail.outboundLoanDisbursementCode">
                · 放款 {{ detail.outboundLoanDisbursementCode }}
              </span>
              <span v-else-if="detail.originKind === 'backfill_loan'">
                · 补录已出借
              </span>
            </dd>
          </div>
          <div>
            <dt>关联项目</dt>
            <dd>{{ detail.projectName || "公司层面出借（未挂项目）" }}</dd>
          </div>
          <div v-if="detail.sourceCompanyEntityName">
            <dt>原出款公司</dt>
            <dd>{{ detail.sourceCompanyEntityName }}</dd>
          </div>
          <div>
            <dt>发起人 / 发起时间</dt>
            <dd>{{ detail.requestedBy?.name || "—" }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div v-if="detail.approvedAt">
            <dt>终审通过时间</dt>
            <dd>{{ detail.approvedBy?.name || "—" }} · {{ formatTime(detail.approvedAt) }}</dd>
          </div>
          <div class="outbound-loan-write-off-detail__kv-wide">
            <dt>坏账核销原因</dt>
            <dd>{{ detail.reason }}</dd>
          </div>
          <div
            v-if="detail.note"
            class="outbound-loan-write-off-detail__kv-wide"
          >
            <dt>补充说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="坏账核销佐证材料"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="坏账核销佐证材料在线预览"
          download-reason="坏账核销佐证材料下载"
          empty-message="未上传佐证附件"
        />
      </t-card>

      <t-card
        v-if="detail.status === 'draft' && (detail.canEditDraft || detail.canAbandon)"
        title="草稿编辑与重新提交"
        :bordered="true"
      >
        <div class="outbound-loan-write-off-detail__draft">
          <t-alert
            theme="info"
            message="当前坏账核销申请处于草稿状态（不占用可核销本金额度）。您可修改核销来源、金额、原因及佐证材料后保存草稿、重新提交新一轮审批，或放弃本申请。"
          />
          <t-alert
            v-if="draftError"
            theme="error"
            :message="draftError"
          />
          <template v-if="detail.canEditDraft">
            <div class="outbound-loan-write-off-detail__field">
              <label class="outbound-loan-write-off-detail__label">原出借核销来源</label>
              <t-select
                v-model="draftForm.originSelectionKey"
                :options="originSelectOptions.map((item) => ({ value: item.value, label: item.label }))"
                filterable
                :disabled="draftBusy"
              />
              <span
                v-if="selectedDraftOrigin"
                class="outbound-loan-write-off-detail__hint"
              >
                当前来源可核销上限：{{ formatLoanLedgerYuan(selectedDraftOrigin.availableForWriteOffYuan) }} · 借款人净待还本金：{{ formatLoanLedgerYuan(selectedDraftOrigin.borrowerNetRemainingPrincipalYuan) }}
              </span>
            </div>
            <div class="outbound-loan-write-off-detail__field">
              <label class="outbound-loan-write-off-detail__label">拟核销金额（元，必填）</label>
              <JgMoneyInput
                v-model="draftForm.amountYuan"
                unit="yuan"
                :max-decimals="4"
                required
                placeholder="例如 5000.00"
                :disabled="draftBusy"
                aria-label="拟核销金额（元）"
              />
            </div>
            <div class="outbound-loan-write-off-detail__field">
              <label class="outbound-loan-write-off-detail__label">坏账核销原因（必填）</label>
              <t-textarea
                v-model="draftForm.reason"
                :autosize="{ minRows: 2, maxRows: 4 }"
                placeholder="请写明借款人失联、破产清算或追偿无果等坏账原因"
                :disabled="draftBusy"
              />
            </div>
            <div class="outbound-loan-write-off-detail__field">
              <label class="outbound-loan-write-off-detail__label">补充说明（选填）</label>
              <t-textarea
                v-model="draftForm.note"
                :autosize="{ minRows: 2, maxRows: 4 }"
                placeholder="可补充催收记录、协议文号等备注"
                :disabled="draftBusy"
              />
            </div>
            <div class="outbound-loan-write-off-detail__field">
              <label class="outbound-loan-write-off-detail__label">佐证材料（选填）</label>
              <DurableFilePicker
                ref="draftEvidencePickerRef"
                :model-value="draftStagedFiles"
                :owner="auth.user?.id || 'outbound-loan-write-off-draft'"
                :scope="draftEvidenceScope"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                :limit-bytes="20 * 1024 * 1024"
                :disabled="draftUploading || draftBusy"
                :run-mutation="runDraftAttachmentMutation"
                @update:model-value="onDraftEvidenceFilesChange"
              />
              <div
                v-if="draftEvidenceFile"
                class="outbound-loan-write-off-detail__actions"
              >
                <span>已关联附件：{{ draftEvidenceFile.originalName }}</span>
                <t-button
                  variant="text"
                  theme="danger"
                  size="small"
                  :disabled="draftBusy"
                  @click="draftEvidenceFile = null"
                >
                  移除附件
                </t-button>
              </div>
            </div>
          </template>
          <div class="outbound-loan-write-off-detail__actions">
            <t-button
              v-if="detail.canEditDraft"
              variant="outline"
              :loading="draftBusy"
              :disabled="draftUploading"
              @click="saveDraft"
            >
              保存草稿
            </t-button>
            <t-button
              v-if="detail.canResubmit"
              theme="primary"
              :loading="draftBusy"
              :disabled="draftUploading"
              @click="resubmitDraft"
            >
              保存并重新提交审批
            </t-button>
            <t-button
              v-if="detail.canAbandon"
              theme="danger"
              variant="outline"
              :disabled="draftBusy"
              @click="abandonReason = ''; draftError = ''; abandonDialogVisible = true"
            >
              放弃申请
            </t-button>
          </div>
        </div>
      </t-card>

      <div
        ref="approvalSectionRef"
        id="outbound-loan-write-off-approval-section"
        class="outbound-loan-write-off-detail__approval-anchor"
      >
        <OutboundLoanApprovalPanel
          ref="approvalPanelRef"
          :key="detail.id"
          business-type="outbound_loan_write_off"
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

      <t-card
        v-if="detail.approvalLogs.length > 0"
        title="审批签批留痕记录"
        :bordered="true"
      >
        <ul class="outbound-loan-write-off-detail__logs">
          <li
            v-for="log in detail.approvalLogs"
            :key="log.id"
            class="outbound-loan-write-off-detail__log-item"
          >
            <div class="outbound-loan-write-off-detail__log-head">
              <strong>{{ formatAction(log.action) }}</strong>
              <JgStatusTag
                :label="formatRole(log.approvedRoleKey)"
                tone="default"
                size="small"
              />
              <span class="outbound-loan-write-off-detail__hint">{{ formatTime(log.createdAt) }}</span>
            </div>
            <p
              v-if="log.comment"
              class="outbound-loan-write-off-detail__log-comment"
            >
              {{ log.comment }}
            </p>
          </li>
        </ul>
      </t-card>
    </div>

    <t-dialog
      attach="body"
      v-model:visible="abandonDialogVisible"
      header="确认放弃坏账核销草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: draftBusy }"
      :close-on-esc-keydown="!draftBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="confirmAbandonDraft"
      @closed="() => { if (!abandonDialogVisible) { abandonReason = ''; draftError = ''; } }"
    >
      <div class="outbound-loan-write-off-detail__draft">
        <t-alert
          v-if="draftError"
          theme="error"
          :message="draftError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="abandonReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填）"
        />
      </div>
    </t-dialog>

    <JgMobileStickyActionBar
      :visible="showMobileApprovalStickyBar"
      :hidden-by-target="approvalSectionInView"
      :summary-label="detail ? `坏账核销审批 · ${formatLoanLedgerYuan(detail.amountYuan)}` : '坏账核销审批'"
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

.outbound-loan-write-off-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-write-off-detail__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__alert {
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-write-off-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}

.outbound-loan-write-off-detail__kv-wide {
  grid-column: 1 / -1;
}

.outbound-loan-write-off-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.outbound-loan-write-off-detail__kv dd {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.outbound-loan-write-off-detail__logs {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__log-item {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.outbound-loan-write-off-detail__log-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__log-comment {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-write-off-detail__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-write-off-detail__draft {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-write-off-detail__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.outbound-loan-write-off-detail__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}
</style>
