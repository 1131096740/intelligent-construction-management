<script setup lang="ts">
import {
  chinaDateTimeInput,
  LOAN_LEDGER_READ_ROLE_KEYS,
  normalizeBusinessAmount,
  sumBusinessAmounts
} from "@jiangkong/shared-domain";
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
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelPrincipalRepaymentBackfill,
  confirmPrincipalRepaymentBackfill,
  fetchPrincipalRepaymentBackfillDetail,
  fetchPrincipalRepaymentBackfillOptions,
  returnPrincipalRepaymentBackfill,
  reversePrincipalRepaymentBackfill,
  withdrawPrincipalRepaymentBackfill,
  type PrincipalRepaymentBackfillAccountOption,
  type PrincipalRepaymentBackfillRecord,
  type PrincipalRepaymentEvidenceFile
} from "../../api/principal-repayment-backfill.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import {
  formatLedgerMoney,
  formatTenThousandthsToDecimal,
  parseYuanToTenThousandths
} from "./fund-account-ledger.helpers";

const route = useRoute();
const router = useRouter();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<PrincipalRepaymentBackfillRecord | null>(null);

const confirmDialogVisible = ref(false);
const confirmOptionsLoading = ref(false);
const confirmAccountOption = ref<PrincipalRepaymentBackfillAccountOption | null>(null);
const confirmAllocationInputs = reactive<Record<string, string>>({});
const confirmForm = reactive({
  reviewNote: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const returnDialogVisible = ref(false);
const returnForm = reactive({ returnReason: "" });

const cancelDialogVisible = ref(false);
const cancelForm = reactive({ cancelReason: "" });

const withdrawDialogVisible = ref(false);
const withdrawError = ref<string | null>(null);

const reverseDialogVisible = ref(false);
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});

const STATUS_FALLBACK_LABELS: Record<string, string> = {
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
  return STATUS_FALLBACK_LABELS[current.status] ?? current.statusLabel ?? current.status;
});

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const current = detail.value;
  if (!current) return [];
  return [
    { label: "补录单号", value: current.code },
    { label: "冲抵原出资方", value: current.contributorNameSnapshot },
    { label: "付款渠道", value: paymentChannelSummary(current) },
    { label: "实际归还本金金额", value: formatLedgerMoney(current.amountYuan), emphasis: true }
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
  const row = detail.value;
  if (!row) return [];
  return [
    row.openingTreatmentLabel,
    row.paymentChannelLabel,
    row.thirdPartyPayeeEnabled ? "原出资方指定第三方代收" : "",
    row.anchorAsOfDate ? `基准核对日 ${row.anchorAsOfDate}` : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "付款渠道与账户", value: paymentChannelSummary(row) },
    {
      label: "冲抵原出资方",
      value: `${row.contributorNameSnapshot}（${contributorKindLabel(row.contributorKind)}）`
    },
    {
      label: "实际收款方",
      value: row.thirdPartyPayeeEnabled
        ? `${row.actualPayeeName}（第三方代收）`
        : row.contributorNameSnapshot
    },
    { label: "制单人", value: row.createdByName }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "实际归还本金金额", value: row.amountYuan, isHero: true, tone: "outflow" },
    { label: "实际付款日期", value: row.paidOn },
    ...(row.contributorSummary
      ? [{ label: "当前净待还本金", value: row.contributorSummary.netRemainingPrincipalYuan }]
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
  if (status === "draft") return "核对本金补录信息后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已冲抵原出资方滚动待还本金，凭证可随时查阅";
  return "历史记录已保留审计留痕";
});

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
      id: `principal-backfill-evidence-${file.id}`,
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

const confirmNeedsDeduction = computed(
  () =>
    detail.value?.openingTreatment === "post_opening_deduct" &&
    detail.value?.paymentChannel !== "external_channel"
);

const confirmEligibleSources = computed(() =>
  (confirmAccountOption.value?.sources ?? []).filter((source) => {
    const units = parseYuanToTenThousandths(source.amountYuan);
    return units !== null && units > 0n && !source.isPendingAllocated;
  })
);

const confirmAllocatedUnits = computed(() => {
  let sum = 0n;
  for (const source of confirmEligibleSources.value) {
    const units = parseYuanToTenThousandths(confirmAllocationInputs[source.id] ?? "");
    if (units !== null && units > 0n) sum += units;
  }
  return sum;
});

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

function contributorKindLabel(kind: string): string {
  const labels: Record<string, string> = {
    company: "我方公司",
    construction_enterprise: "施工企业",
    person: "个人",
    other: "其他出资方"
  };
  return labels[kind] ?? "其他出资方";
}

function paymentChannelSummary(record: PrincipalRepaymentBackfillRecord): string {
  if (record.paymentChannel === "external_channel") {
    return `${record.paymentChannelLabel}（${record.externalChannelLabel || "未填写渠道说明"}）`;
  }
  return `${record.accountName || record.scopeKey || "系统资金账户"}（${record.paymentChannelLabel}）`;
}

let loadRequestId = 0;

function resetTransientState() {
  loadError.value = "";
  actionError.value = "";
  detail.value = null;
  confirmDialogVisible.value = false;
  confirmOptionsLoading.value = false;
  confirmAccountOption.value = null;
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  confirmForm.reviewNote = "";
  confirmForm.confirmationPassword = "";
  confirmForm.idempotencyKey = "";
  returnDialogVisible.value = false;
  returnForm.returnReason = "";
  cancelDialogVisible.value = false;
  cancelForm.cancelReason = "";
  withdrawDialogVisible.value = false;
  withdrawError.value = null;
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
    const loaded = await fetchPrincipalRepaymentBackfillDetail(targetId);
    if (requestId !== loadRequestId) return;
    detail.value = loaded;
  } catch (failure) {
    if (requestId !== loadRequestId) return;
    loadError.value = formatUnknownApiError(failure, "读取已归还本金补录详情失败");
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false;
    }
  }
}

async function downloadBackfillEvidenceWithCapability(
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

async function confirmPrincipalBackfillWithCapability(
  id: string,
  payload: Parameters<typeof confirmPrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canConfirm;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmPrincipalRepaymentBackfill(id, payload);
}

async function returnPrincipalBackfillWithCapability(
  id: string,
  payload: Parameters<typeof returnPrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canReturn;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnPrincipalRepaymentBackfill(id, payload);
}

async function cancelPrincipalBackfillWithCapability(
  id: string,
  payload: Parameters<typeof cancelPrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelPrincipalRepaymentBackfill(id, payload);
}

async function reversePrincipalBackfillWithCapability(
  id: string,
  payload: Parameters<typeof reversePrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canReverse;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reversePrincipalRepaymentBackfill(id, payload);
}

async function withdrawPrincipalBackfillWithCapability(
  id: string,
  payload?: Parameters<typeof withdrawPrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawPrincipalRepaymentBackfill(id, payload);
}

async function downloadFile(file: PrincipalRepaymentEvidenceFile) {
  actionError.value = "";
  try {
    await downloadBackfillEvidenceWithCapability(file.id, {});
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "凭证下载失败");
  }
}

async function openConfirmDialog() {
  if (!detail.value) return;
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.confirmationPassword = "";
  confirmForm.idempotencyKey = crypto.randomUUID();
  confirmAccountOption.value = null;
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  confirmDialogVisible.value = true;

  if (confirmNeedsDeduction.value && detail.value.scopeKey) {
    confirmOptionsLoading.value = true;
    try {
      const opts = await fetchPrincipalRepaymentBackfillOptions();
      const matched = opts.accounts.find((acc) => acc.scopeKey === detail.value?.scopeKey) ?? null;
      confirmAccountOption.value = matched;
      if (matched) {
        const eligibleIds = new Set(confirmEligibleSources.value.map((s) => s.id));
        let prefilled = false;
        for (const alloc of detail.value.sourceAllocations) {
          if (eligibleIds.has(alloc.sourceBatchId)) {
            confirmAllocationInputs[alloc.sourceBatchId] = alloc.amountYuan;
            prefilled = true;
          }
        }
        if (!prefilled && confirmEligibleSources.value.length === 1) {
          confirmAllocationInputs[confirmEligibleSources.value[0]!.id] = detail.value.amountYuan;
        }
      }
    } catch (failure) {
      actionError.value = formatUnknownApiError(failure, "读取付款账户最新可用来源批次失败");
    } finally {
      confirmOptionsLoading.value = false;
    }
  }
}

function autoDistributeConfirmSources() {
  if (!detail.value) return;
  const target = parseYuanToTenThousandths(detail.value.amountYuan);
  if (!target || target <= 0n) return;
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  let remaining = target;
  for (const source of confirmEligibleSources.value) {
    if (remaining <= 0n) break;
    const available = parseYuanToTenThousandths(source.amountYuan) ?? 0n;
    if (available <= 0n) continue;
    const take = available < remaining ? available : remaining;
    confirmAllocationInputs[source.id] = formatTenThousandthsToDecimal(take);
    remaining -= take;
  }
}

async function submitConfirm() {
  if (!detail.value) return;
  actionError.value = "";
  if (!confirmForm.reviewNote.trim()) {
    actionError.value = "请填写财务主管复核意见";
    return;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }> | undefined;
  let expectedRegistrationId: string | null | undefined;
  if (confirmNeedsDeduction.value) {
    if (!confirmAccountOption.value) {
      actionError.value = "未读取到付款账户最新余额登记，请刷新后重试";
      return;
    }
    if (!confirmForm.confirmationPassword.trim()) {
      actionError.value = "核对后扣减账户余额复核确认必须输入本人当前登录密码";
      return;
    }
    const lines: Array<{ sourceBatchId: string; amountYuan: string }> = [];
    for (const source of confirmEligibleSources.value) {
      const raw = (confirmAllocationInputs[source.id] ?? "").trim();
      if (!raw) continue;
      let normalized: string | null = null;
      try {
        normalized = normalizeBusinessAmount(raw);
      } catch {
        normalized = null;
      }
      if (!normalized || normalized === "0.0000") {
        actionError.value = `资金来源批次「${source.sourceName || "未命名来源"}」的分摊金额无效`;
        return;
      }
      lines.push({ sourceBatchId: source.id, amountYuan: normalized });
    }
    if (
      !lines.length ||
      sumBusinessAmounts(lines.map((line) => line.amountYuan)) !== detail.value.amountYuan
    ) {
      actionError.value = "资金来源批次分摊合计必须严格等于本单归还金额";
      return;
    }
    sourceAllocations = lines;
    expectedRegistrationId = confirmAccountOption.value.currentRegistrationId;
  }

  const passwordToSubmit = confirmNeedsDeduction.value
    ? confirmForm.confirmationPassword
    : undefined;
  confirmForm.confirmationPassword = "";

  busy.value = true;
  try {
    detail.value = await confirmPrincipalBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      expectedRegistrationId,
      sourceAllocations,
      confirmationPassword: passwordToSubmit,
      idempotencyKey: confirmForm.idempotencyKey
    });
    confirmDialogVisible.value = false;
    toastSuccess("财务主管复核确认已生效，出资方滚动待还本金已同步更新");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "principal_repayment_backfill",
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
        businessType: "principal_repayment_backfill",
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
    detail.value = await returnPrincipalBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回原提单出纳修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "principal_repayment_backfill",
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
        businessType: "principal_repayment_backfill",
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

async function submitWithdraw(reason: string) {
  if (!detail.value) return;
  withdrawError.value = null;
  actionError.value = "";
  busy.value = true;
  try {
    const updated = await withdrawPrincipalBackfillWithCapability(detail.value.id, {
      reason: reason || undefined
    });
    detail.value = updated;
    withdrawDialogVisible.value = false;
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/principal-repayment-backfills/${updated.id}/withdraw`
    );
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
  if (detail.value.status === "returned" && !cancelForm.cancelReason.trim()) {
    actionError.value = "请填写放弃原因";
    return;
  }
  busy.value = true;
  actionError.value = "";
  try {
    const updated = await cancelPrincipalBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      cancelReason: cancelForm.cancelReason.trim() || undefined
    });
    detail.value = updated;
    cancelDialogVisible.value = false;
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/principal-repayment-backfills/${updated.id}/cancel`
    );
    toastSuccess(updated.status === "cancelled" ? "已放弃该补录单" : "操作已完成");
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
    actionError.value = "请填写冲销原因并输入本人当前登录密码";
    return;
  }
  const passwordToSubmit = reverseForm.confirmationPassword;
  reverseForm.confirmationPassword = "";

  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await reversePrincipalBackfillWithCapability(detail.value.id, {
      expectedRegistrationId: detail.value.currentAccountRegistrationId,
      idempotencyKey: reverseForm.idempotencyKey,
      reason: reverseForm.reason.trim(),
      confirmationPassword: passwordToSubmit
    });
    reverseDialogVisible.value = false;
    toastSuccess("已完成冲销作废，对应出资方滚动待还本金已自动重算");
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
    title="已归还本金补录详情"
    subtitle="核对原出资方滚动本金抵扣、付款渠道口径、第三方代收信息、复核与冲销留痕。"
    :business-code="detail?.code"
    back-to="/资金账户?tab=principal-returns"
    back-label="返回待归还本金"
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

    <t-loading :loading="loading" text="正在加载已归还本金补录详情…">
      <div
        v-if="!loading && detail"
        class="principal-backfill-detail"
      >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`已归还本金补录 · ${detail.contributorNameSnapshot}`"
        :status="statusLabelDisplay"
        :status-tone="statusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.evidenceReference"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail.createdByName"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/资金账户?tab=principal-returns"
        back-label="返回待归还本金"
      >
        <template #actions>
          <JgBusinessRecordLink
            v-if="detail.scopeKey && detail.paymentChannel !== 'external_channel'"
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
            data-testid="principal-backfill-withdraw-btn"
            @click="openWithdrawDialog"
          >
            撤回
          </t-button>
          <t-button
            v-if="detail.status === 'draft' && detail.canEditDraft"
            theme="primary"
            :disabled="busy"
            data-testid="principal-backfill-edit-draft-btn"
            @click="router.push(`/资金账户/已归还本金补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="detail.status === 'draft' && detail.canResubmit"
            theme="primary"
            variant="outline"
            :disabled="busy"
            data-testid="principal-backfill-resubmit-draft-btn"
            @click="router.push(`/资金账户/已归还本金补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            重新提交
          </t-button>
          <t-button
            v-if="detail.status === 'returned' && detail.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="router.push(`/资金账户/已归还本金补录/${encodeURIComponent(detail.id)}/修改`)"
          >
            修改并重新提交
          </t-button>
          <t-button
            v-if="detail.canCancel"
            theme="danger"
            variant="outline"
            :disabled="busy"
            data-testid="principal-backfill-cancel-btn"
            @click="openCancelDialog"
          >
            {{ detail.status === 'draft' ? '放弃' : '放弃退回单' }}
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
          v-if="detail.status === 'draft'"
          theme="info"
          message="当前单据处于草稿状态，尚未提交财务主管复核；您可以点击「编辑草稿」「重新提交」或「放弃」。"
        />

        <t-alert
          v-if="detail.status === 'confirmed' && !detail.canReverse && detail.reversalBlockedReason"
          theme="warning"
          :message="`冲销保护提示：${detail.reversalBlockedReason}`"
        />

        <dl class="principal-backfill-detail__kv">
          <div>
            <dt>冲抵原出资方</dt>
            <dd>{{ detail.contributorNameSnapshot }}（{{ contributorKindLabel(detail.contributorKind) }}）</dd>
          </div>
          <div>
            <dt>实际归还本金金额</dt>
            <dd class="jg-money">{{ formatLedgerMoney(detail.amountYuan) }}</dd>
          </div>
          <div>
            <dt>实际付款日期</dt>
            <dd class="jg-mono-code">{{ detail.paidOn }}</dd>
          </div>
          <div>
            <dt>付款渠道与账户</dt>
            <dd>{{ paymentChannelSummary(detail) }}</dd>
          </div>
          <div>
            <dt>实际收款方</dt>
            <dd>
              <template v-if="detail.thirdPartyPayeeEnabled">
                {{ detail.actualPayeeName }}（原出资方指定代收）
              </template>
              <template v-else>
                {{ detail.contributorNameSnapshot }}（同原出资方）
              </template>
            </dd>
          </div>
          <div v-if="detail.thirdPartyPayeeEnabled && detail.thirdPartyPayeeBasis">
            <dt>第三方代收依据</dt>
            <dd>{{ detail.thirdPartyPayeeBasis }}</dd>
          </div>
          <div>
            <dt>实际付款核对依据</dt>
            <dd>{{ detail.evidenceReference }}</dd>
          </div>
          <div v-if="detail.note">
            <dt>备注说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="还款凭证附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="已归还本金补录凭证在线预览"
          download-reason="已归还本金补录凭证下载"
          empty-message="未上传附件"
        />
      </t-card>

      <t-card
        v-if="detail.sourceAllocations.length"
        title="资金来源批次扣减明细"
        :bordered="true"
      >
        <ul class="principal-backfill-detail__alloc-list">
          <li
            v-for="line in detail.sourceAllocations"
            :key="line.id"
          >
            <span>{{ line.sourceBatch?.sourceName || '原资金来源批次' }}</span>
            <strong class="jg-money">{{ formatLedgerMoney(line.amountYuan) }}</strong>
          </li>
        </ul>
      </t-card>

      <t-card
        v-if="detail.contributorSummary"
        :title="`原出资方当前滚动本金汇总（${detail.contributorNameSnapshot}）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借入本金', value: formatLedgerMoney(detail.contributorSummary.totalPrincipalYuan) },
            { label: '正式申请已还', value: formatLedgerMoney(detail.contributorSummary.totalFormalPaidYuan) },
            { label: '补录已归还', value: formatLedgerMoney(detail.contributorSummary.totalBackfillRepaidYuan) },
            { label: '超还/待核对差额', value: formatLedgerMoney(detail.contributorSummary.excessRepaidYuan) },
            { label: '当前净待还本金', value: formatLedgerMoney(detail.contributorSummary.netRemainingPrincipalYuan) }
          ]"
          appearance="metrics"
        />
      </t-card>

      <t-card
        title="办理与复核留痕"
        :bordered="true"
      >
        <dl class="principal-backfill-detail__kv">
          <div>
            <dt>制单人 / 时间</dt>
            <dd>{{ detail.createdByName }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div v-if="detail.confirmedAt">
            <dt>确认生效 / 复核人</dt>
            <dd>
              {{ detail.confirmedByName || '—' }} · {{ formatTime(detail.confirmedAt) }}
              <span v-if="detail.reviewNote">（{{ detail.reviewNote }}）</span>
            </dd>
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
      width="min(640px, 94vw)"
      @confirm="submitConfirm"
    >
      <div class="principal-backfill-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p v-if="confirmNeedsDeduction">
          本单为「核对后实付（扣减当前余额）」，确认后将按最新登记实时扣减付款账户余额并冲抵原出资方待还本金，必须核对资金来源批次并输入本人当前登录密码。
        </p>
        <p v-else>
          确认后该笔已归还本金补录将正式生效（不动当前系统账户余额），并按时间从早到晚自动冲抵原出资方借入本金。
        </p>

        <template v-if="confirmNeedsDeduction">
          <p
            v-if="confirmOptionsLoading"
            class="principal-backfill-detail__hint"
          >
            正在加载付款账户最新可用资金来源批次…
          </p>
          <div
            v-else-if="confirmAccountOption"
            class="principal-backfill-detail__confirm-sources"
          >
            <div class="principal-backfill-detail__confirm-sources-head">
              <span>
                账户可用余额：<strong class="jg-money">{{ formatLedgerMoney(confirmAccountOption.balanceYuan) }}</strong>
                · 已分摊：<strong class="jg-money">{{ formatLedgerMoney(formatTenThousandthsToDecimal(confirmAllocatedUnits)) }}</strong>
                / {{ formatLedgerMoney(detail?.amountYuan ?? null) }}
              </span>
              <t-button
                variant="outline"
                size="small"
                :disabled="busy || confirmEligibleSources.length === 0"
                @click="autoDistributeConfirmSources"
              >
                按顺序自动分摊
              </t-button>
            </div>
            <div
              v-for="(source, index) in confirmEligibleSources"
              :key="source.id"
              class="principal-backfill-detail__source-row"
            >
              <span>来源 {{ index + 1 }} · {{ source.sourceName || '待核对来源' }}（可用 {{ formatLedgerMoney(source.amountYuan) }}）</span>
              <JgMoneyInput
                :model-value="confirmAllocationInputs[source.id] ?? ''"
                unit="yuan"
                :max-decimals="4"
                placeholder="扣减金额（元）"
                :disabled="busy"
                @update:model-value="(val) => (confirmAllocationInputs[source.id] = val)"
              />
            </div>
          </div>
        </template>

        <t-textarea
          v-model="confirmForm.reviewNote"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请输入财务主管复核意见（必填）"
        />

        <t-input
          v-if="confirmNeedsDeduction"
          v-model="confirmForm.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="请输入本人当前登录密码二次确认（扣余额必填）"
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
      <div class="principal-backfill-detail__dialog-body">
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
      title="确认撤回已归还本金补录"
      :facts="withdrawFacts"
      extra-hint="撤回后单据将回到草稿状态，财务主管将无法继续复核，您可编辑草稿、重新提交或放弃。"
      :loading="busy"
      :error="withdrawError"
      @confirm="submitWithdraw"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      :header="detail?.status === 'draft' ? '放弃已归还本金补录草稿' : '放弃退回单'"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy }"
      @confirm="submitCancel"
    >
      <div class="principal-backfill-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="cancelForm.cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :placeholder="detail?.status === 'draft' ? '选填：可说明放弃原因（留空将自动记录默认说明）' : '请填写放弃原因（必填）'"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="reverseDialogVisible"
      attach="body"
      header="冲销作废已归还本金补录"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      @confirm="submitReverse"
    >
      <div class="principal-backfill-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          冲销作废为不可逆高危操作：将自动重算原出资方的滚动待还本金（若本单曾扣减系统账户余额，将同步精确回补原来源批次与账户余额），必须输入本人当前登录密码二次确认。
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
      business-type="principal_repayment_backfill"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.revision}`"
    />
    <JgMobileStickyActionBar
      :visible="Boolean(detail && (detail.canConfirm || detail.canReturn))"
      summary-label="已归还本金补录复核"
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

.principal-backfill-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.principal-backfill-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  margin: var(--jg-space-md) 0 0;
}

.principal-backfill-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
  margin-bottom: var(--jg-space-xs);
}

.principal-backfill-detail__kv dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.principal-backfill-detail__alloc-list {
  margin: 0;
  padding-left: var(--jg-space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.principal-backfill-detail__alloc-list li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.principal-backfill-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.principal-backfill-detail__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.principal-backfill-detail__confirm-sources {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.principal-backfill-detail__confirm-sources-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.principal-backfill-detail__source-row {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 160px;
  gap: var(--jg-space-sm);
  align-items: center;
  font-size: var(--jg-font-size-body);
}

@media (max-width: 767px) {
  .principal-backfill-detail__source-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
