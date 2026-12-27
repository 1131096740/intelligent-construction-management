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
import type { FundReceiptEvidenceFile } from "../../api/fund-account-advance.api";
import {
  cancelNonOperatingIncome,
  confirmNonOperatingIncome,
  fetchNonOperatingIncomeDetail,
  resubmitNonOperatingIncome,
  returnNonOperatingIncome,
  reverseNonOperatingIncome,
  withdrawNonOperatingIncome,
  type NonOperatingIncomeRecord
} from "../../api/non-operating-income.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const route = useRoute();
const router = useRouter();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<NonOperatingIncomeRecord | null>(null);

const confirmDialogVisible = ref(false);
const confirmForm = reactive({ reviewNote: "", idempotencyKey: "" });

const returnDialogVisible = ref(false);
const returnForm = reactive({ returnReason: "" });

const cancelDialogVisible = ref(false);
const cancelForm = reactive({ cancelReason: "" });

const withdrawDialogVisible = ref(false);
const withdrawError = ref("");

const reverseDialogVisible = ref(false);
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const statusTone = computed(() => {
  const s = detail.value?.status;
  if (s === "confirmed") return "success" as const;
  if (s === "pending_review") return "warning" as const;
  if (s === "returned" || s === "reversed") return "danger" as const;
  return "default" as const;
});

const statusDisplayLabel = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.status === "draft") return row.statusLabel || "草稿";
  return row.statusLabel;
});

const isDraftStatus = computed(() => detail.value?.status === "draft");

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    row.openingTreatmentLabel,
    row.incomeCategoryLabel,
    `基准核对日 ${row.anchorAsOfDate}`
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    {
      label: "收入归属",
      value: row.project ? `${row.project.name}（${row.project.code}）` : (row.projectName || "公司日常")
    },
    { label: "付款方 / 来源", value: row.payerName },
    { label: "收款资金账户", value: row.accountName },
    { label: "制单人", value: row.createdByName }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "实收金额", value: row.amountYuan, isHero: true, tone: "inflow" },
    { label: "实际到账日期", value: row.receivedOn }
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
  return statusDisplayLabel.value || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "pending_review") return "等待财务主管复核确认生效";
  if (status === "draft") return "核对收入明细后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已计入营业外收入台账，凭证与留痕可随时查阅";
  return "历史记录已保留审计留痕";
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "收款账户", value: row.accountName },
    { label: "收入分类", value: row.incomeCategoryLabel },
    { label: "实收金额", value: formatLedgerMoney(row.amountYuan), emphasis: true }
  ];
});

function formatCentsToPlainYuan(amountCents: string, fallbackYuan: string): string {
  if (/^\d+$/u.test(amountCents)) {
    const cents = BigInt(amountCents);
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
  }
  return fallbackYuan;
}

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadFundEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadFundEvidence.value;
  return [
    {
      id: `non-operating-income-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该凭证",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    }
  ];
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
  confirmForm.idempotencyKey = "";
  returnDialogVisible.value = false;
  returnForm.returnReason = "";
  cancelDialogVisible.value = false;
  cancelForm.cancelReason = "";
  withdrawDialogVisible.value = false;
  withdrawError.value = "";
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
    const loaded = await fetchNonOperatingIncomeDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取营业外收入详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadNonOperatingIncomeFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该凭证附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function confirmNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof confirmNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmNonOperatingIncome(id, payload);
}

async function returnNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof returnNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnNonOperatingIncome(id, payload);
}

async function withdrawNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof withdrawNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawNonOperatingIncome(id, payload);
}

async function resubmitNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitNonOperatingIncome(id, payload);
}

async function cancelNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof cancelNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelNonOperatingIncome(id, payload);
}

async function reverseNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof reverseNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseNonOperatingIncome(id, payload);
}

async function downloadFile(file: FundReceiptEvidenceFile) {
  actionError.value = "";
  try {
    await downloadNonOperatingIncomeFileWithCapability(file.id, {});
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "凭证下载失败");
  }
}

function openConfirmDialog() {
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.idempotencyKey = crypto.randomUUID();
  confirmDialogVisible.value = true;
}

async function submitConfirm() {
  if (!detail.value) return;
  if (!confirmForm.reviewNote.trim()) {
    actionError.value = "请填写财务主管复核意见";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await confirmNonOperatingIncomeWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      idempotencyKey: confirmForm.idempotencyKey
    });
    confirmDialogVisible.value = false;
    toastSuccess("复核确认已生效");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "non_operating_income",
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
        businessType: "non_operating_income",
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
    detail.value = await returnNonOperatingIncomeWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回经办人修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "non_operating_income",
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
        businessType: "non_operating_income",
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
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  withdrawDialogVisible.value = false;
  withdrawError.value = "";
}

async function submitWithdraw(reason: string) {
  if (!detail.value) return;
  busy.value = true;
  withdrawError.value = "";
  actionError.value = "";
  try {
    const id = detail.value.id;
    detail.value = await withdrawNonOperatingIncomeWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${id}/withdraw`);
    toastSuccess("已撤回至草稿，可编辑后重新提交或放弃");
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败");
  } finally {
    busy.value = false;
  }
}

async function submitDraftResubmit() {
  if (!detail.value || detail.value.status !== "draft") return;
  busy.value = true;
  actionError.value = "";
  try {
    const row = detail.value;
    detail.value = await resubmitNonOperatingIncomeWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: row.openingTreatment,
      projectId: row.projectId,
      incomeCategory: row.incomeCategory,
      payerName: row.payerName,
      amountYuan: formatCentsToPlainYuan(row.amountCents, row.amountYuan),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFile?.id ?? null,
      note: row.note
    });
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${row.id}/resubmit`);
    toastSuccess("已重新提交财务主管复核");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "重新提交失败");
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
  const trimmedReason = cancelForm.cancelReason.trim();
  if (!isDraftStatus.value && !trimmedReason) {
    actionError.value = "请填写放弃原因";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    const id = detail.value.id;
    const wasDraft = isDraftStatus.value;
    detail.value = await cancelNonOperatingIncomeWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(trimmedReason ? { cancelReason: trimmedReason } : {})
    });
    cancelDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${id}/cancel`);
    toastSuccess(wasDraft ? "已放弃该草稿单据" : "已放弃该退回单");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放弃失败");
  } finally {
    busy.value = false;
  }
}

async function openReverseDialog() {
  actionError.value = "";
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseDialogVisible.value = true;
  const targetId = detail.value?.id;
  if (!targetId) return;
  try {
    const fresh = await fetchNonOperatingIncomeDetail(targetId);
    if (detail.value?.id === targetId) {
      detail.value = fresh;
    }
  } catch {
    // Keep loaded detail; submit will report any server error cleanly.
  }
}

async function submitReverse() {
  if (!detail.value) return;
  if (!reverseForm.reason.trim() || !reverseForm.confirmationPassword.trim()) {
    actionError.value = "请填写冲销原因并输入本人当前密码";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    const latest = await fetchNonOperatingIncomeDetail(detail.value.id).catch(() => detail.value!);
    detail.value = latest;
    await reverseNonOperatingIncomeWithCapability(latest.id, {
      expectedRegistrationId:
        latest.openingTreatment === "post_opening_add"
          ? (latest.currentAccountRegistrationId ?? null)
          : undefined,
      idempotencyKey: reverseForm.idempotencyKey,
      reason: reverseForm.reason.trim(),
      confirmationPassword: reverseForm.confirmationPassword
    });
    reverseForm.confirmationPassword = "";
    reverseDialogVisible.value = false;
    toastSuccess("已完成冲销作废");
    await load();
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
    title="营业外收入详情"
    subtitle="营业外收入台账、项目经营总账汇总视图、复核与冲销保护。"
    :business-code="detail?.code"
    back-to="/资金账户?tab=non-operating-income"
    back-label="返回营业外收入列表"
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

    <t-loading :loading="loading" text="正在加载营业外收入详情…">
      <div
        v-if="!loading && detail"
        class="fund-receipt-detail"
      >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`营业外收入 · ${detail.incomeCategoryLabel}`"
        :status="statusDisplayLabel"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.evidenceReference"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.createdByName"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/资金账户?tab=non-operating-income"
        back-label="返回营业外收入列表"
      >
        <template #actions>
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
            撤回
          </t-button>
          <t-button
            v-if="detail.canEditDraft"
            theme="primary"
            variant="outline"
            :disabled="busy"
            @click="router.push(`/资金账户/营业外收入/${encodeURIComponent(detail.id)}/修改`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="isDraftStatus && detail.canResubmit"
            theme="primary"
            :loading="busy"
            :disabled="busy"
            @click="submitDraftResubmit"
          >
            重新提交
          </t-button>
          <t-button
            v-else-if="detail.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="router.push(`/资金账户/营业外收入/${encodeURIComponent(detail.id)}/修改`)"
          >
            修改并重新提交
          </t-button>
          <t-button
            v-if="detail.canCancel"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openCancelDialog"
          >
            {{ isDraftStatus ? '放弃草稿' : '放弃退回单' }}
          </t-button>
          <JgActionButton
            v-if="detail.canReverse"
            theme="danger"
            variant="outline"
            :disabled="busy || !detail.reversible"
            :disabled-reason="busy ? '正在提交操作，请稍候' : !detail.reversible ? (detail.reverseBlockedReason || '当前记录已通过核算锁定，暂不可冲销作废') : ''"
            @click="openReverseDialog"
          >
            冲销作废
          </JgActionButton>
        </template>
      </JgDetailHeader>

      <t-card :bordered="true">
        <t-alert
          v-if="detail.canReverse && !detail.reversible && detail.reverseBlockedReason"
          theme="warning"
          :message="`冲销保护：${detail.reverseBlockedReason}`"
        />

        <dl class="fund-receipt-detail__kv">
          <div><dt>收款资金账户</dt><dd>{{ detail.accountName }}</dd></div>
          <div><dt>实际到账日期</dt><dd class="jg-mono-code">{{ detail.receivedOn }}</dd></div>
          <div><dt>收入归属</dt><dd>{{ detail.project ? `${detail.project.name}（${detail.project.code}）` : (detail.projectName || '公司日常') }}</dd></div>
          <div><dt>收入分类</dt><dd>{{ detail.incomeCategoryLabel }}</dd></div>
          <div><dt>付款方 / 来源</dt><dd>{{ detail.payerName }}</dd></div>
          <div><dt>实收金额</dt><dd class="jg-money">{{ formatLedgerMoney(detail.amountYuan) }}</dd></div>
          <div><dt>到账核对依据</dt><dd>{{ detail.evidenceReference }}</dd></div>
          <div v-if="detail.note"><dt>备注说明</dt><dd>{{ detail.note }}</dd></div>
        </dl>
      </t-card>

      <t-card
        title="凭证附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="营业外收入凭证在线预览"
          download-reason="营业外收入凭证下载"
          empty-message="未上传附件"
        />
      </t-card>

      <t-card
        title="办理与复核留痕"
        :bordered="true"
      >
        <dl class="fund-receipt-detail__kv">
          <div><dt>制单人 / 时间</dt><dd>{{ detail.createdByName }} · {{ formatTime(detail.createdAt) }}</dd></div>
          <div v-if="detail.confirmedAt">
            <dt>确认生效 / 复核人</dt>
            <dd>{{ detail.confirmedByName || '—' }} · {{ formatTime(detail.confirmedAt) }}<span v-if="detail.reviewNote">（{{ detail.reviewNote }}）</span></dd>
          </div>
          <div v-if="detail.returnedAt">
            <dt>退回记录</dt>
            <dd>{{ detail.returnedByName || '—' }} · {{ formatTime(detail.returnedAt) }}（{{ detail.returnReason }}）</dd>
          </div>
          <div v-if="detail.cancelledAt">
            <dt>放弃记录</dt>
            <dd>{{ detail.cancelledByName || '—' }} · {{ formatTime(detail.cancelledAt) }}（{{ detail.cancelReason }}）</dd>
          </div>
          <div v-if="detail.reversedAt">
            <dt>冲销作废记录</dt>
            <dd>{{ detail.reversedByName || '—' }} · {{ formatTime(detail.reversedAt) }}（{{ detail.reversalReason }}）</dd>
          </div>
        </dl>
      </t-card>
      </div>
    </t-loading>

    <t-dialog
      v-model:visible="confirmDialogVisible"
      attach="body"
      header="财务主管复核确认"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      @confirm="submitConfirm"
    >
      <div class="fund-receipt-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认后该笔历史营业外收入将正式生效（不动当前账户余额），归属项目的记录将同步计入项目营业外收入与综合经营盈亏。</p>
        <t-textarea
          v-model="confirmForm.reviewNote"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请输入财务主管复核意见（必填）"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="returnDialogVisible"
      attach="body"
      header="退回修改"
      :confirm-btn="{ content: '确认退回', theme: 'warning', loading: busy }"
      @confirm="submitReturn"
    >
      <div class="fund-receipt-detail__dialog-body">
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
      :visible="withdrawDialogVisible"
      title="确认撤回营业外收入复核申请"
      :facts="withdrawFacts"
      extra-hint="撤回后该单据回到草稿状态，可编辑后重新提交财务主管复核或放弃。"
      :loading="busy"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdrawDialog(); }"
      @confirm="submitWithdraw"
      @cancel="closeWithdrawDialog"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      :header="isDraftStatus ? '放弃草稿单据' : '放弃退回单'"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy }"
      @confirm="submitCancel"
    >
      <div class="fund-receipt-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="cancelForm.cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :placeholder="isDraftStatus ? '放弃原因（选填，不填则默认记为「发起人放弃草稿」）' : '请填写放弃原因（必填）'"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="reverseDialogVisible"
      attach="body"
      header="冲销作废营业外收入"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      @confirm="submitReverse"
    >
      <div class="fund-receipt-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>冲销作废为高危不可逆操作，必须输入本人当前登录密码二次确认。</p>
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
      business-type="non_operating_income"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.revision}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn))"
      summary-label="营业外收入复核办理"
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

.fund-receipt-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.fund-receipt-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  margin: var(--jg-space-md) 0 0;
}

.fund-receipt-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
  margin-bottom: var(--jg-space-xs);
}

.fund-receipt-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.fund-receipt-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
</style>
