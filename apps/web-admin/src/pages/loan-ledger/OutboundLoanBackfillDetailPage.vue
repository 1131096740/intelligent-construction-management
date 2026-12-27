<script setup lang="ts">
import {
  chinaDateTimeInput,
  LOAN_LEDGER_READ_ROLE_KEYS,
  normalizeBusinessAmount,
  sumBusinessAmounts,
  type RoleKey
} from "@jiangkong/shared-domain";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelOutboundLoanBackfill,
  confirmOutboundLoanBackfill,
  fetchOutboundLoanDetail,
  fetchOutboundLoanOptions,
  fetchOutboundLoanWriteOffs,
  returnOutboundLoanBackfill,
  reverseOutboundLoanBackfill,
  withdrawOutboundLoanBackfill,
  type OutboundLoanAccountOption,
  type OutboundLoanPrivateFile,
  type OutboundLoanRecord,
  type OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import FundSourceAutoPoolFieldset from "../../components/FundSourceAutoPoolFieldset.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatCentsDisplay } from "../../lib/money";
import {
  formatAccountBalanceYuan as formatLedgerMoney,
  formatTenThousandthsToDecimal,
  parseYuanToTenThousandths
} from "./components/OutboundLoanFormHelpers";
import {
  borrowerKindLabel,
  formatLoanLedgerYuan,
  isPositiveYuan,
  outboundStatusTagTheme
} from "./loan-ledger.helpers";
import OutboundLoanWriteOffModal, {
  type OutboundLoanWriteOffTarget
} from "./components/OutboundLoanWriteOffModal.vue";

const WRITE_OFF_INITIATOR_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "finance_director",
  "finance_staff",
  "comprehensive_director"
]);

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const busy = ref(false);
const detail = ref<OutboundLoanRecord | null>(null);
const writeOffs = ref<OutboundLoanWriteOffRecord[]>([]);

const confirmDialogVisible = ref(false);
const confirmOptionsLoading = ref(false);
const confirmAccountOption = ref<OutboundLoanAccountOption | null>(null);
const confirmAllocationInputs = reactive<Record<string, string>>({});
const confirmForm = reactive({
  reviewNote: "",
  bankFeeYuan: "",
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

const writeOffModalVisible = ref(false);
const writeOffTarget = ref<OutboundLoanWriteOffTarget | null>(null);

const userRoleKeys = computed<RoleKey[]>(() => [
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]);

const canInitiateWriteOff = computed(() =>
  userRoleKeys.value.some((role) => WRITE_OFF_INITIATOR_ROLES.has(role))
);

const backfillOrigin = computed(
  () => detail.value?.origins.find((origin) => origin.originKind === "backfill_loan") ?? null
);

const canOpenWriteOffModal = computed(
  () =>
    canInitiateWriteOff.value &&
    detail.value?.status === "confirmed" &&
    isPositiveYuan(backfillOrigin.value?.availableForWriteOffYuan)
);

const confirmNeedsDeduction = computed(
  () =>
    detail.value?.openingTreatment === "post_opening_deduct" &&
    detail.value?.fundingChannel !== "external_channel"
);

const confirmSupportsBankFee = computed(
  () => confirmNeedsDeduction.value && detail.value?.fundingChannel === "company"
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

function fundingChannelSummary(record: OutboundLoanRecord): string {
  if (record.fundingChannel === "external_channel") {
    return `${record.fundingChannelLabel || "历史外部渠道"}（${record.externalChannelLabel || "未填写渠道说明"}）`;
  }
  return `${record.accountNameSnapshot || record.scopeKey || "系统资金账户"}（${record.fundingChannelLabel || ""}）`;
}

function writeOffStatusTheme(
  status: OutboundLoanWriteOffRecord["status"]
): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "approved") return "success";
  if (status === "approval_pending") return "warning";
  if (status === "rejected") return "danger";
  return "default";
}

function lossAttributionLabel(scope: OutboundLoanWriteOffRecord["lossAttributionScope"]): string {
  if (scope === "project_and_company_subledger") return "项目经营成本 + 原出款公司分账";
  if (scope === "project_consolidated_only") return "项目合并经营成本";
  return "公司日常坏账损失";
}

const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadLoanEvidence = computed(() => {
  const row = detail.value;
  if (!row) return false;
  const userId = auth.user?.id;
  if (userId && row.createdBy?.id === userId) return true;
  if (row.canResubmitBackfill || row.canCancelBackfill) return true;
  return [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  );
});

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadLoanEvidence.value;
  return [
    {
      id: `outbound-loan-backfill-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该附件",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    }
  ];
});

async function downloadFile(file: OutboundLoanPrivateFile) {
  actionError.value = "";
  try {
    await downloadOutboundLoanFileWithCapability(file.id, {
      downloadReason: "补录已出借借条或回单附件下载"
    });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "附件下载失败");
  }
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "单据编号", value: detail.value.code },
    { label: "借款人", value: detail.value.borrowerNameSnapshot },
    { label: "原出借本金", value: formatLoanLedgerYuan(detail.value.amountYuan), emphasis: true },
    { label: "出款渠道", value: fundingChannelSummary(detail.value) }
  ];
});

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    row.openingTreatmentLabel || "",
    row.fundingChannelLabel || "",
    row.overdue?.isOverdue ? `已逾期 ${row.overdue.overdueDays} 天` : "",
    row.anchorAsOfDate ? `基准核对日 ${row.anchorAsOfDate}` : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "关联项目", value: row.projectNameSnapshot || "公司层面出借（未挂项目）" },
    { label: "出款渠道与账户", value: fundingChannelSummary(row) },
    { label: "借款人", value: `${row.borrowerNameSnapshot}（${borrowerKindLabel(row.borrowerKind)}）` },
    { label: "制单人", value: row.createdBy?.name || "—" }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "原出借本金", value: row.amountYuan, isHero: true, tone: "outflow" },
    ...(backfillOrigin.value
      ? [{ label: "本笔剩余待还", value: backfillOrigin.value.remainingPrincipalYuan }]
      : []),
    { label: "实际出借日期", value: row.disbursedOn || "—" },
    { label: "约定归还日期", value: row.expectedRepayOn || "未约定" }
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
  if (status === "draft") return "核对补录内容后重新提交或放弃";
  if (status === "returned") return "按退回原因修改后重新提交";
  if (status === "confirmed") return "已纳入借款人滚动往来台账，可跟踪收回或坏账核销";
  return "历史记录已保留完整留痕";
});

async function withdrawOutboundLoanBackfillWithCapability(
  id: string,
  payload: Parameters<typeof withdrawOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canWithdrawBackfill;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawOutboundLoanBackfill(id, payload);
}

async function confirmOutboundLoanBackfillWithCapability(
  id: string,
  payload: Parameters<typeof confirmOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canConfirmBackfill;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权复核确认");
  return confirmOutboundLoanBackfill(id, payload);
}

async function returnOutboundLoanBackfillWithCapability(
  id: string,
  payload: Parameters<typeof returnOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canReturnBackfill;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权退回");
  return returnOutboundLoanBackfill(id, payload);
}

async function cancelOutboundLoanBackfillWithCapability(
  id: string,
  payload: Parameters<typeof cancelOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canCancelBackfill;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelOutboundLoanBackfill(id, payload);
}

async function reverseOutboundLoanBackfillWithCapability(
  id: string,
  payload: Parameters<typeof reverseOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canReverseBackfill;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权冲销作废");
  return reverseOutboundLoanBackfill(id, payload);
}

let loadRequestSeq = 0;
let confirmDialogSeq = 0;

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
    const [loanDetail, writeOffList] = await Promise.all([
      fetchOutboundLoanDetail(targetId),
      fetchOutboundLoanWriteOffs({ outboundLoanId: targetId }).catch(() => ({ items: [] }))
    ]);
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    detail.value = loanDetail;
    writeOffs.value = writeOffList.items;
  } catch (failure) {
    if (requestSeq !== loadRequestSeq || targetId !== recordId.value) return;
    loadError.value = formatUnknownApiError(failure, "读取补录已出借详情失败");
  } finally {
    if (requestSeq === loadRequestSeq) {
      loading.value = false;
    }
  }
}

async function openConfirmDialog() {
  if (!detail.value) return;
  const dialogSeq = ++confirmDialogSeq;
  const targetLoanId = detail.value.id;
  actionError.value = "";
  confirmForm.reviewNote = "";
  confirmForm.bankFeeYuan = "";
  confirmForm.confirmationPassword = "";
  confirmAccountOption.value = null;
  confirmManualSourceMode.value = false;
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  confirmDialogVisible.value = true;

  if (confirmNeedsDeduction.value && detail.value.scopeKey) {
    confirmOptionsLoading.value = true;
    try {
      const opts = await fetchOutboundLoanOptions();
      if (dialogSeq !== confirmDialogSeq || detail.value?.id !== targetLoanId) return;
      const matched = opts.accounts.find((acc) => acc.scopeKey === detail.value?.scopeKey) ?? null;
      confirmAccountOption.value = matched;
      if (matched) {
        const eligibleIds = new Set(confirmEligibleSources.value.map((s) => s.id));
        let prefilled = false;
        for (const alloc of detail.value.backfillAllocations) {
          if (eligibleIds.has(alloc.sourceBatchId)) {
            confirmAllocationInputs[alloc.sourceBatchId] = alloc.amountYuan;
            prefilled = true;
          }
        }
        if (prefilled) {
          confirmManualSourceMode.value = true;
        } else if (confirmEligibleSources.value.length === 1) {
          confirmAllocationInputs[confirmEligibleSources.value[0]!.id] = detail.value.amountYuan;
        }
      }
    } catch (failure) {
      if (dialogSeq !== confirmDialogSeq || detail.value?.id !== targetLoanId) return;
      actionError.value = formatUnknownApiError(failure, "读取出款账户最新可用资金来源批次失败");
    } finally {
      if (dialogSeq === confirmDialogSeq) {
        confirmOptionsLoading.value = false;
      }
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

const confirmManualSourceMode = ref(false);
const confirmAutoPoolSources = computed(() =>
  confirmEligibleSources.value.map((source) => ({
    id: source.id,
    label: source.sourceName || "待核对来源",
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

async function submitConfirm() {
  if (!detail.value) return;
  actionError.value = "";
  if (!confirmForm.reviewNote.trim()) {
    actionError.value = "请填写财务主管复核意见";
    return;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }> | undefined;
  let autoAllocateSources = false;
  let expectedRegistrationId: string | undefined;
  let bankFeeCents: string | undefined;

  if (confirmNeedsDeduction.value) {
    if (!confirmAccountOption.value) {
      actionError.value = "未读取到出款账户最新余额登记，请刷新后重试";
      return;
    }
    if (!confirmForm.confirmationPassword.trim()) {
      actionError.value = "核对后扣减账户余额复核确认必须输入本人当前登录密码";
      return;
    }
    if (!confirmManualSourceMode.value) {
      autoAllocateSources = true;
    } else {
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
        actionError.value = "资金来源批次分摊合计必须严格等于本单补录金额";
        return;
      }
      sourceAllocations = lines;
    }
    expectedRegistrationId = confirmAccountOption.value.currentRegistrationId;

    try {
      bankFeeCents = parseOptionalBankFeeYuanToCentsString(
        confirmForm.bankFeeYuan,
        confirmSupportsBankFee.value
      );
    } catch (failure) {
      actionError.value = formatUnknownApiError(failure, "随单银行手续费金额无效");
      return;
    }
  }

  const passwordToSubmit = confirmForm.confirmationPassword.trim()
    ? confirmForm.confirmationPassword
    : undefined;
  confirmForm.confirmationPassword = "";

  busy.value = true;
  try {
    detail.value = await confirmOutboundLoanBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      reviewNote: confirmForm.reviewNote.trim(),
      ...(expectedRegistrationId ? { expectedRegistrationId } : {}),
      ...(autoAllocateSources ? { autoAllocateSources: true } : sourceAllocations ? { sourceAllocations } : {}),
      ...(passwordToSubmit ? { confirmationPassword: passwordToSubmit } : {}),
      ...(bankFeeCents ? { bankFeeCents } : {})
    });
    confirmDialogVisible.value = false;
    toastSuccess("补录已出借复核确认已生效，借款人滚动往来本金已同步更新");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "outbound_loan_backfill",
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
        businessType: "outbound_loan_backfill",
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
    detail.value = await returnOutboundLoanBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      returnReason: returnForm.returnReason.trim()
    });
    returnDialogVisible.value = false;
    toastSuccess("已退回原提单出纳修改或放弃");
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "outbound_loan_backfill",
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
        businessType: "outbound_loan_backfill",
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
    detail.value = await withdrawOutboundLoanBackfillWithCapability(detail.value.id, {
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
    detail.value = await cancelOutboundLoanBackfillWithCapability(detail.value.id, {
      expectedRevision: detail.value.revision,
      ...(cancelForm.cancelReason.trim() ? { cancelReason: cancelForm.cancelReason.trim() } : {})
    });
    cancelDialogVisible.value = false;
    toastSuccess(isDraft ? "已放弃该补录草稿" : "已放弃该退回单");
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
  const password = reverseForm.confirmationPassword;
  reverseForm.confirmationPassword = "";

  busy.value = true;
  actionError.value = "";
  try {
    detail.value = await reverseOutboundLoanBackfillWithCapability(detail.value.id, {
      ...(detail.value.currentAccountRegistrationId
        ? { expectedRegistrationId: detail.value.currentAccountRegistrationId }
        : {}),
      idempotencyKey: reverseForm.idempotencyKey,
      reason: reverseForm.reason.trim(),
      confirmationPassword: password
    });
    reverseDialogVisible.value = false;
    toastSuccess("已完成冲销作废，借款人滚动往来本金已自动重算");
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "冲销作废失败");
  } finally {
    busy.value = false;
  }
}

function openWriteOffModal() {
  if (!detail.value || !backfillOrigin.value) return;
  writeOffTarget.value = {
    outboundLoanId: detail.value.id,
    outboundLoanCode: detail.value.code,
    originKind: "backfill_loan",
    originCode: detail.value.code,
    borrowerName: detail.value.borrowerNameSnapshot,
    projectId: detail.value.projectId,
    projectName: detail.value.projectNameSnapshot,
    fundingChannel: detail.value.fundingChannel ?? "external_channel",
    fundingChannelLabel: detail.value.fundingChannelLabel ?? "历史外部渠道",
    availableForWriteOffYuan: backfillOrigin.value.availableForWriteOffYuan
  };
  writeOffModalVisible.value = true;
}

async function handleWriteOffCreated(record: OutboundLoanWriteOffRecord) {
  toastSuccess(`坏账核销申请 ${record.code} 已提交多人审批`);
  await load();
}

function resetTransientState() {
  loadRequestSeq += 1;
  confirmDialogSeq += 1;
  detail.value = null;
  writeOffs.value = [];
  loadError.value = "";
  actionError.value = "";
  confirmDialogVisible.value = false;
  confirmOptionsLoading.value = false;
  confirmAccountOption.value = null;
  for (const key of Object.keys(confirmAllocationInputs)) delete confirmAllocationInputs[key];
  confirmManualSourceMode.value = false;
  confirmForm.reviewNote = "";
  confirmForm.bankFeeYuan = "";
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
  writeOffModalVisible.value = false;
  writeOffTarget.value = null;
}

watch(recordId, () => {
  resetTransientState();
  void load();
});

onMounted(load);
onBeforeUnmount(() => {
  loadRequestSeq += 1;
  confirmDialogSeq += 1;
});
</script>

<template>
  <JgActionPageShell
    :class="{ 'detail-shell--unified-header': Boolean(!loading && detail) }"
    title="补录已出借详情"
    subtitle="核对历史/线下已出借补录单据、出款渠道余额口径、复核与冲销留痕，以及已确认补录单的坏账核销入口。"
    :business-code="detail?.code"
    back-to="/借款总台账"
    back-label="返回借款总台账"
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
      class="outbound-loan-backfill-detail"
    >
      <JgDetailHeader
        collapsible
        :business-code="detail.code"
        :title="`补录已出借 · ${detail.borrowerNameSnapshot}`"
        :status="detail.statusLabel"
        :status-tone="outboundStatusTagTheme(detail.status)"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail.reason || detail.evidenceReference || ''"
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
            v-if="detail.scopeKey && detail.fundingChannel !== 'external_channel'"
            :new-tab="true"
            :to="{ path: '/资金账户', query: { tab: 'history', account: detail.scopeKey } }"
            appearance="button-outline"
            size="small"
            label="查看资金明细账"
          />
          <t-button
            v-if="detail.canConfirmBackfill"
            theme="primary"
            :disabled="busy"
            @click="openConfirmDialog"
          >
            复核确认生效
          </t-button>
          <t-button
            v-if="detail.canReturnBackfill"
            variant="outline"
            :disabled="busy"
            @click="openReturnDialog"
          >
            退回修改
          </t-button>
          <t-button
            v-if="detail.canWithdrawBackfill"
            variant="outline"
            :disabled="busy"
            @click="openWithdrawDialog"
          >
            撤回至草稿
          </t-button>
          <t-button
            v-if="detail.canResubmitBackfill"
            theme="primary"
            :disabled="busy"
            @click="router.push(`/借款总台账/补录已出借/${encodeURIComponent(detail.id)}/修改`)"
          >
            {{ detail.status === "draft" ? "编辑草稿 / 重新提交" : "修改并重新提交" }}
          </t-button>
          <t-button
            v-if="detail.canCancelBackfill"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openCancelDialog"
          >
            {{ detail.status === "draft" ? "放弃草稿" : "放弃退回单" }}
          </t-button>
          <t-button
            v-if="canOpenWriteOffModal"
            variant="outline"
            :disabled="busy"
            @click="openWriteOffModal"
          >
            发起坏账核销
          </t-button>
          <JgActionButton
            v-if="detail.status === 'confirmed' && (detail.canReverseBackfill || detail.backfillReversalBlockedReason)"
            theme="danger"
            variant="outline"
            :disabled="busy || !detail.canReverseBackfill"
            :disabled-reason="
              busy
                ? '正在提交操作，请稍候'
                : !detail.canReverseBackfill
                  ? (detail.backfillReversalBlockedReason || '当前补录单暂不可冲销作废')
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
          message="当前单据处于草稿状态，可点击「编辑草稿 / 重新提交」修改内容并重新提交财务主管复核，或点击「放弃草稿」终止办理。"
        />

        <t-alert
          v-if="detail.status === 'confirmed' && !detail.canReverseBackfill && detail.backfillReversalBlockedReason"
          theme="warning"
          :message="`冲销保护提示：${detail.backfillReversalBlockedReason}`"
        />

        <dl class="outbound-loan-backfill-detail__kv">
          <div>
            <dt>借款人</dt>
            <dd>{{ detail.borrowerNameSnapshot }}（{{ borrowerKindLabel(detail.borrowerKind) }}）</dd>
          </div>
          <div>
            <dt>关联项目</dt>
            <dd>{{ detail.projectNameSnapshot || "公司层面出借（未挂项目）" }}</dd>
          </div>
          <div>
            <dt>原出借本金金额</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.amountYuan) }}
            </dd>
          </div>
          <div>
            <dt>实际出借日期</dt>
            <dd class="jg-mono-code">
              {{ detail.disbursedOn || "—" }}
            </dd>
          </div>
          <div>
            <dt>约定归还日期</dt>
            <dd class="jg-mono-code">
              {{ detail.expectedRepayOn || "未约定" }}
            </dd>
          </div>
          <div>
            <dt>出款渠道与账户</dt>
            <dd>{{ fundingChannelSummary(detail) }}</dd>
          </div>
          <div v-if="backfillOrigin">
            <dt>本笔剩余待还 / 可核销上限</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(backfillOrigin.remainingPrincipalYuan) }}
              / {{ formatLoanLedgerYuan(backfillOrigin.availableForWriteOffYuan) }}
            </dd>
          </div>
          <div v-if="detail.attachedBankFee">
            <dt>随单银行手续费</dt>
            <dd class="jg-amount">
              {{ formatCentsDisplay(detail.attachedBankFee.amountCents) }}（{{ detail.attachedBankFee.code }}）
            </dd>
          </div>
          <div class="outbound-loan-backfill-detail__kv-wide">
            <dt>借款事由</dt>
            <dd>{{ detail.reason }}</dd>
          </div>
          <div class="outbound-loan-backfill-detail__kv-wide">
            <dt>实际出款核对依据</dt>
            <dd>{{ detail.evidenceReference || "—" }}</dd>
          </div>
          <div
            v-if="detail.interestNote"
            class="outbound-loan-backfill-detail__kv-wide"
          >
            <dt>利息约定说明</dt>
            <dd>{{ detail.interestNote }}</dd>
          </div>
          <div
            v-if="detail.note"
            class="outbound-loan-backfill-detail__kv-wide"
          >
            <dt>备注说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="借条 / 回单附件"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="补录已出借凭证在线预览"
          download-reason="补录已出借凭证下载"
          empty-message="未上传附件"
        />
      </t-card>

      <t-card
        v-if="detail.backfillAllocations.length"
        title="资金来源批次扣减明细"
        :bordered="true"
      >
        <ul class="outbound-loan-backfill-detail__alloc-list">
          <li
            v-for="line in detail.backfillAllocations"
            :key="line.id"
          >
            <span>{{ line.sourceBatch?.sourceName || "原资金来源批次" }}</span>
            <strong class="jg-amount">{{ formatLedgerMoney(line.amountYuan) }}</strong>
          </li>
        </ul>
      </t-card>

      <t-card
        v-if="detail.borrowerRollingSummary"
        :title="`借款人当前滚动余额摘要（${detail.borrowerNameSnapshot}）`"
        :bordered="true"
      >
        <BusinessStatusSummary
          :items="[
            { label: '累计借出本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalPrincipalYuan) },
            { label: '已直接收回', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedRepaymentYuan) },
            { label: '合同实付抵扣', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedContractOffsetYuan) },
            { label: '双向显式互抵', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedBilateralOffsetYuan) },
            { label: '已核销坏账', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.totalConfirmedWriteOffYuan) },
            { label: '当前净待还本金', value: formatLoanLedgerYuan(detail.borrowerRollingSummary.netRemainingPrincipalYuan) }
          ]"
          appearance="metrics"
        />
      </t-card>

      <t-card
        v-if="writeOffs.length > 0"
        title="关联坏账核销记录"
        :bordered="true"
      >
        <div class="outbound-loan-backfill-detail__wo-list">
          <article
            v-for="wo in writeOffs"
            :key="wo.id"
            class="outbound-loan-backfill-detail__wo-item"
          >
            <div class="outbound-loan-backfill-detail__tags">
              <strong class="jg-mono-code">{{ wo.code }}</strong>
              <JgStatusTag
                :label="wo.statusLabel"
                :tone="writeOffStatusTheme(wo.status)"
                size="small"
              />
              <span class="jg-amount">{{ formatLoanLedgerYuan(wo.amountYuan) }}</span>
              <span class="outbound-loan-backfill-detail__hint">损失归属：{{ lossAttributionLabel(wo.lossAttributionScope) }}</span>
            </div>
            <p class="outbound-loan-backfill-detail__wo-reason">
              核销原因：{{ wo.reason }}
            </p>
            <JgBusinessRecordLink
              :to="`/借款总台账/坏账核销/${encodeURIComponent(wo.id)}`"
              label="查看坏账核销详情"
              size="small"
            />
          </article>
        </div>
      </t-card>

      <t-card
        title="办理与复核留痕"
        :bordered="true"
      >
        <dl class="outbound-loan-backfill-detail__kv">
          <div>
            <dt>制单人 / 时间</dt>
            <dd>{{ detail.createdBy?.name || "—" }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div v-if="detail.confirmedAt">
            <dt>确认生效 / 复核人</dt>
            <dd>
              {{ detail.confirmedBy?.name || "—" }} · {{ formatTime(detail.confirmedAt) }}
              <span v-if="detail.reviewNote">（{{ detail.reviewNote }}）</span>
            </dd>
          </div>
          <div v-if="detail.returnedAt">
            <dt>退回记录</dt>
            <dd>{{ detail.returnedBy?.name || "—" }} · {{ formatTime(detail.returnedAt) }}（{{ detail.returnReason }}）</dd>
          </div>
          <div v-if="detail.cancelledAt">
            <dt>放弃记录</dt>
            <dd>{{ detail.cancelledBy?.name || "—" }} · {{ formatTime(detail.cancelledAt) }}（{{ detail.cancelReason }}）</dd>
          </div>
          <div v-if="detail.reversedAt">
            <dt>冲销作废记录</dt>
            <dd>{{ detail.reversedBy?.name || "—" }} · {{ formatTime(detail.reversedAt) }}（{{ detail.reversalReason }}）</dd>
          </div>
        </dl>
      </t-card>
    </div>

    <t-dialog
      attach="body"
      v-model:visible="confirmDialogVisible"
      header="财务主管复核确认"
      :confirm-btn="{ content: '确认生效', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      width="min(640px, 94vw)"
      @confirm="submitConfirm"
      @closed="() => { if (!confirmDialogVisible) { confirmForm.reviewNote = ''; confirmForm.confirmationPassword = ''; confirmForm.bankFeeYuan = ''; } }"
    >
      <div class="outbound-loan-backfill-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p v-if="confirmNeedsDeduction">
          本单为「核对后实付（扣减当前余额）」，确认后将按最新登记实时扣减出款账户余额并计入借款人待还本金，必须核对资金来源批次并输入本人当前登录密码。
        </p>
        <p v-else>
          确认后该笔补录已出借将正式生效（不动当前系统账户余额），并自动纳入借款人滚动往来台账。
        </p>

        <template v-if="confirmNeedsDeduction">
          <p
            v-if="confirmOptionsLoading"
            class="outbound-loan-backfill-detail__hint"
          >
            正在加载出款账户最新可用资金来源批次…
          </p>
          <FundSourceAutoPoolFieldset
            v-else-if="confirmAccountOption"
            v-model:manual-mode="confirmManualSourceMode"
            v-model:allocations="confirmAllocationsModel"
            :account-kind="confirmAccountOption.kind"
            :account-name="confirmAccountOption.name"
            :available-balance-yuan="confirmAccountOption.balanceYuan"
            :sources="confirmAutoPoolSources"
            unit="yuan"
            :disabled="busy"
            :show-auto-fill-button="confirmEligibleSources.length > 0"
            @auto-fill="autoDistributeConfirmSources"
          >
            <template #manual-footer>
              <span class="outbound-loan-backfill-detail__hint">
                已分摊：<strong class="jg-amount">{{ formatLedgerMoney(formatTenThousandthsToDecimal(confirmAllocatedUnits)) }}</strong>
                / {{ formatLedgerMoney(detail?.amountYuan ?? null) }}
              </span>
            </template>
          </FundSourceAutoPoolFieldset>

          <BankFeeOptionalField
            v-model="confirmForm.bankFeeYuan"
            :visible="confirmSupportsBankFee"
            :disabled="busy"
          />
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
      attach="body"
      v-model:visible="returnDialogVisible"
      header="退回修改"
      :confirm-btn="{ content: '确认退回', theme: 'warning', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReturn"
      @closed="() => { if (!returnDialogVisible) { returnForm.returnReason = ''; } }"
    >
      <div class="outbound-loan-backfill-detail__dialog-body">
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
      title="确认撤回补录已出借"
      :facts="withdrawFacts"
      extra-hint="财务主管复核确认前可免密码撤回至草稿。"
      :loading="busy"
      :error="withdrawError"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="handleConfirmWithdraw"
    />

    <t-dialog
      attach="body"
      v-model:visible="cancelDialogVisible"
      :header="detail?.status === 'draft' ? '确认放弃补录草稿' : '放弃退回单'"
      :confirm-btn="{ content: detail?.status === 'draft' ? '确认放弃草稿' : '确认放弃', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitCancel"
      @closed="() => { if (!cancelDialogVisible) { cancelForm.cancelReason = ''; } }"
    >
      <div class="outbound-loan-backfill-detail__dialog-body">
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
      attach="body"
      v-model:visible="reverseDialogVisible"
      header="冲销作废补录已出借"
      :confirm-btn="{ content: '确认冲销作废', theme: 'danger', loading: busy }"
      :close-on-esc-keydown="!busy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="submitReverse"
      @closed="() => { if (!reverseDialogVisible) { reverseForm.reason = ''; reverseForm.confirmationPassword = ''; } }"
    >
      <div class="outbound-loan-backfill-detail__dialog-body">
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
        <p>
          冲销作废为不可逆高危操作：将自动重算借款人的滚动待还本金（若本单曾扣减系统账户余额，将同步精确回补原来源批次与账户余额），必须输入本人当前登录密码二次确认。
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
      business-type="outbound_loan_backfill"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.updatedAt}`"
    />

    <OutboundLoanWriteOffModal
      v-model:visible="writeOffModalVisible"
      :target="writeOffTarget"
      @created="handleWriteOffCreated"
    />
  </JgActionPageShell>
</template>

<style scoped>
.detail-shell--unified-header :deep(.jg-action-page__header) {
  display: none;
}

.outbound-loan-backfill-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-backfill-detail__tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-backfill-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}

.outbound-loan-backfill-detail__kv-wide {
  grid-column: 1 / -1;
}

.outbound-loan-backfill-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.outbound-loan-backfill-detail__kv dd {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.outbound-loan-backfill-detail__alloc-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.outbound-loan-backfill-detail__alloc-list li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.outbound-loan-backfill-detail__wo-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-backfill-detail__wo-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.outbound-loan-backfill-detail__wo-reason {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-backfill-detail__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-backfill-detail__dialog-body p {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-backfill-detail__confirm-sources {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.outbound-loan-backfill-detail__confirm-sources-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.outbound-loan-backfill-detail__source-row {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(140px, 200px);
  gap: var(--jg-space-sm);
  align-items: center;
}

.outbound-loan-backfill-detail__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

@media (max-width: 767px) {
  .outbound-loan-backfill-detail__source-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
