<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelLoanBilateralOffset,
  confirmLoanBilateralOffset,
  fetchLoanBilateralOffsetDetail,
  returnLoanBilateralOffset,
  reverseLoanBilateralOffset,
  withdrawLoanBilateralOffset,
  type CancelLoanBilateralOffsetInput,
  type ConfirmLoanBilateralOffsetInput,
  type LoanBilateralOffsetDetail,
  type OutboundLoanPrivateFile,
  type ReturnLoanBilateralOffsetInput,
  type ReverseLoanBilateralOffsetInput,
  type WithdrawLoanBilateralOffsetInput
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import {
  borrowerKindLabel,
  formatLoanLedgerYuan,
  isPositiveYuan,
  subtractNonNegativeLoanLedgerYuan
} from "./loan-ledger.helpers";
import { buildFiveStateAuditTimeline } from "./components/LoanBilateralOffsetHelpers";

const route = useRoute();
const router = useRouter();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<LoanBilateralOffsetDetail | null>(null);

const confirmDialogVisible = ref(false);
const confirmForm = reactive({
  reviewNote: "",
  confirmationPassword: ""
});

const returnDialogVisible = ref(false);
const returnForm = reactive({ returnReason: "" });

const withdrawDialogVisible = ref(false);
const withdrawError = ref<string | null>(null);

const cancelDialogVisible = ref(false);
const cancelForm = reactive({ cancelReason: "" });

const reverseDialogVisible = ref(false);
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const statusTone = computed(() => {
  const s = detail.value?.status;
  if (s === "confirmed") return "success" as const;
  if (s === "draft") return "primary" as const;
  if (s === "pending_review") return "warning" as const;
  if (s === "returned" || s === "reversed") return "danger" as const;
  return "default" as const;
});

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadLoanEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadLoanEvidence.value;
  return [
    {
      id: `loan-bilateral-offset-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该凭证",
      onDownload: canDownload ? () => downloadEvidenceFile(file) : undefined
    }
  ];
});

const auditSteps = computed(() =>
  detail.value ? buildFiveStateAuditTimeline(detail.value) : []
);

const inboundPureBackfillRepaidYuan = computed(() =>
  subtractNonNegativeLoanLedgerYuan(
    detail.value?.inboundRollingSummary?.totalBackfillRepaidYuan,
    detail.value?.inboundBilateralSummary?.totalConfirmedYuan
  )
);

const hasAnyActionControl = computed(() => {
  const row = detail.value;
  if (!row) return false;
  return (
    row.canConfirm ||
    row.canReturn ||
    Boolean(row.canWithdraw) ||
    row.canResubmit ||
    row.canCancel ||
    row.canReverse
  );
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "单据编号", value: detail.value.code },
    { label: "往来对象", value: detail.value.counterpartyName },
    { label: "本次互抵金额", value: formatLoanLedgerYuan(detail.value.amountYuan), emphasis: true },
    { label: "互抵日期", value: detail.value.offsetOn }
  ];
});

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    "不动资金账户余额",
    borrowerKindLabel(row.counterpartyKind),
    !hasAnyActionControl.value ? "只读查看" : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "往来对象", value: `${row.counterpartyName}（${borrowerKindLabel(row.counterpartyKind)}）` },
    { label: "资金账户影响", value: "不动资金账户余额（借出/借入双边对抵）" },
    { label: "制单人", value: row.createdBy?.name || "—" }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "本次双向互抵金额", value: row.amountYuan, isHero: true },
    { label: "互抵日期", value: row.offsetOn },
    ...(row.outboundRollingSummary
      ? [{ label: "借出侧净待还", value: row.outboundRollingSummary.netRemainingPrincipalYuan }]
      : []),
    ...(row.inboundRollingSummary
      ? [{ label: "借入侧净待还", value: row.inboundRollingSummary.netRemainingPrincipalYuan }]
      : [])
  ];
});

const headerCurrentNode = computed(() => {
  const status = detail.value?.status;
  if (status === "pending_review") return "财务主管复核";
  if (status === "draft") return "草稿待提交";
  if (status === "returned") return "已退回待修改";
  if (status === "confirmed") return "已复核生效";
  if (status === "reversed") return "已冲销作废";
  if (status === "cancelled") return "已放弃";
  return detail.value?.statusLabel || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "pending_review") return "等待财务主管密码确认复核生效";
  if (status === "draft") return "核对互抵对象与金额后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已同步冲抵借出与借入双边台账";
  return "历史记录已保留完整留痕";
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

let loadRequestId = 0;

function resetTransientState() {
  loadError.value = "";
  actionError.value = "";
  detail.value = null;
  confirmDialogVisible.value = false;
  confirmForm.reviewNote = "";
  confirmForm.confirmationPassword = "";
  returnDialogVisible.value = false;
  returnForm.returnReason = "";
  withdrawDialogVisible.value = false;
  withdrawError.value = null;
  cancelDialogVisible.value = false;
  cancelForm.cancelReason = "";
  reverseDialogVisible.value = false;
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = "";
}

async function load() {
  const requestId = ++loadRequestId;
  const targetId = recordId.value;
  loading.value = true;
  loadError.value = "";
  try {
    const loaded = await fetchLoanBilateralOffsetDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取双向显式互抵详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadEvidenceFile(file: OutboundLoanPrivateFile) {
  actionError.value = "";
  try {
    await downloadOutboundLoanFileWithCapability(file.id, {
      downloadReason: "同人双向显式互抵确认单下载",
      accessMode: "download"
    });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "双方确认单附件下载失败");
  }
}

async function withdrawBilateralWithCapability(
  id: string,
  payload: WithdrawLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawLoanBilateralOffset(id, payload);
}

async function confirmBilateralWithCapability(
  id: string,
  payload: ConfirmLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmLoanBilateralOffset(id, payload);
}

async function returnBilateralWithCapability(
  id: string,
  payload: ReturnLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回修改");
  return returnLoanBilateralOffset(id, payload);
}

async function cancelBilateralWithCapability(
  id: string,
  payload: CancelLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelLoanBilateralOffset(id, payload);
}

async function reverseBilateralWithCapability(
  id: string,
  payload: ReverseLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseLoanBilateralOffset(id, payload);
}

function openConfirmDialog() {
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.confirmationPassword = "";
  confirmDialogVisible.value = true;
}

async function submitConfirm() {
  if (!detail.value) return;
  actionError.value = "";
  if (!confirmForm.confirmationPassword.trim()) {
    actionError.value = "财务主管复核确认双向互抵必须输入本人当前登录密码二次确认";
    return;
  }

  const passwordToSubmit = confirmForm.confirmationPassword;
  confirmForm.confirmationPassword = "";

  busy.value = true;
  try {
    detail.value = await confirmBilateralWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      confirmationPassword: passwordToSubmit,
      reviewNote: confirmForm.reviewNote.trim() || undefined
    });
    confirmDialogVisible.value = false;
    toastSuccess("双向显式互抵已复核生效，双边台账已同步冲抵");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "loan_bilateral_offset",
          businessId: detail.value.id,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  } catch (failure) {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: "confirm",
        businessType: "loan_bilateral_offset",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        confirmDialogVisible.value = false;
        actionError.value = "";
        return;
      }
    }
    actionError.value = formatUnknownApiError(failure, "复核确认失败");
  } finally {
    busy.value = false;
  }
}

function openReturnDialog() {
  actionError.value = "";
  returnForm.returnReason = "";
  returnDialogVisible.value = true;
}

async function submitReturn() {
  if (!detail.value) return;
  if (!returnForm.returnReason.trim()) {
    actionError.value = "请填写退回原因";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    const updated = await returnBilateralWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    detail.value = {
      ...detail.value,
      ...updated
    };
    returnDialogVisible.value = false;
    toastSuccess("已退回原制单人修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "loan_bilateral_offset",
          businessId: detail.value.id,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  } catch (failure) {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: "return",
        businessType: "loan_bilateral_offset",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        returnDialogVisible.value = false;
        actionError.value = "";
        return;
      }
    }
    actionError.value = formatUnknownApiError(failure, "退回失败");
  } finally {
    busy.value = false;
  }
}

function openWithdrawDialog() {
  actionError.value = "";
  withdrawError.value = null;
  withdrawDialogVisible.value = true;
}

async function handleConfirmWithdraw(reason: string) {
  if (!detail.value) return;
  busy.value = true;
  withdrawError.value = null;
  actionError.value = "";
  try {
    const updated = await withdrawBilateralWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(reason ? { reason } : {})
    });
    detail.value = {
      ...detail.value,
      ...updated
    };
    withdrawDialogVisible.value = false;
    toastSuccess("已撤回至草稿状态，可修改互抵对象、金额或依据后重新提交");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    }
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败");
  } finally {
    busy.value = false;
  }
}

function openCancelDialog() {
  actionError.value = "";
  cancelForm.cancelReason = "";
  cancelDialogVisible.value = true;
}

async function submitCancel() {
  if (!detail.value) return;
  const isDraft = detail.value.status === "draft";
  if (!isDraft && !cancelForm.cancelReason.trim()) {
    actionError.value = "请填写放弃原因";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    const updated = await cancelBilateralWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(cancelForm.cancelReason.trim() ? { cancelReason: cancelForm.cancelReason.trim() } : {})
    });
    detail.value = {
      ...detail.value,
      ...updated
    };
    cancelDialogVisible.value = false;
    toastSuccess(isDraft ? "已放弃该双向互抵草稿" : "已放弃该双向互抵单据");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    }
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, isDraft ? "放弃草稿失败" : "放弃失败");
  } finally {
    busy.value = false;
  }
}

function openReverseDialog() {
  actionError.value = "";
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseDialogVisible.value = true;
}

async function submitReverse() {
  if (!detail.value) return;
  if (!reverseForm.reason.trim() || !reverseForm.confirmationPassword.trim()) {
    actionError.value = "请填写冲销原因并输入本人当前登录密码";
    return;
  }

  const passwordToSubmit = reverseForm.confirmationPassword;
  reverseForm.confirmationPassword = "";

  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await reverseBilateralWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reason: reverseForm.reason.trim(),
      confirmationPassword: passwordToSubmit,
      idempotencyKey: reverseForm.idempotencyKey
    });
    reverseDialogVisible.value = false;
    toastSuccess("双向显式互抵已冲销作废，借出与借入双边台账已自动重算恢复");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "冲销作废失败");
  } finally {
    busy.value = false;
  }
}

watch(
  () => route.params.id,
  (nextId, prevId) => {
    if (nextId === prevId) return;
    resetTransientState();
    void load();
  }
);

onMounted(load);
</script>

<template>
  <JgActionPageShell
    :class="{ 'detail-shell--unified-header': Boolean(!loading && detail) }"
    title="同人双向显式互抵详情"
    subtitle="核对双向互抵金额、日期、双方确认依据与附件、双边台账当前余额及 5 态审计留痕。"
    :business-code="detail?.code"
    :status-label="detail?.statusLabel"
    :status-tone="statusTone"
    back-label="返回借款总台账"
    :busy="busy"
    @back="router.push('/借款总台账')"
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
      class="bilateral-detail"
    >
      <JgDetailHeader
        :business-code="detail.code"
        :title="`同人双向显式互抵 · ${detail.counterpartyName}`"
        :status="detail.statusLabel"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.basisText"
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
            :to="{
              path: '/借款总台账',
              query: { tab: 'outbound', counterpartyKey: detail.counterpartyKey }
            }"
            appearance="button-outline"
            size="small"
            label="查看对外出借台账"
          />
          <t-button
            v-if="detail.canConfirm"
            theme="primary"
            :disabled="busy"
            @click="openConfirmDialog"
          >
            复核确认生效
          </t-button>
          <t-button
            v-if="detail.canReturn"
            variant="outline"
            :disabled="busy"
            @click="openReturnDialog"
          >
            退回修改
          </t-button>
          <t-button
            v-if="detail.canWithdraw"
            variant="outline"
            :disabled="busy"
            @click="openWithdrawDialog"
          >
            撤回至草稿
          </t-button>
          <t-button
            v-if="detail.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="router.push(`/借款总台账/双向互抵/${encodeURIComponent(detail.id)}/修改`)"
          >
            {{ detail.status === "draft" ? "编辑草稿 / 重新提交" : "修改并重新提交" }}
          </t-button>
          <t-button
            v-if="detail.canCancel"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openCancelDialog"
          >
            {{ detail.status === "draft" ? "放弃草稿" : "放弃退回单" }}
          </t-button>
          <t-button
            v-if="detail.canReverse"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openReverseDialog"
          >
            冲销作废
          </t-button>
        </template>
      </JgDetailHeader>

      <t-card :bordered="true">
        <t-alert
          v-if="detail.status === 'draft'"
          theme="info"
          message="当前单据处于草稿状态，可点击「编辑草稿 / 重新提交」修改互抵对象、金额或依据并重新提交财务主管复核，或点击「放弃草稿」终止办理。"
        />

        <t-alert
          v-if="detail.status === 'returned' && detail.returnReason"
          theme="warning"
          :message="`财务主管退回原因：${detail.returnReason}`"
        />

        <dl class="bilateral-detail__kv">
          <div>
            <dt>往来对象</dt>
            <dd>{{ detail.counterpartyName }}（{{ borrowerKindLabel(detail.counterpartyKind) }}）</dd>
          </div>
          <div>
            <dt>本次双向互抵金额</dt>
            <dd class="jg-money">{{ formatLoanLedgerYuan(detail.amountYuan) }}</dd>
          </div>
          <div>
            <dt>互抵日期</dt>
            <dd class="jg-mono-code">{{ detail.offsetOn }}</dd>
          </div>
          <div>
            <dt>资金账户影响</dt>
            <dd>不动资金账户余额（借出与借入双边按借出先后顺序对抵）</dd>
          </div>
          <div>
            <dt>双方互抵依据</dt>
            <dd>{{ detail.basisText }}</dd>
          </div>
          <div v-if="detail.note">
            <dt>备注说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="双方互抵确认单附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="同人双向显式互抵确认单在线预览"
          download-reason="同人双向显式互抵确认单下载"
          empty-message="未上传双方确认单附件"
        />
      </t-card>

      <t-card
        v-if="detail.outboundRollingSummary"
        :title="`对外出借侧当前汇总（${detail.counterpartyName} 欠我们）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借出本金', value: formatLoanLedgerYuan(detail.outboundRollingSummary.totalPrincipalYuan) },
            { label: '已收回本金', value: formatLoanLedgerYuan(detail.outboundRollingSummary.totalConfirmedRepaymentYuan) },
            { label: '合同实付抵扣', value: formatLoanLedgerYuan(detail.outboundRollingSummary.totalConfirmedContractOffsetYuan) },
            { label: '双向显式互抵', value: formatLoanLedgerYuan(detail.outboundRollingSummary.totalConfirmedBilateralOffsetYuan) },
            { label: '坏账核销', value: formatLoanLedgerYuan(detail.outboundRollingSummary.totalConfirmedWriteOffYuan) },
            { label: '当前净待还', value: formatLoanLedgerYuan(detail.outboundRollingSummary.netRemainingPrincipalYuan), tone: isPositiveYuan(detail.outboundRollingSummary.netRemainingPrincipalYuan) ? 'primary' : 'success' }
          ]"
          appearance="metrics"
        />
      </t-card>

      <t-card
        v-if="detail.inboundRollingSummary"
        :title="`外部垫资借入侧当前汇总（我们欠 ${detail.counterpartyName}）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借入本金', value: formatLoanLedgerYuan(detail.inboundRollingSummary.totalPrincipalYuan) },
            { label: '正式申请已还', value: formatLoanLedgerYuan(detail.inboundRollingSummary.totalFormalPaidYuan) },
            { label: '在途正式归还占额', value: formatLoanLedgerYuan(detail.inboundRollingSummary.totalFormalReservedYuan) },
            { label: '补录已还', value: formatLoanLedgerYuan(inboundPureBackfillRepaidYuan) },
            { label: '已生效双向互抵', value: formatLoanLedgerYuan(detail.inboundBilateralSummary?.totalConfirmedYuan ?? '0.0000') },
            { label: '超还/待核对差额', value: formatLoanLedgerYuan(detail.inboundRollingSummary.excessRepaidYuan) },
            { label: '可抵扣剩余本金', value: formatLoanLedgerYuan(detail.inboundRollingSummary.totalAvailableForFormalApplyYuan) },
            { label: '借入当前净待还', value: formatLoanLedgerYuan(detail.inboundRollingSummary.netRemainingPrincipalYuan), tone: isPositiveYuan(detail.inboundRollingSummary.netRemainingPrincipalYuan) ? 'warning' : 'success' }
          ]"
          appearance="metrics"
        />
      </t-card>

      <t-card
        title="5 态办理与复核审计时间线"
        :bordered="true"
      >
        <ol class="bilateral-detail__timeline">
          <li
            v-for="step in auditSteps"
            :key="step.key"
            class="bilateral-detail__timeline-item"
          >
            <div class="bilateral-detail__timeline-head">
              <JgStatusTag
                :label="step.label"
                :tone="step.tone"
                size="small"
              />
              <strong>{{ step.actorName }}</strong>
              <span class="jg-mono-code bilateral-detail__hint">{{ formatTime(step.timestamp) }}</span>
            </div>
            <p class="bilateral-detail__timeline-detail">
              {{ step.detail }}
            </p>
          </li>
        </ol>
      </t-card>
    </div>

    <t-dialog
      v-model:visible="confirmDialogVisible"
      attach="body"
      header="财务主管复核确认双向互抵"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      width="min(640px, 94vw)"
      @confirm="submitConfirm"
      @closed="() => { if (!confirmDialogVisible) { confirmForm.reviewNote = ''; confirmForm.confirmationPassword = ''; } }"
    >
      <div class="bilateral-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          确认生效后将不动任何资金账户余额，同时在借出侧与借入侧按借出先后顺序扣减本金（若期间双边可抵扣余额不足将自动拦截）；必须输入本人当前登录密码二次确认。
        </p>
        <t-textarea
          v-model="confirmForm.reviewNote"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="可填写财务主管复核意见（选填）"
        />
        <t-input
          v-model="confirmForm.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="请输入本人当前登录密码二次确认（必填）"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="returnDialogVisible"
      attach="body"
      header="退回修改"
      :confirm-btn="{ content: '确认退回', theme: 'warning', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReturn"
      @closed="() => { if (!returnDialogVisible) { returnForm.returnReason = ''; } }"
    >
      <div class="bilateral-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <t-textarea
          v-model="returnForm.returnReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请写明退回原因及需要修改的事项（必填）"
        />
      </div>
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="确认撤回双向互抵单据"
      :facts="withdrawFacts"
      extra-hint="财务主管复核确认前可免密码撤回至草稿，撤回后可变更互抵往来对象。"
      :loading="busy"
      :error="withdrawError"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="handleConfirmWithdraw"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      :header="detail?.status === 'draft' ? '确认放弃双向互抵草稿' : '放弃退回单'"
      :confirm-btn="{ content: detail?.status === 'draft' ? '确认放弃草稿' : '确认放弃', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitCancel"
      @closed="() => { if (!cancelDialogVisible) { cancelForm.cancelReason = ''; } }"
    >
      <div class="bilateral-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="cancelForm.cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :placeholder="detail?.status === 'draft' ? '可填写放弃草稿原因（选填）' : '请填写放弃原因（必填）'"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="reverseDialogVisible"
      attach="body"
      header="冲销作废双方欠款互抵"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReverse"
      @closed="() => { if (!reverseDialogVisible) { reverseForm.reason = ''; reverseForm.confirmationPassword = ''; } }"
    >
      <div class="bilateral-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          冲销作废为不可逆高危操作：将同步撤回借出侧与借入侧本笔互抵并自动按借出先后顺序重算（若冲销后将导致借入侧既有在途/已批正式归还申请或借出侧坏账核销超额则会被系统拦截），必须输入本人当前登录密码二次确认。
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
          placeholder="请输入本人当前登录密码（必填）"
        />
      </div>
    </t-dialog>

    <ApprovalProgressPanel
      v-if="detail"
      business-type="loan_bilateral_offset"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.updatedAt}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn))"
      summary-label="双向显式互抵复核"
      primary-label="复核确认生效"
      secondary-label="退回修改"
      :show-secondary="Boolean(detail?.canReturn)"
      :primary-disabled="busy || !detail?.canConfirm"
      :primary-disabled-reason="
        busy ? '正在提交操作，请稍候' : !detail?.canConfirm ? '当前状态暂无复核确认权限' : ''
      "
      :secondary-disabled="busy"
      @primary="openConfirmDialog"
      @secondary="openReturnDialog"
    />
  </JgActionPageShell>
</template>

<style scoped>
.detail-shell--unified-header :deep(.jg-action-page__header) {
  display: none;
}

.bilateral-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.bilateral-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  margin: var(--jg-space-md) 0 0;
}

.bilateral-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
  margin-bottom: var(--jg-space-xs);
}

.bilateral-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.bilateral-detail__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.bilateral-detail__timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.bilateral-detail__timeline-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding-left: var(--jg-space-md);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-border);
}

.bilateral-detail__timeline-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.bilateral-detail__timeline-detail {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
  overflow-wrap: break-word;
}

.bilateral-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
</style>
