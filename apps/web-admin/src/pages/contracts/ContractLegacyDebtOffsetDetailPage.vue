<script setup lang="ts">
import { chinaDateTimeInput, navigationEntryRoleKeys } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import {
  cancelContractLegacyDebtOffset,
  confirmContractLegacyDebtOffset,
  fetchContractLegacyDebtOffsetDetail,
  returnContractLegacyDebtOffset,
  reverseContractLegacyDebtOffset,
  withdrawContractLegacyDebtOffset,
  type ContractLegacyDebtOffsetRecord
} from "../../api/contract-legacy-debt-offset.api";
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
import { formatYuanDisplay } from "../../lib/money";

function formatLedgerMoney(value: string | null | undefined): string {
  return formatYuanDisplay(value, { currencyPrefix: "" });
}

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<ContractLegacyDebtOffsetRecord | null>(null);

const confirmVisible = ref(false);
const confirmError = ref("");
const confirmForm = reactive({ reviewNote: "" });

const returnVisible = ref(false);
const returnError = ref("");
const returnForm = reactive({ returnReason: "" });

const cancelVisible = ref(false);
const cancelError = ref("");
const cancelForm = reactive({ cancelReason: "" });

const withdrawVisible = ref(false);
const withdrawError = ref<string | null>(null);

const reverseVisible = ref(false);
const reverseError = ref("");
const reverseForm = reactive({
  reversalReason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const OFFSET_STATUS_FALLBACK_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销",
  cancelled: "已放弃"
};

const statusLabelDisplay = computed(() => {
  const current = detail.value;
  if (!current) return "";
  return OFFSET_STATUS_FALLBACK_LABELS[current.status] ?? current.statusLabel ?? current.status;
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "核销单号", value: current.code },
    { label: "承载新项目", value: current.project.name },
    { label: "所抵老项目", value: current.legacyProjectName },
    { label: "抵扣核销金额", value: `¥${formatLedgerMoney(current.amountYuan)}`, emphasis: true }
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
    current.sourceKindLabel,
    current.project.name,
    current.legacyProjectName ? `所抵老项目：${current.legacyProjectName}` : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "承载新项目", value: current.project.name },
    { label: "所抵老项目", value: current.legacyProjectName },
    { label: "供应商 / 班组", value: current.supplierName },
    { label: "归属分账公司", value: current.linkedCompanyNameSnapshot || "项目整体" },
    { label: "提交人", value: current.createdByName }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    {
      label: "抵扣核销金额",
      value: current.amountYuan,
      isHero: true
    },
    { label: "核销发生日期", value: current.occurredOn },
    ...(current.contractCodeSnapshot
      ? [{ label: "关联合同", value: current.contractCodeSnapshot }]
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
  if (status === "draft") return "核对抵扣明细后重新提交或放弃";
  if (status === "returned") return "按退回原因修改并重新提交";
  if (status === "confirmed") return "已扣减新项目经营成本，凭证与留痕可随时查阅";
  return "历史记录已保留审计留痕";
});

const auth = useAuthStore();
const LEGACY_OFFSET_READ_ROLE_SET = new Set<string>(
  navigationEntryRoleKeys("contract_legacy_debt_offset") ?? []
);
const canReadLegacyOffsetEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LEGACY_OFFSET_READ_ROLE_SET.has(role)
  )
);

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadLegacyOffsetEvidence.value;
  return [
    {
      id: `legacy-offset-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该佐证文件",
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
  confirmError.value = "";
  confirmForm.reviewNote = "";
  returnVisible.value = false;
  returnError.value = "";
  returnForm.returnReason = "";
  cancelVisible.value = false;
  cancelError.value = "";
  cancelForm.cancelReason = "";
  withdrawVisible.value = false;
  withdrawError.value = null;
  reverseVisible.value = false;
  reverseError.value = "";
  reverseForm.reversalReason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = "";
}

async function load() {
  const requestId = ++loadRequestId;
  const targetId = recordId.value;
  loading.value = true;
  loadError.value = "";
  try {
    const loaded = await fetchContractLegacyDebtOffsetDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(
      failure,
      "读取老项目旧欠抵扣核销详情失败"
    );
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadContractLegacyDebtOffsetFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该佐证文件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function confirmContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof confirmContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmContractLegacyDebtOffset(id, payload);
}

async function returnContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof returnContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnContractLegacyDebtOffset(id, payload);
}

async function cancelContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof cancelContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelContractLegacyDebtOffset(id, payload);
}

async function reverseContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof reverseContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseContractLegacyDebtOffset(id, payload);
}

async function withdrawContractLegacyDebtOffsetWithCapability(
  id: string,
  payload?: Parameters<typeof withdrawContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawContractLegacyDebtOffset(id, payload);
}

async function downloadFile(file: FundReceiptEvidenceFile) {
  actionError.value = "";
  try {
    await downloadContractLegacyDebtOffsetFileWithCapability(file.id, {});
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "附件下载失败");
  }
}

async function submitConfirm() {
  if (!detail.value || !confirmForm.reviewNote.trim()) {
    confirmError.value = "请填写财务主管复核意见";
    return;
  }
  busy.value = true;
  confirmError.value = "";
  try {
    detail.value = await confirmContractLegacyDebtOffsetWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim()
    });
    confirmVisible.value = false;
    toastSuccess("已复核确认生效，项目经营成本已扣减");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "contract_legacy_debt_offset",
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
        businessType: "contract_legacy_debt_offset",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        confirmVisible.value = false;
        confirmError.value = "";
        return;
      }
    }
    confirmError.value = formatUnknownApiError(failure, "复核确认失败");
  } finally {
    busy.value = false;
  }
}

async function submitReturn() {
  if (!detail.value || !returnForm.returnReason.trim()) {
    returnError.value = "请填写退回原因";
    return;
  }
  busy.value = true;
  returnError.value = "";
  try {
    detail.value = await returnContractLegacyDebtOffsetWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnVisible.value = false;
    toastSuccess("已退回给提交人修改");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "contract_legacy_debt_offset",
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
        businessType: "contract_legacy_debt_offset",
        businessId: detail.value?.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        returnVisible.value = false;
        returnError.value = "";
        return;
      }
    }
    returnError.value = formatUnknownApiError(failure, "退回失败");
  } finally {
    busy.value = false;
  }
}

function openWithdraw() {
  withdrawError.value = null;
  actionError.value = "";
  withdrawVisible.value = true;
}

async function submitWithdraw(reason: string) {
  if (!detail.value) return;
  busy.value = true;
  withdrawError.value = null;
  try {
    const updated = await withdrawContractLegacyDebtOffsetWithCapability(
      detail.value.id,
      { reason: reason || undefined }
    );
    detail.value = updated;
    withdrawVisible.value = false;
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/contract-legacy-debt-offsets/${updated.id}/withdraw`
    );
    toastSuccess("已撤回为草稿，可继续编辑、重新提交或放弃");
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败，请刷新后重试");
  } finally {
    busy.value = false;
  }
}

async function submitCancel() {
  if (!detail.value) return;
  if (detail.value.status === "returned" && !cancelForm.cancelReason.trim()) {
    cancelError.value = "请填写放弃原因";
    return;
  }
  busy.value = true;
  cancelError.value = "";
  try {
    const updated = await cancelContractLegacyDebtOffsetWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      cancelReason: cancelForm.cancelReason.trim() || undefined
    });
    detail.value = updated;
    cancelVisible.value = false;
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/contract-legacy-debt-offsets/${updated.id}/cancel`
    );
    toastSuccess("已放弃该核销单");
  } catch (failure) {
    cancelError.value = formatUnknownApiError(failure, "放弃失败");
  } finally {
    busy.value = false;
  }
}

function openReverse() {
  reverseError.value = "";
  reverseForm.reversalReason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseVisible.value = true;
}

async function submitReverse() {
  if (
    !detail.value ||
    !reverseForm.reversalReason.trim() ||
    !reverseForm.confirmationPassword.trim()
  ) {
    reverseError.value = "请填写冲销原因并输入财务主管登录密码";
    return;
  }
  busy.value = true;
  reverseError.value = "";
  try {
    detail.value = await reverseContractLegacyDebtOffsetWithCapability(detail.value.id, {
      reversalReason: reverseForm.reversalReason.trim(),
      confirmationPassword: reverseForm.confirmationPassword.trim(),
      idempotencyKey: reverseForm.idempotencyKey
    });
    reverseVisible.value = false;
    toastSuccess("已完成冲销作废，原项目经营成本已恢复");
  } catch (failure) {
    reverseError.value = formatUnknownApiError(failure, "冲销作废失败");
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
    :title="detail ? `老项目旧欠抵扣核销 · ${detail.code}` : '老项目旧欠抵扣核销详情'"
    subtitle="三不改一精准：不改变原合同纸面结算/付款与银行余额，仅在项目经营总账扣减原成本。"
    back-label="返回抵扣汇总台账"
    @back="router.push('/合同管理/老项目旧欠抵扣')"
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
          :title="`老项目旧欠抵扣核销 · ${detail.supplierName}`"
          :status="statusLabelDisplay"
          :status-tone="statusTone"
          :eyebrow-items="headerEyebrowItems"
          :subtitle="detail.evidenceReference || '三不改一精准：仅在项目经营总账扣减原成本，不改原合同结算/付款与银行余额。'"
          :party-facts="headerPartyFacts"
          :kpi-items="headerKpiItems"
          :owner="detail.createdByName"
          :current-node="headerCurrentNode"
          :next-step="headerNextStep"
          back-to="/合同管理/老项目旧欠抵扣"
          back-label="返回抵扣汇总台账"
        >
          <template #actions>
            <t-button
              v-if="detail.canConfirm"
              theme="primary"
              data-testid="legacy-offset-confirm-btn"
              @click="confirmError = ''; confirmVisible = true"
            >
              复核确认生效
            </t-button>
            <t-button
              v-if="detail.canReturn"
              variant="outline"
              @click="returnError = ''; returnVisible = true"
            >
              退回修改
            </t-button>
            <t-button
              v-if="detail.canWithdraw"
              variant="outline"
              data-testid="legacy-offset-withdraw-btn"
              @click="openWithdraw"
            >
              撤回
            </t-button>
            <t-button
              v-if="detail.status === 'draft' && detail.canEditDraft"
              theme="primary"
              data-testid="legacy-offset-edit-draft-btn"
              @click="router.push(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(detail.id)}/修改`)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="detail.status === 'draft' && detail.canResubmit"
              theme="primary"
              variant="outline"
              data-testid="legacy-offset-resubmit-draft-btn"
              @click="router.push(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(detail.id)}/修改`)"
            >
              重新提交
            </t-button>
            <t-button
              v-if="detail.status === 'returned' && detail.canResubmit"
              theme="primary"
              @click="router.push(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(detail.id)}/修改`)"
            >
              修改重提
            </t-button>
            <t-button
              v-if="detail.canCancel"
              theme="danger"
              variant="outline"
              data-testid="legacy-offset-cancel-btn"
              @click="cancelError = ''; cancelForm.cancelReason = ''; cancelVisible = true"
            >
              {{ detail.status === 'draft' ? '放弃' : '放弃退回单' }}
            </t-button>
            <t-button
              v-if="detail.canReverse"
              theme="danger"
              variant="outline"
              data-testid="legacy-offset-reverse-btn"
              @click="openReverse"
            >
              密码确认冲销
            </t-button>
          </template>
        </JgDetailHeader>

        <t-card :bordered="true" class="detail-card">
          <t-alert
            v-if="detail.status === 'draft'"
            theme="info"
            message="当前核销单处于草稿状态，尚未提交财务主管复核；您可以点击「编辑草稿」「重新提交」或「放弃」。"
          />

          <t-descriptions :column="isCompact ? 1 : 2" bordered class="detail-descriptions">
            <t-descriptions-item label="核销单号">{{ detail.code }}</t-descriptions-item>
            <t-descriptions-item label="核销发生日期">{{ detail.occurredOn }}</t-descriptions-item>
            <t-descriptions-item label="承载新项目">{{ detail.project.name }}</t-descriptions-item>
            <t-descriptions-item label="所抵系统外老项目">{{ detail.legacyProjectName }}</t-descriptions-item>
            <t-descriptions-item label="关联合同">
              {{ detail.contractCodeSnapshot || "—" }} · {{ detail.contractNameSnapshot || "—" }}
            </t-descriptions-item>
            <t-descriptions-item label="供应商 / 班组">{{ detail.supplierName }}</t-descriptions-item>
            <t-descriptions-item label="归属分账公司主体">
              {{ detail.linkedCompanyNameSnapshot || "项目整体（无特定表内公司分账）" }}
            </t-descriptions-item>
            <t-descriptions-item label="抵扣核销金额">
              ¥{{ formatLedgerMoney(detail.amountYuan) }}
            </t-descriptions-item>
            <t-descriptions-item label="核对依据" :span="isCompact ? 1 : 2">
              {{ detail.evidenceReference }}
            </t-descriptions-item>
            <t-descriptions-item label="备注说明" :span="isCompact ? 1 : 2">
              {{ detail.note || "—" }}
            </t-descriptions-item>
            <t-descriptions-item label="提交人 / 时间">
              {{ detail.createdByName }} · {{ formatTime(detail.createdAt) }}
            </t-descriptions-item>
            <t-descriptions-item label="复核生效人 / 时间">
              {{ detail.confirmedByName || "—" }} · {{ formatTime(detail.confirmedAt) }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.reviewNote" label="复核意见" :span="isCompact ? 1 : 2">
              {{ detail.reviewNote }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.returnReason" label="退回原因" :span="isCompact ? 1 : 2">
              {{ detail.returnedByName }}（{{ formatTime(detail.returnedAt) }}）：{{ detail.returnReason }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.cancelReason" label="作废原因" :span="isCompact ? 1 : 2">
              {{ detail.cancelledByName }}（{{ formatTime(detail.cancelledAt) }}）：{{ detail.cancelReason }}
            </t-descriptions-item>
            <t-descriptions-item v-if="detail.reversalReason" label="冲销原因" :span="isCompact ? 1 : 2">
              {{ detail.reversedByName }}（{{ formatTime(detail.reversedAt) }}）：{{ detail.reversalReason }}
            </t-descriptions-item>
          </t-descriptions>

          <div v-if="evidenceGalleryItems.length" class="evidence-section">
            <h3 class="section-heading">私有佐证附件</h3>
            <JgInlineFileGallery :items="evidenceGalleryItems" />
          </div>
        </t-card>
      </div>
    </t-loading>

    <JgMobileStickyActionBar
      v-if="detail && (detail.canConfirm || detail.canReturn || detail.canResubmit || detail.canReverse)"
    >
      <t-button v-if="detail.canConfirm" theme="primary" @click="confirmError = ''; confirmVisible = true">
        复核确认
      </t-button>
      <t-button v-if="detail.canReturn" variant="outline" @click="returnError = ''; returnVisible = true">
        退回
      </t-button>
      <t-button
        v-if="detail.canResubmit"
        theme="primary"
        @click="router.push(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(detail.id)}/修改`)"
      >
        修改重提
      </t-button>
      <t-button v-if="detail.canReverse" theme="danger" variant="outline" @click="openReverse">
        冲销作废
      </t-button>
    </JgMobileStickyActionBar>

    <t-dialog
      attach="body"
      v-model:visible="confirmVisible"
      header="财务主管复核确认生效"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      @confirm="submitConfirm"
    >
      <div class="dialog-stack">
        <t-alert v-if="confirmError" theme="error" :message="confirmError" />
        <t-textarea
          v-model="confirmForm.reviewNote"
          placeholder="请填写财务主管复核意见（确认后即时扣减新项目经营成本）"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="returnVisible"
      header="退回老项目旧欠抵扣核销单"
      :confirm-btn="{ content: '确认退回', theme: 'warning', loading: busy }"
      @confirm="submitReturn"
    >
      <div class="dialog-stack">
        <t-alert v-if="returnError" theme="error" :message="returnError" />
        <t-textarea
          v-model="returnForm.returnReason"
          placeholder="请填写退回修改原因"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="确认撤回老项目旧欠抵扣核销"
      :facts="withdrawFacts"
      extra-hint="撤回后核销单将回到草稿状态，财务主管将无法继续复核，您可编辑草稿、重新提交或放弃。"
      :loading="busy"
      :error="withdrawError"
      @confirm="submitWithdraw"
    />

    <t-dialog
      attach="body"
      v-model:visible="cancelVisible"
      :header="detail?.status === 'draft' ? '放弃老项目旧欠抵扣草稿' : '放弃退回单'"
      :confirm-btn="{ content: detail?.status === 'draft' ? '确认放弃' : '确认作废', theme: 'danger', loading: busy }"
      @confirm="submitCancel"
    >
      <div class="dialog-stack">
        <t-alert v-if="cancelError" theme="error" :message="cancelError" />
        <t-textarea
          v-model="cancelForm.cancelReason"
          :placeholder="detail?.status === 'draft' ? '选填：可说明放弃原因（留空将自动记录默认说明）' : '请填写放弃原因'"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="reverseVisible"
      header="财务主管密码确认冲销作废"
      :confirm-btn="{ content: '确认冲销', theme: 'danger', loading: busy }"
      @confirm="submitReverse"
    >
      <div class="dialog-stack">
        <t-alert v-if="reverseError" theme="error" :message="reverseError" />
        <t-textarea
          v-model="reverseForm.reversalReason"
          placeholder="请填写冲销作废原因"
          :autosize="{ minRows: 2, maxRows: 4 }"
        />
        <t-input
          v-model="reverseForm.confirmationPassword"
          type="password"
          autocomplete="current-password"
          placeholder="请输入财务主管本人登录密码"
        />
      </div>
    </t-dialog>
    <ApprovalProgressPanel
      v-if="detail"
      business-type="contract_legacy_debt_offset"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.revision}`"
    />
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
.detail-descriptions {
  margin-top: var(--jg-space-sm);
}
.evidence-section {
  margin-top: var(--jg-space-lg);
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
