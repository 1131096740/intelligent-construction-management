<script setup lang="ts">
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import { fetchRelatedApprovals, type ApprovalProgress } from "../../api/approval-progress.api";
import { fetchBankFees, type BankFeeRecord } from "../../api/bank-fee.api";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import { chinaDateOnly, hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgFileUploader, {
  type JgFileUploadResult,
  type JgUploaderFileItem
} from "../../components/JgFileUploader.vue";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgAmount from "../../components/JgAmount.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties,
  type JgMobileRecordSecondaryAmount
} from "../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgFullscreenActionPage from "../../components/JgFullscreenActionPage.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import JgVoidRemainingAfterPayField from "../../components/JgVoidRemainingAfterPayField.vue";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import CompanyTransferOriginalDebtCorrections from "./CompanyTransferOriginalDebtCorrections.vue";
import { clearRouteQueryKeys, readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import {
  abandonCompanyTransfer,
  createCompanyTransfer,
  decideCompanyTransfer,
  voidCompanyTransferRemaining,
  executeCompanyTransfer,
  executeCompanyTransferRegistered,
  exportCompanyTransfers,
  fetchCompanyTransfer,
  fetchCompanyTransferBanks,
  fetchCompanyTransferCapabilities,
  fetchCompanyTransferRegisteredExecutionContext,
  fetchCompanyTransfers,
  resubmitCompanyTransfer,
  reverseCompanyTransferRegisteredExecution,
  saveCompanyTransferDraft,
  uploadCompanyTransferEvidenceFile,
  uploadCompanyTransferRegisteredVoucher,
  type CompanyTransferAvailableSourceBatch,
  type CompanyTransferAvailableSourceGroup,
  type CompanyTransferRegisteredExecutionContext,
  type RegisteredCompanyTransferExecution,
  type TransferApprovalDuty,
  type TransferData,
  type TransferEvent,
  type TransferRow
} from "../../api/company-transfer.api";
import { downloadPrivateFileByTicket } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../lib/money";
import {
  canActorExecuteCompanyAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import { roleLabels } from "../settings/approval-flow-readonly.config";
import { useCompactViewport } from "../../composables/useCompactViewport";
import {
  COMPANY_TRANSFER_STATUS_OPTIONS,
  filterCompanyTransferRows,
  resolveCompanyTransferStatusTone,
  type CompanyTransferStatusFilter
} from "./company-transfer-filter.helpers";

const auth = useAuthStore();
const isMobile = useCompactViewport();
const route = useRoute();
const router = useRouter();
const data = ref<TransferData | null>(null);
const error = ref("");
const busy = ref(false);
const page = ref(1);
const project = ref(typeof route.query.projectId === "string" ? route.query.projectId : "");
const company = ref(typeof route.query.companyId === "string" ? route.query.companyId : "");
const asOf = ref(typeof route.query.asOf === "string" ? route.query.asOf : "");
const searchKeyword = ref(typeof route.query.q === "string" ? route.query.q : "");
const statusFilter = ref<CompanyTransferStatusFilter>("");

const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));

const transferLink = computed(() => readSingleRouteQuery(route.query, "recordId") || readSingleRouteQuery(route.query, "transferId"));
const isTransferDetail = computed(() => route.query.recordId !== undefined || route.query.transferId !== undefined);
const detail = ref<TransferRow | null>(null);
const detailLoading = ref(false);
const detailError = ref("");

const transferEvidenceFiles = ref<JgUploaderFileItem[]>([]);
const sessionUploadedEvidenceFileId = ref("");
const registeredVoucherFiles = ref<JgUploaderFileItem[]>([]);
const registeredVoucherFileId = ref("");

const visibleRows = computed(() => isTransferDetail.value ? (detail.value ? [detail.value] : []) : data.value?.rows ?? []);
const filteredVisibleRows = computed(() =>
  isTransferDetail.value
    ? visibleRows.value
    : filterCompanyTransferRows(visibleRows.value, {
        keyword: searchKeyword.value,
        status: statusFilter.value
      })
);
const hasTransferFilters = computed(() =>
  Boolean(searchKeyword.value.trim() || statusFilter.value || project.value || company.value || asOf.value)
);
const transferFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (statusFilter.value) {
    const label = COMPANY_TRANSFER_STATUS_OPTIONS.find(o => o.value === statusFilter.value)?.label ?? statusFilter.value;
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  if (project.value) {
    const label = data.value?.projects.find(p => p.id === project.value)?.name ?? "已选项目";
    chips.push({ key: "project", label: "项目", valueLabel: label });
  }
  if (company.value) {
    const label = companyOptions.value.find(c => c.value === company.value)?.label ?? "已选公司";
    chips.push({ key: "company", label: "公司", valueLabel: label });
  }
  if (asOf.value) {
    chips.push({ key: "asOf", label: "基准日", valueLabel: asOf.value });
  }
  return chips;
});
function resetTransferFilters() {
  searchKeyword.value = "";
  statusFilter.value = "";
  project.value = "";
  company.value = "";
  asOf.value = "";
}
function removeTransferFilterChip(chipKey: string) {
  if (chipKey === "status") statusFilter.value = "";
  else if (chipKey === "project") project.value = "";
  else if (chipKey === "company") company.value = "";
  else if (chipKey === "asOf") asOf.value = "";
}
function transferPayerDisplay(row: TransferRow): string {
  return row.sourceScope ? `${row.sourceCompany}（${row.sourceScope}）` : row.sourceCompany;
}
function transferPayeeDisplay(row: TransferRow): string {
  return row.destinationScope ? `${row.destinationCompany}（${row.destinationScope}）` : row.destinationCompany;
}
function mobileTransferParties(row: TransferRow): JgMobileRecordParties {
  return {
    payerName: transferPayerDisplay(row),
    payeeName: transferPayeeDisplay(row),
    payerLabel: "转出公司",
    payeeLabel: "转入公司"
  };
}
function mobileTransferSecondaryAmounts(row: TransferRow): JgMobileRecordSecondaryAmount[] {
  if (isV2Transfer(row)) {
    return [
      { label: "已实付", value: formatCentsDisplay(row.sentCents) },
      { label: "剩余待转", value: formatCentsDisplay(remainingTransferCents(row).toString()) }
    ];
  }
  return [
    { label: "已出款", value: formatCentsDisplay(row.sentCents) },
    { label: "在途", value: formatCentsDisplay(row.inTransitCents) }
  ];
}
function formatOnBehalfRepaymentText(
  row: Pick<TransferRow, "sourceCompany" | "repaymentDebtorCompany" | "destinationCompany">
): string {
  const debtor = row.repaymentDebtorCompany?.trim() || "原债务公司（待核对）";
  return `${row.sourceCompany} 代 ${debtor} 归还 ${row.destinationCompany}`;
}
function transferEventKindLabel(kind: string): string {
  if (kind === "outgoing") return "出款";
  if (kind === "incoming") return "到账";
  if (kind === "settled_return") return "到账后退回";
  return "未到账退回";
}
function mobileTransferFacts(row: TransferRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (!isV2Transfer(row)) {
    facts.push(
      { key: "received", label: "已到账", value: formatCentsDisplay(row.receivedCents) },
      { key: "returned", label: "已退回", value: formatCentsDisplay(row.returnedCents) }
    );
  }
  if (row.currentHandlerNames?.length || hasUpcomingApprovalTurn(row)) {
    const namesText = (row.currentHandlerNames ?? []).join(
      row.currentHandlerMode === "any" ? " / " : "、"
    );
    facts.push({
      key: "handlers",
      label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
      value: appendUpcomingTurnMobileText(namesText, row),
      subtext: row.currentHandlerSubtitle || undefined
    });
  }
  if (row.onBehalfRepayment) {
    facts.push({
      key: "onBehalf",
      label: "第三家代还",
      value: formatOnBehalfRepaymentText(row),
      fullWidth: true
    });
  }
  if (row.accountRemark) {
    facts.push({ key: "remark", label: "账号 / 备注", value: row.accountRemark, fullWidth: true });
  }
  if (row.originalReference) {
    facts.push({ key: "orig", label: "归还原往来", value: row.originalReference, fullWidth: true });
  }
  const shortClosedSummary = formatTransferShortClosedSummary(row);
  if (shortClosedSummary) {
    facts.push({ key: "shortClosed", label: "余款作废", value: shortClosedSummary, fullWidth: true });
  }
  return facts;
}
const expandedApprovalIds = ref<Record<string, boolean>>({});
interface TransferFilePreviewState {
  status: "loading" | "ready" | "fallback" | "error";
  blob: Blob | null;
  fileName: string;
  mimeType: string;
  error: string;
}
const filePreviewStates = reactive<Record<string, TransferFilePreviewState>>({});
const expandedFilePreviews = ref<Record<string, boolean>>({});
const previewAbortControllers = new Map<string, AbortController>();

function abortAllFilePreviews() {
  for (const controller of previewAbortControllers.values()) {
    controller.abort();
  }
  previewAbortControllers.clear();
  for (const fileId of Object.keys(filePreviewStates)) {
    delete filePreviewStates[fileId];
  }
}

async function ensureTransferFilePreview(
  fileId: string,
  fallbackName: string,
  previewReason: string,
  force = false
) {
  if (!fileId) return;
  const existing = filePreviewStates[fileId];
  if (!force && existing && (existing.status === "loading" || existing.status === "ready")) {
    return;
  }
  previewAbortControllers.get(fileId)?.abort();
  const controller = new AbortController();
  previewAbortControllers.set(fileId, controller);
  filePreviewStates[fileId] = {
    status: "loading",
    blob: null,
    fileName: fallbackName,
    mimeType: "",
    error: ""
  };
  try {
    const result = await downloadPrivateFileByTicket(
      fileId,
      { downloadReason: previewReason, accessMode: "preview" },
      "preview-blob",
      { signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    if (!result?.blob) {
      filePreviewStates[fileId] = {
        status: "fallback",
        blob: null,
        fileName: fallbackName,
        mimeType: "",
        error: "该文件格式暂不支持在线预览，可直接下载原件查看"
      };
      return;
    }
    filePreviewStates[fileId] = {
      status: "ready",
      blob: result.blob,
      fileName: result.fileName || fallbackName,
      mimeType: result.mimeType || result.blob.type || "",
      error: ""
    };
  } catch (cause) {
    if (controller.signal.aborted || (cause instanceof Error && cause.name === "AbortError")) return;
    filePreviewStates[fileId] = {
      status: "error",
      blob: null,
      fileName: fallbackName,
      mimeType: "",
      error: formatUnknownApiError(cause, "预览加载失败，可重试或直接下载原件查看")
    };
  } finally {
    if (previewAbortControllers.get(fileId) === controller) {
      previewAbortControllers.delete(fileId);
    }
  }
}

function isFilePreviewOpen(previewKey: string): boolean {
  return isTransferDetail.value || Boolean(expandedFilePreviews.value[previewKey]);
}

function toggleFilePreview(
  previewKey: string,
  fileId: string,
  fallbackName: string,
  previewReason: string
) {
  const nextOpen = !expandedFilePreviews.value[previewKey];
  expandedFilePreviews.value = {
    ...expandedFilePreviews.value,
    [previewKey]: nextOpen
  };
  if (nextOpen) {
    void ensureTransferFilePreview(fileId, fallbackName, previewReason);
  }
}

const canReadTransferFile = computed(() =>
  Boolean(data.value?.canReadEvidence) ||
  hasNavigationEntryAccess(
    "company_transfer_ledger",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);

function canReadTransferRowFile(row?: TransferRow | null): boolean {
  if (canReadTransferFile.value) return true;
  if (!row) return false;
  return Boolean(
    row.canApprove ||
    (row.approvalDuties?.length ?? 0) > 0 ||
    row.canWithdraw ||
    row.canEditDraft ||
    row.canResubmit ||
    row.canExecute ||
    row.canExecuteRegistered ||
    (isTransferDetail.value &&
      (Boolean(row.evidenceFileId) ||
        (row.registeredExecutions ?? []).some((exec) => Boolean(exec.voucherFileId))))
  );
}

function buildTransferFileGalleryItems(
  fileId: string,
  fallbackName: string,
  roleLabel: string,
  onDownload: () => Promise<void>,
  row?: TransferRow | null
): InlineFileGalleryItem[] {
  const state = filePreviewStates[fileId];
  const canDownload = canReadTransferRowFile(row);
  return [
    {
      id: `transfer-file-${fileId}`,
      fileId,
      localFile: state?.status === "ready" ? state.blob : null,
      fileName: state?.fileName || fallbackName,
      mimeType: state?.mimeType || undefined,
      sizeBytes: state?.blob?.size,
      tags: [{ label: roleLabel, theme: "primary" }],
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该互转附件",
      onDownload: canDownload ? onDownload : undefined
    }
  ];
}
const autoShowApprovalProgress = computed(() => isTransferDetail.value || visibleRows.value.length <= 5);
const autoShowMobileApprovalProgress = computed(() => isTransferDetail.value);
function isApprovalProgressVisible(rowId: string) {
  return autoShowApprovalProgress.value || Boolean(expandedApprovalIds.value[rowId]);
}
function isMobileApprovalProgressVisible(rowId: string) {
  return autoShowMobileApprovalProgress.value || Boolean(expandedApprovalIds.value[rowId]);
}
function toggleApprovalProgress(rowId: string) {
  expandedApprovalIds.value = {
    ...expandedApprovalIds.value,
    [rowId]: !expandedApprovalIds.value[rowId]
  };
}
const ledgerLink = computed(() => {
  const query = { ...route.query };
  delete query.transferId;
  delete query.recordId;
  return { query };
});
function closeTransferDetail() {
  detail.value = null;
  clearRouteQueryKeys(router, route, ["recordId", "transferId"]);
}

const mode = ref("");
const selected = ref<TransferRow | null>(null);
const password = ref("");
const comment = ref("");
const bank = ref("");
const outgoing = ref("");
const banks = ref<Array<{ value: string; label: string }>>([]);
const fileId = ref("");
let openedOriginal = false;
let generation = 0;
let key = crypto.randomUUID();

const form = reactive({
  kind: "storage",
  sourceCompanyId: "",
  destinationCompanyId: "",
  repaymentDebtorCompanyId: "",
  sourceProjectId: "",
  destinationProjectId: "",
  accountRemark: "",
  amountYuan: "",
  original: "",
  reason: ""
});

// V2 1-step registered execution state
const registeredContext = ref<CompanyTransferRegisteredExecutionContext | null>(null);
const registeredContextLoading = ref(false);
const registeredExecForm = reactive({
  paidOn: chinaDateOnly(),
  amountYuan: "",
  directorProxyReason: "",
  bankFeeYuan: "",
  voidRemainingAfterPayment: false,
  voidRemainingReason: ""
});
const voidTransferTarget = ref<TransferRow | null>(null);
const voidTransferLoading = ref(false);
const voidTransferError = ref<string | null>(null);
const reversedBankFeeNotice = ref<{
  transferCode: string;
  scopeKey: string;
  fee: BankFeeRecord | null;
  fallbackPath: string;
} | null>(null);
const attachedBankFeeByExecId = ref<Record<string, BankFeeRecord | null>>({});

function buildTransferBankFeeLedgerPath(sourceCompanyId: string, transferCode?: string): string {
  const params = new URLSearchParams();
  params.set("tab", "history");
  if (sourceCompanyId.trim()) params.set("account", `company:${sourceCompanyId.trim()}`);
  params.set("businessKindGroup", "bank_fee");
  if (transferCode?.trim()) params.set("q", transferCode.trim());
  return `/资金账户?${params.toString()}`;
}

function resolveTransferExecBankFeePath(
  row: Pick<TransferRow, "sourceCompanyId" | "code">,
  exec: Pick<RegisteredCompanyTransferExecution, "id">
): string {
  const matched = attachedBankFeeByExecId.value[exec.id];
  if (matched?.id) {
    return `/资金账户/银行扣费/${encodeURIComponent(matched.id)}`;
  }
  return buildTransferBankFeeLedgerPath(row.sourceCompanyId, row.code);
}

function resolveTransferExecBankFeeLabel(exec: Pick<RegisteredCompanyTransferExecution, "id">): string {
  const matched = attachedBankFeeByExecId.value[exec.id];
  if (matched?.code) {
    return `查看关联银行手续费（${matched.code}）`;
  }
  return "查看关联银行手续费";
}

async function lookupTransferExecutionAttachedBankFee(
  sourceCompanyId: string,
  executionId: string
): Promise<BankFeeRecord | null> {
  if (!sourceCompanyId.trim()) return null;
  try {
    const result = await fetchBankFees({
      scopeKey: `company:${sourceCompanyId.trim()}`,
      entryMode: "attached_to_payment",
      includeReversed: true
    });
    const matched =
      (result?.items ?? []).find(
        (item) =>
          item.sourceBusinessType === "company_transfer" &&
          item.sourceBusinessId === executionId
      ) ?? null;
    if (matched) {
      attachedBankFeeByExecId.value = {
        ...attachedBankFeeByExecId.value,
        [executionId]: matched
      };
    }
    return matched;
  } catch {
    return null;
  }
}

const registeredRemainingAfterEnterCents = computed(() => {
  if (!selected.value || !registeredContext.value) return 0n;
  const maxRem = registeredContext.value.remainingCents
    ? BigInt(registeredContext.value.remainingCents)
    : remainingTransferCents(selected.value);
  if (maxRem <= 0n) return 0n;
  try {
    const entered = BigInt(yuanTextToCentsText(registeredExecForm.amountYuan.trim()));
    if (entered <= 0n || entered >= maxRem) return 0n;
    return maxRem - entered;
  } catch {
    return 0n;
  }
});

function formatTransferPlainYuan(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  return `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function formatTransferShortClosedSummary(row: TransferRow): string {
  let voidedCents = 0n;
  try {
    voidedCents = BigInt(row.voidedRemainingAmountCents ?? "0");
  } catch {
    voidedCents = 0n;
  }
  if (voidedCents <= 0n && !row.closedShortAt) return "";
  const parts: string[] = [];
  if (voidedCents > 0n) {
    parts.push(`已作废余款 ${formatCentsDisplay(voidedCents.toString())}`);
  }
  if (row.closedShortReason?.trim()) {
    parts.push(`原因：${row.closedShortReason.trim()}`);
  }
  if (row.closedShortAt) {
    parts.push(`时间：${formatBeijingDateTime(row.closedShortAt, { seconds: true })}`);
  }
  return parts.join(" · ");
}

function resetRegisteredExecVoidState() {
  registeredExecForm.voidRemainingAfterPayment = false;
  registeredExecForm.voidRemainingReason = "";
}

watch(registeredRemainingAfterEnterCents, (rem) => {
  if (rem <= 0n) {
    resetRegisteredExecVoidState();
  }
});

function openVoidTransferDialog(row: TransferRow) {
  voidTransferError.value = null;
  voidTransferTarget.value = row;
}

async function voidCompanyTransferRemainingWithCapability(
  transferId: string,
  payload: Parameters<typeof voidCompanyTransferRemaining>[1]
) {
  const latest = await fetchCompanyTransfer(transferId);
  const operationAllowed = latest.canVoidRemaining;
  if (!operationAllowed) throw new Error("当前公司互转单不可作废未付金额或权限已变化，请刷新台账");
  return voidCompanyTransferRemaining(transferId, payload);
}

async function confirmVoidTransferRemaining(payload: { reason: string; confirmationPassword: string }) {
  const row = voidTransferTarget.value;
  if (!row || voidTransferLoading.value) return;
  voidTransferLoading.value = true;
  voidTransferError.value = null;
  try {
    await voidCompanyTransferRemainingWithCapability(row.id, payload);
    voidTransferTarget.value = null;
    await load();
  } catch (err) {
    voidTransferError.value = formatUnknownApiError(err, "作废公司互转未付余额失败");
  } finally {
    voidTransferLoading.value = false;
  }
}
const registeredAllocationMode = ref<"project" | "batch">("project");
const registeredProjectAllocations = ref<Record<string, string>>({});
const registeredAllocations = ref<Record<string, string>>({});

// V2 finance director reversal state
const selectedReversalExecution = ref<RegisteredCompanyTransferExecution | null>(null);
const reversalReason = ref("");

// Unified TDesign withdraw & abandon confirmation dialogs (optional reason, no password)
const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<TransferRow | null>(null);
const withdrawReason = ref("");
const withdrawBusy = ref(false);
const withdrawError = ref("");

const abandonDialogVisible = ref(false);
const abandonTarget = ref<TransferRow | null>(null);
const abandonReason = ref("");
const abandonBusy = ref(false);
const abandonError = ref("");

const draftSaving = ref(false);

const transferLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      (mode.value === "create" || mode.value === "edit_draft") &&
      Boolean(
        form.sourceCompanyId ||
        form.destinationCompanyId ||
        form.accountRemark.trim() ||
        form.amountYuan.trim() ||
        form.reason.trim() ||
        transferEvidenceFiles.value.length > 0
      )
  ),
  message: "当前公司互转申请表单有尚未提交的内容，离开后已填写的信息将丢失，确定要离开吗？"
});

const projectOptions = computed(() => [
  ...(data.value?.canUseOwnFunds ? [{ value: "", label: "公司自有资金" }] : []),
  ...(data.value?.projects ?? []).map(p => ({ value: p.id, label: p.name }))
]);
const companyOptions = computed(() => (data.value?.companies ?? []).map(c => ({ value: c.id, label: c.name })));
const payerCompanyOptions = computed(() => (data.value?.payerCompanies ?? data.value?.companies ?? []).map(c => ({ value: c.id, label: c.name })));
const originals = computed(() => [
  ...(data.value?.legacyOptions ?? []).map(r => ({
    value: `${r.legacyType}:${r.id}`,
    approvalFlow: r.approvalFlow,
    label: `${r.reference} · 未清 ${formatCentsDisplay(r.remainingCents)} · 可申请 ${formatCentsDisplay(r.availableCents)}`
  })),
  ...(data.value?.originalLoans ?? []).map(r => ({
    value: `loan:${r.id}`,
    approvalFlow: undefined,
    label: `${r.code} · ${r.sourceCompany} → ${r.destinationCompany} · 未清 ${formatCentsDisplay(r.remainingCents)} · 可申请 ${formatCentsDisplay(r.availableCents)}`
  })),
  ...(data.value?.originalProxies ?? []).map(r => ({
    value: `proxy:${r.id}`,
    approvalFlow: r.approvalFlow,
    label: `代付 ${r.source.reference} · ${r.source.actualPayer.name}`
  }))
]);

function isV2Transfer(row: TransferRow | null | undefined): boolean {
  return row?.protocolVersion === 2;
}

function isParallelApprovalRow(row: TransferRow | null | undefined): boolean {
  if (!row) return false;
  return (
    row.protocolVersion === 2 ||
    row.approvalFlow === "v2_parallel" ||
    row.approvalFlow === "proxy_repayment_parallel"
  );
}

function remainingTransferCents(row: TransferRow): bigint {
  try {
    const total = BigInt(row.amountCents);
    const sent = BigInt(row.sentCents);
    const voided = BigInt(row.voidedRemainingAmountCents ?? "0");
    const confirmedRegistered = (row.registeredExecutions ?? [])
      .filter(item => item.status === "confirmed")
      .reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
    const executed = sent > confirmedRegistered ? sent : confirmedRegistered;
    const effective = total > voided ? total - voided : 0n;
    return effective > executed ? effective - executed : 0n;
  } catch {
    return 0n;
  }
}

function canExecuteV2Row(row: TransferRow): boolean {
  if (!isV2Transfer(row)) return false;
  if (row.status !== "approved") return false;
  if (remainingTransferCents(row) <= 0n) return false;
  if (!canActorExecuteCompanyAccount(effectiveRoles.value)) return false;
  return row.canExecuteRegistered ?? row.canExecute;
}

function isDirectorProxyForRow(row: TransferRow | null | undefined): boolean {
  if (row?.executeRegisteredMode === "director_proxy") return true;
  if (row?.executeRegisteredMode === "cashier") return false;
  return requiresDirectorProxyReason("company", effectiveRoles.value);
}

const isDirectorProxyExecution = computed(() => {
  if (registeredContext.value?.executeMode === "director_proxy") return true;
  if (registeredContext.value?.executeMode === "cashier") return false;
  return isDirectorProxyForRow(selected.value);
});

const eligibleRegisteredSources = computed<CompanyTransferAvailableSourceBatch[]>(() =>
  (registeredContext.value?.source.availableSources ?? []).filter(source => {
    if (!source.id || source.pendingAllocation) return false;
    if (source.amountCents) {
      try {
        return BigInt(source.amountCents) > 0n;
      } catch {
        return false;
      }
    }
    if (!source.amountYuan) return false;
    try {
      return BigInt(yuanTextToCentsText(source.amountYuan)) > 0n;
    } catch {
      return false;
    }
  })
);

const eligibleRegisteredSourceGroups = computed<CompanyTransferAvailableSourceGroup[]>(() => {
  const fromApi = registeredContext.value?.source.availableSourceGroups;
  if (Array.isArray(fromApi) && fromApi.length > 0) {
    return fromApi.filter((group) => {
      try {
        return BigInt(group.availableCents) > 0n;
      } catch {
        return false;
      }
    });
  }
  const byKey = new Map<string, {
    groupKey: string;
    projectStatus: "project" | "pending" | "company_daily";
    projectId: string | null;
    projectName: string | null;
    label: string;
    cents: bigint;
    batches: CompanyTransferAvailableSourceBatch[];
  }>();
  for (const batch of eligibleRegisteredSources.value) {
    const status = batch.projectStatus === "project" || batch.projectStatus === "company_daily"
      ? batch.projectStatus
      : "pending";
    const pid = status === "project" ? (batch.projectId ?? null) : null;
    const key = status === "project" ? `project:${pid ?? ""}` : status;
    const cents = BigInt(batch.amountCents ?? yuanTextToCentsText(batch.amountYuan ?? "0"));
    const existing = byKey.get(key);
    if (existing) {
      existing.cents += cents;
      existing.batches.push(batch);
    } else {
      const label = status === "project"
        ? (batch.projectName?.trim() || "项目专款")
        : status === "company_daily"
          ? "公司日常"
          : "公司统筹 / 待归属";
      byKey.set(key, { groupKey: key, projectStatus: status, projectId: pid, projectName: status === "project" ? (batch.projectName ?? null) : null, label, cents, batches: [batch] });
    }
  }
  return [...byKey.values()].map((g) => ({
    groupKey: g.groupKey,
    projectStatus: g.projectStatus,
    projectId: g.projectId,
    projectName: g.projectName,
    label: g.label,
    availableYuan: centsTextToYuanText(g.cents.toString()).replaceAll(",", ""),
    availableCents: g.cents.toString(),
    batchCount: g.batches.length,
    batches: g.batches
  }));
});

function sourceGroupLabel(group: CompanyTransferAvailableSourceGroup): string {
  const countHint = group.batchCount > 1 ? `已合并 ${group.batchCount} 笔 · ` : "";
  return `${group.label}（${countHint}可用 ${formatCentsDisplay(group.availableCents)}）`;
}

const registeredAllocatedTotalCents = computed<bigint>(() => {
  let sum = 0n;
  const entries = registeredAllocationMode.value === "project"
    ? eligibleRegisteredSourceGroups.value.map((g) => registeredProjectAllocations.value[g.groupKey] ?? "")
    : eligibleRegisteredSources.value.map((b) => registeredAllocations.value[b.id] ?? "");
  for (const raw of entries) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const cents = BigInt(yuanTextToCentsText(trimmed));
      if (cents > 0n) sum += cents;
    } catch {
      // ignore partial input while typing
    }
  }
  return sum;
});

function tryPrefillSingleGroupOrBatch(amountYuan: string) {
  const trimmed = amountYuan.trim();
  if (!trimmed) return;
  let targetCents = 0n;
  try {
    targetCents = BigInt(yuanTextToCentsText(trimmed));
  } catch {
    return;
  }
  if (targetCents <= 0n) return;
  const groups = eligibleRegisteredSourceGroups.value;
  if (groups.length === 1) {
    registeredProjectAllocations.value = { [groups[0].groupKey]: trimmed };
  } else if (selected.value?.sourceProjectId) {
    const matched = groups.find(
      (g) => g.projectStatus === "project" && g.projectId === selected.value?.sourceProjectId
    );
    if (matched && BigInt(matched.availableCents) >= targetCents) {
      registeredProjectAllocations.value = { [matched.groupKey]: trimmed };
    }
  }
  const sources = eligibleRegisteredSources.value;
  if (sources.length === 1 && sources[0]?.id) {
    registeredAllocations.value = { [sources[0].id]: trimmed };
  }
}

function fillGroupAllocation(group: CompanyTransferAvailableSourceGroup) {
  const targetRaw = registeredExecForm.amountYuan.trim();
  if (!targetRaw) return;
  let targetCents = 0n;
  try {
    targetCents = BigInt(yuanTextToCentsText(targetRaw));
  } catch {
    return;
  }
  if (targetCents <= 0n) return;
  let otherSum = 0n;
  for (const item of eligibleRegisteredSourceGroups.value) {
    if (item.groupKey === group.groupKey) continue;
    const raw = (registeredProjectAllocations.value[item.groupKey] ?? "").trim();
    if (!raw) continue;
    try {
      const c = BigInt(yuanTextToCentsText(raw));
      if (c > 0n) otherSum += c;
    } catch {
      // ignore invalid
    }
  }
  const needed = targetCents > otherSum ? targetCents - otherSum : targetCents;
  const avail = BigInt(group.availableCents);
  const fill = needed <= avail ? needed : avail;
  if (otherSum >= targetCents) {
    registeredProjectAllocations.value = {
      [group.groupKey]: centsTextToYuanText(fill.toString()).replaceAll(",", "")
    };
    return;
  }
  registeredProjectAllocations.value = {
    ...registeredProjectAllocations.value,
    [group.groupKey]: centsTextToYuanText(fill.toString()).replaceAll(",", "")
  };
}

function toggleRegisteredAllocationMode() {
  registeredAllocationMode.value =
    registeredAllocationMode.value === "project" ? "batch" : "project";
}

const minRegisteredPaidOn = computed(() => {
  const sourceDate = registeredContext.value?.source.asOfDate ?? "";
  const destDate = registeredContext.value?.destination.asOfDate ?? "";
  if (!sourceDate || !destDate) return "";
  return sourceDate >= destDate ? sourceDate : destDate;
});

const registeredContextBlockedReason = computed(() => {
  const ctx = registeredContext.value;
  if (!ctx) return "";
  if (!ctx.source.currentRegistrationId || !ctx.source.asOfDate) {
    return `转出公司「${ctx.source.companyName}」尚未在「资金账户」完成期初核对登记，暂不能办理互转实付。`;
  }
  if (!ctx.destination.currentRegistrationId || !ctx.destination.asOfDate) {
    return `转入公司「${ctx.destination.companyName}」尚未在「资金账户」完成期初核对登记，暂不能办理互转实付。`;
  }
  if (ctx.source.hasPendingReview) {
    return `转出公司「${ctx.source.companyName}」当前有待复核的余额更正，请先完成复核后再办理互转实付。`;
  }
  if (ctx.destination.hasPendingReview) {
    return `转入公司「${ctx.destination.companyName}」当前有待复核的余额更正，请先完成复核后再办理互转实付。`;
  }
  if (eligibleRegisteredSources.value.length === 0) {
    return `转出公司「${ctx.source.companyName}」当前没有可用资金来源批次，请先核对资金账户余额来源。`;
  }
  return "";
});

function canReverseExecution(row: TransferRow, execution: RegisteredCompanyTransferExecution): boolean {
  if (!isV2Transfer(row) || execution.status !== "confirmed") return false;
  if (row.canReverseRegistered !== undefined) return row.canReverseRegistered;
  return effectiveRoles.value.includes("finance_director");
}

function sourceBatchLabel(batch: CompanyTransferAvailableSourceBatch): string {
  const name = batch.sourceName || (batch.sourceStatus === "pending" ? "待核对来源" : "已登记资金来源");
  const scope =
    batch.projectStatus === "project"
      ? batch.projectName || "项目专款"
      : batch.projectStatus === "company_daily"
        ? "公司日常"
        : "统筹/待归属";
  const available = batch.amountYuan
    ? formatYuanDisplay(batch.amountYuan)
    : (batch.amountCents ? formatCentsDisplay(batch.amountCents) : "待核对");
  return `${name}（${scope} · 可用 ${available}）`;
}

const balanceColumns = [
  { colKey: "cashChangeCents", title: "实际资金净变动" },
  { colKey: "inTransitCents", title: "在途" },
  { colKey: "receivableCents", title: "借款应收" },
  { colKey: "payableCents", title: "借款应还" },
  { colKey: "legacyReceivableCents", title: "代付应收" },
  { colKey: "legacyPayableCents", title: "代付应还" },
  { colKey: "onBehalfReceivableCents", title: "第三家代还应收" },
  { colKey: "onBehalfPayableCents", title: "第三家代还应还" }
] as const;
const desktopBalanceColumns = [
  { colKey: "scope", title: "公司与资金归属", width: 220, fixed: "left" as const },
  ...balanceColumns.map((column) => ({ ...column, width: 135, align: "right" as const }))
];
const balanceRows = computed(() => (data.value?.balances ?? []).map((balance) => {
  const projectName = balance.projectId
    ? data.value?.projects.find(item => item.id === balance.projectId)?.name ?? "项目资料待核对"
    : "公司自有资金";
  const facts = balanceColumns.map(({ colKey, title }) => ({
    colKey,
    label: title,
    value: balance[colKey] === undefined ? "待核对" : formatCentsDisplay(balance[colKey])
  }));
  return {
    id: `${balance.companyId}:${balance.projectId}`,
    scope: `${balance.companyName} · ${projectName}`,
    facts,
    ...Object.fromEntries(facts.map(({ colKey, value }) => [colKey, value]))
  };
}));
function transferLocation(row: TransferRow) {
  return {
    path: "/公司互转台账",
    query: {
      ...route.query,
      projectId: project.value || undefined,
      companyId: company.value || undefined,
      asOf: asOf.value || undefined,
      recordId: row.id
    }
  };
}
const transferSelectPopupProps = {
  overlayInnerStyle: (trigger: HTMLElement) => ({ width: `${trigger.offsetWidth}px`, maxWidth: "calc(100vw - 32px)" })
};
async function exportLedger() {
  try {
    await exportCompanyTransfers({
      ...(project.value ? { projectId: project.value } : {}),
      ...(company.value ? { companyId: company.value } : {}),
      ...(asOf.value ? { asOf: asOf.value } : {})
    });
  } catch (e) {
    error.value = formatUnknownApiError(e, "互转台账导出失败");
  }
}
const sourceQueryKeys = {
  proxy: "originalProxyId",
  inter_entity: "originalInterEntityRelationshipId",
  movement: "originalFundMovementRelationshipId",
  operational: "originalOperationalPaymentId"
} as const;
const linkedSources = computed(() => Object.entries(sourceQueryKeys)
  .map(([kind, queryKey]) => [route.query[queryKey], kind])
  .filter(([value]) => value !== undefined));
function originalHistoryLocation(row: TransferRow) {
  const [kind, id] = row.originalSource?.split(":") ?? [];
  if (!id || !kind || !(kind in sourceQueryKeys)) return undefined;
  return {
    path: "/公司互转台账",
    query: {
      projectId: row.sourceProjectId ?? undefined,
      view: "history",
      [sourceQueryKeys[kind as keyof typeof sourceQueryKeys]]: id
    }
  };
}
const linkedSource = computed(() => {
  const [entry] = linkedSources.value;
  if (linkedSources.value.length !== 1 || typeof entry?.[0] !== "string" || !entry[0]) return "";
  return `${entry[1]}:${entry[0]}`;
});
const fixedOriginal = ref(false);
const correctionSelection = ref<{ row: TransferRow; event: TransferEvent } | null>(null);
const linkedTransfer = computed(() => transferLink.value);
const hasTransferLink = computed(() => isTransferDetail.value);
const hasOriginalLink = computed(() => !hasTransferLink.value && linkedSources.value.length > 0);
const approvalDuty = ref<TransferApprovalDuty | null>(null);
const canReturnToPreviousById = ref<Record<string, boolean>>({});
let lastProgressRefreshKeyById: Record<string, string> = {};
const RETURN_TO_PREVIOUS_LOOKUP_CONCURRENCY = 4;
let returnToPreviousGeneration = 0;
let returnToPreviousController: AbortController | null = null;

function transferProgressRefreshKey(row: TransferRow): string {
  return `${auth.user?.id ?? ""}:${row.id}:${row.status}:${row.approvalActions?.length ?? 0}`;
}

function resolveProgressCanReturnToPrevious(
  progress: ApprovalProgress | null | undefined
): boolean {
  if (!progress || progress.canReturnToPrevious !== true) return false;
  if (progress.executionMode === "parallel") return false;
  if (typeof progress.currentNodeIndex === "number" && progress.currentNodeIndex < 1) {
    return false;
  }
  return true;
}

function canReturnToPreviousForDuty(row: TransferRow, duty: TransferApprovalDuty): boolean {
  if (duty.nodeIndex < 1) return false;
  return Boolean(canReturnToPreviousById.value[row.id]);
}

function isTransferRowPendingReturnToPreviousLookup(row: TransferRow): boolean {
  if (row.status !== "submitted") return false;
  if (isParallelApprovalRow(row) && (row.approvalDuties?.length ?? 0) > 0) {
    return row.approvalDuties!.some((duty) => duty.nodeIndex >= 1);
  }
  return Boolean(row.canApprove);
}

function isRowProgressPanelMounted(rowId: string): boolean {
  if (isTransferDetail.value) return true;
  return isMobile.value
    ? isMobileApprovalProgressVisible(rowId)
    : isApprovalProgressVisible(rowId);
}

function abortReturnToPreviousLookups() {
  returnToPreviousGeneration += 1;
  returnToPreviousController?.abort();
  returnToPreviousController = null;
}

async function refreshCollapsedReturnToPrevious(
  rows: readonly TransferRow[],
  options: { reset: boolean }
) {
  const own = ++returnToPreviousGeneration;
  returnToPreviousController?.abort();
  const controller = new AbortController();
  returnToPreviousController = controller;

  if (options.reset) {
    const nextMap: Record<string, boolean> = {};
    const nextRefreshKeys: Record<string, string> = {};
    for (const row of rows) {
      const currentKey = transferProgressRefreshKey(row);
      if (
        isRowProgressPanelMounted(row.id) &&
        Object.prototype.hasOwnProperty.call(canReturnToPreviousById.value, row.id) &&
        lastProgressRefreshKeyById[row.id] === currentKey
      ) {
        nextMap[row.id] = canReturnToPreviousById.value[row.id];
        nextRefreshKeys[row.id] = currentKey;
      }
    }
    canReturnToPreviousById.value = nextMap;
    lastProgressRefreshKeyById = nextRefreshKeys;
  }

  const candidates = rows.filter((row) => {
    if (!isTransferRowPendingReturnToPreviousLookup(row)) return false;
    if (isRowProgressPanelMounted(row.id)) return false;
    if (!options.reset && Object.prototype.hasOwnProperty.call(canReturnToPreviousById.value, row.id)) {
      return false;
    }
    return true;
  });

  if (!candidates.length) return;

  const isCurrent = () =>
    own === returnToPreviousGeneration && !controller.signal.aborted;
  let cursor = 0;
  const workerCount = Math.min(RETURN_TO_PREVIOUS_LOOKUP_CONCURRENCY, candidates.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (isCurrent()) {
      const index = cursor++;
      if (index >= candidates.length) break;
      const row = candidates[index];
      try {
        const result = await fetchRelatedApprovals(
          { businessType: "company_transfer", businessId: row.id },
          controller.signal
        );
        if (!isCurrent()) return;
        const activeFlow =
          result.items.find(
            (item) => item.status === "in_progress" || item.status === "approval_pending"
          ) ?? result.items[0] ?? null;
        canReturnToPreviousById.value = {
          ...canReturnToPreviousById.value,
          [row.id]: resolveProgressCanReturnToPrevious(activeFlow)
        };
        lastProgressRefreshKeyById[row.id] = transferProgressRefreshKey(row);
      } catch {
        if (!isCurrent()) return;
        canReturnToPreviousById.value = {
          ...canReturnToPreviousById.value,
          [row.id]: false
        };
        lastProgressRefreshKeyById[row.id] = transferProgressRefreshKey(row);
      }
    }
  });

  await Promise.all(workers);
}

function onApprovalProgressLoaded(transferId: string, progress: ApprovalProgress | null) {
  canReturnToPreviousById.value = {
    ...canReturnToPreviousById.value,
    [transferId]: resolveProgressCanReturnToPrevious(progress)
  };
  const matchedRow = visibleRows.value.find((row) => row.id === transferId);
  if (matchedRow) {
    lastProgressRefreshKeyById[transferId] = transferProgressRefreshKey(matchedRow);
  }
}
function dutyName(duty: TransferApprovalDuty) {
  return duty.roleKeys.flatMap(k => k in roleLabels ? [roleLabels[k as keyof typeof roleLabels]] : []).join("、") || "本次审批职责";
}
function startDuty(action: "approve" | "reject" | "return_to_previous", row: TransferRow, duty: TransferApprovalDuty) {
  void start(action, row);
  approvalDuty.value = duty;
}

async function load() {
  if (isTransferDetail.value) {
    return loadTransferDetail();
  }
  const requestId = ++generation;
  error.value = "";
  const source = hasOriginalLink.value ? linkedSource.value : "";
  if (hasOriginalLink.value && !source) {
    data.value = null;
    error.value = "原往来不存在或当前账号无权查看";
    return;
  }
  try {
    const result = await fetchCompanyTransfers({
      ...(project.value ? { projectId: project.value } : {}),
      ...(company.value ? { companyId: company.value } : {}),
      ...(asOf.value ? { asOf: asOf.value } : {}),
      page: String(page.value),
      ...(linkedTransfer.value ? { transferId: linkedTransfer.value } : {}),
      ...(source ? { originalSource: source } : {})
    });
    if (requestId !== generation) return;
    data.value = result;
    if (!source) return;
    if (!result.originalSourceFound) {
      data.value = null;
      error.value = "原往来不存在或当前账号无权查看";
    } else if (!openedOriginal && result.canCreate && route.query.view !== "history") {
      openOriginalApplication();
    }
  } catch (cause) {
    if (requestId === generation) {
      data.value = null;
      error.value = formatUnknownApiError(cause, "互转台账读取失败");
    }
  }
}

function openOriginalApplication() {
  const source = linkedSource.value;
  if (!data.value?.canCreate || !originals.value.some(({ value }) => value === source)) return;
  openedOriginal = true;
  form.kind = "repayment";
  form.original = source;
  originalChanged();
  void start("create", null, true);
}

async function loadTransferDetail() {
  const requestId = ++generation;
  const id = transferLink.value;
  const actor = auth.user?.id;
  error.value = "";
  detail.value = null;
  detailError.value = "";
  detailLoading.value = false;
  if (!actor || typeof id !== "string" || !id) {
    detailError.value = "互转记录不存在或当前账号无权查看";
    return;
  }
  detailLoading.value = true;
  try {
    const row = await fetchCompanyTransfer(id);
    if (requestId !== generation || actor !== auth.user?.id) return;
    if (row.id !== id) {
      detailError.value = "互转记录不存在或当前账号无权查看";
      return;
    }
    detail.value = row;
    const eventId = route.query.correctionEventId;
    if (row.canReadOriginalDebtCorrections && typeof eventId === "string") {
      const event = row.events.find(item => item.id === eventId && item.kind === "outgoing");
      if (event) correctionSelection.value = { row, event };
    }
  } catch (cause) {
    if (requestId === generation) detailError.value = formatUnknownApiError(cause, "互转记录读取失败，请刷新");
  } finally {
    if (requestId === generation) detailLoading.value = false;
  }
}

function originalChanged() {
  const legacy = data.value?.legacyOptions.find(r => `${r.legacyType}:${r.id}` === form.original);
  if (legacy) {
    Object.assign(form, {
      sourceCompanyId: legacy.sourceCompanyId,
      destinationCompanyId: legacy.destinationCompanyId,
      repaymentDebtorCompanyId: legacy.sourceCompanyId,
      sourceProjectId: legacy.sourceProjectId,
      destinationProjectId: legacy.destinationProjectId
    });
  }
  const [kind, id] = form.original.split(":");
  const loan = data.value?.originalLoans.find(r => r.id === id);
  const proxy = data.value?.originalProxies.find(r => r.id === id);
  if (kind === "loan" && loan) {
    Object.assign(form, {
      sourceCompanyId: loan.destinationCompanyId,
      destinationCompanyId: loan.sourceCompanyId,
      repaymentDebtorCompanyId: loan.destinationCompanyId,
      sourceProjectId: loan.destinationProjectId ?? "",
      destinationProjectId: loan.sourceProjectId ?? ""
    });
  }
  if (kind === "proxy" && proxy) {
    Object.assign(form, {
      sourceCompanyId: proxy.source.debtor.id,
      destinationCompanyId: proxy.source.actualPayer.id,
      repaymentDebtorCompanyId: proxy.source.debtor.id,
      sourceProjectId: proxy.projectId,
      destinationProjectId: proxy.projectId
    });
  }
}

function openWithdrawDialog(row: TransferRow) {
  withdrawError.value = "";
  withdrawReason.value = "";
  withdrawTarget.value = row;
  withdrawDialogVisible.value = true;
}

async function confirmWithdrawDialog() {
  const row = withdrawTarget.value;
  if (!row || withdrawBusy.value) return;
  withdrawBusy.value = true;
  withdrawError.value = "";
  error.value = "";
  try {
    const trimmedReason = withdrawReason.value.trim();
    await decideCompanyTransferWithCapability(row.id, {
      action: "withdraw",
      ...(trimmedReason ? { comment: trimmedReason } : {})
    });
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    withdrawReason.value = "";
    await load();
  } catch (cause) {
    withdrawError.value = formatUnknownApiError(cause, "撤回公司互转申请失败");
  } finally {
    withdrawBusy.value = false;
  }
}

function openAbandonDialog(row: TransferRow) {
  abandonError.value = "";
  abandonReason.value = "";
  abandonTarget.value = row;
  abandonDialogVisible.value = true;
}

async function confirmAbandonDialog() {
  const row = abandonTarget.value;
  if (!row || abandonBusy.value) return;
  abandonBusy.value = true;
  abandonError.value = "";
  error.value = "";
  try {
    const trimmedReason = abandonReason.value.trim();
    const abandonPayload = trimmedReason ? { reason: trimmedReason } : {};
    await abandonCompanyTransferWithCapability(row.id, abandonPayload);
    abandonDialogVisible.value = false;
    abandonTarget.value = null;
    abandonReason.value = "";
    if (mode.value === "edit_draft" && selected.value?.id === row.id) {
      mode.value = "";
      selected.value = null;
    }
    await load();
  } catch (cause) {
    abandonError.value = formatUnknownApiError(cause, "放弃公司互转草稿失败");
  } finally {
    abandonBusy.value = false;
  }
}

async function startEditDraft(row: TransferRow) {
  transferLeaveGuard.resetSubmitted();
  if (!data.value) {
    try {
      data.value = await fetchCompanyTransfers({
        ...(project.value ? { projectId: project.value } : {}),
        ...(company.value ? { companyId: company.value } : {}),
        ...(asOf.value ? { asOf: asOf.value } : {}),
        page: "1"
      });
    } catch {
      // keep existing options if detail-only user lacks full ledger options
    }
  }
  await start("edit_draft", row);
  form.kind = row.kind;
  form.sourceCompanyId = row.sourceCompanyId;
  form.destinationCompanyId = row.destinationCompanyId;
  form.repaymentDebtorCompanyId = row.repaymentDebtorCompanyId ?? row.sourceCompanyId;
  form.sourceProjectId = row.sourceProjectId ?? "";
  form.destinationProjectId = row.destinationProjectId ?? "";
  form.accountRemark = row.accountRemark ?? "";
  form.amountYuan = centsTextToYuanText(row.amountCents).replaceAll(",", "");
  form.reason = row.reason;
  if (row.originalTransferId) {
    form.original = `loan:${row.originalTransferId}`;
  } else if (row.originalProxyId) {
    form.original = `proxy:${row.originalProxyId}`;
  } else if (row.originalInterEntityRelationshipId) {
    form.original = `inter_entity:${row.originalInterEntityRelationshipId}`;
  } else if (row.originalFundMovementRelationshipId) {
    form.original = `movement:${row.originalFundMovementRelationshipId}`;
  } else if (row.originalOperationalPaymentId) {
    form.original = `operational:${row.originalOperationalPaymentId}`;
  } else {
    form.original = "";
  }
  fileId.value = row.evidenceFileId ?? "";
}

async function buildDraftOrResubmitPayload() {
  const draft = { ...form };
  if (!draft.sourceCompanyId || !draft.destinationCompanyId) {
    throw new Error("请选择转出公司与转入公司");
  }
  if (draft.kind === "repayment" && !draft.original) {
    throw new Error("请选择当前可归还的原往来");
  }
  const [type, id] = draft.original.split(":");
  const amountCents = yuanTextToCentsText(draft.amountYuan);
  if (BigInt(amountCents) <= 0n) {
    throw new Error("申请金额必须大于零");
  }
  if (!draft.reason.trim()) {
    throw new Error("请填写互转用途和依据");
  }
  return {
    kind: draft.kind,
    sourceCompanyId: draft.sourceCompanyId,
    destinationCompanyId: draft.destinationCompanyId,
    sourceProjectId: draft.sourceProjectId || null,
    destinationProjectId: draft.destinationProjectId || null,
    accountRemark: draft.accountRemark.trim() || null,
    repaymentDebtorCompanyId:
      draft.kind === "repayment" ? (draft.repaymentDebtorCompanyId || draft.sourceCompanyId) : null,
    amountCents,
    reason: draft.reason.trim(),
    originalTransferId: draft.kind === "repayment" && type === "loan" ? id : null,
    originalProxyId: draft.kind === "repayment" && type === "proxy" ? id : null,
    originalInterEntityRelationshipId: draft.kind === "repayment" && type === "inter_entity" ? id : null,
    originalFundMovementRelationshipId: draft.kind === "repayment" && type === "movement" ? id : null,
    originalOperationalPaymentId: draft.kind === "repayment" && type === "operational" ? id : null,
    evidenceFileId: fileId.value || null
  };
}

async function saveDraftOnly() {
  if (!selected.value || busy.value || draftSaving.value) return;
  draftSaving.value = true;
  error.value = "";
  try {
    const payload = await buildDraftOrResubmitPayload();
    await saveCompanyTransferDraftWithCapability(selected.value.id, payload);
    transferLeaveGuard.markSubmitted();
    sessionUploadedEvidenceFileId.value = "";
    transferEvidenceFiles.value = [];
    mode.value = "";
    selected.value = null;
    await load();
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "保存公司互转草稿失败");
  } finally {
    draftSaving.value = false;
  }
}

function discardUnsubmittedTransferFiles() {
  const staleEvidenceId = sessionUploadedEvidenceFileId.value;
  sessionUploadedEvidenceFileId.value = "";
  transferEvidenceFiles.value = [];
  if (staleEvidenceId) {
    void discardUnlinkedPrivateFileWithCapability(staleEvidenceId);
  }
  const staleVoucherId = registeredVoucherFileId.value;
  registeredVoucherFileId.value = "";
  registeredVoucherFiles.value = [];
  if (staleVoucherId) {
    void discardUnlinkedPrivateFileWithCapability(staleVoucherId);
  }
}

async function start(action: string, row: TransferRow | null = null, fromOriginal = false) {
  discardUnsubmittedTransferFiles();
  if (action === "create") transferLeaveGuard.resetSubmitted();
  fixedOriginal.value = fromOriginal;
  approvalDuty.value = null;
  selected.value = row;
  selectedReversalExecution.value = null;
  registeredContext.value = null;
  password.value = "";
  comment.value = "";
  reversalReason.value = "";
  bank.value = "";
  outgoing.value = "";
  fileId.value = "";
  transferEvidenceFiles.value = [];
  registeredVoucherFiles.value = [];
  registeredVoucherFileId.value = "";
  resetRegisteredExecVoidState();
  form.accountRemark = "";
  key = crypto.randomUUID();
  error.value = "";
  mode.value = action;
  if (row && ["outgoing", "incoming", "returned", "settled_return"].includes(action)) {
    try {
      banks.value = await fetchCompanyTransferBanks(row.id, action);
    } catch (e) {
      error.value = formatUnknownApiError(e, "银行流水读取失败");
    }
  }
}

async function startRegisteredExecution(row: TransferRow) {
  await start("registered_execute", row);
  const remainingYuan = centsTextToYuanText(remainingTransferCents(row).toString()).replaceAll(",", "");
  registeredExecForm.paidOn = chinaDateOnly();
  registeredExecForm.amountYuan = remainingYuan;
  registeredExecForm.directorProxyReason = "";
  registeredExecForm.bankFeeYuan = "";
  resetRegisteredExecVoidState();
  registeredAllocationMode.value = "project";
  registeredProjectAllocations.value = {};
  registeredAllocations.value = {};
  registeredContextLoading.value = true;
  try {
    const ctx = await fetchCompanyTransferRegisteredExecutionContext(row.id);
    if (selected.value?.id !== row.id || mode.value !== "registered_execute") return;
    registeredContext.value = ctx;
    if (ctx.remainingCents) {
      registeredExecForm.amountYuan = centsTextToYuanText(ctx.remainingCents).replaceAll(",", "");
    }
    tryPrefillSingleGroupOrBatch(registeredExecForm.amountYuan);
  } catch (e) {
    error.value = formatUnknownApiError(e, "互转实付账户上下文读取失败");
  } finally {
    registeredContextLoading.value = false;
  }
}

function startRegisteredReversal(row: TransferRow, execution: RegisteredCompanyTransferExecution) {
  void start("registered_reverse", row);
  selectedReversalExecution.value = execution;
  reversalReason.value = "";
}

async function handleTransferEvidenceDirectUpload(rawFile: File): Promise<JgFileUploadResult> {
  const [type] = form.original.split(":");
  const originalSource = form.kind === "repayment" && type !== "loan" ? form.original : "";
  error.value = "";
  const uploaded = await uploadCompanyTransferEvidenceFileWithCapability(
    rawFile,
    rawFile.name,
    originalSource
  );
  if (mode.value !== "create" && mode.value !== "edit_draft") {
    void discardUnlinkedPrivateFileWithCapability(uploaded.id);
    throw new Error("当前申请窗口已关闭，请重新上传");
  }
  fileId.value = uploaded.id;
  sessionUploadedEvidenceFileId.value = uploaded.id;
  return {
    fileId: uploaded.id,
    fileName: rawFile.name,
    mimeType: rawFile.type || undefined,
    sizeBytes: rawFile.size
  };
}

function handleTransferEvidenceRemoved() {
  if (sessionUploadedEvidenceFileId.value && fileId.value === sessionUploadedEvidenceFileId.value) {
    fileId.value = mode.value === "edit_draft" ? (selected.value?.evidenceFileId ?? "") : "";
  }
  sessionUploadedEvidenceFileId.value = "";
}

async function handleRegisteredVoucherDirectUpload(
  rawFile: File,
  options: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  const row = selected.value;
  if (!row || mode.value !== "registered_execute") {
    throw new Error("当前互转实付窗口尚未就绪，请重新打开");
  }
  error.value = "";
  const uploaded = await uploadCompanyTransferRegisteredVoucherWithCapability(
    row.id,
    rawFile,
    rawFile.name,
    options.idempotencyKey
  );
  if (mode.value !== "registered_execute" || selected.value?.id !== row.id) {
    void discardUnlinkedPrivateFileWithCapability(uploaded.id);
    throw new Error("当前实付窗口已切换，请重新上传回单");
  }
  registeredVoucherFileId.value = uploaded.id;
  return {
    fileId: uploaded.id,
    fileName: rawFile.name,
    mimeType: rawFile.type || undefined,
    sizeBytes: rawFile.size
  };
}

function handleRegisteredVoucherRemoved() {
  registeredVoucherFileId.value = "";
}

watch(
  () => registeredExecForm.amountYuan,
  (amountYuan) => {
    if (mode.value !== "registered_execute") return;
    const trimmed = amountYuan.trim();
    const groups = eligibleRegisteredSourceGroups.value;
    if (groups.length === 1) {
      registeredProjectAllocations.value = trimmed ? { [groups[0].groupKey]: trimmed } : {};
    }
    const sources = eligibleRegisteredSources.value;
    if (sources.length === 1 && sources[0]?.id) {
      registeredAllocations.value = trimmed ? { [sources[0].id]: trimmed } : {};
    }
  }
);

async function save() {
  if (busy.value) return;
  const submittedMode = mode.value;
  const submittedTransferId = selected.value?.id;
  const isApprovalReviewMode =
    submittedMode === "approve" ||
    submittedMode === "reject" ||
    submittedMode === "return_to_previous";
  busy.value = true;
  error.value = "";
  try {
    if (mode.value === "create") {
      const draft = { ...form };
      if (!draft.sourceCompanyId || !draft.destinationCompanyId) {
        throw new Error("请选择转出公司与转入公司");
      }
      if (draft.kind === "repayment" && !originals.value.some(({ value }) => value === draft.original)) {
        throw new Error("请选择当前可归还的原往来");
      }
      const [type, id] = draft.original.split(":");
      const originalSource = draft.kind === "repayment" && type !== "loan" ? draft.original : "";
      const amountCents = yuanTextToCentsText(draft.amountYuan);
      if (BigInt(amountCents) <= 0n) {
        throw new Error("申请金额必须大于零");
      }
      const confirmationPassword = password.value;
      const idempotencyKey = key;
      await createCompanyTransferWithCapability(
        {
          kind: draft.kind,
          sourceCompanyId: draft.sourceCompanyId,
          destinationCompanyId: draft.destinationCompanyId,
          sourceProjectId: draft.sourceProjectId || undefined,
          destinationProjectId: draft.destinationProjectId || undefined,
          ...(draft.accountRemark.trim() ? { accountRemark: draft.accountRemark.trim() } : {}),
          ...(draft.kind === "repayment"
            ? { repaymentDebtorCompanyId: draft.repaymentDebtorCompanyId || draft.sourceCompanyId }
            : {}),
          amountCents,
          reason: draft.reason.trim(),
          ...(draft.kind !== "repayment"
            ? {}
            : type === "loan"
              ? { originalTransferId: id }
              : { [sourceQueryKeys[type as keyof typeof sourceQueryKeys]]: id }),
          ...(fileId.value ? { evidenceFileId: fileId.value } : {}),
          idempotencyKey,
          confirmationPassword
        },
        originalSource
      );
      transferLeaveGuard.markSubmitted();
      sessionUploadedEvidenceFileId.value = "";
      transferEvidenceFiles.value = [];
    } else if (mode.value === "edit_draft") {
      const payload = await buildDraftOrResubmitPayload();
      await resubmitCompanyTransferWithCapability(selected.value!.id, payload);
      transferLeaveGuard.markSubmitted();
      sessionUploadedEvidenceFileId.value = "";
      transferEvidenceFiles.value = [];
    } else if (["approve", "reject", "return_to_previous", "withdraw"].includes(mode.value)) {
      if (mode.value === "return_to_previous" && !comment.value.trim()) {
        throw new Error("退回上一审批节点时请填写原因");
      }
      if (approvalDuty.value?.requiresSelfPassword && (!comment.value.trim() || !password.value)) {
        throw new Error("请填写自审原因并输入本人密码");
      }
      await decideCompanyTransferWithCapability(selected.value!.id, {
        action: mode.value,
        comment: comment.value,
        confirmationPassword: password.value,
        ...(approvalDuty.value?.requiresSelfPassword ? { selfReviewReason: comment.value.trim() } : {}),
        ...(approvalDuty.value ? { nodeIndex: approvalDuty.value.nodeIndex } : {})
      });
    } else if (mode.value === "registered_execute") {
      const row = selected.value;
      const ctx = registeredContext.value;
      if (!row || !ctx) throw new Error("互转实付上下文尚未加载完成，请稍后重试");
      if (registeredContextBlockedReason.value) throw new Error(registeredContextBlockedReason.value);
      if (!ctx.source.currentRegistrationId || !ctx.destination.currentRegistrationId) {
        throw new Error("转出或转入公司资金账户尚未完成期初余额核对");
      }
      const paidOn = registeredExecForm.paidOn.trim();
      if (!paidOn) throw new Error("请选择实际转账日期");
      if (minRegisteredPaidOn.value && paidOn < minRegisteredPaidOn.value) {
        throw new Error(`实际转账日期不能早于双方资金账户最近核对日（${minRegisteredPaidOn.value}）`);
      }
      if (paidOn > chinaDateOnly()) {
        throw new Error("实际转账日期不能晚于今天");
      }
      const amountCents = yuanTextToCentsText(registeredExecForm.amountYuan.trim());
      if (BigInt(amountCents) <= 0n) throw new Error("本次转账金额必须大于零");
      const maxRemaining = ctx.remainingCents ? BigInt(ctx.remainingCents) : remainingTransferCents(row);
      if (BigInt(amountCents) > maxRemaining) {
        throw new Error(`本次转账金额超过剩余待转额度（${formatCentsDisplay(maxRemaining.toString())}）`);
      }
      const usingProjectMode = registeredAllocationMode.value === "project";
      const projectAllocations = usingProjectMode
        ? eligibleRegisteredSourceGroups.value.flatMap((group) => {
            const raw = (registeredProjectAllocations.value[group.groupKey] ?? "").trim();
            if (!raw) return [];
            const cents = yuanTextToCentsText(raw);
            if (BigInt(cents) <= 0n) return [];
            return [{
              projectStatus: group.projectStatus,
              ...(group.projectStatus === "project" ? { projectId: group.projectId } : {}),
              amountCents: cents
            }];
          })
        : [];
      const sourceAllocations = !usingProjectMode
        ? eligibleRegisteredSources.value.flatMap(source => {
            const raw = (registeredAllocations.value[source.id] ?? "").trim();
            if (!raw) return [];
            const cents = yuanTextToCentsText(raw);
            if (BigInt(cents) <= 0n) return [];
            return [{ sourceBatchId: source.id, amountCents: cents }];
          })
        : [];
      const allocatedSum = usingProjectMode
        ? projectAllocations.reduce((sum, item) => sum + BigInt(item.amountCents), 0n)
        : sourceAllocations.reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
      if ((usingProjectMode ? !projectAllocations.length : !sourceAllocations.length) || allocatedSum !== BigInt(amountCents)) {
        throw new Error(
          usingProjectMode
            ? "请按项目填写转出资金来源金额，且合计必须等于本次实际转账金额"
            : "请填写转出资金来源批次分摊，且合计必须等于本次实际转账金额"
        );
      }
      if (!registeredVoucherFileId.value) {
        throw new Error("请先上传本次转账的银行回单");
      }
      const proxyError = validateDirectorProxyReason(
        registeredExecForm.directorProxyReason,
        isDirectorProxyExecution.value
      );
      if (proxyError) throw new Error(proxyError);
      const shouldVoidTransferRemaining =
        registeredExecForm.voidRemainingAfterPayment &&
        registeredRemainingAfterEnterCents.value > 0n;
      const transferVoidReason = registeredExecForm.voidRemainingReason.trim();
      if (
        shouldVoidTransferRemaining &&
        (transferVoidReason.length < 2 || transferVoidReason.length > 500)
      ) {
        throw new Error("勾选作废剩余待转额度时，请填写作废原因（2-500字）");
      }
      const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
        registeredExecForm.bankFeeYuan,
        true
      );
      if (!password.value.trim()) throw new Error("请输入当前登录密码确认实付");
      const normalizedProxyReason = normalizeDirectorProxyReason(
        registeredExecForm.directorProxyReason,
        isDirectorProxyExecution.value
      );
      await executeCompanyTransferRegisteredWithCapability(row.id, {
        paidOn,
        amountCents,
        expectedSourceRegistrationId: ctx.source.currentRegistrationId,
        expectedDestinationRegistrationId: ctx.destination.currentRegistrationId,
        ...(usingProjectMode ? { projectAllocations } : { sourceAllocations }),
        voucherFileId: registeredVoucherFileId.value,
        ...(bankFeeCents ? { bankFeeCents } : {}),
        ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
        ...(shouldVoidTransferRemaining
          ? { voidRemainingAfterPayment: true, voidRemainingReason: transferVoidReason }
          : {}),
        confirmationPassword: password.value,
        idempotencyKey: key
      });
      registeredVoucherFileId.value = "";
      registeredVoucherFiles.value = [];
      registeredExecForm.voidRemainingAfterPayment = false;
      registeredExecForm.voidRemainingReason = "";
    } else if (mode.value === "registered_reverse") {
      const row = selected.value;
      const target = selectedReversalExecution.value;
      if (!row || !target) throw new Error("未选择要冲销的转账记录");
      const trimmedReason = reversalReason.value.trim();
      if (trimmedReason.length < 2) throw new Error("请填写冲销原因（至少 2 个字）");
      if (!password.value.trim()) throw new Error("请输入当前登录密码确认冲销");
      await reverseCompanyTransferRegisteredExecutionWithCapability(row.id, target.id, {
        reason: trimmedReason,
        confirmationPassword: password.value,
        idempotencyKey: key
      });
      const matchedFee = await lookupTransferExecutionAttachedBankFee(
        row.sourceCompanyId,
        target.id
      );
      reversedBankFeeNotice.value = {
        transferCode: row.code,
        scopeKey: `company:${row.sourceCompanyId}`,
        fee: matchedFee,
        fallbackPath: buildTransferBankFeeLedgerPath(row.sourceCompanyId, row.code)
      };
    } else {
      await executeCompanyTransferWithCapability(selected.value!.id, {
        kind: mode.value,
        observationId: bank.value,
        ...(mode.value === "settled_return"
          ? { incomingEventId: outgoing.value, reason: comment.value }
          : { outgoingEventId: outgoing.value || undefined }),
        idempotencyKey: key,
        confirmationPassword: password.value
      });
    }
    mode.value = "";
    password.value = "";
    form.accountRemark = "";
    registeredExecForm.directorProxyReason = "";
  registeredExecForm.bankFeeYuan = "";
    reversalReason.value = "";
    selectedReversalExecution.value = null;
    await load();
    if (isApprovalReviewMode && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: submittedMode,
          businessType: "company_transfer",
          businessId: submittedTransferId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  } catch (cause) {
    if (isApprovalReviewMode && getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(cause, {
        action: submittedMode,
        businessType: "company_transfer",
        businessId: submittedTransferId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        mode.value = "";
        password.value = "";
        error.value = "";
        return;
      }
    }
    error.value = formatUnknownApiError(cause, "互转提交失败");
  } finally {
    busy.value = false;
  }
}

async function evidence(r: TransferRow) {
  if (!r.evidenceFileId) return;
  try {
    await downloadPrivateFileByTicketWithCapability(r.evidenceFileId, { downloadReason: "公司互转申请依据核对" });
  } catch (e) {
    error.value = formatUnknownApiError(e, "查看申请依据失败，请稍后重试");
  }
}

async function downloadRegisteredVoucher(fileIdValue: string) {
  if (!fileIdValue) return;
  try {
    await downloadPrivateFileByTicketWithCapability(fileIdValue, { downloadReason: "公司互转银行回单核对" });
  } catch (e) {
    error.value = formatUnknownApiError(e, "下载银行回单失败，请稍后重试");
  }
}

const actionPageTitle = computed(() => {
  if (mode.value === "create") return "发起公司互转申请";
  if (mode.value === "edit_draft") return "编辑公司互转草稿 / 重新提交";
  if (mode.value === "registered_execute") {
    return isDirectorProxyExecution.value ? "代出纳登记公司互转实付" : "登记公司互转实付";
  }
  if (mode.value === "registered_reverse") return "冲销公司互转实付";
  if (mode.value === "approve") return "公司互转审批通过";
  if (mode.value === "return_to_previous") return "退回上一审批节点重审";
  if (mode.value === "reject") return "驳回公司互转申请";
  if (mode.value === "withdraw") return "撤回公司互转申请";
  return "公司互转办理";
});

const submitButtonText = computed(() => {
  if (mode.value === "create") return "提交审批";
  if (mode.value === "edit_draft") return "保存并重新提交审批";
  if (mode.value === "approve") return approvalDuty.value ? "同意本次审批" : "签署并终审通过";
  if (mode.value === "return_to_previous") return "确认退回上一节点";
  if (mode.value === "reject") return "确认驳回";
  if (mode.value === "withdraw") return "确认撤回";
  if (mode.value === "registered_execute") {
    return resolvePaymentSubmitLabel("登记实际转账", isDirectorProxyExecution.value, "代出纳登记实际转账");
  }
  if (mode.value === "registered_reverse") return "确认冲销该笔转账";
  return "确认办理";
});

watch(page, () => {
  expandedApprovalIds.value = {};
  expandedFilePreviews.value = {};
});
watch([project, company, asOf], () => {
  page.value = 1;
  expandedApprovalIds.value = {};
  expandedFilePreviews.value = {};
  void load();
}, { immediate: true });
watch(Object.values(sourceQueryKeys).map(queryKey => () => route.query[queryKey]), () => {
  openedOriginal = false;
  project.value = typeof route.query.projectId === "string" ? route.query.projectId : "";
  if (fixedOriginal.value) {
    mode.value = "";
    password.value = "";
  }
  void load();
});
watch([transferLink, () => route.query.correctionEventId, () => auth.user?.id], () => {
  mode.value = "";
  selected.value = null;
  approvalDuty.value = null;
  selectedReversalExecution.value = null;
  registeredContext.value = null;
  correctionSelection.value = null;
  password.value = "";
  comment.value = "";
  reversalReason.value = "";
  withdrawDialogVisible.value = false;
  withdrawTarget.value = null;
  withdrawReason.value = "";
  withdrawError.value = "";
  abandonDialogVisible.value = false;
  abandonTarget.value = null;
  abandonReason.value = "";
  abandonError.value = "";
  resetRegisteredExecVoidState();
  voidTransferTarget.value = null;
  voidTransferError.value = null;
  error.value = "";
  detailError.value = "";
  banks.value = [];
  data.value = null;
  detail.value = null;
  expandedApprovalIds.value = {};
  expandedFilePreviews.value = {};
  abortReturnToPreviousLookups();
  canReturnToPreviousById.value = {};
  lastProgressRefreshKeyById = {};
  abortAllFilePreviews();
  page.value = 1;
  void load();
}, { flush: "sync" });
watch(
  visibleRows,
  (rows) => {
    void refreshCollapsedReturnToPrevious(rows, { reset: true });
  },
  { immediate: true }
);
watch(isMobile, () => {
  void refreshCollapsedReturnToPrevious(visibleRows.value, { reset: false });
});
watch(
  [isTransferDetail, detail],
  ([isDetail, row]) => {
    if (!isDetail || !row) return;
    if (row.evidenceFileId) {
      void ensureTransferFilePreview(row.evidenceFileId, "公司互转申请依据", "公司互转申请依据在线预览");
    }
    for (const exec of row.registeredExecutions ?? []) {
      if (exec.voucherFileId) {
        void ensureTransferFilePreview(exec.voucherFileId, `银行回单-${exec.paidOn}`, "公司互转银行回单在线预览");
      }
    }
  },
  { immediate: true }
);
watch(
  [mode, selected],
  ([currentMode, currentRow]) => {
    if (["approve", "reject", "withdraw"].includes(currentMode) && currentRow?.evidenceFileId) {
      void ensureTransferFilePreview(currentRow.evidenceFileId, "公司互转申请依据", "公司互转申请依据在线预览");
    }
  }
);
watch(mode, (next, prev) => {
  if (!next && prev) {
    discardUnsubmittedTransferFiles();
  }
});
onBeforeUnmount(() => {
  generation++;
  discardUnsubmittedTransferFiles();
  abortReturnToPreviousLookups();
  abortAllFilePreviews();
  password.value = "";
  form.accountRemark = "";
});

async function createCompanyTransferWithCapability(arg0: Parameters<typeof createCompanyTransfer>[0], originalSource: string) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value, originalSource);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return createCompanyTransfer(arg0);
}
async function saveCompanyTransferDraftWithCapability(arg0: Parameters<typeof saveCompanyTransferDraft>[0], arg1: Parameters<typeof saveCompanyTransferDraft>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return saveCompanyTransferDraft(arg0, arg1);
}
async function resubmitCompanyTransferWithCapability(arg0: Parameters<typeof resubmitCompanyTransfer>[0], arg1: Parameters<typeof resubmitCompanyTransfer>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return resubmitCompanyTransfer(arg0, arg1);
}
async function abandonCompanyTransferWithCapability(arg0: Parameters<typeof abandonCompanyTransfer>[0], arg1: Parameters<typeof abandonCompanyTransfer>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return abandonCompanyTransfer(arg0, arg1);
}
async function decideCompanyTransferWithCapability(arg0: Parameters<typeof decideCompanyTransfer>[0], arg1: Parameters<typeof decideCompanyTransfer>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canDecide;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return decideCompanyTransfer(arg0, arg1);
}
async function executeCompanyTransferWithCapability(arg0: Parameters<typeof executeCompanyTransfer>[0], arg1: Parameters<typeof executeCompanyTransfer>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canExecute;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return executeCompanyTransfer(arg0, arg1);
}
async function uploadCompanyTransferRegisteredVoucherWithCapability(
  arg0: Parameters<typeof uploadCompanyTransferRegisteredVoucher>[0],
  arg1: Parameters<typeof uploadCompanyTransferRegisteredVoucher>[1],
  arg2: Parameters<typeof uploadCompanyTransferRegisteredVoucher>[2],
  arg3: Parameters<typeof uploadCompanyTransferRegisteredVoucher>[3]
) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canExecute;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return uploadCompanyTransferRegisteredVoucher(arg0, arg1, arg2, arg3);
}
async function executeCompanyTransferRegisteredWithCapability(
  arg0: Parameters<typeof executeCompanyTransferRegistered>[0],
  arg1: Parameters<typeof executeCompanyTransferRegistered>[1]
) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canExecute;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return executeCompanyTransferRegistered(arg0, arg1);
}
async function reverseCompanyTransferRegisteredExecutionWithCapability(
  arg0: Parameters<typeof reverseCompanyTransferRegisteredExecution>[0],
  arg1: Parameters<typeof reverseCompanyTransferRegisteredExecution>[1],
  arg2: Parameters<typeof reverseCompanyTransferRegisteredExecution>[2]
) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canReverseRegistered;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return reverseCompanyTransferRegisteredExecution(arg0, arg1, arg2);
}
async function uploadCompanyTransferEvidenceFileWithCapability(
  arg0: Parameters<typeof uploadCompanyTransferEvidenceFile>[0],
  arg1: Parameters<typeof uploadCompanyTransferEvidenceFile>[1],
  originalSource: string
) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value, originalSource);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return uploadCompanyTransferEvidenceFile(arg0, arg1);
}
async function downloadPrivateFileByTicketWithCapability(arg0: Parameters<typeof downloadPrivateFileByTicket>[0], arg1: Parameters<typeof downloadPrivateFileByTicket>[1]) {
  const capability = await fetchCompanyTransferCapabilities(project.value, page.value, company.value, asOf.value);
  const operationAllowed = capability.canReadEvidence;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return downloadPrivateFileByTicket(arg0, arg1);
}
</script>
<template>
  <section class="company-transfer-page jg-responsive-ledger">
    <JgPageHeader title="公司互转审批与台账">
      <template
        v-if="!isTransferDetail"
        #actions
      >
        <t-button
          variant="outline"
          size="small"
          @click="exportLedger"
        >
          导出互转台账
        </t-button>
        <t-button
          v-if="data?.canCreate && !hasOriginalLink && !hasTransferLink"
          theme="primary"
          size="small"
          @click="start('create')"
        >
          发起公司互转
        </t-button>
      </template>
    </JgPageHeader>
    <t-alert v-if="error && !mode" theme="error" :message="error" />
    <t-alert
      v-if="reversedBankFeeNotice"
      data-testid="transfer-reversal-bank-fee-alert"
      theme="warning"
      :title="
        reversedBankFeeNotice.fee
          ? `互转 ${reversedBankFeeNotice.transferCode} 已冲销 · 关联随单银行手续费未自动冲销（${reversedBankFeeNotice.fee.code} · ${formatYuanDisplay(reversedBankFeeNotice.fee.amountYuan)} · ${reversedBankFeeNotice.fee.statusLabel}）`
          : `互转 ${reversedBankFeeNotice.transferCode} 已冲销 · 提示：冲销转账不会自动冲销关联银行手续费`
      "
      :message="
        reversedBankFeeNotice.fee?.status === 'reversed'
          ? '该笔随单银行手续费已单独冲销，可点击右侧直达查看留痕记录。'
          : '按公司银行扣费记账口径，银行不退手续费，冲销互转默认保留原手续费；如该笔手续费确属误录，请点击右侧直达关联银行手续费记录由财务主管单独冲销。'
      "
    >
      <template #operation>
        <JgBusinessRecordLink
          :new-tab="true"
          :to="
            reversedBankFeeNotice.fee
              ? `/资金账户/银行扣费/${encodeURIComponent(reversedBankFeeNotice.fee.id)}`
              : reversedBankFeeNotice.fallbackPath
          "
          :label="
            reversedBankFeeNotice.fee
              ? `查看手续费单（${reversedBankFeeNotice.fee.code}）`
              : '前往资金明细查看银行手续费'
          "
          size="small"
        />
      </template>
    </t-alert>
    <template v-if="isTransferDetail">
      <t-space size="small">
        <router-link :to="ledgerLink">返回公司互转台账</router-link>
        <t-button
          variant="outline"
          size="small"
          @click="closeTransferDetail"
        >
          关闭记录视图
        </t-button>
      </t-space>
      <p v-if="detailLoading" role="status">正在读取互转记录</p>
      <t-alert v-else-if="detailError" theme="error" :message="detailError" />
    </template>
    <div
      v-if="!isTransferDetail"
      class="jg-ledger-card transfer-ledger"
    >
      <div class="jg-ledger-card__tabs transfer-ledger__head">
        <h2>{{ hasOriginalLink ? '原往来归还记录' : '互转台账与资金变动' }}</h2>
        <router-link
          v-if="hasOriginalLink"
          class="transfer-row__link"
          to="/公司互转台账"
        >
          返回全部互转台账
        </router-link>
      </div>
      <JgFilterBar
        v-model:keyword="searchKeyword"
        filter-mode="server"
        embedded
        keyword-placeholder="搜当前页单号、转出/转入公司、项目、事由或经办人"
        keyword-aria-label="搜索公司互转台账"
        :active-chips="transferFilterChips"
        :has-active-filters="hasTransferFilters"
        :mobile-drawer="true"
        mobile-drawer-title="筛选公司互转"
        :mobile-result-count="filteredVisibleRows.length"
        @reset="resetTransferFilters"
        @remove-chip="removeTransferFilterChip"
      >
        <template #primary>
          <div class="transfer-filter-select">
            <t-select
              v-model="statusFilter"
              :options="COMPANY_TRANSFER_STATUS_OPTIONS"
              placeholder="全部状态"
              aria-label="筛选互转状态"
            />
          </div>
          <div class="transfer-filter-select">
            <t-select
              v-model="project"
              :options="[{ value: '', label: '全部授权项目及资金' }, ...(data?.projects ?? []).map(p => ({ value: p.id, label: p.name }))]"
              placeholder="全部项目"
              aria-label="筛选互转项目"
            />
          </div>
          <div class="transfer-filter-select">
            <t-select
              v-model="company"
              :options="[{ value: '', label: '全部公司' }, ...companyOptions]"
              placeholder="全部公司"
              aria-label="筛选互转公司"
            />
          </div>
          <div class="transfer-filter-date">
            <t-date-picker
              v-model="asOf"
              placeholder="选择台账基准日"
              aria-label="筛选台账基准日"
            />
          </div>
        </template>
      </JgFilterBar>
      <div class="transfer-ledger__body">
        <p
          v-if="data && (searchKeyword.trim() || statusFilter)"
          class="transfer-filter-scope-hint"
          role="status"
          data-testid="transfer-page-filter-hint"
        >
          当前页匹配 {{ filteredVisibleRows.length }} / {{ visibleRows.length }} 条{{ data.total > visibleRows.length ? `（关键词与状态仅筛选本页，全部共 ${data.total} 条，请结合上方项目/公司/基准日筛选或翻页查看）` : "" }}
        </p>
        <p
          v-if="data?.notice"
          class="transfer-notice"
        >
          {{ data.notice }}
        </p>
        <h3>资金变动与未清往来（元）</h3>
        <div
          v-if="!isMobile && balanceRows.length"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list transfer-table-wrap"
        >
          <t-table
            row-key="id"
            size="small"
            :columns="desktopBalanceColumns"
            :data="balanceRows"
            :scroll="{ x: 1300 }"
          />
        </div>
        <div
          v-else-if="isMobile && balanceRows.length"
          class="jg-mobile-record-list"
        >
          <section
            v-for="balance in balanceRows"
            :key="balance.id"
            class="transfer-balances"
          >
            <h4>{{ balance.scope }}</h4>
            <BusinessStatusSummary
              :items="balance.facts"
              appearance="metrics"
            />
          </section>
        </div>
        <h3>{{ hasOriginalLink ? '原往来归还记录' : '互转申请与执行' }}</h3>
        <t-button v-if="hasOriginalLink && data?.canCreate" @click="openOriginalApplication">申请归还该往来</t-button>
        <p v-else-if="hasOriginalLink && data?.originalSourceFound">当前不可发起归还，已有记录仍可查看。</p>
        <p v-if="data && !filteredVisibleRows.length">{{ hasTransferLink ? '互转记录不存在或当前账号无权查看。' : (searchKeyword.trim() || statusFilter) ? '当前检索/状态筛选下暂无匹配的公司互转记录。' : hasOriginalLink ? '该往来暂无归还记录。' : '当前范围暂无公司互转。' }}</p>
      </div>
    </div>
    <div
      v-if="isMobile && !isTransferDetail && filteredVisibleRows.length"
      class="jg-mobile-record-list transfer-mobile-list"
    >
      <JgMobileRecordCard
        v-for="r in filteredVisibleRows"
        :key="r.id"
        :title="`${r.code} · ${r.kindLabel}`"
        :subtitle="r.reason"
        :status-label="sanitizeLedgerDisplayText(r.statusLabel, '—')"
        :status-tone="resolveCompanyTransferStatusTone(r.status, r.statusLabel)"
        :amount-cents="r.amountCents"
        amount-label="申请互转金额"
        :secondary-amounts="mobileTransferSecondaryAmounts(r)"
        :parties="mobileTransferParties(r)"
        :facts="mobileTransferFacts(r)"
      >
        <template #tags>
          <JgStatusTag
            v-if="isV2Transfer(r)"
            label="联动资金账户"
            tone="primary"
            size="small"
          />
        </template>
        <template #extra>
          <JgBusinessRecordLink
            v-if="!hasOriginalLink && originalHistoryLocation(r)"
            :to="originalHistoryLocation(r)!"
            label="查看原往来归还记录"
            :new-tab="true"
          />
          <div
            v-if="r.evidenceFileId && isFilePreviewOpen(`evidence:${r.id}`)"
            class="transfer-file-gallery"
          >
            <div
              v-if="filePreviewStates[r.evidenceFileId]?.status === 'loading'"
              class="transfer-file-gallery__loading"
            >
              <t-loading
                size="small"
                text="正在加载申请依据预览…"
              />
            </div>
            <template v-else>
              <div
                v-if="filePreviewStates[r.evidenceFileId]?.error"
                class="transfer-file-gallery__notice"
              >
                <t-alert
                  theme="warning"
                  :message="filePreviewStates[r.evidenceFileId].error"
                />
                <t-button
                  v-if="filePreviewStates[r.evidenceFileId]?.status === 'error'"
                  size="small"
                  variant="outline"
                  @click="ensureTransferFilePreview(r.evidenceFileId, '公司互转申请依据', '公司互转申请依据在线预览', true)"
                >
                  重新加载预览
                </t-button>
              </div>
              <JgInlineFileGallery
                :items="buildTransferFileGalleryItems(r.evidenceFileId, '公司互转申请依据', '申请依据', () => evidence(r), r)"
                preview-reason="公司互转申请依据在线预览"
                download-reason="公司互转申请依据核对"
              />
            </template>
          </div>
          <MultiDutySmsStatusPanel
            v-if="auth.user?.id && (r.canApprove || r.canExecute || r.canExecuteRegistered)"
            :key="`mobile:${auth.user.id}:${r.id}:${r.status}:${r.sentCents}:${r.inTransitCents}`"
            domain="company-transfers"
            :business-id="r.id"
          />
          <div
            v-if="isMobileApprovalProgressVisible(r.id)"
            class="transfer-row-progress"
          >
            <ApprovalProgressPanel
              business-type="company_transfer"
              :business-id="r.id"
              :refresh-key="`${r.id}:${r.status}:${r.approvalActions?.length ?? 0}`"
              @loaded="onApprovalProgressLoaded(r.id, $event)"
            />
          </div>
          <section
            v-if="!isV2Transfer(r) && (r.events?.length ?? 0) > 0"
            class="transfer-executions"
            aria-label="历史出款与到账明细"
          >
            <h5>出款与到账事件（{{ r.events.length }} 笔）</h5>
            <div
              v-for="event in r.events"
              :key="event.id"
              class="transfer-execution-item"
            >
              <div class="transfer-execution-item__main">
                <span>{{ transferEventKindLabel(event.kind) }}</span>
                <JgAmount :cents="event.amountCents" />
                <span class="jg-mono-code transfer-hint">{{ formatBeijingDate(event.occurredAt) }}</span>
              </div>
              <div
                v-if="r.canReadOriginalDebtCorrections && r.approvalFlow === 'proxy_repayment_parallel' && event.kind === 'outgoing'"
                class="transfer-execution-item__actions"
              >
                <t-button
                  variant="text"
                  size="small"
                  @click="correctionSelection = { row: r, event }"
                >
                  查看归还原债与更正
                </t-button>
              </div>
            </div>
          </section>
          <section
            v-if="isV2Transfer(r) && (r.registeredExecutions?.length ?? 0) > 0"
            class="transfer-executions"
            aria-label="已登记资金账户转账明细"
          >
            <h5>已登记实际转账（联动资金账户）</h5>
            <div
              v-for="exec in r.registeredExecutions"
              :key="exec.id"
              class="transfer-execution-item"
            >
              <div class="transfer-execution-item__main">
                <span class="jg-mono-code">{{ exec.paidOn }}</span>
                <JgAmount :cents="exec.amountCents" />
                <JgStatusTag
                  :label="exec.status === 'confirmed' ? '已生效' : '已冲销'"
                  :tone="exec.status === 'confirmed' ? 'success' : 'default'"
                  size="small"
                />
                <JgStatusTag
                  v-if="exec.executedAsDirectorProxy"
                  label="财务主管代办"
                  tone="warning"
                  size="small"
                />
                <span v-if="exec.executedByName" class="transfer-hint">办理人：{{ exec.executedByName }}</span>
              </div>
              <div class="transfer-execution-item__actions">
                <t-button
                  v-if="exec.voucherFileId"
                  variant="text"
                  size="small"
                  theme="primary"
                  @click="toggleFilePreview(`voucher:${exec.id}`, exec.voucherFileId, `银行回单-${exec.paidOn}`, '公司互转银行回单在线预览')"
                >
                  {{ expandedFilePreviews[`voucher:${exec.id}`] ? "收起银行回单" : "预览银行回单" }}
                </t-button>
                <t-button
                  v-if="canReverseExecution(r, exec)"
                  theme="danger"
                  variant="outline"
                  size="small"
                  @click="startRegisteredReversal(r, exec)"
                >
                  冲销该笔转账
                </t-button>
              </div>
              <p
                v-if="exec.status === 'reversed'"
                class="transfer-hint"
              >
                冲销互转不自动冲减银行手续费，如系误录请单独核查：
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="resolveTransferExecBankFeePath(r, exec)"
                  :label="resolveTransferExecBankFeeLabel(exec)"
                  size="small"
                />
              </p>
              <div
                v-if="exec.voucherFileId && isFilePreviewOpen(`voucher:${exec.id}`)"
                class="transfer-file-gallery"
              >
                <JgInlineFileGallery
                  :items="buildTransferFileGalleryItems(exec.voucherFileId, `银行回单-${exec.paidOn}`, '银行回单', () => downloadRegisteredVoucher(exec.voucherFileId), r)"
                  preview-reason="公司互转银行回单在线预览"
                  download-reason="公司互转银行回单核对"
                />
              </div>
            </div>
          </section>
        </template>
        <template #actions>
          <JgBusinessRecordLink
            class="transfer-row__link"
            :to="transferLocation(r)"
            label="查看记录"
            :new-tab="true"
          />
          <ApprovalDocumentDownload business-type="company_transfer" :business-id="r.id" :refresh-key="r.status" />
          <t-button
            v-if="!autoShowMobileApprovalProgress"
            variant="text"
            size="small"
            @click="toggleApprovalProgress(r.id)"
          >
            {{ expandedApprovalIds[r.id] ? "收起审批流程图" : "查看审批流程图" }}
          </t-button>
          <t-button
            v-if="r.evidenceFileId"
            variant="text"
            size="small"
            @click="toggleFilePreview(`evidence:${r.id}`, r.evidenceFileId, '公司互转申请依据', '公司互转申请依据在线预览')"
          >
            {{ expandedFilePreviews[`evidence:${r.id}`] ? "收起申请依据" : "预览申请依据" }}
          </t-button>
          <template v-if="isParallelApprovalRow(r) && (r.approvalDuties?.length ?? 0) > 0">
            <template v-for="duty in r.approvalDuties" :key="duty.nodeIndex">
              <t-button theme="primary" size="small" @click="startDuty('approve', r, duty)">同意（{{ dutyName(duty) }}）</t-button>
              <t-button v-if="canReturnToPreviousForDuty(r, duty)" variant="outline" size="small" @click="startDuty('return_to_previous', r, duty)">退回上一位审批人</t-button>
              <t-button variant="outline" size="small" @click="startDuty('reject', r, duty)">驳回（{{ dutyName(duty) }}）</t-button>
            </template>
          </template>
          <template v-else>
            <t-button v-if="r.canApprove" size="small" @click="start('approve', r)">终审通过</t-button>
            <t-button v-if="r.canApprove && canReturnToPreviousById[r.id]" variant="outline" size="small" @click="start('return_to_previous', r)">退回上一位审批人</t-button>
            <t-button v-if="r.canApprove" variant="outline" size="small" @click="start('reject', r)">退回申请</t-button>
          </template>
          <t-button v-if="r.canWithdraw" variant="outline" size="small" @click="openWithdrawDialog(r)">撤回申请</t-button>
          <t-button v-if="r.canEditDraft" theme="primary" variant="outline" size="small" @click="startEditDraft(r)">编辑草稿 / 重提</t-button>
          <t-button v-if="r.canAbandon" theme="danger" variant="outline" size="small" @click="openAbandonDialog(r)">放弃申请</t-button>
          <template v-if="isV2Transfer(r)">
            <t-button
              v-if="canExecuteV2Row(r)"
              theme="primary"
              size="small"
              @click="startRegisteredExecution(r)"
            >
              {{ isDirectorProxyForRow(r) ? "代出纳登记实际转账" : "登记实际转账" }}
            </t-button>
            <t-button
              v-if="r.canVoidRemaining && remainingTransferCents(r) > 0n"
              theme="danger"
              variant="outline"
              size="small"
              @click="openVoidTransferDialog(r)"
            >
              {{ BigInt(r.sentCents) === 0n ? "作废待转单" : "作废剩余未转" }}
            </t-button>
          </template>
          <template v-else-if="r.canExecute">
            <t-button v-if="BigInt(r.sentCents) < BigInt(r.amountCents)" size="small" @click="start('outgoing', r)">登记实际出款</t-button>
            <t-button v-if="r.events.some(e => e.canReconcile && BigInt(e.remainingCents) > 0n)" size="small" @click="start('incoming', r)">独立确认到账</t-button>
            <t-button v-if="r.events.some(e => e.canReconcile && BigInt(e.remainingCents) > 0n)" variant="outline" size="small" @click="start('returned', r)">登记未到账退回</t-button>
            <t-button v-if="r.events.some(e => e.canRefund && BigInt(e.remainingCents) > 0n)" variant="outline" size="small" @click="start('settled_return', r)">登记到账后退回</t-button>
          </template>
        </template>
      </JgMobileRecordCard>
    </div>
    <template v-else>
    <article
      v-for="r in filteredVisibleRows"
      :key="r.id"
      class="transfer-row"
    >
      <header class="transfer-row-heading">
        <h4>{{ r.code }} · {{ r.kindLabel }}</h4>
        <JgStatusTag
          v-if="isV2Transfer(r)"
          label="联动资金账户"
          tone="primary"
          size="small"
        />
        <JgStatusTag
          :label="sanitizeLedgerDisplayText(r.statusLabel, '—')"
          :tone="resolveCompanyTransferStatusTone(r.status, r.statusLabel)"
        />
        <JgAmount :cents="r.amountCents" size="summary" />
      </header>
      <div
        v-if="r.currentHandlerNames?.length || hasUpcomingApprovalTurn(r)"
        class="transfer-row__pending-handler"
      >
        <span class="transfer-hint">{{ LEDGER_PENDING_HANDLER_COLUMN_TITLE }}：</span>
        <JgPendingHandlerCell
          :names="r.currentHandlerNames"
          :mode="r.currentHandlerMode"
          :subtitle="r.currentHandlerSubtitle"
          :my-approval-turn-state="r.myApprovalTurnState"
          :nodes-ahead-count="r.nodesAheadCount"
          :my-upcoming-node-name="r.myUpcomingNodeName"
        />
      </div>
      <JgPartyPair
        :payer-name="transferPayerDisplay(r)"
        :payee-name="transferPayeeDisplay(r)"
        payer-label="转出公司"
        payee-label="转入公司"
        layout="inline"
      />
      <p v-if="r.accountRemark" class="transfer-hint">银行账号 / 备注：{{ r.accountRemark }}</p>
      <JgBusinessRecordLink
        v-if="!isTransferDetail"
        class="transfer-row__link"
        :to="transferLocation(r)"
        label="查看记录"
        :new-tab="true"
      />
      <p v-if="r.onBehalfRepayment">第三家公司代还：{{ formatOnBehalfRepaymentText(r) }}</p>
      <p v-if="isV2Transfer(r)">
        申请 {{ formatCentsDisplay(r.amountCents) }} · 已实付 {{ formatCentsDisplay(r.sentCents) }} · 剩余待转 {{ formatCentsDisplay(remainingTransferCents(r).toString()) }}
      </p>
      <p v-else>
        申请 {{ formatCentsDisplay(r.amountCents) }} · 已出款 {{ formatCentsDisplay(r.sentCents) }} · 已到账 {{ formatCentsDisplay(r.receivedCents) }} · 已退回 {{ formatCentsDisplay(r.returnedCents) }} · 在途 {{ formatCentsDisplay(r.inTransitCents) }}
      </p>
      <t-alert
        v-if="formatTransferShortClosedSummary(r)"
        theme="info"
        :message="formatTransferShortClosedSummary(r)"
      />
      <p>{{ r.reason }}</p>
      <p v-if="r.originalReference">归还原往来：{{ r.originalReference }}</p>
      <JgBusinessRecordLink
        v-if="!hasOriginalLink && originalHistoryLocation(r)"
        :to="originalHistoryLocation(r)!"
        label="查看原往来归还记录"
        :new-tab="true"
      />
      <p v-for="(a, i) in r.approvalActions" :key="i">
        {{ a.actorName }} · {{ a.action === 'approve' ? (isParallelApprovalRow(r) ? '审批通过' : '终审通过') : a.action === 'withdraw' ? '撤回' : a.action === 'resubmit' ? '重新提交' : a.action === 'return_to_previous' ? '退回上一节点' : a.action === 'reject' ? '退回申请' : '退回' }} · {{ formatBeijingDateTime(a.at, { seconds: true }) }} · {{ a.signed ? '已签署' : '' }} {{ a.comment }}
      </p>
      <div class="transfer-row-actions">
        <ApprovalDocumentDownload business-type="company_transfer" :business-id="r.id" :refresh-key="r.status" />
        <t-button
          v-if="!autoShowApprovalProgress"
          variant="text"
          @click="toggleApprovalProgress(r.id)"
        >
          {{ expandedApprovalIds[r.id] ? "收起审批流程图" : "查看审批流程图" }}
        </t-button>
        <t-button
          v-if="r.evidenceFileId && !isTransferDetail"
          variant="text"
          @click="toggleFilePreview(`evidence:${r.id}`, r.evidenceFileId, '公司互转申请依据', '公司互转申请依据在线预览')"
        >
          {{ expandedFilePreviews[`evidence:${r.id}`] ? "收起申请依据" : "预览申请依据" }}
        </t-button>
        <template v-if="isParallelApprovalRow(r) && (r.approvalDuties?.length ?? 0) > 0">
          <template v-for="duty in r.approvalDuties" :key="duty.nodeIndex">
            <t-button theme="primary" @click="startDuty('approve', r, duty)">同意（{{ dutyName(duty) }}）</t-button>
            <t-button v-if="canReturnToPreviousForDuty(r, duty)" variant="outline" @click="startDuty('return_to_previous', r, duty)">退回上一位审批人</t-button>
            <t-button variant="outline" @click="startDuty('reject', r, duty)">驳回（{{ dutyName(duty) }}）</t-button>
          </template>
        </template>
        <template v-else>
          <t-button v-if="r.canApprove" @click="start('approve', r)">终审通过</t-button>
          <t-button v-if="r.canApprove && canReturnToPreviousById[r.id]" variant="outline" @click="start('return_to_previous', r)">退回上一位审批人</t-button>
          <t-button v-if="r.canApprove" variant="outline" @click="start('reject', r)">退回申请</t-button>
        </template>
        <t-button v-if="r.canWithdraw" variant="outline" @click="openWithdrawDialog(r)">撤回申请</t-button>
        <t-button v-if="r.canEditDraft" theme="primary" variant="outline" @click="startEditDraft(r)">编辑草稿 / 重提</t-button>
        <t-button v-if="r.canAbandon" theme="danger" variant="outline" @click="openAbandonDialog(r)">放弃申请</t-button>
        <template v-if="isV2Transfer(r)">
          <t-button
            v-if="canExecuteV2Row(r)"
            theme="primary"
            @click="startRegisteredExecution(r)"
          >
            {{ isDirectorProxyForRow(r) ? "代出纳登记实际转账" : "登记实际转账" }}
          </t-button>
          <t-button
            v-if="r.canVoidRemaining && remainingTransferCents(r) > 0n"
            theme="danger"
            variant="outline"
            @click="openVoidTransferDialog(r)"
          >
            {{ BigInt(r.sentCents) === 0n ? "作废待转单" : "作废剩余未转" }}
          </t-button>
        </template>
        <template v-else-if="r.canExecute">
          <t-button v-if="BigInt(r.sentCents) < BigInt(r.amountCents)" @click="start('outgoing', r)">登记实际出款</t-button>
          <t-button v-if="r.events.some(e => e.canReconcile && BigInt(e.remainingCents) > 0n)" @click="start('incoming', r)">独立确认到账</t-button>
          <t-button v-if="r.events.some(e => e.canReconcile && BigInt(e.remainingCents) > 0n)" variant="outline" @click="start('returned', r)">登记未到账退回</t-button>
          <t-button v-if="r.events.some(e => e.canRefund && BigInt(e.remainingCents) > 0n)" variant="outline" @click="start('settled_return', r)">登记到账后退回</t-button>
        </template>
      </div>
      <div
        v-if="r.evidenceFileId && isFilePreviewOpen(`evidence:${r.id}`)"
        class="transfer-file-gallery"
      >
        <div
          v-if="filePreviewStates[r.evidenceFileId]?.status === 'loading'"
          class="transfer-file-gallery__loading"
        >
          <t-loading
            size="small"
            text="正在加载申请依据预览…"
          />
        </div>
        <template v-else>
          <div
            v-if="filePreviewStates[r.evidenceFileId]?.error"
            class="transfer-file-gallery__notice"
          >
            <t-alert
              theme="warning"
              :message="filePreviewStates[r.evidenceFileId].error"
            />
            <t-button
              v-if="filePreviewStates[r.evidenceFileId]?.status === 'error'"
              size="small"
              variant="outline"
              @click="ensureTransferFilePreview(r.evidenceFileId, '公司互转申请依据', '公司互转申请依据在线预览', true)"
            >
              重新加载预览
            </t-button>
          </div>
          <JgInlineFileGallery
            :items="buildTransferFileGalleryItems(r.evidenceFileId, '公司互转申请依据', '申请依据', () => evidence(r), r)"
            preview-reason="公司互转申请依据在线预览"
            download-reason="公司互转申请依据核对"
          />
        </template>
      </div>
      <MultiDutySmsStatusPanel
        v-if="auth.user?.id && (r.canApprove || r.canExecute || r.canExecuteRegistered)"
        :key="`${auth.user.id}:${r.id}:${r.status}:${r.sentCents}:${r.inTransitCents}`"
        domain="company-transfers"
        :business-id="r.id"
      />
      <div
        v-if="isApprovalProgressVisible(r.id)"
        class="transfer-row-progress"
      >
        <ApprovalProgressPanel
          business-type="company_transfer"
          :business-id="r.id"
          :refresh-key="`${r.id}:${r.status}:${r.approvalActions?.length ?? 0}`"
          @loaded="onApprovalProgressLoaded(r.id, $event)"
        />
      </div>
      <section
        v-if="isV2Transfer(r) && (r.registeredExecutions?.length ?? 0) > 0"
        class="transfer-executions"
        aria-label="已登记资金账户转账明细"
      >
        <h5>已登记实际转账（联动资金账户）</h5>
        <div
          v-for="exec in r.registeredExecutions"
          :key="exec.id"
          class="transfer-execution-item"
        >
          <div class="transfer-execution-item__main">
            <span class="jg-mono-code">{{ exec.paidOn }}</span>
            <JgAmount :cents="exec.amountCents" />
            <JgStatusTag
              :label="exec.status === 'confirmed' ? '已生效' : '已冲销'"
              :tone="exec.status === 'confirmed' ? 'success' : 'default'"
              size="small"
            />
            <JgStatusTag
              v-if="exec.executedAsDirectorProxy"
              label="财务主管代办"
              tone="warning"
              size="small"
            />
            <span v-if="exec.executedByName" class="transfer-hint">办理人：{{ exec.executedByName }}</span>
          </div>
          <p v-if="exec.executedAsDirectorProxy && exec.directorProxyReason" class="transfer-hint">
            代办原因：{{ exec.directorProxyReason }}
          </p>
          <p v-if="exec.status === 'reversed' && exec.reversalReason" class="transfer-hint">
            冲销说明：{{ exec.reversalReason }}{{ exec.reversedByName ? `（冲销人：${exec.reversedByName}）` : '' }}
          </p>
          <p
            v-if="exec.status === 'reversed'"
            class="transfer-hint"
          >
            冲销互转不自动冲减银行手续费，如系误录请单独核查：
            <JgBusinessRecordLink
              :new-tab="true"
              :to="resolveTransferExecBankFeePath(r, exec)"
              :label="resolveTransferExecBankFeeLabel(exec)"
              size="small"
            />
          </p>
          <div class="transfer-execution-item__actions">
            <t-button
              v-if="exec.voucherFileId && !isTransferDetail"
              variant="text"
              size="small"
              theme="primary"
              @click="toggleFilePreview(`voucher:${exec.id}`, exec.voucherFileId, `银行回单-${exec.paidOn}`, '公司互转银行回单在线预览')"
            >
              {{ expandedFilePreviews[`voucher:${exec.id}`] ? "收起银行回单" : "预览银行回单" }}
            </t-button>
            <t-button
              v-if="canReverseExecution(r, exec)"
              theme="danger"
              variant="outline"
              size="small"
              @click="startRegisteredReversal(r, exec)"
            >
              冲销该笔转账
            </t-button>
          </div>
          <div
            v-if="exec.voucherFileId && isFilePreviewOpen(`voucher:${exec.id}`)"
            class="transfer-file-gallery"
          >
            <div
              v-if="filePreviewStates[exec.voucherFileId]?.status === 'loading'"
              class="transfer-file-gallery__loading"
            >
              <t-loading
                size="small"
                text="正在加载银行回单预览…"
              />
            </div>
            <template v-else>
              <div
                v-if="filePreviewStates[exec.voucherFileId]?.error"
                class="transfer-file-gallery__notice"
              >
                <t-alert
                  theme="warning"
                  :message="filePreviewStates[exec.voucherFileId].error"
                />
                <t-button
                  v-if="filePreviewStates[exec.voucherFileId]?.status === 'error'"
                  size="small"
                  variant="outline"
                  @click="ensureTransferFilePreview(exec.voucherFileId, `银行回单-${exec.paidOn}`, '公司互转银行回单在线预览', true)"
                >
                  重新加载预览
                </t-button>
              </div>
              <JgInlineFileGallery
                :items="buildTransferFileGalleryItems(exec.voucherFileId, `银行回单-${exec.paidOn}`, '银行回单', () => downloadRegisteredVoucher(exec.voucherFileId), r)"
                preview-reason="公司互转银行回单在线预览"
                download-reason="公司互转银行回单核对"
              />
            </template>
          </div>
        </div>
      </section>
      <template v-if="!isV2Transfer(r)">
        <div v-for="event in r.events" :key="event.id">
          <p>
            {{ event.kind === 'outgoing' ? '出款' : event.kind === 'incoming' ? '到账' : event.kind === 'settled_return' ? '到账后退回' : '未到账退回' }}
            {{ formatCentsDisplay(event.amountCents) }} · {{ formatBeijingDate(event.occurredAt) }}
          </p>
          <t-button
            v-if="r.canReadOriginalDebtCorrections && r.approvalFlow === 'proxy_repayment_parallel' && event.kind === 'outgoing'"
            variant="text"
            @click="correctionSelection = { row: r, event }"
          >
            查看归还原债与更正
          </t-button>
        </div>
      </template>
    </article>
    </template>
    <t-pagination
      v-if="data && !hasTransferLink && !hasOriginalLink"
      v-model="page"
      :total="data.total"
      :page-size="50"
      :show-page-size="false"
      @current-change="load"
    />
    <JgFullscreenActionPage
      :visible="!!mode"
      :title="actionPageTitle"
      back-label="返回公司互转台账"
      :busy="busy"
      @close="mode = ''; password = ''; resetRegisteredExecVoidState()"
    >
      <section class="jg-surface-panel company-transfer-action-panel">
        <t-alert v-if="error" theme="error" :message="error" />
        <t-form label-align="top">
          <template v-if="mode === 'create' || mode === 'edit_draft'">
            <t-alert
              theme="info"
              :message="mode === 'edit_draft'
                ? '当前互转申请处于草稿状态，可修改全部字段后保存草稿、重新提交新一轮审批，或放弃本申请。'
                : '提交后按串行顺序依次推送「财务主管」初审 →「董事长 / 总经理」终审；审批通过后由出纳上传银行回单一步登记实付，并自动联动双方资金账户余额。'"
            />
            <t-form-item label="办理类别">
              <t-select
                v-model="form.kind"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="[{ value: 'storage', label: '资金转存' }, { value: 'loan', label: '临时借款调剂' }, { value: 'repayment', label: '归还已有往来' }]"
              />
            </t-form-item>
            <t-form-item v-if="form.kind === 'repayment'" label="原借款或代付往来">
              <t-select
                v-model="form.original"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="originals"
                @change="originalChanged"
              />
            </t-form-item>
            <t-form-item v-if="form.kind === 'repayment'" label="代还债务人（原债务公司）">
              <t-select
                v-model="form.repaymentDebtorCompanyId"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="companyOptions"
              />
            </t-form-item>
            <p v-if="form.kind === 'repayment'" class="transfer-hint">
              转出公司须是实际出款公司；若它与代还债务人不同，即为第三家公司代还：原债务公司欠款结清，转而欠实际出款公司，不新增项目成本或第二笔付款。
            </p>
            <t-form-item label="转出公司（实际出款）" required-mark>
              <t-select
                v-model="form.sourceCompanyId"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="form.kind === 'repayment' ? payerCompanyOptions : companyOptions"
                placeholder="请选择转出公司"
              />
            </t-form-item>
            <t-form-item label="转出资金归属">
              <t-select
                v-model="form.sourceProjectId"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="projectOptions"
              />
            </t-form-item>
            <t-form-item label="转入公司" required-mark>
              <t-select
                v-model="form.destinationCompanyId"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="companyOptions"
                placeholder="请选择转入公司"
              />
            </t-form-item>
            <t-form-item label="转入资金归属">
              <t-select
                v-model="form.destinationProjectId"
                :popup-props="transferSelectPopupProps"
                :disabled="fixedOriginal"
                :options="projectOptions"
              />
            </t-form-item>
            <t-form-item label="银行账号 / 备注（选填）">
              <t-input
                v-model="form.accountRemark"
                autocomplete="off"
                placeholder="可填写开户行、尾号或网银备注，不填也可提交"
              />
            </t-form-item>
            <t-form-item label="申请金额（元）" required-mark>
              <JgMoneyInput v-model="form.amountYuan" unit="yuan" required placeholder="例如 50000" />
            </t-form-item>
            <t-form-item label="用途和依据" required-mark>
              <t-textarea v-model="form.reason" placeholder="请说明本次公司间互转的业务用途" />
            </t-form-item>
            <t-form-item label="申请依据附件（选填）">
              <JgFileUploader
                v-model="transferEvidenceFiles"
                variant="dropzone"
                :max="1"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                :max-bytes="20 * 1024 * 1024"
                :disabled="busy"
                :upload="handleTransferEvidenceDirectUpload"
                label="上传申请依据附件"
                select-button-text="选择申请依据"
                hint="支持 PDF、JPG、PNG、WEBP，支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
                preview-reason="公司互转申请依据在线预览"
                download-reason="公司互转申请依据下载"
                pdf-preview-mode="dialog"
                @remove="handleTransferEvidenceRemoved"
              />
            </t-form-item>
          </template>
          <template v-else-if="['approve', 'reject', 'return_to_previous', 'withdraw'].includes(mode)">
            <p>{{ selected?.kindLabel }} · {{ selected?.code }} · {{ selected?.sourceCompany }} → {{ selected?.destinationCompany }} · {{ formatCentsDisplay(selected?.amountCents ?? '0') }}</p>
            <t-form-item :label="mode === 'return_to_previous' ? '退回上一节点原因（必填）' : approvalDuty?.requiresSelfPassword ? '本人审批原因（必填）' : '审批意见或退回、撤回原因'">
              <t-textarea v-model="comment" />
            </t-form-item>
            <p v-if="selected?.onBehalfRepayment">第三家公司代还：{{ formatOnBehalfRepaymentText(selected) }}</p>
            <p>
              {{ selected?.sourceScope }}<template v-if="selected?.sourceAccountLast4">（尾号 {{ selected.sourceAccountLast4 }}）</template>
              →
              {{ selected?.destinationScope }}<template v-if="selected?.destinationAccountLast4">（尾号 {{ selected.destinationAccountLast4 }}）</template>
            </p>
            <p v-if="selected?.accountRemark" class="transfer-hint">银行账号 / 备注：{{ selected.accountRemark }}</p>
            <p>{{ selected?.reason }}</p>
            <p v-if="selected?.originalReference">归还原往来：{{ selected.originalReference }}</p>
            <div
              v-if="selected?.evidenceFileId"
              class="transfer-file-gallery"
            >
              <div
                v-if="filePreviewStates[selected.evidenceFileId]?.status === 'loading'"
                class="transfer-file-gallery__loading"
              >
                <t-loading
                  size="small"
                  text="正在加载申请依据预览…"
                />
              </div>
              <template v-else>
                <div
                  v-if="filePreviewStates[selected.evidenceFileId]?.error"
                  class="transfer-file-gallery__notice"
                >
                  <t-alert
                    theme="warning"
                    :message="filePreviewStates[selected.evidenceFileId].error"
                  />
                  <t-button
                    v-if="filePreviewStates[selected.evidenceFileId]?.status === 'error'"
                    size="small"
                    variant="outline"
                    @click="ensureTransferFilePreview(selected.evidenceFileId, '公司互转申请依据', '公司互转申请依据在线预览', true)"
                  >
                    重新加载预览
                  </t-button>
                </div>
                <JgInlineFileGallery
                  :items="buildTransferFileGalleryItems(selected.evidenceFileId, '公司互转申请依据', '申请依据', () => evidence(selected!), selected!)"
                  preview-reason="公司互转申请依据在线预览"
                  download-reason="公司互转申请依据核对"
                />
              </template>
            </div>
          </template>
          <template v-else-if="mode === 'registered_execute'">
            <p class="transfer-exec-summary">
              {{ selected?.code }} · {{ selected?.kindLabel }} · {{ selected?.sourceCompany }} → {{ selected?.destinationCompany }} ·
              已转 {{ formatCentsDisplay(selected?.sentCents ?? '0') }} / 批准 {{ formatCentsDisplay(selected?.amountCents ?? '0') }}
            </p>
            <p v-if="registeredContextLoading" role="status">正在读取转出/转入公司资金账户余额与可用来源批次...</p>
            <template v-else-if="registeredContext">
              <div class="transfer-account-cards">
                <div class="transfer-account-card">
                  <strong>转出账户：{{ registeredContext.source.companyName }}</strong>
                  <p>当前登记余额：{{ registeredContext.source.balanceYuan !== null ? formatYuanDisplay(registeredContext.source.balanceYuan) : '待核对' }}</p>
                  <p>最近核对日：{{ registeredContext.source.asOfDate || '未完成期初核对' }}</p>
                </div>
                <div class="transfer-account-card">
                  <strong>转入账户：{{ registeredContext.destination.companyName }}</strong>
                  <p>当前登记余额：{{ registeredContext.destination.balanceYuan !== null ? formatYuanDisplay(registeredContext.destination.balanceYuan) : '待核对' }}</p>
                  <p>最近核对日：{{ registeredContext.destination.asOfDate || '未完成期初核对' }}</p>
                </div>
              </div>
              <t-alert
                v-if="registeredContextBlockedReason"
                theme="warning"
                :message="registeredContextBlockedReason"
              />
              <template v-else>
                <t-form-item label="实际转账日期" required-mark>
                  <t-date-picker
                    v-model="registeredExecForm.paidOn"
                    value-type="YYYY-MM-DD"
                    format="YYYY-MM-DD"
                    placeholder="请选择实际转账日期"
                  />
                  <span v-if="minRegisteredPaidOn" class="transfer-hint">
                    须不早于双方资金账户最近核对日（{{ minRegisteredPaidOn }}）
                  </span>
                </t-form-item>
                <t-form-item label="本次实际转账金额（元）" required-mark>
                  <JgMoneyInput
                    v-model="registeredExecForm.amountYuan"
                    unit="yuan"
                    required
                    placeholder="请输入本次实际转账金额"
                  />
                </t-form-item>
                <div class="transfer-allocations">
                  <div class="transfer-row-heading">
                    <div>
                      <h4>
                        {{
                          registeredAllocationMode === "project"
                            ? "按项目选择转出公司资金来源（同项目已自动合并，合计须等于本次转账金额）"
                            : "按明细批次手工指定转出资金来源（合计须等于本次转账金额）"
                        }}
                      </h4>
                      <p class="transfer-hint">
                        已分摊 {{ formatCentsDisplay(registeredAllocatedTotalCents.toString()) }}
                        <template v-if="registeredExecForm.amountYuan.trim()">
                          / 本次实转 ¥{{ registeredExecForm.amountYuan.trim() }}
                        </template>
                        <template v-if="registeredAllocationMode === 'project'">
                          · 提交时自动按先入先出扣减同项目下各来源批次，转入账户同项目自动合并为 1 笔
                        </template>
                      </p>
                    </div>
                    <t-button
                      v-if="eligibleRegisteredSources.length > eligibleRegisteredSourceGroups.length"
                      variant="text"
                      size="small"
                      theme="primary"
                      @click="toggleRegisteredAllocationMode"
                    >
                      {{ registeredAllocationMode === "project" ? "展开明细批次手工微调" : "返回按项目合并选择" }}
                    </t-button>
                  </div>
                  <template v-if="registeredAllocationMode === 'project'">
                    <t-form-item
                      v-for="group in eligibleRegisteredSourceGroups"
                      :key="group.groupKey"
                      :label="sourceGroupLabel(group)"
                    >
                      <div class="transfer-row-heading">
                        <JgMoneyInput
                          :model-value="registeredProjectAllocations[group.groupKey] ?? ''"
                          unit="yuan"
                          placeholder="本次从该项目/资金池转出金额（元）"
                          @update:model-value="(val) => (registeredProjectAllocations[group.groupKey] = val)"
                        />
                        <t-button
                          variant="outline"
                          size="small"
                          @click="fillGroupAllocation(group)"
                        >
                          一键填入
                        </t-button>
                      </div>
                    </t-form-item>
                  </template>
                  <template v-else>
                    <t-form-item
                      v-for="batch in eligibleRegisteredSources"
                      :key="batch.id"
                      :label="sourceBatchLabel(batch)"
                    >
                      <JgMoneyInput
                        :model-value="registeredAllocations[batch.id] ?? ''"
                        unit="yuan"
                        placeholder="本次从该批次转出金额（元）"
                        @update:model-value="(val) => (registeredAllocations[batch.id] = val)"
                      />
                    </t-form-item>
                  </template>
                </div>
                <t-form-item label="银行回单凭证（必传）" required-mark>
                  <JgFileUploader
                    v-model="registeredVoucherFiles"
                    variant="dropzone"
                    :max="1"
                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                    :max-bytes="20 * 1024 * 1024"
                    :disabled="busy"
                    :upload="handleRegisteredVoucherDirectUpload"
                    label="上传银行回单凭证"
                    select-button-text="选择银行回单"
                    hint="支持 PDF、JPG、PNG、WEBP，支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
                    preview-reason="公司互转银行回单在线预览"
                    download-reason="公司互转银行回单下载"
                    pdf-preview-mode="dialog"
                    @remove="handleRegisteredVoucherRemoved"
                  />
                </t-form-item>
                <DirectorProxyPaymentField
                  v-model="registeredExecForm.directorProxyReason"
                  :visible="isDirectorProxyExecution"
                  :disabled="busy"
                />
                <BankFeeOptionalField
                  v-model="registeredExecForm.bankFeeYuan"
                  :visible="true"
                  :disabled="busy"
                  hint="仅从转出公司对公户余额额外扣减并归入「公司日常 / 财务费用」，绝不计入转入公司到账金额或公司间往来本金。"
                />
                <JgVoidRemainingAfterPayField
                  v-if="registeredRemainingAfterEnterCents > 0n"
                  v-model:checked="registeredExecForm.voidRemainingAfterPayment"
                  v-model:reason="registeredExecForm.voidRemainingReason"
                  :remaining-after-pay-yuan-text="formatTransferPlainYuan(registeredRemainingAfterEnterCents)"
                  :disabled="busy"
                />
              </template>
            </template>
          </template>
          <template v-else-if="mode === 'registered_reverse'">
            <t-alert
              theme="warning"
              message="冲销将同步恢复转出公司与转入公司的资金账户余额及来源批次；若转入批次已被后续付款占用或双方账户跨过已确认余额更正，系统将自动拦截。"
            />
            <t-alert
              theme="info"
              message="提示：按公司银行扣费记账口径，冲销本笔转账不会自动冲销关联的随单银行手续费；如该笔手续费确属误录，冲销后请前往关联银行手续费记录由财务主管单独冲销。"
            />
            <p v-if="selectedReversalExecution">
              待冲销转账：{{ selected?.code }} · {{ selectedReversalExecution.paidOn }} · {{ formatCentsDisplay(selectedReversalExecution.amountCents) }}
            </p>
            <t-form-item label="冲销原因（必填）" required-mark>
              <t-textarea
                v-model="reversalReason"
                placeholder="请说明冲销原因（如银行退票、金额误录等）"
              />
            </t-form-item>
          </template>
          <template v-else>
            <template v-if="mode === 'settled_return'">
              <t-form-item label="原代还到账">
                <t-select
                  v-model="outgoing"
                  :popup-props="transferSelectPopupProps"
                  :options="(selected?.events ?? []).filter(e => e.canRefund && BigInt(e.remainingCents) > 0n).map(e => ({ value: e.id, label: `${formatBeijingDate(e.occurredAt)} · 尚可退回 ${formatCentsDisplay(e.remainingCents)}` }))"
                />
              </t-form-item>
              <t-form-item label="退款或银行退回原因">
                <t-textarea v-model="comment" />
              </t-form-item>
            </template>
            <t-form-item v-else-if="mode !== 'outgoing'" label="对应出款（须由另一位财务确认）">
              <t-select
                v-model="outgoing"
                :popup-props="transferSelectPopupProps"
                :options="(selected?.events ?? []).filter(e => e.canReconcile && BigInt(e.remainingCents) > 0n).map(e => ({ value: e.id, label: `${formatBeijingDate(e.occurredAt)} · 尚待核对 ${formatCentsDisplay(e.remainingCents)}` }))"
              />
            </t-form-item>
            <t-form-item label="已核验且未认领的实际银行流水">
              <t-select v-model="bank" :popup-props="transferSelectPopupProps" :options="banks" />
            </t-form-item>
          </template>
          <t-form-item v-if="mode !== 'edit_draft'" label="当前登录密码" required-mark>
            <t-input v-model="password" type="password" autocomplete="current-password" />
          </t-form-item>
          <div class="transfer-row-actions">
            <t-button
              v-if="mode === 'edit_draft'"
              variant="outline"
              :loading="draftSaving"
              :disabled="busy"
              @click="saveDraftOnly"
            >
              保存草稿
            </t-button>
            <t-button
              :theme="mode === 'registered_reverse' ? 'danger' : 'primary'"
              :loading="busy"
              :disabled="draftSaving || (mode === 'registered_execute' && (registeredContextLoading || Boolean(registeredContextBlockedReason)))"
              @click="save"
            >
              {{ submitButtonText }}
            </t-button>
          </div>
        </t-form>
      </section>
    </JgFullscreenActionPage>
    <t-dialog
      attach="body"
      v-model:visible="withdrawDialogVisible"
      header="确认撤回公司互转申请"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: withdrawBusy }"
      :close-on-esc-keydown="!withdrawBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="confirmWithdrawDialog"
      @closed="() => { if (!withdrawDialogVisible) { withdrawReason = ''; withdrawError = ''; withdrawTarget = null; } }"
    >
      <div class="transfer-dialog-body">
        <t-alert
          v-if="withdrawError"
          theme="error"
          :message="withdrawError"
        />
        <p>撤回后将终止本轮审批并释放原往来占用额度，单据自动退回「草稿」状态，您可修改内容后重新发起审批或放弃申请。</p>
        <t-textarea
          v-model="withdrawReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="撤回原因（选填）"
        />
      </div>
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="abandonDialogVisible"
      header="确认放弃公司互转草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: abandonBusy }"
      :close-on-esc-keydown="!abandonBusy"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="confirmAbandonDialog"
      @closed="() => { if (!abandonDialogVisible) { abandonReason = ''; abandonError = ''; abandonTarget = null; } }"
    >
      <div class="transfer-dialog-body">
        <t-alert
          v-if="abandonError"
          theme="error"
          :message="abandonError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="abandonReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填）"
        />
      </div>
    </t-dialog>
    <JgVoidRemainingPaymentDialog
      v-if="voidTransferTarget"
      :visible="Boolean(voidTransferTarget)"
      :loading="voidTransferLoading"
      :code="voidTransferTarget.code"
      title-label="公司互转单"
      :approved-yuan-text="formatTransferPlainYuan(BigInt(voidTransferTarget.amountCents))"
      :paid-yuan-text="formatTransferPlainYuan(BigInt(voidTransferTarget.sentCents))"
      :remaining-yuan-text="formatTransferPlainYuan(remainingTransferCents(voidTransferTarget))"
      :is-zero-paid="BigInt(voidTransferTarget.sentCents) === 0n"
      :error-message="voidTransferError"
      @update:visible="(v) => { if (!v) voidTransferTarget = null; }"
      @confirm="confirmVoidTransferRemaining"
    />
    <CompanyTransferOriginalDebtCorrections
      v-if="correctionSelection"
      :key="correctionSelection.event.id"
      :transfer-id="correctionSelection.row.id"
      :event-id="correctionSelection.event.id"
      :original-reference="correctionSelection.row.originalReference"
      :occurred-at="correctionSelection.event.occurredAt"
      :amount-cents="correctionSelection.event.amountCents"
      @close="correctionSelection = null"
      @changed="load"
    />
  </section>
</template>
<style scoped>
.company-transfer-page, .transfer-mobile-list, .transfer-dialog-body { display: grid; gap: var(--jg-space-md); min-width: 0; }
.transfer-mobile-list { gap: var(--jg-space-sm); }
.transfer-ledger, .transfer-bank-card { display: grid; min-width: 0; }
.transfer-ledger__head { justify-content: space-between; min-height: 44px; }
.transfer-ledger__head h2, .transfer-bank-card h3 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.transfer-ledger__body, .transfer-bank-card__body { padding: var(--jg-space-md); display: grid; gap: var(--jg-space-md); min-width: 0; }
.transfer-filter-select {
  flex: 0 1 168px; width: 168px;
  min-width: 136px; max-width: 100%;
}
.transfer-filter-date { flex: 0 1 168px; width: 168px; min-width: 144px; max-width: 100%; }
.transfer-filter-select :deep(.t-select__wrap), .transfer-filter-date :deep(.t-date-picker) { width: 100%; }
.transfer-filter-scope-hint, .transfer-hint { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); margin: 0; }
.transfer-notice { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.transfer-table-wrap { border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); }
.transfer-ledger :deep(.t-table th) { background: var(--jg-color-bg-muted); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); }
.transfer-ledger :deep(.t-table td) { font-size: var(--jg-font-size-body); }
.transfer-balances { display: grid; gap: var(--jg-space-md); min-width: 0; }
.transfer-ledger :is(h3, h4, p) { margin: 0; }
.transfer-ledger h3, .transfer-executions h5, .transfer-allocations h4 { margin: 0; font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.transfer-balances + .transfer-balances { margin-top: var(--jg-space-md); }
.transfer-bank-card__select { width: 320px; max-width: 100%; }
.transfer-row-heading, .transfer-row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--jg-space-sm); }
.transfer-row-heading h4 { flex: 1 1 auto; margin: 0; font-size: var(--jg-font-size-section-title); }
.transfer-row-actions, .transfer-row-progress { margin-top: var(--jg-space-md); }
.company-transfer-action-panel { padding: var(--jg-space-xl); display: grid; gap: var(--jg-space-md); }
.transfer-executions { display: grid; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); padding-top: var(--jg-space-md); border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.transfer-execution-item { display: grid; gap: var(--jg-space-xs); padding: var(--jg-space-sm) var(--jg-space-md); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); }
.transfer-execution-item__main, .transfer-execution-item__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.transfer-exec-summary { margin: 0; font-weight: var(--jg-font-weight-medium); color: var(--jg-color-text-primary); }
.transfer-account-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--jg-space-md); }
.transfer-account-card, .transfer-allocations { display: grid; gap: var(--jg-space-xs); padding: var(--jg-space-md); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); }
.transfer-allocations { gap: var(--jg-space-sm); }
.transfer-account-card p, .transfer-dialog-body p { margin: 0; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.transfer-dialog-body p { font-size: inherit; }
.transfer-row {
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}
.transfer-row__link { color: var(--jg-color-brand); }
.transfer-row__pending-handler { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--jg-space-xs); margin-top: var(--jg-space-xs); }
.transfer-file-gallery { display: grid; gap: var(--jg-space-sm); margin-top: var(--jg-space-sm); min-width: 0; }
.transfer-file-gallery__loading { display: flex; align-items: center; padding: var(--jg-space-sm) 0; }
.transfer-file-gallery__notice { display: grid; gap: var(--jg-space-xs); justify-items: start; }
@media (max-width: 767px) {
  .transfer-filter-select, .transfer-filter-date { flex: 1 1 100%; width: 100%; min-width: 0; }
  .transfer-bank-card__select { width: 100%; }
}
</style>
