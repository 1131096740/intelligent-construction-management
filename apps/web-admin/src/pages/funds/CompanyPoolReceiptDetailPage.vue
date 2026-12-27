<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import {
  cancelCompanyPoolReceipt,
  confirmCompanyPoolReceipt,
  fetchCompanyPoolReceiptDetail,
  resubmitCompanyPoolReceipt,
  returnCompanyPoolReceipt,
  reverseCompanyPoolReceipt,
  withdrawCompanyPoolReceipt,
  type CompanyPoolReceiptRecord
} from "../../api/company-pool-receipt.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { FundReceiptEvidenceFile } from "../../api/fund-account-advance.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { toastSuccess } from "../../lib/feedback-toast";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<CompanyPoolReceiptRecord | null>(null);

const confirmVisible = ref(false);
const confirmForm = reactive({ reviewNote: "" });

const returnVisible = ref(false);
const returnForm = reactive({ returnReason: "" });

const cancelVisible = ref(false);
const cancelForm = reactive({ cancelReason: "" });

const withdrawVisible = ref(false);
const withdrawError = ref("");

const reverseVisible = ref(false);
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
    row.receiptCategoryLabel,
    row.openingTreatmentLabel,
    `核对基准日 ${row.anchorAsOfDate}`
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "资金池归属", value: "公司统筹资金池" },
    { label: "付款方", value: row.payerName },
    { label: "收款账户", value: row.accountName },
    { label: "制单人", value: row.createdByName }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "入账金额", value: row.amountYuan, isHero: true, tone: "inflow" },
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
  if (status === "draft") return "核对入账依据后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已计入公司统筹资金池，凭据与留痕可随时查阅";
  return "历史记录已保留审计留痕";
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "入账账户", value: row.accountName },
    { label: "收款类别", value: row.receiptCategoryLabel },
    { label: "入账金额", value: formatLedgerMoney(row.amountYuan), emphasis: true }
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
      id: `company-pool-evidence-${file.id}`,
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
  confirmVisible.value = false;
  confirmForm.reviewNote = "";
  returnVisible.value = false;
  returnForm.returnReason = "";
  cancelVisible.value = false;
  cancelForm.cancelReason = "";
  withdrawVisible.value = false;
  withdrawError.value = "";
  reverseVisible.value = false;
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
    const loaded = await fetchCompanyPoolReceiptDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取统筹资金入账详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadCompanyPoolReceiptFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该凭证附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function confirmCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof confirmCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmCompanyPoolReceipt(id, payload);
}

async function returnCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof returnCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnCompanyPoolReceipt(id, payload);
}

async function withdrawCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof withdrawCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawCompanyPoolReceipt(id, payload);
}

async function resubmitCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof resubmitCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitCompanyPoolReceipt(id, payload);
}

async function cancelCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof cancelCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelCompanyPoolReceipt(id, payload);
}

async function reverseCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof reverseCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseCompanyPoolReceipt(id, payload);
}

async function downloadFile(file: FundReceiptEvidenceFile) {
  actionError.value = "";
  try {
    await downloadCompanyPoolReceiptFileWithCapability(file.id, {});
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "附件下载失败");
  }
}

async function submitConfirm() {
  if (!detail.value || !confirmForm.reviewNote.trim()) {
    actionError.value = "请填写财务主管复核意见";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await confirmCompanyPoolReceiptWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      expectedRegistrationId:
        detail.value.openingTreatment === "post_opening_add"
          ? detail.value.currentAccountRegistrationId ?? undefined
          : undefined
    });
    confirmVisible.value = false;
    toastSuccess("已复核确认生效");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "company_pool_receipt",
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
        businessType: "company_pool_receipt",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        confirmVisible.value = false;
        actionError.value = "";
        return;
      }
    }
    actionError.value = formatUnknownApiError(failure, "复核确认失败");
  } finally {
    busy.value = false;
  }
}

async function submitReturn() {
  if (!detail.value || !returnForm.returnReason.trim()) {
    actionError.value = "请填写退回原因";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await returnCompanyPoolReceiptWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnVisible.value = false;
    toastSuccess("已退回给制单人修改");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "company_pool_receipt",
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
        businessType: "company_pool_receipt",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        returnVisible.value = false;
        actionError.value = "";
        return;
      }
    }
    actionError.value = formatUnknownApiError(failure, "退回失败");
  } finally {
    busy.value = false;
  }
}

function openWithdraw() {
  actionError.value = "";
  withdrawError.value = "";
  withdrawVisible.value = true;
}

function closeWithdraw() {
  withdrawVisible.value = false;
  withdrawError.value = "";
}

async function submitWithdraw(reason: string) {
  if (!detail.value) return;
  busy.value = true;
  withdrawError.value = "";
  actionError.value = "";
  try {
    const id = detail.value.id;
    detail.value = await withdrawCompanyPoolReceiptWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(reason ? { reason } : {})
    });
    withdrawVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${id}/withdraw`);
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
    detail.value = await resubmitCompanyPoolReceiptWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: row.openingTreatment,
      receiptCategory: row.receiptCategory,
      sourceLabel: row.sourceLabel,
      payerName: row.payerName,
      amountYuan: formatCentsToPlainYuan(row.amountCents, row.amountYuan),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFile?.id ?? null,
      note: row.note
    });
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${row.id}/resubmit`);
    toastSuccess("已重新提交财务主管复核");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "重新提交失败");
  } finally {
    busy.value = false;
  }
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
    detail.value = await cancelCompanyPoolReceiptWithCapability(id, {
      expectedRevision: detail.value.revision,
      ...(trimmedReason ? { cancelReason: trimmedReason } : {})
    });
    cancelVisible.value = false;
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${id}/cancel`);
    toastSuccess(wasDraft ? "已放弃该草稿单据" : "已放弃");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "放弃失败");
  } finally {
    busy.value = false;
  }
}

function openReverse() {
  actionError.value = "";
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseVisible.value = true;
}

async function submitReverse() {
  if (
    !detail.value ||
    !reverseForm.reason.trim() ||
    !reverseForm.confirmationPassword.trim()
  ) {
    actionError.value = "请填写冲销原因并输入登录密码";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    await reverseCompanyPoolReceiptWithCapability(detail.value.id, {
      reason: reverseForm.reason.trim(),
      expectedRegistrationId:
        detail.value.openingTreatment === "post_opening_add"
          ? detail.value.currentAccountRegistrationId
          : undefined,
      confirmationPassword: reverseForm.confirmationPassword.trim(),
      idempotencyKey: reverseForm.idempotencyKey
    });
    reverseVisible.value = false;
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

onMounted(() => {
  void load();
});
</script>

<template>
  <JgActionPageShell
    :class="{ 'detail-shell--unified-header': Boolean(detail) }"
    :title="detail ? `统筹资金入账 · ${detail.code}` : '统筹资金入账详情'"
    subtitle="公司统筹资金池入账记录：不产生外部借款本金，不写入任何系统内新项目利润。"
    back-label="返回资金账户"
    @back="router.push('/资金账户?tab=company-pool-receipts')"
  >
    <t-alert v-if="loadError" theme="error" class="section-alert" :message="loadError" />
    <t-alert v-if="actionError" theme="error" class="section-alert" :message="actionError" />

    <t-loading :loading="loading">
      <div
        v-if="detail"
        class="detail-stack"
      >
        <JgDetailHeader
          collapsible
          :business-code="detail.code"
          :title="`统筹资金入账 · ${detail.sourceLabel}`"
          :status="statusDisplayLabel"
          :status-tone="statusTone"
          :eyebrow-items="headerEyebrowItems"
          :subtitle="detail.evidenceReference"
          :party-facts="headerPartyFacts"
          :kpi-items="headerKpiItems"
          :owner="detail.createdByName"
          :current-node="headerCurrentNode"
          :next-step="headerNextStep"
          back-to="/资金账户?tab=company-pool-receipts"
          back-label="返回资金账户"
        >
          <template #actions>
            <t-button
              v-if="detail.canConfirm"
              theme="primary"
              @click="confirmVisible = true"
            >
              复核确认生效
            </t-button>
            <t-button
              v-if="detail.canReturn"
              variant="outline"
              @click="returnVisible = true"
            >
              退回修改
            </t-button>
            <t-button
              v-if="detail.canWithdraw"
              variant="outline"
              :disabled="busy"
              @click="openWithdraw"
            >
              撤回
            </t-button>
            <t-button
              v-if="detail.canEditDraft"
              theme="primary"
              variant="outline"
              :disabled="busy"
              @click="router.push(`/资金账户/统筹资金入账/${encodeURIComponent(detail.id)}/修改`)"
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
              @click="router.push(`/资金账户/统筹资金入账/${encodeURIComponent(detail.id)}/修改`)"
            >
              修改重提
            </t-button>
            <t-button
              v-if="detail.canCancel"
              theme="danger"
              variant="outline"
              @click="actionError = ''; cancelForm.cancelReason = ''; cancelVisible = true"
            >
              {{ isDraftStatus ? '放弃草稿' : '放弃退回单' }}
            </t-button>
            <t-button
              v-if="detail.canReverse"
              theme="danger"
              variant="outline"
              :disabled="!detail.reversible"
              @click="openReverse"
            >
              冲销作废
            </t-button>
          </template>
        </JgDetailHeader>

        <t-card :bordered="true" class="detail-card">
          <t-alert
            v-if="detail.canReverse && !detail.reversible && detail.reverseBlockedReason"
            theme="warning"
            :message="`当前不可冲销：${detail.reverseBlockedReason}`"
          />

          <t-descriptions :column="isCompact ? 1 : 2" bordered>
            <t-descriptions-item label="单据编号">{{ detail.code }}</t-descriptions-item>
            <t-descriptions-item label="入账账户">{{ detail.accountName }}</t-descriptions-item>
            <t-descriptions-item label="收款类别">{{ detail.receiptCategoryLabel }}</t-descriptions-item>
            <t-descriptions-item label="老项目名称 / 资金说明">{{ detail.sourceLabel }}</t-descriptions-item>
            <t-descriptions-item label="付款方">{{ detail.payerName }}</t-descriptions-item>
            <t-descriptions-item label="入账金额">
              {{ formatLedgerMoney(detail.amountYuan) }}
            </t-descriptions-item>
            <t-descriptions-item label="实际到账日期">{{ detail.receivedOn }}</t-descriptions-item>
            <t-descriptions-item label="核对基准日">{{ detail.anchorAsOfDate }}</t-descriptions-item>
            <t-descriptions-item label="资金池归属" :span="2">
              公司统筹资金池（不绑定单一项目，全站合同款/报销/零星采购全可用；不计入系统内项目利润、不形成外部借款）
            </t-descriptions-item>
            <t-descriptions-item label="核对文字依据" :span="2">
              {{ detail.evidenceReference }}
            </t-descriptions-item>
            <t-descriptions-item label="备注说明" :span="2">
              {{ detail.note || "—" }}
            </t-descriptions-item>
            <t-descriptions-item label="制单人 / 时间">
              {{ detail.createdByName }} · {{ formatTime(detail.createdAt) }}
            </t-descriptions-item>
            <t-descriptions-item label="确认生效人 / 时间">
              {{ detail.confirmedByName || "—" }} · {{ formatTime(detail.confirmedAt) }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.reviewNote" label="复核意见" :span="2">
              {{ detail.reviewNote }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.returnReason" label="退回原因" :span="2">
              {{ detail.returnedByName }}（{{ formatTime(detail.returnedAt) }}）：{{ detail.returnReason }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.cancelReason" label="作废原因" :span="2">
              {{ detail.cancelledByName }}（{{ formatTime(detail.cancelledAt) }}）：{{ detail.cancelReason }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.reversalReason" label="冲销原因" :span="2">
              {{ detail.reversedByName }}（{{ formatTime(detail.reversedAt) }}）：{{ detail.reversalReason }}
            </t-descriptions-item>
          </t-descriptions>

          <div v-if="evidenceGalleryItems.length" class="evidence-section">
            <h3 class="section-heading">私有凭证附件</h3>
            <JgInlineFileGallery :items="evidenceGalleryItems" />
          </div>
        </t-card>
      </div>
    </t-loading>

    <ApprovalWithdrawDialog
      :visible="withdrawVisible"
      title="确认撤回统筹资金入账复核申请"
      :facts="withdrawFacts"
      extra-hint="撤回后该单据回到草稿状态，可编辑后重新提交财务主管复核或放弃。"
      :loading="busy"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdraw(); }"
      @confirm="submitWithdraw"
      @cancel="closeWithdraw"
    />

    <t-dialog
      v-model:visible="confirmVisible"
      attach="body"
      header="财务主管复核确认生效"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      @confirm="submitConfirm"
    >
      <div class="dialog-stack">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <t-textarea
          v-model="confirmForm.reviewNote"
          placeholder="请填写财务主管复核意见"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="returnVisible"
      attach="body"
      header="退回统筹资金入账单"
      :confirm-btn="{ content: '确认退回', theme: 'warning', loading: busy }"
      @confirm="submitReturn"
    >
      <div class="dialog-stack">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <t-textarea
          v-model="returnForm.returnReason"
          placeholder="请填写退回原因"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="cancelVisible"
      attach="body"
      :header="isDraftStatus ? '放弃统筹资金入账草稿' : '放弃统筹资金入账单'"
      :confirm-btn="{ content: isDraftStatus ? '确认放弃' : '确认作废', theme: 'danger', loading: busy }"
      @confirm="submitCancel"
    >
      <div class="dialog-stack">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <t-textarea
          v-model="cancelForm.cancelReason"
          :placeholder="isDraftStatus ? '放弃原因（选填，不填则默认记为「发起人放弃草稿」）' : '请填写放弃原因'"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="reverseVisible"
      attach="body"
      header="密码确认冲销统筹资金入账"
      :confirm-btn="{ content: '确认冲销', theme: 'danger', loading: busy }"
      @confirm="submitReverse"
    >
      <div class="dialog-stack">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <t-textarea
          v-model="reverseForm.reason"
          placeholder="请填写冲销原因"
          :autosize="{ minRows: 2, maxRows: 4 }"
        />
        <t-input
          v-model="reverseForm.confirmationPassword"
          type="password"
          autocomplete="current-password"
          placeholder="请输入本人登录密码"
        />
      </div>
    </t-dialog>
    <ApprovalProgressPanel
      v-if="detail"
      business-type="company_pool_receipt"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.revision}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn || detail.canWithdraw || detail.canResubmit || detail.canReverse))"
    >
      <div class="pool-sticky-actions">
        <t-button v-if="detail?.canConfirm" theme="primary" @click="actionError = ''; confirmVisible = true">
          复核确认
        </t-button>
        <t-button v-if="detail?.canReturn" variant="outline" @click="actionError = ''; returnVisible = true">
          退回
        </t-button>
        <t-button v-if="detail?.canWithdraw" variant="outline" :disabled="busy" @click="openWithdraw">
          撤回
        </t-button>
        <t-button
          v-if="detail?.canEditDraft"
          theme="primary"
          variant="outline"
          @click="router.push(`/资金账户/统筹资金入账/${encodeURIComponent(detail.id)}/修改`)"
        >
          编辑草稿
        </t-button>
        <t-button
          v-if="isDraftStatus && detail?.canResubmit"
          theme="primary"
          :loading="busy"
          @click="submitDraftResubmit"
        >
          重新提交
        </t-button>
        <t-button
          v-else-if="detail?.canResubmit"
          theme="primary"
          @click="router.push(`/资金账户/统筹资金入账/${encodeURIComponent(detail.id)}/修改`)"
        >
          修改重提
        </t-button>
        <t-button
          v-if="detail?.canReverse"
          theme="danger"
          variant="outline"
          :disabled="!detail.reversible"
          @click="openReverse"
        >
          冲销作废
        </t-button>
      </div>
    </JgMobileStickyActionBar>
  </JgActionPageShell>
</template>

<style scoped>
.detail-shell--unified-header :deep(.jg-action-page__header) {
  display: none;
}
.section-alert {
  margin-bottom: var(--jg-space-md);
}
.detail-stack {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}
.detail-card {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}
.pool-sticky-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  width: 100%;
  min-width: 0;
}
.pool-sticky-actions > :deep(.t-button) {
  flex: 1 1 0;
  min-width: 96px;
  min-height: 44px;
}
.evidence-section {
  margin-top: var(--jg-space-md);
}
.section-heading {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}
.dialog-stack {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
</style>
