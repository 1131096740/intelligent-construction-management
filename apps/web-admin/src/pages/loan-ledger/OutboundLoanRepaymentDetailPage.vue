<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelOutboundLoanRepayment,
  confirmOutboundLoanRepayment,
  fetchOutboundLoanRepaymentDetail,
  returnOutboundLoanRepayment,
  reverseOutboundLoanRepayment,
  withdrawOutboundLoanRepayment,
  type CancelOutboundLoanRepaymentInput,
  type ConfirmOutboundLoanRepaymentInput,
  type OutboundLoanPrivateFile,
  type OutboundLoanRepaymentRecord,
  type ReturnOutboundLoanRepaymentInput,
  type ReverseOutboundLoanRepaymentInput,
  type WithdrawOutboundLoanRepaymentInput
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgActionButton from "../../components/JgActionButton.vue";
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
  resolveLoanLedgerActionPermissions
} from "./loan-ledger.helpers";
import { buildFiveStateAuditTimeline } from "./components/LoanBilateralOffsetHelpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<OutboundLoanRepaymentRecord | null>(null);

const userRoleKeys = computed(() => [
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]);
const canOpenFundAccounts = computed(
  () => resolveLoanLedgerActionPermissions(userRoleKeys.value).canOpenFundAccounts
);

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

const confirmNeedsBalanceAdd = computed(
  () =>
    detail.value?.openingTreatment === "post_opening_add" &&
    detail.value?.receiptChannel !== "external_channel"
);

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
      id: `outbound-loan-repayment-evidence-${file.id}`,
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

const hasAnyActionControl = computed(() => {
  const row = detail.value;
  if (!row) return false;
  return (
    row.canConfirm ||
    row.canReturn ||
    Boolean(row.canWithdraw) ||
    row.canResubmit ||
    row.canCancel ||
    row.canReverse ||
    Boolean(row.status === "confirmed" && row.reversalBlockedReason)
  );
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "单据编号", value: detail.value.code },
    { label: "冲抵借款人", value: detail.value.borrowerNameSnapshot },
    { label: "本次收回本金", value: formatLoanLedgerYuan(detail.value.amountYuan), emphasis: true },
    { label: "收款渠道", value: receiptChannelSummary(detail.value) }
  ];
});

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    row.openingTreatmentLabel,
    row.receiptChannelLabel,
    row.thirdPartyPayerEnabled ? "由第三方代为归还" : "",
    row.anchorAsOfDate ? `基准核对日 ${row.anchorAsOfDate}` : "",
    !hasAnyActionControl.value ? "只读查看" : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "关联项目", value: row.projectNameSnapshot || "未指定（统筹池 / 项目待核对）" },
    {
      label: "冲抵原借款人",
      value: `${row.borrowerNameSnapshot}（${borrowerKindLabel(row.borrowerKind)}）`
    },
    {
      label: "实际付款方",
      value: row.thirdPartyPayerEnabled
        ? `${row.actualPayerName}（第三方代还）`
        : row.borrowerNameSnapshot
    },
    { label: "收款渠道与账户", value: receiptChannelSummary(row) }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "本次收回本金", value: row.amountYuan, isHero: true, tone: "inflow" },
    { label: "实际收款日期", value: row.receivedOn },
    ...(row.borrowerRollingSummary
      ? [{ label: "借款人当前净待还", value: row.borrowerRollingSummary.netRemainingPrincipalYuan }]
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
  if (status === "pending_review") return "等待财务主管复核确认生效";
  if (status === "draft") return "核对收回本金信息后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已冲抵借款人待还本金，回单与留痕可随时查阅";
  return "历史记录已保留完整留痕";
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

function receiptChannelSummary(record: OutboundLoanRepaymentRecord): string {
  if (record.receiptChannel === "external_channel") {
    return `${record.receiptChannelLabel}（${record.externalChannelLabel || "未填写渠道说明"}）`;
  }
  return `${record.accountNameSnapshot || record.scopeKey || "系统资金账户"}（${record.receiptChannelLabel}）`;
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
    const loaded = await fetchOutboundLoanRepaymentDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取收回出借本金详情失败");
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
      downloadReason: "对外出借收回本金回单下载",
      accessMode: "download"
    });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "回单附件下载失败");
  }
}

async function withdrawRepaymentWithCapability(
  id: string,
  payload: WithdrawOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawOutboundLoanRepayment(id, payload);
}

async function confirmRepaymentWithCapability(
  id: string,
  payload: ConfirmOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmOutboundLoanRepayment(id, payload);
}

async function returnRepaymentWithCapability(
  id: string,
  payload: ReturnOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回修改");
  return returnOutboundLoanRepayment(id, payload);
}

async function cancelRepaymentWithCapability(
  id: string,
  payload: CancelOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelOutboundLoanRepayment(id, payload);
}

async function reverseRepaymentWithCapability(
  id: string,
  payload: ReverseOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseOutboundLoanRepayment(id, payload);
}

function openConfirmDialog() {
  if (!detail.value) return;
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.confirmationPassword = "";
  confirmDialogVisible.value = true;
}

async function submitConfirm() {
  if (!detail.value) return;
  actionError.value = "";
  if (!confirmForm.reviewNote.trim()) {
    actionError.value = "请填写财务主管复核意见";
    return;
  }
  if (confirmNeedsBalanceAdd.value && !confirmForm.confirmationPassword.trim()) {
    actionError.value = "确认核对后实收加余额必须输入本人当前登录密码二次确认";
    return;
  }
  if (confirmNeedsBalanceAdd.value && !detail.value.currentAccountRegistrationId) {
    actionError.value = "未读取到收款账户最新余额登记版本，请刷新页面后重试";
    return;
  }

  const passwordToSubmit = confirmForm.confirmationPassword.trim()
    ? confirmForm.confirmationPassword
    : undefined;
  confirmForm.confirmationPassword = "";

  busy.value = true;
  try {
    detail.value = await confirmRepaymentWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      confirmationPassword: passwordToSubmit,
      expectedRegistrationId: confirmNeedsBalanceAdd.value
        ? (detail.value.currentAccountRegistrationId ?? undefined)
        : undefined
    });
    confirmDialogVisible.value = false;
    toastSuccess("财务主管复核确认已生效，借款人滚动待还本金已同步更新");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "outbound_loan_repayment",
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
        businessType: "outbound_loan_repayment",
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
    detail.value = await returnRepaymentWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回原制单人修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "outbound_loan_repayment",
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
        businessType: "outbound_loan_repayment",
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
    detail.value = await withdrawRepaymentWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    toastSuccess("已撤回至草稿状态，可修改后重新提交或放弃");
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
    detail.value = await cancelRepaymentWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(cancelForm.cancelReason.trim() ? { cancelReason: cancelForm.cancelReason.trim() } : {})
    });
    cancelDialogVisible.value = false;
    toastSuccess(isDraft ? "已放弃该收回本金草稿" : "已放弃该退回单");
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
    detail.value = await reverseRepaymentWithCapability(detail.value.id, {
      idempotencyKey: reverseForm.idempotencyKey,
      reason: reverseForm.reason.trim(),
      confirmationPassword: passwordToSubmit,
      expectedRegistrationId:
        detail.value.openingTreatment === "post_opening_add"
          ? (detail.value.currentAccountRegistrationId ?? undefined)
          : undefined
    });
    reverseDialogVisible.value = false;
    toastSuccess("已完成冲销作废，对应借款人滚动待还本金已自动重算");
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
    title="收回出借本金详情"
    subtitle="核对收款渠道、核对日余额口径、核对依据、第三方代还信息、私有回单附件及 5 态审计时间线。"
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
      class="repayment-detail"
    >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`收回出借本金 · ${detail.borrowerNameSnapshot}`"
        :status="detail.statusLabel"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.evidenceReference"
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
            label="查看借款人台账"
          />
          <JgBusinessRecordLink
            v-if="
              canOpenFundAccounts &&
                detail.scopeKey &&
                detail.receiptChannel !== 'external_channel'
            "
            :new-tab="true"
            :to="{ path: '/资金账户', query: { tab: 'history', account: detail.scopeKey } }"
            appearance="button-outline"
            size="small"
            label="查看资金明细账"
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
            @click="router.push(`/借款总台账/收回本金/${encodeURIComponent(detail.id)}/修改`)"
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
          <JgActionButton
            v-if="detail.status === 'confirmed' && (detail.canReverse || detail.reversalBlockedReason)"
            theme="danger"
            variant="outline"
            :disabled="busy || !detail.canReverse"
            :disabled-reason="
              busy
                ? '正在提交操作，请稍候'
                : !detail.canReverse
                  ? (detail.reversalBlockedReason || '当前单据暂不可冲销作废')
                  : ''
            "
            @click="openReverseDialog"
          >
            冲销作废
          </JgActionButton>
        </template>
      </JgDetailHeader>

      <t-card :bordered="true">
        <t-alert
          v-if="detail.status === 'confirmed' && !detail.canReverse && detail.reversalBlockedReason"
          theme="warning"
          :message="`冲销保护提示：${detail.reversalBlockedReason}`"
        />

        <t-alert
          v-if="detail.status === 'draft'"
          theme="info"
          message="当前单据处于草稿状态，可点击「编辑草稿 / 重新提交」修改内容并重新提交财务主管复核，或点击「放弃草稿」终止办理。"
        />

        <t-alert
          v-if="detail.status === 'returned' && detail.returnReason"
          theme="warning"
          :message="`财务主管退回原因：${detail.returnReason}`"
        />

        <dl class="repayment-detail__kv">
          <div>
            <dt>冲抵原借款人</dt>
            <dd>{{ detail.borrowerNameSnapshot }}（{{ borrowerKindLabel(detail.borrowerKind) }}）</dd>
          </div>
          <div>
            <dt>本次收回本金金额</dt>
            <dd class="jg-money">{{ formatLoanLedgerYuan(detail.amountYuan) }}</dd>
          </div>
          <div>
            <dt>实际收款日期</dt>
            <dd class="jg-mono-code">{{ detail.receivedOn }}</dd>
          </div>
          <div>
            <dt>收款渠道与账户</dt>
            <dd>{{ receiptChannelSummary(detail) }}</dd>
          </div>
          <div>
            <dt>核对日余额口径</dt>
            <dd>{{ detail.openingTreatmentLabel }}</dd>
          </div>
          <div>
            <dt>关联项目</dt>
            <dd>{{ detail.projectNameSnapshot || '未指定（统筹池 / 项目待核对）' }}</dd>
          </div>
          <div>
            <dt>实际付款方</dt>
            <dd>
              <template v-if="detail.thirdPartyPayerEnabled">
                {{ detail.actualPayerName }}（由第三方代为归还）
              </template>
              <template v-else>
                {{ detail.borrowerNameSnapshot }}（借款人本人/本单位）
              </template>
            </dd>
          </div>
          <div v-if="detail.thirdPartyPayerEnabled && detail.thirdPartyPayerBasis">
            <dt>第三方代还依据</dt>
            <dd>{{ detail.thirdPartyPayerBasis }}</dd>
          </div>
          <div>
            <dt>核对文字依据</dt>
            <dd>{{ detail.evidenceReference }}</dd>
          </div>
          <div v-if="detail.note">
            <dt>备注说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="收款回单附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="对外出借收回本金回单在线预览"
          download-reason="对外出借收回本金回单下载"
          empty-message="未上传回单附件"
        />
      </t-card>

      <t-card
        v-if="detail.borrowerRollingSummary"
        :title="`借款人当前滚动本金汇总（${detail.borrowerNameSnapshot}）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借出本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalPrincipalYuan) },
            { label: '累计收回本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedRepaymentYuan) },
            { label: '合同实付抵扣', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedContractOffsetYuan) },
            { label: '双向显式互抵', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedBilateralOffsetYuan) },
            { label: '坏账核销', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedWriteOffYuan) },
            { label: '当前净待还本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.netRemainingPrincipalYuan), tone: isPositiveYuan(detail.borrowerRollingSummary.netRemainingPrincipalYuan) ? 'primary' : 'success' }
          ]"
          appearance="metrics"
        />
        <p
          v-if="isPositiveYuan(detail.borrowerRollingSummary.excessReceivedYuan)"
          class="repayment-detail__hint"
        >
          当前另含超收 / 待核对差额 {{ formatLoanLedgerYuan(detail.borrowerRollingSummary.excessReceivedYuan) }}。
        </p>
      </t-card>

      <t-card
        title="5 态办理与复核审计时间线"
        :bordered="true"
      >
        <ol class="repayment-detail__timeline">
          <li
            v-for="step in auditSteps"
            :key="step.key"
            class="repayment-detail__timeline-item"
          >
            <div class="repayment-detail__timeline-head">
              <JgStatusTag
                :label="step.label"
                :tone="step.tone"
                size="small"
              />
              <strong>{{ step.actorName }}</strong>
              <span class="jg-mono-code repayment-detail__hint">{{ formatTime(step.timestamp) }}</span>
            </div>
            <p class="repayment-detail__timeline-detail">
              {{ step.detail }}
            </p>
          </li>
        </ol>
      </t-card>
    </div>

    <t-dialog
      v-model:visible="confirmDialogVisible"
      attach="body"
      header="财务主管复核确认"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      width="min(640px, 94vw)"
      @confirm="submitConfirm"
      @closed="() => { if (!confirmDialogVisible) { confirmForm.reviewNote = ''; confirmForm.confirmationPassword = ''; } }"
    >
      <div class="repayment-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p v-if="confirmNeedsBalanceAdd">
          本单为「核对后实收（增加当前余额）」，确认后将按账户最新登记版本实时增加余额并新建资金来源批次，同时冲抵借款人待还本金；必须输入本人当前登录密码二次确认。
        </p>
        <p v-else>
          确认后该笔收回本金记录将正式生效（不动当前系统账户余额），并按借出时间从早到晚自动冲抵借款人本金。
        </p>

        <t-textarea
          v-model="confirmForm.reviewNote"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请输入财务主管复核意见（必填）"
        />

        <t-input
          v-if="confirmNeedsBalanceAdd"
          v-model="confirmForm.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="请输入本人当前登录密码二次确认（核对后加余额必填）"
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
      <div class="repayment-detail__dialog-body">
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
      title="确认撤回收回本金单据"
      :facts="withdrawFacts"
      extra-hint="财务主管复核确认前可免密码撤回至草稿。"
      :loading="busy"
      :error="withdrawError"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="handleConfirmWithdraw"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      :header="detail?.status === 'draft' ? '确认放弃收回本金草稿' : '放弃退回单'"
      :confirm-btn="{ content: detail?.status === 'draft' ? '确认放弃草稿' : '确认放弃', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitCancel"
      @closed="() => { if (!cancelDialogVisible) { cancelForm.cancelReason = ''; } }"
    >
      <div class="repayment-detail__dialog-body">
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
      header="冲销作废收回本金"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReverse"
      @closed="() => { if (!reverseDialogVisible) { reverseForm.reason = ''; reverseForm.confirmationPassword = ''; } }"
    >
      <div class="repayment-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          冲销作废为不可逆高危操作：将自动重算借款人的滚动待还本金（若本单曾增加系统账户余额，将同步校验来源批次未被占用并精确回扣余额），必须输入本人当前登录密码二次确认。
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

    <ApprovalProgressPanel
      v-if="detail"
      business-type="outbound_loan_repayment"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.updatedAt}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn))"
      summary-label="收回本金复核"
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

.repayment-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.repayment-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  margin: var(--jg-space-md) 0 0;
}

.repayment-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
  margin-bottom: var(--jg-space-xs);
}

.repayment-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.repayment-detail__hint {
  margin: var(--jg-space-sm) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.repayment-detail__timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.repayment-detail__timeline-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding-left: var(--jg-space-md);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-border);
}

.repayment-detail__timeline-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.repayment-detail__timeline-detail {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
  overflow-wrap: break-word;
}

.repayment-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
</style>
