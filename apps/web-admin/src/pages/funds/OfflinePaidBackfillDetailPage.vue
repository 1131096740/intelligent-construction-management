<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { toastSuccess } from "../../lib/feedback-toast";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import {
  cancelOfflinePaidBackfill,
  confirmOfflinePaidBackfill,
  fetchOfflinePaidBackfillDetail,
  returnOfflinePaidBackfill,
  reverseOfflinePaidBackfill,
  withdrawOfflinePaidBackfill,
  type OfflineBackfillDetail,
  type OfflineBackfillFileMeta
} from "../../api/offline-paid-backfill.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import FundSourceAutoPoolFieldset from "../../components/FundSourceAutoPoolFieldset.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { centsTextToInputYuanText, yuanTextToCentsText } from "../../lib/money";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const route = useRoute();
const router = useRouter();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<OfflineBackfillDetail | null>(null);

const confirmDialogVisible = ref(false);
const confirmForm = reactive({
  reviewNote: "",
  selfReviewReason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});
const confirmAllocationInputs = reactive<Record<string, string>>({});
const confirmManualSourceMode = ref(false);

const returnDialogVisible = ref(false);
const returnForm = reactive({
  returnReason: "",
  idempotencyKey: ""
});

const reverseDialogVisible = ref(false);
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const withdrawDialogVisible = ref(false);
const withdrawError = ref<string | null>(null);

const cancelDialogVisible = ref(false);
const cancelForm = reactive({
  cancelReason: ""
});

const OFFLINE_BACKFILL_STATUS_FALLBACK_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销作废",
  cancelled: "已放弃"
};

const statusLabelDisplay = computed(() => {
  const current = detail.value;
  if (!current) return "";
  return OFFLINE_BACKFILL_STATUS_FALLBACK_LABELS[current.status] ?? current.statusLabel ?? current.status;
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "补录编号", value: current.code },
    { label: "业务类型", value: current.businessTypeLabel },
    { label: "实际付款账户", value: current.accountName },
    { label: "实际付款金额", value: formatLedgerMoney(current.paidAmountYuan), emphasis: true }
  ];
});

const statusTone = computed(() => {
  const s = detail.value?.status;
  if (s === "confirmed") return "success" as const;
  if (s === "pending_review") return "warning" as const;
  if (s === "returned" || s === "reversed") return "danger" as const;
  return "default" as const;
});

const headerEyebrowItems = computed<string[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    "线下补录",
    current.openingTreatment === "post_opening_deduct" ? "核对后实付（扣减余额）" : "已含期初（不重扣）",
    current.expenseCategory || ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "归属项目", value: current.projectName },
    { label: "实际付款账户", value: current.accountName },
    { label: "收款方 / 借款人", value: current.payeeName },
    { label: "补录制单人", value: current.createdByName }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "实际付款金额", value: current.paidAmountYuan, isHero: true, tone: "outflow" },
    { label: "实际付款日期", value: current.paidOn },
    ...(current.businessType === "employee_loan"
      ? [{ label: "挂账暂支余额", value: current.remainingLoanAmountYuan }]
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
  return statusLabelDisplay.value || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "pending_review") return "等待财务主管复核确认生效";
  if (status === "draft") return "核对补录内容与凭据后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已生效入账并计入对应资金与项目台账";
  return "历史记录已保留审计留痕";
});

const eligibleConfirmSources = computed(() => {
  const d = detail.value;
  if (!d) return [];
  return d.currentAccountSources.filter(source => {
    if (Number(source.amountYuan) <= 0) return false;
    return (
      source.projectStatus === "project" ||
      source.projectStatus === "pending" ||
      source.projectStatus === "company_daily"
    );
  });
});

const confirmAutoPoolSources = computed(() =>
  eligibleConfirmSources.value.map(source => ({
    id: source.id,
    label: source.sourceStatus === "known" ? (source.sourceName || "已核来源") : "出资方待核对",
    amountYuan: source.amountYuan
  }))
);
const confirmAllocationsModel = computed<Record<string, string>>({
  get: () => confirmAllocationInputs,
  set: (next) => {
    for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
    Object.assign(confirmAllocationInputs, next);
  }
});

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadFundEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);

const proofGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const current = detail.value;
  if (!current) return [];

  const items: InlineFileGalleryItem[] = [];
  const appendFile = (
    key: string,
    file: OfflineBackfillFileMeta | null,
    label: string,
    theme: "primary" | "success" | "default" | "warning" = "default"
  ) => {
    if (!file) return;
    const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
    const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadFundEvidence.value;
    items.push({
      id: `${key}-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      tags: [{ label, theme }],
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该凭证",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    });
  };
  appendFile(
    "approval-proof",
    current.approvalProofFile,
    current.combinedApprovalAndPaymentProof ? "线下签批与付款/领款合并单据" : "线下已签批依据",
    "primary"
  );
  appendFile("payment-voucher", current.paymentVoucherFile, "实际付款凭证", "success");
  appendFile("invoice-proof", current.invoiceFile, "发票与冲抵凭据", "default");
  appendFile("repayment-voucher", current.repaymentVoucherFile, "退回凭据", "warning");
  return items;
});

function parseYuanToCents(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return BigInt(yuanTextToCentsText(trimmed));
  } catch {
    return null;
  }
}

let loadRequestId = 0;

function resetTransientState() {
  loadError.value = "";
  actionError.value = "";
  detail.value = null;
  confirmDialogVisible.value = false;
  confirmForm.reviewNote = "";
  confirmForm.selfReviewReason = "";
  confirmForm.confirmationPassword = "";
  confirmForm.idempotencyKey = "";
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  confirmManualSourceMode.value = false;
  returnDialogVisible.value = false;
  returnForm.returnReason = "";
  returnForm.idempotencyKey = "";
  reverseDialogVisible.value = false;
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = "";
  withdrawDialogVisible.value = false;
  withdrawError.value = null;
  cancelDialogVisible.value = false;
  cancelForm.cancelReason = "";
}

async function load() {
  const requestId = ++loadRequestId;
  const targetId = recordId.value;
  loading.value = true;
  loadError.value = "";
  try {
    const loaded = await fetchOfflinePaidBackfillDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取线下补录单据详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadOfflineBackfillFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该凭据文件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function confirmOfflinePaidBackfillWithCapability(
  id: string,
  payload: Parameters<typeof confirmOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmOfflinePaidBackfill(id, payload);
}

async function returnOfflinePaidBackfillWithCapability(
  id: string,
  payload: Parameters<typeof returnOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnOfflinePaidBackfill(id, payload);
}

async function reverseOfflinePaidBackfillWithCapability(
  id: string,
  payload: Parameters<typeof reverseOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseOfflinePaidBackfill(id, payload);
}

async function withdrawOfflinePaidBackfillWithCapability(
  id: string,
  payload?: Parameters<typeof withdrawOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawOfflinePaidBackfill(id, payload);
}

async function cancelOfflinePaidBackfillWithCapability(
  id: string,
  payload?: Parameters<typeof cancelOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelOfflinePaidBackfill(id, payload);
}

async function downloadFile(file: OfflineBackfillFileMeta) {
  actionError.value = "";
  try {
    await downloadOfflineBackfillFileWithCapability(file.id, {});
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "凭据下载失败");
  }
}

function openConfirmDialog() {
  if (!detail.value) return;
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.selfReviewReason = "";
  confirmForm.confirmationPassword = "";
  confirmForm.idempotencyKey = crypto.randomUUID();
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  const planned = detail.value.plannedSourceAllocations ?? [];
  const eligibleIds = new Set(eligibleConfirmSources.value.map(s => s.id));
  let matchedAny = false;
  for (const line of planned) {
    if (eligibleIds.has(line.sourceBatchId)) {
      confirmAllocationInputs[line.sourceBatchId] = centsTextToInputYuanText(line.amountCents);
      matchedAny = true;
    }
  }
  if (!matchedAny && eligibleConfirmSources.value.length === 1) {
    confirmAllocationInputs[eligibleConfirmSources.value[0]!.id] = detail.value.paidAmountYuan;
  }
  confirmManualSourceMode.value = false;
  confirmDialogVisible.value = true;
}

async function submitConfirm() {
  if (!detail.value) return;
  actionError.value = "";
  let sourceAllocations: Array<{ sourceBatchId: string; amountCents: string }> | undefined;
  let autoAllocateSources = false;
  if (detail.value.openingTreatment === "post_opening_deduct") {
    if (!confirmManualSourceMode.value) {
      autoAllocateSources = true;
    } else {
      sourceAllocations = eligibleConfirmSources.value.flatMap(source => {
        const cents = parseYuanToCents(confirmAllocationInputs[source.id] ?? "");
        return cents && cents > 0n ? [{ sourceBatchId: source.id, amountCents: cents.toString() }] : [];
      });
    }
  }
  busy.value = true;
  try {
    detail.value = await confirmOfflinePaidBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      expectedRegistrationId: detail.value.currentAccountRegistrationId,
      ...(autoAllocateSources ? { autoAllocateSources: true } : { sourceAllocations }),
      selfReviewReason: detail.value.requiresSelfReview ? confirmForm.selfReviewReason.trim() : undefined,
      confirmationPassword: detail.value.requiresSelfReview ? confirmForm.confirmationPassword : undefined,
      idempotencyKey: confirmForm.idempotencyKey
    });
    confirmDialogVisible.value = false;
    confirmForm.confirmationPassword = "";
    toastSuccess("财务主管复核确认完成，单据已正式生效");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "offline_paid_backfill",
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
        businessType: "offline_paid_backfill",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        confirmDialogVisible.value = false;
        confirmForm.confirmationPassword = "";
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
  returnForm.idempotencyKey = crypto.randomUUID();
  returnDialogVisible.value = true;
}

async function submitReturn() {
  if (!detail.value) return;
  actionError.value = "";
  busy.value = true;
  try {
    detail.value = await returnOfflinePaidBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim(),
      idempotencyKey: returnForm.idempotencyKey
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回制单人修改");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "offline_paid_backfill",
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
        businessType: "offline_paid_backfill",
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

function openReverseDialog() {
  actionError.value = "";
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseDialogVisible.value = true;
}

async function submitReverse() {
  if (!detail.value) return;
  actionError.value = "";
  busy.value = true;
  try {
    detail.value = await reverseOfflinePaidBackfillWithCapability(detail.value.id, {
      reason: reverseForm.reason.trim(),
      confirmationPassword: reverseForm.confirmationPassword,
      expectedRegistrationId: detail.value.currentAccountRegistrationId,
      idempotencyKey: reverseForm.idempotencyKey
    });
    reverseDialogVisible.value = false;
    toastSuccess("单据已冲销作废，对应资金余额与台账已同步冲回");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "冲销作废失败");
  } finally {
    busy.value = false;
  }
}

function openWithdrawDialog() {
  actionError.value = "";
  withdrawError.value = null;
  withdrawDialogVisible.value = true;
}

async function submitWithdraw(reason: string) {
  if (!detail.value) return;
  withdrawError.value = null;
  actionError.value = "";
  busy.value = true;
  try {
    const updated = await withdrawOfflinePaidBackfillWithCapability(detail.value.id, {
      reason: reason || undefined
    });
    detail.value = updated;
    withdrawDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/offline-paid-backfills/${updated.id}/withdraw`);
    toastSuccess("已撤回为草稿，可继续编辑、重新提交或放弃");
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败，请刷新后重试");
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
  actionError.value = "";
  busy.value = true;
  try {
    const updated = await cancelOfflinePaidBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      cancelReason: cancelForm.cancelReason.trim() || undefined
    });
    detail.value = updated;
    cancelDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/offline-paid-backfills/${updated.id}/cancel`);
    toastSuccess("已放弃该线下补录单据");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放弃失败，请刷新后重试");
  } finally {
    busy.value = false;
  }
}

function loanOffsetLabel(status: string | null): string {
  if (status === "none") return "未冲抵（全额挂账）";
  if (status === "partial") return "部分冲抵 / 部分退回";
  if (status === "full") return "已全部发票冲抵结清";
  return "—";
}

function formatBeijing(iso: string | null): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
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
    :title="detail ? `${detail.businessTypeLabel} · 线下补录详情` : '线下已付补录详情'"
    :business-code="detail?.code ?? ''"
    :status-label="statusLabelDisplay"
    :status-tone="statusTone"
    back-label="返回费用与报销"
    :busy="busy"
    @back="router.push('/费用与报销工作台')"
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

    <t-loading :loading="loading" text="正在加载线下已付补录详情…">
      <div
        v-if="!loading && detail"
        class="backfill-detail"
      >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`${detail.businessTypeLabel} · 线下补录详情`"
        :status="statusLabelDisplay"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.summary || detail.reason"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.createdByName"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/费用与报销工作台"
        back-label="返回费用与报销"
      >
        <template #actions>
          <JgBusinessRecordLink
            :new-tab="true"
            :to="{ path: '/资金账户', query: { tab: 'history', account: detail.scopeKey } }"
            appearance="button-outline"
            size="small"
            label="查看资金明细账"
          />
          <t-button
            v-if="detail.canWithdraw"
            variant="outline"
            size="small"
            data-testid="offline-backfill-withdraw-btn"
            @click="openWithdrawDialog"
          >
            撤回
          </t-button>
          <t-button
            v-if="detail.status === 'draft' && detail.canEditDraft"
            theme="primary"
            size="small"
            data-testid="offline-backfill-edit-draft-btn"
            @click="router.push(`/线下已付补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="detail.status === 'draft' && detail.canResubmit"
            variant="outline"
            theme="primary"
            size="small"
            data-testid="offline-backfill-resubmit-draft-btn"
            @click="router.push(`/线下已付补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            重新提交
          </t-button>
          <t-button
            v-if="detail.status === 'returned' && detail.canResubmit"
            theme="primary"
            size="small"
            @click="router.push(`/线下已付补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            修改并重新提交
          </t-button>
          <t-button
            v-if="detail.canCancel"
            variant="outline"
            theme="danger"
            size="small"
            data-testid="offline-backfill-cancel-btn"
            @click="openCancelDialog"
          >
            放弃
          </t-button>
          <t-button
            v-if="detail.canReturn"
            variant="outline"
            size="small"
            @click="openReturnDialog"
          >
            退回修改
          </t-button>
          <t-button
            v-if="detail.canConfirm"
            theme="primary"
            size="small"
            @click="openConfirmDialog"
          >
            复核确认生效
          </t-button>
          <t-button
            v-if="detail.canReverse"
            variant="outline"
            theme="danger"
            size="small"
            @click="openReverseDialog"
          >
            冲销作废
          </t-button>
        </template>
      </JgDetailHeader>

      <t-alert
        v-if="detail.status === 'draft'"
        theme="info"
        message="当前单据处于草稿状态，尚未提交财务主管复核；您可以点击「编辑草稿」「重新提交」或「放弃」。"
      />
      <t-alert
        v-if="detail.status === 'cancelled'"
        theme="default"
        message="该线下补录单据已放弃，不可再修改或生效，操作记录已留痕备查。"
      />
      <t-alert
        v-if="detail.status === 'returned' && detail.returnReason"
        theme="warning"
        :message="`财务主管退回原因（${detail.returnedByName || '财务主管'}）：${detail.returnReason}`"
      />
      <t-alert
        v-if="detail.status === 'reversed' && detail.reversalReason"
        theme="error"
        :message="`已于 ${formatBeijing(detail.reversedAt)} 由 ${detail.reversedByName || '操作人'} 冲销作废：${detail.reversalReason}`"
      />

      <section class="jg-surface-panel backfill-detail__card">
        <div class="backfill-detail__card-head">
          <h3>单据核心信息</h3>
          <JgStatusTag
            label="线下补录"
            tone="warning"
            size="small"
          />
        </div>
        <dl class="backfill-detail__kv">
          <div><dt>补录编号</dt><dd class="jg-mono-code">{{ detail.code }}</dd></div>
          <div><dt>业务类型</dt><dd>{{ detail.businessTypeLabel }}</dd></div>
          <div><dt>实际付款账户</dt><dd>{{ detail.accountName }}</dd></div>
          <div><dt>余额归属口径</dt><dd>{{ detail.openingTreatment === 'post_opening_deduct' ? '最近余额核对之后实付（扣减当前余额）' : '已含在当前核对余额内（不重复扣减）' }}</dd></div>
          <div><dt>实际付款日期</dt><dd class="jg-mono-code">{{ detail.paidOn }}</dd></div>
          <div><dt>实际付款金额</dt><dd><strong class="backfill-detail__amount">{{ formatLedgerMoney(detail.paidAmountYuan) }}</strong></dd></div>
          <div v-if="detail.attachedBankFee || detail.plannedBankFeeCents">
            <dt>随单银行手续费</dt>
            <dd>
              <template v-if="detail.attachedBankFee">
                <strong>{{ formatLedgerMoney(detail.attachedBankFee.amountYuan) }}</strong>
                <t-button
                  variant="text"
                  theme="primary"
                  size="small"
                  @click="router.push(`/资金账户/银行扣费/${encodeURIComponent(detail.attachedBankFee.id)}`)"
                >
                  查看手续费单（{{ detail.attachedBankFee.code }}）
                </t-button>
              </template>
              <span v-else-if="detail.plannedBankFeeCents">
                预计 {{ formatLedgerMoney(centsTextToInputYuanText(detail.plannedBankFeeCents)) }}（复核确认后同步生效）
              </span>
            </dd>
          </div>
          <div><dt>归属项目</dt><dd>{{ detail.projectName }}</dd></div>
          <div><dt>费用分类</dt><dd>{{ detail.expenseCategory || '—' }}</dd></div>
          <div>
            <dt>收款方 / 借款人</dt>
            <dd class="backfill-detail__payee">
              <span>{{ detail.payeeName }}</span>
              <JgStatusTag
                v-if="detail.businessType === 'employee_loan' && !detail.loanBorrowerUserId"
                label="非系统内人员"
                tone="warning"
                size="small"
              />
              <small
                v-if="detail.businessType === 'employee_loan' && !detail.loanBorrowerUserId && detail.loanBorrowerPhone"
                class="backfill-detail__phone"
              >（{{ detail.loanBorrowerPhone }}）</small>
            </dd>
          </div>
          <div><dt>线下原始单号</dt><dd>{{ detail.offlineDocumentNo || '—' }}</dd></div>
          <div class="is-wide"><dt>业务摘要</dt><dd>{{ detail.summary }}</dd></div>
          <div class="is-wide"><dt>付款原因</dt><dd>{{ detail.reason }}</dd></div>
          <div
            v-if="detail.note"
            class="is-wide"
          >
            <dt>补充备注</dt><dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </section>

      <section
        v-if="detail.businessType === 'employee_loan'"
        class="jg-surface-panel backfill-detail__card"
      >
        <h3>员工暂支冲抵与挂账明细</h3>
        <dl class="backfill-detail__kv">
          <div><dt>冲抵状态</dt><dd>{{ loanOffsetLabel(detail.loanOffsetStatus) }}</dd></div>
          <div><dt>原暂支金额</dt><dd>{{ formatLedgerMoney(detail.paidAmountYuan) }}</dd></div>
          <div><dt>已发票冲抵入成本</dt><dd>{{ formatLedgerMoney(detail.loanOffsetAmountYuan) }}</dd></div>
          <div><dt>已退回现金</dt><dd>{{ formatLedgerMoney(detail.loanRepaidAmountYuan) }}</dd></div>
          <div><dt>挂账员工暂支余额</dt><dd><strong>{{ formatLedgerMoney(detail.remainingLoanAmountYuan) }}</strong></dd></div>
        </dl>
      </section>

      <section
        v-if="detail.allocations.length"
        class="jg-surface-panel backfill-detail__card"
      >
        <h3>扣减资金来源与项目池明细</h3>
        <ul class="backfill-detail__list">
          <li
            v-for="item in detail.allocations"
            :key="item.sourceBatchId"
          >
            <span>{{ item.sourceName }} · {{ item.projectName }}</span>
            <strong>{{ formatLedgerMoney(item.amountYuan) }}</strong>
          </li>
        </ul>
      </section>

      <section class="jg-surface-panel backfill-detail__card">
        <h3>线下签批与付款凭据档案</h3>
        <JgInlineFileGallery
          :items="proofGalleryItems"
          preview-reason="线下已付补录凭据在线预览"
          download-reason="线下已付补录凭据下载"
          empty-message="暂无凭据附件"
        />
      </section>

      <section class="jg-surface-panel backfill-detail__card">
        <h3>办理与复核留痕</h3>
        <dl class="backfill-detail__kv">
          <div><dt>补录制单人</dt><dd>{{ detail.createdByName }}</dd></div>
          <div><dt>提交时间（北京）</dt><dd class="jg-mono-code">{{ formatBeijing(detail.submittedAt) }}</dd></div>
          <div v-if="detail.confirmedByName"><dt>确认 / 复核人</dt><dd>{{ detail.confirmedByName }}</dd></div>
          <div v-if="detail.confirmedAt"><dt>生效时间（北京）</dt><dd class="jg-mono-code">{{ formatBeijing(detail.confirmedAt) }}</dd></div>
          <div
            v-if="detail.reviewNote"
            class="is-wide"
          >
            <dt>复核意见</dt><dd>{{ detail.reviewNote }}</dd>
          </div>
          <div
            v-if="detail.selfReviewReason"
            class="is-wide"
          >
            <dt>自审说明</dt><dd>{{ detail.selfReviewReason }}</dd>
          </div>
        </dl>
      </section>
      </div>
    </t-loading>

    <t-dialog
      v-model:visible="confirmDialogVisible"
      attach="body"
      header="财务主管复核确认生效"
      :confirm-btn="{ content: '确认复核生效', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitConfirm"
    >
      <t-form
        v-if="detail"
        label-align="top"
        :disabled="busy"
      >
        <t-alert
          v-if="actionError"
          theme="error"
          class="backfill-dialog-alert"
          :message="actionError"
        />
        <div
          v-if="detail.openingTreatment === 'post_opening_deduct'"
          class="backfill-dialog-sources"
        >
          <p class="backfill-dialog-hint">
            本次确认将从「{{ detail.accountName }}」扣减 {{ formatLedgerMoney(detail.paidAmountYuan) }}：
          </p>
          <FundSourceAutoPoolFieldset
            v-model:manual-mode="confirmManualSourceMode"
            v-model:allocations="confirmAllocationsModel"
            :account-kind="detail.accountKind === 'public_cash' ? 'public_cash' : 'company'"
            :account-name="detail.accountName"
            :available-balance-yuan="detail.currentAccountBalanceYuan"
            :sources="confirmAutoPoolSources"
            unit="yuan"
            :disabled="busy"
          />
        </div>
        <t-form-item
          label="复核意见"
          required-mark
        >
          <t-textarea
            v-model="confirmForm.reviewNote"
            placeholder="例如：已核对线下签批件及付款回单原件，同意入账"
          />
        </t-form-item>
        <t-form-item
          v-if="detail.requiresSelfReview"
          label="自审原因"
          required-mark
        >
          <t-textarea
            v-model="confirmForm.selfReviewReason"
            placeholder="本人发起的补录单据须说明自审原因"
          />
        </t-form-item>
        <t-form-item
          v-if="detail.requiresSelfReview"
          label="本人当前密码"
          required-mark
        >
          <t-input
            v-model="confirmForm.confirmationPassword"
            type="password"
            placeholder="请输入本人当前登录密码"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <t-dialog
      v-model:visible="returnDialogVisible"
      attach="body"
      header="退回补录单据"
      :confirm-btn="{ content: '确认退回', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitReturn"
    >
      <t-form
        label-align="top"
        :disabled="busy"
      >
        <t-alert
          v-if="actionError"
          theme="error"
          class="backfill-dialog-alert"
          :message="actionError"
        />
        <t-form-item
          label="退回原因"
          required-mark
        >
          <t-textarea
            v-model="returnForm.returnReason"
            placeholder="请说明需补充的凭据或修改的金额/项目信息"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <t-dialog
      v-model:visible="reverseDialogVisible"
      attach="body"
      header="冲销作废已生效补录单据"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitReverse"
    >
      <t-alert
        v-if="actionError"
        theme="error"
        class="backfill-dialog-alert"
        :message="actionError"
      />
      <t-alert
        theme="warning"
        message="冲销作废不会删除原记录，将生成红字回补流水把金额退回原账户与原来源池，并同步冲回项目成本与员工暂支挂账余额。"
      />
      <t-form
        label-align="top"
        :disabled="busy"
      >
        <t-form-item
          label="冲销作废原因"
          required-mark
        >
          <t-textarea
            v-model="reverseForm.reason"
            placeholder="例如：金额录错或重复补录，需冲销重录"
          />
        </t-form-item>
        <t-form-item
          label="本人当前密码"
          required-mark
        >
          <t-input
            v-model="reverseForm.confirmationPassword"
            type="password"
            placeholder="请输入本人当前登录密码确认冲销"
          />
        </t-form-item>
      </t-form>
    </t-dialog>
    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="确认撤回线下已付补录"
      :facts="withdrawFacts"
      extra-hint="撤回后单据将回到草稿状态，财务主管将无法继续复核，您可编辑草稿、重新提交或放弃。"
      :loading="busy"
      :error="withdrawError"
      @confirm="submitWithdraw"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      header="放弃线下补录单据"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitCancel"
    >
      <t-form
        label-align="top"
        :disabled="busy"
      >
        <t-alert
          v-if="actionError"
          theme="error"
          class="backfill-dialog-alert"
          :message="actionError"
        />
        <t-alert
          theme="warning"
          message="放弃后该补录单据将转为「已放弃」终态并保留审计留痕，不可再修改或提交复核。"
        />
        <t-form-item label="放弃原因（选填）">
          <t-textarea
            v-model="cancelForm.cancelReason"
            placeholder="选填：可说明放弃原因（例如：录错账户或改用正式申请流程）"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <ApprovalProgressPanel
      v-if="detail"
      business-type="offline_paid_backfill"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.updatedAt}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn))"
      summary-label="线下已付款补录复核"
      primary-label="复核确认生效"
      secondary-label="退回修改"
      :show-secondary="Boolean(detail?.canReturn)"
      :primary-disabled="busy || !detail?.canConfirm"
      :primary-disabled-reason="busy ? '正在提交操作，请稍候' : !detail?.canConfirm ? '当前状态暂无复核确认权限' : ''"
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

.backfill-detail {
  display: grid;
  gap: var(--jg-space-md);
}

.backfill-detail__card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-lg);
}

.backfill-detail__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.backfill-detail__card h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.backfill-detail__kv {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-lg);
}

.backfill-detail__kv > div {
  display: grid;
  gap: 2px;
}

.backfill-detail__kv > div.is-wide {
  grid-column: 1 / -1;
}

.backfill-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.backfill-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.backfill-detail__payee {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.backfill-detail__phone {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.backfill-detail__amount {
  font-size: var(--jg-font-size-summary-value);
  color: var(--jg-color-danger);
  font-variant-numeric: tabular-nums;
}

.backfill-detail__list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: var(--jg-space-xs);
}

.backfill-detail__list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  font-size: var(--jg-font-size-body);
}

.backfill-detail__list li:last-child {
  border-bottom: 0;
}

.backfill-dialog-alert {
  margin-bottom: var(--jg-space-sm);
}

.backfill-dialog-sources {
  display: grid;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-md);
}

.backfill-dialog-hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.backfill-dialog-source-row {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
  font-size: var(--jg-font-size-meta);
}
</style>
