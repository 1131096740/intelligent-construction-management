<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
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
import { formatUnknownApiError } from "../../api/error-message";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../lib/duty-sms-status";
import { formatBeijingDate } from "../../lib/date-display";
import { centsTextToYuanText } from "../../lib/money";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { normalizeExternalContractDetail } from "./external-contract-detail.normalize";

const route = useRoute();
const router = useRouter();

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
const errorText = ref("");

// Review dialog state
const selectedDutyNodeIndex = ref<number | undefined>(undefined);
const reviewComment = ref("");
const ownerRiskConfirmed = ref(false);
const selfReviewReason = ref("");
const reviewPassword = ref("");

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
const rejectDialogVisible = ref(false);
const rejectDialogError = ref("");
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

watch(selectedDutyNodeIndex, () => {
  ownerRiskConfirmed.value = false;
});

const statusLabel = computed(() =>
  detail.value ? (EXTERNAL_CONTRACT_STATUS_LABELS[detail.value.status] ?? detail.value.status) : ""
);

const statusTheme = computed(() => {
  const s = detail.value?.status;
  if (s === "effective") return "success";
  if (s === "rejected" || s === "abandoned") return "danger";
  if (s === "returned_for_revision") return "warning";
  return "primary";
});

const typeBadgeText = computed(() =>
  detail.value?.applicationType === "outside"
    ? "表外合同（施工企业与下游签约）"
    : "对上合同（施工企业与我方公司签约）"
);

const currentStepIndex = computed(() => {
  const s = detail.value?.status;
  if (!s) return 0;
  if (s === "draft" || s === "returned_for_revision") return 0;
  if (s === "in_approval" || s === "rejected" || s === "abandoned") return 1;
  if (detail.value?.applicationType === "upward") {
    if (s === "approved_pending_seal") return 2;
    if (s === "seal_approved_pending_archive" || s === "pending_archive_confirm") return 3;
    return 4;
  }
  if (s === "seal_approved_pending_archive" || s === "pending_archive_confirm") return 2;
  return 3;
});

async function loadDetail() {
  if (!applicationId.value) return;
  loading.value = true;
  errorText.value = "";
  try {
    const res = await getExternalContractApplicationDetail(applicationId.value);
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
    errorText.value = formatUnknownApiError(err, "加载合同审批申请详情失败");
  } finally {
    loading.value = false;
  }
}

const downloadingFileId = ref<string | null>(null);
const downloadingApprovalPdf = ref(false);

async function handleDownloadFile(fileId: string, originalName: string) {
  if (downloadingFileId.value !== null) return;
  downloadingFileId.value = fileId;
  try {
    const capability = await getPrivateFileDownloadTicketCapability(fileId);
    if (!capability.availableActions.includes("create_private_file_download_ticket")) {
      throw new Error("当前账号无权下载该合同文件");
    }
    await downloadPrivateFileByTicket(fileId, {
      downloadReason: `查阅合同资料 ${originalName}`
    });
  } catch (err) {
    toastError(formatUnknownApiError(err, "下载文件失败"));
  } finally {
    downloadingFileId.value = null;
  }
}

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

async function handleReview(decision: "approve" | "return_to_applicant" | "reject") {
  if (!detail.value) return;
  if (decision !== "approve" && !reviewComment.value.trim()) {
    toastWarning("退回或驳回时请填写审批意见");
    return;
  }
  if (
    decision === "approve" &&
    requiresOwnerRiskConfirmation.value &&
    !ownerRiskConfirmed.value
  ) {
    toastWarning("请先勾选确认业主主合同风险提示后再同意终审");
    return;
  }
  busy.value = true;
  try {
    await reviewExternalContractApplication(detail.value.id, {
      decision,
      comment: reviewComment.value.trim() || undefined,
      ownerContractRiskConfirmed: requiresOwnerRiskConfirmation.value
        ? ownerRiskConfirmed.value || undefined
        : undefined,
      selfReviewReason: isSelectedDutySelfReview.value
        ? selfReviewReason.value.trim() || undefined
        : undefined,
      confirmationPassword: isSelectedDutySelfReview.value
        ? reviewPassword.value || undefined
        : undefined,
      expectedNodeIndex: expectedReviewNodeIndex.value
    });
    toastSuccess(
      decision === "approve" ? "审批已通过" : decision === "return_to_applicant" ? "已退回经办人修改" : "已驳回申请"
    );
    reviewComment.value = "";
    selfReviewReason.value = "";
    reviewPassword.value = "";
    ownerRiskConfirmed.value = false;
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "审批处理失败"));
  } finally {
    busy.value = false;
  }
}

const contractAmountDisplay = computed(() => {
  if (!detail.value) return "—";
  return detail.value.amountNature === "uncapped" || !detail.value.amountCents
    ? "无固定总价（按实结算）"
    : `¥${centsTextToYuanText(detail.value.amountCents)}`;
});

const baseContractFacts = computed<SensitiveActionFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "合同名称", value: detail.value.contractName },
    { label: "审批单号", value: detail.value.paperContractNumber || detail.value.applicationCode },
    { label: "所属项目", value: detail.value.project.name },
    { label: "合同金额", value: contractAmountDisplay.value, emphasis: true }
  ];
});

const rejectConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const facts = [...baseContractFacts.value];
  if (selectedDuty.value) {
    facts.push({ label: "办理岗位", value: selectedDuty.value.name });
  }
  if (reviewComment.value.trim()) {
    facts.push({ label: "审批意见", value: reviewComment.value.trim() });
  }
  return facts;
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

function openRejectDialog() {
  if (!detail.value || busy.value) return;
  rejectDialogError.value = "";
  rejectDialogVisible.value = true;
}

async function confirmReject(values: { reason: string }) {
  if (!detail.value || busy.value) return;
  const comment = values.reason.trim() || reviewComment.value.trim();
  if (!comment) {
    rejectDialogError.value = "驳回终止时请填写明确原因";
    return;
  }
  busy.value = true;
  rejectDialogError.value = "";
  try {
    await reviewExternalContractApplication(detail.value.id, {
      decision: "reject",
      comment,
      selfReviewReason: isSelectedDutySelfReview.value
        ? selfReviewReason.value.trim() || undefined
        : undefined,
      confirmationPassword: isSelectedDutySelfReview.value
        ? reviewPassword.value || undefined
        : undefined,
      expectedNodeIndex: expectedReviewNodeIndex.value
    });
    rejectDialogVisible.value = false;
    toastSuccess("已驳回申请");
    reviewComment.value = "";
    selfReviewReason.value = "";
    reviewPassword.value = "";
    ownerRiskConfirmed.value = false;
    await loadDetail();
  } catch (err) {
    rejectDialogError.value = formatUnknownApiError(err, "驳回终止失败");
  } finally {
    busy.value = false;
  }
}

async function handleWithdraw() {
  if (!detail.value || busy.value) return;
  busy.value = true;
  try {
    await withdrawExternalContractApplication(detail.value.id, "经办人主动撤回修改");
    toastSuccess("已撤回审批，可修改后重新送审");
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "撤回审批失败"));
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
    toastSuccess("申请已作废放弃");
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
    await confirmExternalContractSeal(detail.value.id, {
      confirmationPassword: sealPassword.value,
      sealComment: sealComment.value.trim() || undefined
    });
    sealDialogVisible.value = false;
    sealPassword.value = "";
    sealComment.value = "";
    toastSuccess("已确认我方用章完成，可通知经办人上传双方签章归档原件");
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "确认用章失败"));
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
  uploadingSigned.value = true;
  try {
    for (const file of rawFiles) {
      const uploaded = await uploadExternalContractApplicationFile(file);
      signedUploadedFiles.value.push({
        id: uploaded.id,
        originalName: uploaded.originalName,
        sizeBytes: uploaded.sizeBytes
      });
    }
    toastSuccess(`已上传 ${rawFiles.length} 份双方签章扫描件`);
  } catch (err) {
    toastError(formatUnknownApiError(err, "上传双方签章扫描件失败"));
  } finally {
    uploadingSigned.value = false;
  }
}

async function handleSubmitSignedArchive() {
  if (!detail.value || busy.value) return;
  if (!signedUploadedFiles.value.length) {
    toastWarning("请至少上传 1 份双方签章原件扫描件");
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
    await uploadExternalContractSignedArchive(detail.value.id, {
      signedAt: signedAt.value,
      paperContractNumber: archivePaperNumber.value.trim() || undefined,
      signedFileIds: signedUploadedFiles.value.map((f) => f.id),
      confirmImmediately: true,
      confirmationPassword: values.password,
      selfConfirmReason: archiveSelfConfirmReason.value.trim() || undefined
    });
    directArchiveDialogVisible.value = false;
    archiveSelfConfirmReason.value = "";
    toastSuccess("已归档生效并写入合同台账");
    await loadDetail();
  } catch (err) {
    directArchiveDialogError.value = formatUnknownApiError(err, "提交双方签章归档失败");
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
    await confirmExternalContractArchive(detail.value.id, {
      confirmationPassword: confirmArchivePassword.value,
      selfConfirmReason: confirmArchiveSelfReason.value.trim() || undefined,
      paperContractNumber: confirmArchivePaperNumber.value.trim() || undefined
    });
    archiveConfirmVisible.value = false;
    confirmArchivePassword.value = "";
    confirmArchiveSelfReason.value = "";
    toastSuccess("归档已确认生效，合同已正式进入台账");
    await loadDetail();
  } catch (err) {
    toastError(formatUnknownApiError(err, "确认归档生效失败"));
  } finally {
    busy.value = false;
  }
}

watch(applicationId, () => {
  void loadDetail();
});

onMounted(() => {
  void loadDetail();
});
</script>

<template>
  <section class="ext-detail-page">
    <t-alert v-if="errorText" theme="error" :message="errorText" />

    <t-card v-if="detail" :bordered="true">
      <div class="ext-detail-header">
        <div>
          <t-space align="center">
            <h2 class="ext-detail-title">{{ detail.contractName }}</h2>
            <t-tag :theme="detail.applicationType === 'outside' ? 'warning' : 'primary'" variant="light">
              {{ typeBadgeText }}
            </t-tag>
            <t-tag :theme="statusTheme" variant="light-outline">{{ statusLabel }}</t-tag>
            <t-tag theme="default" variant="outline">新签审批</t-tag>
          </t-space>
          <p class="ext-detail-meta">
            审批单号：{{ detail.applicationCode }}
            <span v-if="detail.paperContractNumber"> · 纸面合同号：{{ detail.paperContractNumber }}</span>
            · 项目：{{ detail.project.name }}（{{ detail.project.code }}）
            · 经办人：{{ detail.applicantName }}
          </p>
        </div>

        <t-space>
          <t-button
            v-if="detail.availableActions.includes('edit')"
            variant="outline"
            @click="router.push(`/合同工作台/表外对上新建?editId=${encodeURIComponent(detail.id)}`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="detail.availableActions.includes('submit')"
            theme="primary"
            :loading="busy"
            @click="handleSubmit"
          >
            提交审批
          </t-button>
          <t-popconfirm
            v-if="detail.availableActions.includes('withdraw')"
            content="确认撤回当前审批？撤回后可修改内容并重新提交审批。"
            theme="warning"
            @confirm="handleWithdraw"
          >
            <t-button
              theme="warning"
              variant="outline"
              :loading="busy"
            >
              撤回修改
            </t-button>
          </t-popconfirm>
          <t-button
            v-if="detail.availableActions.includes('abandon')"
            theme="danger"
            variant="outline"
            :loading="busy"
            @click="openAbandonDialog"
          >
            放弃申请
          </t-button>
          <t-button
            v-if="detail.approvalInstance?.status === 'approved'"
            variant="outline"
            :loading="downloadingApprovalPdf"
            :disabled="busy"
            @click="handleDownloadApprovalPdf"
          >
            下载审批单 PDF
          </t-button>
          <t-button variant="outline" @click="router.push('/合同工作台')">返回合同工作台</t-button>
        </t-space>
      </div>

      <t-steps :current="currentStepIndex" readonly class="ext-steps">
        <t-step-item title="起草与上传文档" />
        <t-step-item title="我方审批链审批" />
        <t-step-item
          v-if="detail.applicationType === 'upward'"
          title="综合部线下用章确认"
        />
        <t-step-item title="双方签章归档确认" />
        <t-step-item title="正式生效入账" />
      </t-steps>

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

      <t-descriptions :column="2" bordered class="ext-section">
        <t-descriptions-item label="甲方（施工企业）">{{ detail.affiliateNameSnapshot }}</t-descriptions-item>
        <t-descriptions-item
          :label="detail.applicationType === 'upward' ? '乙方（我方参与公司）' : '乙方（下游合作单位）'"
        >
          {{ detail.counterpartyName }}
        </t-descriptions-item>
        <t-descriptions-item label="合同类型">
          {{ EXTERNAL_CONTRACT_TYPE_LABELS[detail.contractTypeKey] ?? detail.contractTypeKey }}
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
        <t-descriptions-item label="主要内容摘要" :span="2">
          {{ detail.summary }}
        </t-descriptions-item>
        <t-descriptions-item v-if="detail.paymentTermsSummary" label="付款及结算条款" :span="2">
          {{ detail.paymentTermsSummary }}
        </t-descriptions-item>
        <t-descriptions-item v-if="detail.advanceAllowed" label="合同预付款约定" :span="2">
          上限 {{ detail.advanceLimitCents ? `${centsTextToYuanText(detail.advanceLimitCents)} 元` : "—" }} ·
          {{ detail.advanceTermsSummary }}
        </t-descriptions-item>
      </t-descriptions>

      <div class="ext-section">
        <h3 class="ext-block-title">待审合同草稿文档（{{ detail.draftFiles.length }} 份）</h3>
        <div v-if="detail.draftFiles.length" class="ext-file-list">
          <div v-for="file in detail.draftFiles" :key="file.id" class="ext-file-row">
            <span>{{ file.originalName }}（{{ Math.max(1, Math.round(file.sizeBytes / 1024)) }} KB）</span>
            <t-button
              size="small"
              variant="text"
              theme="primary"
              :loading="downloadingFileId === file.fileId"
              :disabled="downloadingFileId !== null && downloadingFileId !== file.fileId"
              @click="handleDownloadFile(file.fileId, file.originalName)"
            >
              下载查阅
            </t-button>
          </div>
        </div>
        <t-empty v-else description="暂未上传待审草稿文档" />
      </div>

      <div v-if="detail.signedFiles.length" class="ext-section">
        <h3 class="ext-block-title">双方签章归档原件（{{ detail.signedFiles.length }} 份）</h3>
        <div class="ext-file-list">
          <div v-for="file in detail.signedFiles" :key="file.id" class="ext-file-row">
            <span>{{ file.originalName }}（{{ Math.max(1, Math.round(file.sizeBytes / 1024)) }} KB）</span>
            <t-button
              size="small"
              variant="text"
              theme="primary"
              :loading="downloadingFileId === file.fileId"
              :disabled="downloadingFileId !== null && downloadingFileId !== file.fileId"
              @click="handleDownloadFile(file.fileId, file.originalName)"
            >
              下载原件
            </t-button>
          </div>
        </div>
      </div>

      <!-- Visual approval progress flowchart -->
      <div class="ext-section">
        <ApprovalProgressPanel
          business-type="external_contract_application"
          :business-id="detail.id"
          :refresh-key="`${detail.id}:${detail.status}:${detail.approvalInstance?.id ?? ''}:${detail.approvalInstance?.actionLogs?.length ?? 0}`"
        />
      </div>

      <!-- Inline approval review panel -->
      <t-card
        v-if="detail.availableActions.includes('review')"
        :title="detail.reviewContext.isParallel ? '并签岗位审批处理' : '当前节点审批处理'"
        :bordered="true"
        class="ext-section"
      >
        <t-form label-align="top">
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
          <t-form-item v-else-if="pendingDuties.length === 1" label="当前办理岗位">
            <t-space align="center" size="small">
              <t-tag theme="primary" variant="light">{{ pendingDuties[0].name }}</t-tag>
              <t-tag v-if="detail.reviewContext.isParallel" theme="default" variant="outline">并签审批</t-tag>
            </t-space>
          </t-form-item>

          <t-form-item label="审批意见（退回/驳回必填）">
            <t-textarea v-model="reviewComment" placeholder="请填写审批意见" />
          </t-form-item>

          <t-form-item v-if="requiresOwnerRiskConfirmation">
            <t-checkbox v-model="ownerRiskConfirmed">
              我已知晓本项目业主主合同风险提示，仍同意通过本次表外合同终审
            </t-checkbox>
          </t-form-item>

          <div v-if="isSelectedDutySelfReview" class="ext-self-review-box">
            <t-alert
              theme="warning"
              message="当前账号为本单发起人，执行自审需填写自审原因并输入当前登录密码二次确认。"
              class="ext-mb"
            />
            <div class="ext-grid-2">
              <t-form-item label="自审原因" required-mark>
                <t-input v-model="selfReviewReason" placeholder="例如：合同部主管直接经办审核" />
              </t-form-item>
              <t-form-item label="当前登录密码" required-mark>
                <t-input v-model="reviewPassword" type="password" placeholder="请输入登录密码" />
              </t-form-item>
            </div>
          </div>

          <t-space class="ext-mt">
            <t-button theme="primary" :loading="busy" @click="handleReview('approve')">
              同意通过
            </t-button>
            <t-button theme="warning" variant="outline" :loading="busy" @click="handleReview('return_to_applicant')">
              退回申请人修改
            </t-button>
            <t-button theme="danger" variant="outline" :loading="busy" @click="openRejectDialog">
              驳回终止
            </t-button>
          </t-space>
        </t-form>
      </t-card>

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

      <!-- Upload mutually signed archive scan -->
      <t-card
        v-if="detail.availableActions.includes('upload_signed_archive')"
        title="上传双方签章合同原件扫描件"
        :bordered="true"
        class="ext-section"
      >
        <t-form label-align="top">
          <div class="ext-grid-2">
            <t-form-item label="实际签订日期" required-mark>
              <t-date-picker v-model="signedAt" value-type="YYYY-MM-DD" />
            </t-form-item>
            <t-form-item label="纸面合同编号（选填，留空则沿用审批单号）">
              <t-input v-model="archivePaperNumber" placeholder="例如：HT-2026-088" />
            </t-form-item>
          </div>

          <t-form-item label="双方签章扫描件（须独立上传，不能直接复用草稿文件）" required-mark>
            <t-upload
              v-model="pendingSignedUploads"
              theme="file-input"
              :auto-upload="false"
              multiple
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :disabled="uploadingSigned || busy"
              :placeholder="uploadingSigned ? '正在上传...' : '选择并上传双方签章原件扫描件'"
              @change="handleSignedFileChange"
            />
            <div v-if="signedUploadedFiles.length" class="ext-file-list ext-mt">
              <div v-for="file in signedUploadedFiles" :key="file.id" class="ext-file-row">
                <span>{{ file.originalName }}</span>
                <t-button
                  size="small"
                  variant="text"
                  theme="danger"
                  @click="signedUploadedFiles = signedUploadedFiles.filter((f) => f.id !== file.id)"
                >
                  移除
                </t-button>
              </div>
            </div>
          </t-form-item>

          <div
            v-if="
              detail.canDirectArchiveConfirm ||
              detail.availableActions.includes('confirm_archive') ||
              detail.applicantRoleKey === 'contract_director'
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

          <t-button theme="primary" :loading="busy" @click="handleSubmitSignedArchive">
            {{ confirmImmediately ? "上传并立即归档生效" : "提交双签原件等待主管确认" }}
          </t-button>
        </t-form>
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
    </t-card>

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
      v-model="rejectDialogVisible"
      title="确认驳回终止合同申请"
      description="驳回终止后本流程立即结束，申请人需重新发起新申请。请核对以下信息并说明驳回原因。"
      :facts="rejectConfirmFacts"
      confirm-text="确认驳回终止"
      confirm-theme="danger"
      :require-reason="!reviewComment.trim()"
      reason-label="驳回原因"
      :loading="busy"
      :error="rejectDialogError"
      @confirm="confirmReject"
      @cancel="rejectDialogError = ''"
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
      v-model:visible="sealDialogVisible"
      header="确认对上合同我方用章完成"
      :confirm-btn="{ content: '确认完成', loading: busy }"
      @confirm="handleConfirmSeal"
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
      v-model:visible="archiveConfirmVisible"
      header="确认双方签章原件归档生效"
      :confirm-btn="{ content: '确认归档生效', loading: busy }"
      @confirm="handleConfirmArchive"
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
  </section>
</template>

<style scoped>
.ext-detail-page {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
.ext-detail-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}
.ext-detail-title {
  margin: 0;
  font-size: 20px;
}
.ext-detail-meta {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}
.ext-steps {
  margin-top: var(--jg-space-lg);
}
.ext-section {
  margin-top: var(--jg-space-lg);
}
.ext-block-title {
  margin: 0 0 var(--jg-space-sm);
  font-size: 15px;
}
.ext-file-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}
.ext-file-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-panel);
  border-radius: 4px;
}
.ext-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}
.ext-self-review-box {
  margin-top: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  background: var(--jg-color-bg-panel);
  border-radius: 4px;
}
.ext-upload-trigger {
  display: inline-flex;
  align-items: center;
  padding: var(--jg-space-xs) var(--jg-space-md);
  border: 1px dashed var(--td-brand-color);
  border-radius: 4px;
  color: var(--td-brand-color);
  cursor: pointer;
}
.ext-file-input {
  display: none;
}
.ext-hint {
  margin: 0 0 var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
}
.ext-mt {
  margin-top: var(--jg-space-sm);
}
.ext-mb {
  margin-bottom: var(--jg-space-sm);
}
</style>
