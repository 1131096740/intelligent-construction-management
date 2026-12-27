<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { toastSuccess } from "../../lib/feedback-toast";
import {
  cancelBankFee,
  confirmBankFee,
  fetchBankFeeDetail,
  fetchBankFeeSummary,
  resubmitBankFee,
  returnBankFee,
  reverseBankFee,
  withdrawBankFee,
  type BankFeeEvidenceFile,
  type BankFeeRecord,
  type BankFeeSummaryResponse
} from "../../api/bank-fee.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchFundAccount } from "../../api/fund-account.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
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
import {
  formatBankFeeSourceBatchLabel,
  resolveBankFeeOriginLink
} from "./bank-fee.helpers";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<BankFeeRecord | null>(null);
const yearSummary = ref<BankFeeSummaryResponse | null>(null);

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

const isFinanceDirector = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].includes(
    "finance_director"
  )
);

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
    row.entryModeLabel,
    row.openingTreatmentLabel,
    `基准核对日 ${row.anchorAsOfDate}`
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "扣费公司对公户", value: row.companyName },
    { label: "费用类别", value: row.feeCategoryLabel },
    { label: "费用归属", value: row.costAttributionLabel },
    { label: "经办人", value: row.createdBy.name }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "扣费金额", value: row.amountYuan, isHero: true, tone: "outflow" },
    { label: "实际扣费日期", value: row.occurredOn },
    ...(row.sourceBusinessCodeSnapshot
      ? [{ label: "关联原出款单", value: row.sourceBusinessCodeSnapshot }]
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
  return statusDisplayLabel.value || "办理中";
});

const headerNextStep = computed(() => {
  const status = detail.value?.status;
  if (status === "pending_review") return "等待财务主管复核确认生效";
  if (status === "draft") return "核对扣费明细后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已计入公司财务费用台账，可查阅留痕与来源批次";
  return "历史记录已保留审计留痕";
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "扣费对公户", value: row.companyName },
    { label: "费用类别", value: row.feeCategoryLabel },
    { label: "扣费金额", value: formatLedgerMoney(row.amountYuan), emphasis: true }
  ];
});

const originLink = computed(() =>
  detail.value ? resolveBankFeeOriginLink(detail.value) : null
);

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
      id: `bank-fee-evidence-${file.id}`,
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

const showReverseAction = computed(() => {
  const row = detail.value;
  if (!row) return false;
  if (row.availableActions.canReverse) return true;
  return (
    isFinanceDirector.value &&
    row.status === "confirmed" &&
    Boolean(row.availableActions.reverseBlockedReason)
  );
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

let loadRequestId = 0;

function resetTransientState() {
  loadError.value = "";
  actionError.value = "";
  detail.value = null;
  yearSummary.value = null;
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
    const loaded = await fetchBankFeeDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
    const summaryYear = loaded.occurredOn.slice(0, 4);
    const summary = await fetchBankFeeSummary({
      companyEntityId: loaded.companyEntityId,
      year: /^\d{4}$/u.test(summaryYear) ? summaryYear : undefined
    }).catch(() => null);
    if (requestId !== loadRequestId) return;
    yearSummary.value = summary;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取银行扣费详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadBankFeeFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权下载该凭证附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function confirmBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof confirmBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmBankFee(id, payload);
}

async function returnBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof returnBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnBankFee(id, payload);
}

async function withdrawBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof withdrawBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawBankFee(id, payload);
}

async function resubmitBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitBankFee(id, payload);
}

async function cancelBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof cancelBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelBankFee(id, payload);
}

async function reverseBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof reverseBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseBankFee(id, payload);
}

async function downloadFile(file: BankFeeEvidenceFile) {
  actionError.value = "";
  try {
    await downloadBankFeeFileWithCapability(file.id, {});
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
    detail.value = await confirmBankFeeWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      idempotencyKey: confirmForm.idempotencyKey
    });
    confirmDialogVisible.value = false;
    toastSuccess("历史银行扣费复核确认已生效");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "bank_fee_registration",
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
        businessType: "bank_fee_registration",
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
    detail.value = await returnBankFeeWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回经办人修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "bank_fee_registration",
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
        businessType: "bank_fee_registration",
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
    detail.value = await withdrawBankFeeWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/bank-fees/${id}/withdraw`);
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
    const feeSourceAllocations =
      row.openingTreatment === "post_opening_deduct" && row.sourceAllocations.length > 0
        ? row.sourceAllocations.map((alloc) => ({
            sourceBatchId: alloc.sourceBatchId,
            amountYuan: alloc.amountYuan
          }))
        : undefined;
    detail.value = await resubmitBankFeeWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: row.openingTreatment,
      feeCategory: row.feeCategory,
      amountYuan: row.amountYuan,
      occurredOn: row.occurredOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFileId,
      note: row.note,
      ...(feeSourceAllocations ? { feeSourceAllocations } : {})
    });
    broadcastWorkItemsMutated(auth.user?.id, `/bank-fees/${row.id}/resubmit`);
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
    detail.value = await cancelBankFeeWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(trimmedReason ? { cancelReason: trimmedReason } : {})
    });
    cancelDialogVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/bank-fees/${id}/cancel`);
    toastSuccess(wasDraft ? "已放弃该草稿单据" : "已放弃该退回单");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放弃失败");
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
    actionError.value = "请填写冲销原因并输入本人当前密码";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    let expectedRegistrationId: string | null = null;
    if (detail.value.openingTreatment === "post_opening_deduct") {
      const account = await fetchFundAccount(detail.value.scopeKey);
      expectedRegistrationId = account.currentRegistrationId ?? detail.value.registrationId;
    }
    detail.value = await reverseBankFeeWithCapability(detail.value.id, {
      expectedRegistrationId,
      idempotencyKey: reverseForm.idempotencyKey,
      reason: reverseForm.reason.trim(),
      confirmationPassword: reverseForm.confirmationPassword
    });
    reverseForm.confirmationPassword = "";
    reverseDialogVisible.value = false;
    toastSuccess("已完成银行扣费冲销作废");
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
    title="银行手续费与扣费详情"
    subtitle="公司对公户银行扣费台账详情、资金来源批次扣减追踪、复核留痕与跨余额核对更正冲销保护。"
    :business-code="detail?.code"
    back-to="/资金账户"
    back-label="返回资金账户"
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

    <t-loading :loading="loading" text="正在加载银行扣费详情…">
      <div
        v-if="!loading && detail"
        class="bank-fee-detail"
      >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`银行手续费与扣费 · ${detail.companyName}`"
        :status="statusDisplayLabel"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.evidenceReference"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.createdBy.name"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/资金账户"
        back-label="返回资金账户"
      >
        <template #actions>
          <t-button
            v-if="detail.availableActions.canConfirm"
            theme="primary"
            :disabled="busy"
            @click="openConfirmDialog"
          >
            复核确认生效
          </t-button>
          <t-button
            v-if="detail.availableActions.canReturn"
            variant="outline"
            :disabled="busy"
            @click="openReturnDialog"
          >
            退回修改
          </t-button>
          <t-button
            v-if="detail.availableActions.canWithdraw"
            variant="outline"
            :disabled="busy"
            @click="openWithdrawDialog"
          >
            撤回
          </t-button>
          <t-button
            v-if="detail.availableActions.canEditDraft"
            theme="primary"
            variant="outline"
            :disabled="busy"
            @click="router.push(`/资金账户/银行扣费/${encodeURIComponent(detail.id)}/修改`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="isDraftStatus && detail.availableActions.canResubmit"
            theme="primary"
            :loading="busy"
            :disabled="busy"
            @click="submitDraftResubmit"
          >
            重新提交
          </t-button>
          <t-button
            v-else-if="detail.availableActions.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="router.push(`/资金账户/银行扣费/${encodeURIComponent(detail.id)}/修改`)"
          >
            修改并重新提交
          </t-button>
          <t-button
            v-if="detail.availableActions.canCancel"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openCancelDialog"
          >
            {{ isDraftStatus ? '放弃草稿' : '放弃退回单' }}
          </t-button>
          <JgActionButton
            v-if="showReverseAction"
            theme="danger"
            variant="outline"
            :disabled="busy || !detail.availableActions.canReverse"
            :disabled-reason="
              busy
                ? '正在提交操作，请稍候'
                : !detail.availableActions.canReverse
                  ? detail.availableActions.reverseBlockedReason || '当前记录已通过核算锁定，暂不可冲销作废'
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
          v-if="
            isFinanceDirector &&
            detail.status === 'confirmed' &&
            !detail.availableActions.canReverse &&
            detail.availableActions.reverseBlockedReason
          "
          theme="warning"
          :message="`冲销保护：${detail.availableActions.reverseBlockedReason}`"
        />

        <dl class="bank-fee-detail__kv">
          <div>
            <dt>扣费公司对公户</dt>
            <dd>{{ detail.companyName }}</dd>
          </div>
          <div>
            <dt>实际扣费日期</dt>
            <dd class="jg-mono-code">{{ detail.occurredOn }}</dd>
          </div>
          <div>
            <dt>费用类别</dt>
            <dd>{{ detail.feeCategoryLabel }}</dd>
          </div>
          <div>
            <dt>费用归属</dt>
            <dd>{{ detail.costAttributionLabel }}（不摊入项目成本）</dd>
          </div>
          <div>
            <dt>扣费金额</dt>
            <dd class="jg-money">{{ formatLedgerMoney(detail.amountYuan) }}</dd>
          </div>
          <div v-if="detail.entryMode === 'attached_to_payment'">
            <dt>关联原出款单</dt>
            <dd>
              <span>{{ detail.sourceBusinessTypeLabel || '关联业务单' }}</span>
              <span
                v-if="detail.sourceBusinessCodeSnapshot"
                class="jg-mono-code"
              > · {{ detail.sourceBusinessCodeSnapshot }}</span>
              <t-button
                v-if="originLink"
                variant="text"
                theme="primary"
                size="small"
                @click="router.push(originLink.path)"
              >
                {{ originLink.label }}
              </t-button>
            </dd>
          </div>
          <div>
            <dt>扣费摘要 / 核对说明</dt>
            <dd>{{ detail.evidenceReference }}</dd>
          </div>
          <div v-if="detail.note">
            <dt>备注说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="凭证附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          v-if="evidenceGalleryItems.length"
          :items="evidenceGalleryItems"
          preview-reason="银行扣费凭证在线预览"
          download-reason="银行扣费凭证下载"
        />
        <p
          v-else-if="detail.entryMode === 'attached_to_payment'"
          class="bank-fee-detail__hint"
        >
          随单手续费跟随原出款单凭据
        </p>
        <p
          v-else
          class="bank-fee-detail__hint"
        >
          未上传附件
        </p>
      </t-card>

      <t-card
        v-if="detail.sourceAllocations.length"
        title="资金来源批次扣减明细"
        :bordered="true"
      >
        <p class="bank-fee-detail__hint">
          以下记录精确对应本次扣费扣减的账户来源批次（冲销时将按此精准回补对应后代批次余额，绝不摊入项目经营成本）。
        </p>
        <div class="bank-fee-detail__alloc-list">
          <div
            v-for="alloc in detail.sourceAllocations"
            :key="alloc.id"
            class="bank-fee-detail__alloc-row"
          >
            <span>{{ formatBankFeeSourceBatchLabel(alloc) }}</span>
            <strong class="jg-money">{{ formatLedgerMoney(alloc.amountYuan) }}</strong>
          </div>
        </div>
      </t-card>

      <t-card
        v-if="yearSummary"
        :title="`${detail.companyName} · ${yearSummary.year || detail.occurredOn.slice(0, 4)} 年公司银行手续费汇总`"
        :bordered="true"
      >
        <dl class="bank-fee-detail__kv">
          <div>
            <dt>年度已生效累计笔数</dt>
            <dd>{{ yearSummary.totalConfirmedCount }} 笔</dd>
          </div>
          <div>
            <dt>年度已生效累计金额</dt>
            <dd class="jg-money">{{ formatLedgerMoney(yearSummary.totalConfirmedAmountYuan) }}</dd>
          </div>
          <div>
            <dt>其中核对日后实扣（{{ yearSummary.confirmedPostOpeningCount }} 笔）</dt>
            <dd class="jg-money">{{ formatLedgerMoney(yearSummary.confirmedPostOpeningAmountYuan) }}</dd>
          </div>
          <div>
            <dt>其中核对日前已含期初（{{ yearSummary.confirmedIncludedInOpeningCount }} 笔）</dt>
            <dd class="jg-money">{{ formatLedgerMoney(yearSummary.confirmedIncludedInOpeningAmountYuan) }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="办理与复核留痕"
        :bordered="true"
      >
        <dl class="bank-fee-detail__kv">
          <div>
            <dt>经办人 / 制单时间</dt>
            <dd>{{ detail.createdBy.name }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div v-if="detail.confirmedAt">
            <dt>确认生效 / 复核人</dt>
            <dd>
              {{ detail.confirmedBy?.name || '—' }} · {{ formatTime(detail.confirmedAt) }}
              <span v-if="detail.reviewNote">（{{ detail.reviewNote }}）</span>
            </dd>
          </div>
          <div v-if="detail.returnedAt">
            <dt>退回记录</dt>
            <dd>
              {{ detail.returnedBy?.name || '—' }} · {{ formatTime(detail.returnedAt) }}（{{ detail.returnReason }}）
            </dd>
          </div>
          <div v-if="detail.cancelledAt">
            <dt>放弃记录</dt>
            <dd>
              {{ detail.cancelledBy?.name || '—' }} · {{ formatTime(detail.cancelledAt) }}（{{ detail.cancelReason }}）
            </dd>
          </div>
          <div v-if="detail.reversedAt">
            <dt>冲销作废记录</dt>
            <dd>
              {{ detail.reversedBy?.name || '—' }} · {{ formatTime(detail.reversedAt) }}（{{ detail.reversalReason }}）
            </dd>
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
      <div class="bank-fee-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认后该笔核对日前历史银行扣费将正式生效（不动当前账户余额），纳入公司财务费用台账统计。</p>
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
      <div class="bank-fee-detail__dialog-body">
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
      title="确认撤回银行扣费复核申请"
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
      <div class="bank-fee-detail__dialog-body">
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
      header="冲销作废银行扣费"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      @confirm="submitReverse"
    >
      <div class="bank-fee-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>冲销作废为高危不可逆操作，必须输入本人当前登录密码二次确认（若为核对日后实扣将精准回补原来源后代批次余额）。</p>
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
      business-type="bank_fee_registration"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.updatedAt}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.availableActions.canConfirm || detail.availableActions.canReturn))"
      summary-label="银行扣费复核办理"
      primary-label="复核确认生效"
      secondary-label="退回修改"
      :show-secondary="Boolean(detail?.availableActions.canReturn)"
      :primary-disabled="busy || !detail?.availableActions.canConfirm"
      :primary-disabled-reason="busy ? '正在提交操作，请稍候' : !detail?.availableActions.canConfirm ? '当前状态暂无复核确认权限' : ''"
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

.bank-fee-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.bank-fee-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  margin: var(--jg-space-md) 0 0;
}

.bank-fee-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
  margin-bottom: var(--jg-space-xs);
}

.bank-fee-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.bank-fee-detail__hint {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.bank-fee-detail__alloc-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.bank-fee-detail__alloc-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.bank-fee-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
</style>
