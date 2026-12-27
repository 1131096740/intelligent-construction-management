<script setup lang="ts">
import {
  chinaDateOnly,
  MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE
} from "@jiangkong/shared-domain";
import type { UploadFile } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { formatBeijingDate } from "../../lib/date-display";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchExpenseClaimActionCapability,
  fetchExpenseClaimDetail,
  previewExpenseClaimPaymentBatch,
  recordExpenseClaimPaymentBatch,
  uploadExpenseClaimPaymentBatchVoucherFile,
  type ExpenseClaimPaymentBatchPreviewClaim,
  type ExpenseClaimPaymentBatchPreviewResult,
  type RecordExpenseClaimPaymentBatchInput,
  type RecordExpenseClaimPaymentBatchResult
} from "../../api/expense-claim.api";
import { fetchFundAccounts, type FundAccount } from "../../api/fund-account.api";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgImageCompressToggle from "../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgResultState from "../../components/JgResultState.vue";
import OperationalPaymentOpeningFieldset from "../../components/OperationalPaymentOpeningFieldset.vue";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import {
  formatCompressionFeedback,
  smartCompressFiles
} from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { centsTextToInputYuanText, formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import { resolveExpensePayeeDisplay } from "../../lib/expense-payee-display";
import {
  resolveOperationalPaymentOpeningPolicy,
  validateOperationalPaymentOpeningSelection,
  type OperationalPaymentOpeningTreatment
} from "../../lib/operational-payment-opening";
import { operationalFundingSourceLabel } from "../../lib/registered-operational-funding";
import {
  canActorExecuteCompanyAccount,
  canExecuteFundAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";
import { usePageTitle } from "../../lib/use-page-title";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import {
  buildBatchPaymentItemsPayload,
  computeAutoBatchAllocations,
  fillClaimRemainingFromSource,
  safeParseCents,
  validateBatchAllocations,
  yuanDecimalToCents,
  type BatchAllocationClaimInput,
  type BatchCostAllocationMap,
  type BatchSourceAllocationMap
} from "./batch-payment-allocation";

type FrozenBatchPaymentDraft = Omit<RecordExpenseClaimPaymentBatchInput, "confirmationPassword">;

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

usePageTitle("合并登记报销实付", { fallback: "合并登记报销实付" });

function parseClaimIdsFromQuery(raw: unknown): string[] {
  const pieces = Array.isArray(raw)
    ? raw.flatMap((v) => (typeof v === "string" ? v.split(",") : []))
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of pieces) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

const selectedClaimIds = ref<string[]>(parseClaimIdsFromQuery(route.query.claimIds));
const sortedClaimIdsKey = computed(() => [...selectedClaimIds.value].sort().join(","));
const batchStorageScope = computed(() =>
  auth.user?.id && sortedClaimIdsKey.value
    ? `jiangkong-expense-batch-payment:${auth.user.id}:${sortedClaimIdsKey.value}`
    : ""
);

const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const submitting = ref(false);
const confirmVisible = ref(false);
const completedResult = ref<RecordExpenseClaimPaymentBatchResult | null>(null);
const recoveredFromReload = ref(false);

const preview = ref<ExpenseClaimPaymentBatchPreviewResult | null>(null);
const fundingAccounts = ref<FundAccount[]>([]);
const fundingLoading = ref(false);
const fundingError = ref("");

const scopeKey = ref("");
const paidAt = ref(chinaDateOnly(new Date()));
const paymentMethod = ref("银行转账");
const paymentMethodTouched = ref(false);
const note = ref("");
const directorProxyReason = ref("");
const bankFeeYuan = ref("");
const confirmationPassword = ref("");

const openingTreatment = ref<OperationalPaymentOpeningTreatment>("not_included");
const openingReason = ref("");
const openingEvidence = ref("");

const sourceAllocationsByClaim = ref<BatchSourceAllocationMap>({});
const costAllocationsByClaim = ref<BatchCostAllocationMap>({});
const expandedManualAllocation = ref(false);
const costAllocationsExpanded = ref(false);

const voucherFiles = ref<UploadFile[]>([]);
const voucherCompressionFeedback = ref("");
const preparedVoucherFile = ref<File | null>(null);
const voucherPreviewItems = ref<InlineFileGalleryItem[]>([]);
const batchIdempotencyKey = ref<string>(crypto.randomUUID());
const frozenBatchDraft = ref<FrozenBatchPaymentDraft | null>(null);
const initialDigest = ref("");

const effectiveRoleKeys = computed(() => resolveEffectiveRoleKeys(auth.user));

const payerAccounts = computed(() =>
  fundingAccounts.value.filter((account) => {
    const permission = canExecuteFundAccount(account, effectiveRoleKeys.value, {
      backendAllowsPublicCash: account.isPublicCashCustodian
    });
    return permission && account.active && account.currentRegistrationId && Boolean(account.asOfDate);
  })
);

const payer = computed(
  () => payerAccounts.value.find((account) => account.scopeKey === scopeKey.value) ?? null
);
const isDirectorProxy = computed(() =>
  frozenBatchDraft.value
    ? Boolean(frozenBatchDraft.value.directorProxyReason)
    : requiresDirectorProxyReason(payer.value?.kind, effectiveRoleKeys.value)
);
const submitBatchLabel = computed(() =>
  frozenBatchDraft.value
    ? "继续确认并提交"
    : resolvePaymentSubmitLabel("提交合并实付", isDirectorProxy.value)
);
const confirmBatchDialogLabel = computed(() =>
  resolvePaymentSubmitLabel("确认登记实付", isDirectorProxy.value)
);

function formatPayerAccountOptionLabel(account: FundAccount) {
  const asOf = formatBeijingDate(account.asOfDate, "未核对");
  const bal = account.balanceYuan !== null ? `余额 ${formatYuanDisplay(account.balanceYuan)}` : "余额待核对";
  return `${account.name}（核对日 ${asOf} · ${bal}）`;
}

const previewClaimsAsAllocationInputs = computed<BatchAllocationClaimInput[]>(() =>
  (preview.value?.claims ?? []).map((claim) => ({
    id: claim.id,
    code: claim.code,
    projectId: claim.projectId,
    originalDebtorCompanyId: claim.originalDebtorCompanyId,
    remainingPayableCents: claim.remainingPayableCents,
    cashCostAllocationOptions: claim.cashCostAllocationOptions
  }))
);

const autoAllocationPreview = computed(() =>
  computeAutoBatchAllocations({
    claims: previewClaimsAsAllocationInputs.value,
    account: payer.value,
    openingTreatment: "not_included"
  })
);

const hasEligibleSourcesForAllClaims = computed(() => {
  if (!payer.value || previewClaimsAsAllocationInputs.value.length === 0) return false;
  return previewClaimsAsAllocationInputs.value.every(
    (claim) => (autoAllocationPreview.value.eligibleSourcesByClaim[claim.id]?.length ?? 0) > 0
  );
});

const openingPolicy = computed(() =>
  payer.value
    ? resolveOperationalPaymentOpeningPolicy({
        asOfDate: payer.value.asOfDate,
        balanceYuan: payer.value.balanceYuan,
        paidAt: paidAt.value,
        hasEligibleSources: hasEligibleSourcesForAllClaims.value,
        actionLabel: "付款"
      })
    : null
);

const effectiveOpeningTreatment = computed<OperationalPaymentOpeningTreatment>(
  () => openingPolicy.value?.forcedTreatment ?? openingTreatment.value
);

const allocationValidation = computed(() =>
  validateBatchAllocations({
    claims: previewClaimsAsAllocationInputs.value,
    account: payer.value,
    openingTreatment: effectiveOpeningTreatment.value,
    sourceAllocationsByClaim: sourceAllocationsByClaim.value,
    costAllocationsByClaim: costAllocationsByClaim.value
  })
);

const isManualSourceAllocationActive = computed(
  () => expandedManualAllocation.value || autoAllocationPreview.value.totalDeficitCents !== "0"
);

const confirmBankFeeCents = computed(() => {
  if (frozenBatchDraft.value) {
    return frozenBatchDraft.value.bankFeeCents ?? "0";
  }
  try {
    return (
      parseOptionalBankFeeYuanToCentsString(
        bankFeeYuan.value,
        payer.value?.kind === "company"
      ) ?? "0"
    );
  } catch {
    return "0";
  }
});

const confirmTotalOutflowCents = computed(() => {
  const claimsTotal = safeParseCents(preview.value?.totalAmountCents);
  const feeTotal = safeParseCents(confirmBankFeeCents.value);
  return (claimsTotal + feeTotal).toString();
});

const showConfirmBankFeeSummary = computed(
  () =>
    payer.value?.kind === "company" ||
    safeParseCents(confirmBankFeeCents.value) > 0n
);

const projectClaimsWithCashCostOptions = computed(() =>
  (preview.value?.claims ?? []).filter(
    (claim) => claim.projectId !== null && claim.cashCostAllocationOptions.length > 0
  )
);

const involvedProjectsSummary = computed(() => {
  const claims = preview.value?.claims ?? [];
  const names = new Set<string>();
  for (const claim of claims) {
    names.add(claim.project ? `${claim.project.code} ${claim.project.name}` : "公司日常");
  }
  return [...names].join("、");
});

const claimCountError = computed(() => {
  const count = selectedClaimIds.value.length;
  if (count < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    return `合并实付至少需要选择 ${MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单（当前 ${count} 张）。请返回工作台勾选后进入。`;
  }
  if (count > MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    return `单次合并实付最多支持 ${MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单（当前 ${count} 张）。`;
  }
  return "";
});

const emptyPayerAccountsHint = computed(() => {
  const scoped = fundingAccounts.value.filter((account) =>
    canExecuteFundAccount(account, effectiveRoleKeys.value, {
      backendAllowsPublicCash: account.isPublicCashCustodian
    })
  );
  if (!scoped.some((account) => account.active && account.currentRegistrationId && Boolean(account.asOfDate))) {
    return "当前尚未在「资金账户」完成本人有权操作账户的余额核对登记；请先完成期初核对后再办理合并实付。";
  }
  return "当前暂无可用的已核对资金账户，请前往「资金账户」核对账户状态。";
});

function sourceLabel(source: FundAccount["sources"][number]) {
  return operationalFundingSourceLabel(source, "原登记来源");
}

function claimScopeLabel(claim: ExpenseClaimPaymentBatchPreviewClaim) {
  return claim.project ? `${claim.project.code} · ${claim.project.name}` : "公司日常";
}

function currentDigest() {
  return JSON.stringify({
    claimIds: selectedClaimIds.value,
    scopeKey: scopeKey.value,
    paidAt: paidAt.value,
    paymentMethod: paymentMethod.value,
    note: note.value,
    directorProxyReason: directorProxyReason.value,
    bankFeeYuan: bankFeeYuan.value,
    openingTreatment: openingTreatment.value,
    openingReason: openingReason.value,
    openingEvidence: openingEvidence.value,
    sourceAllocationsByClaim: sourceAllocationsByClaim.value,
    costAllocationsByClaim: costAllocationsByClaim.value,
    voucherCount: voucherFiles.value.length
  });
}

const leaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      !loading.value &&
      !completedResult.value &&
      Boolean(initialDigest.value) &&
      currentDigest() !== initialDigest.value
  ),
  message: "当前合并实付页有尚未提交的内容，离开后未保存的分配与凭证选择将丢失，确定离开吗？"
});

function applyAutoAllocations() {
  if (frozenBatchDraft.value) return;
  if (!payer.value || effectiveOpeningTreatment.value === "included_in_opening") {
    sourceAllocationsByClaim.value = {};
    costAllocationsByClaim.value = {};
    expandedManualAllocation.value = false;
    return;
  }
  const computedAuto = computeAutoBatchAllocations({
    claims: previewClaimsAsAllocationInputs.value,
    account: payer.value,
    openingTreatment: effectiveOpeningTreatment.value
  });
  sourceAllocationsByClaim.value = computedAuto.sourceAllocationsByClaim;
  costAllocationsByClaim.value = computedAuto.costAllocationsByClaim;
  expandedManualAllocation.value = false;
}

watch(payerAccounts, (accounts) => {
  if (frozenBatchDraft.value) return;
  if (scopeKey.value && !accounts.some((account) => account.scopeKey === scopeKey.value)) {
    scopeKey.value = "";
  }
  if (!scopeKey.value && accounts.length === 1) {
    scopeKey.value = accounts[0]!.scopeKey;
  }
});

watch([payer, preview, effectiveOpeningTreatment], () => {
  if (frozenBatchDraft.value) return;
  if (payer.value && !paymentMethodTouched.value) {
    paymentMethod.value = payer.value.kind === "public_cash" ? "现金" : "银行转账";
  }
  applyAutoAllocations();
});

watch(effectiveOpeningTreatment, (treatment) => {
  if (treatment === "included_in_opening") {
    sourceAllocationsByClaim.value = {};
    costAllocationsByClaim.value = {};
  }
});

watch(
  batchStorageScope,
  (scope) => {
    frozenBatchDraft.value = null;
    confirmVisible.value = false;
    confirmationPassword.value = "";
    if (!scope) return;
    try {
      const raw = sessionStorage.getItem(scope);
      if (raw) {
        const parsed = JSON.parse(raw) as FrozenBatchPaymentDraft;
        frozenBatchDraft.value = parsed;
        batchIdempotencyKey.value = parsed.idempotencyKey;
        paidAt.value = parsed.paidAt;
        paymentMethod.value = parsed.paymentMethod;
        note.value = parsed.note ?? "";
        directorProxyReason.value = parsed.directorProxyReason ?? "";
        bankFeeYuan.value = parsed.bankFeeCents
          ? centsTextToInputYuanText(parsed.bankFeeCents)
          : "";
        scopeKey.value = parsed.registeredFunding.scopeKey;
        openingTreatment.value = parsed.registeredFunding.openingTreatment ?? "not_included";
        openingReason.value = parsed.registeredFunding.openingReason ?? "";
        openingEvidence.value = parsed.registeredFunding.openingEvidence ?? "";
      }
    } catch {
      actionError.value = "本机暂存的未完成合并实付草稿格式异常，请核对后重新发起";
    }
  },
  { immediate: true }
);

async function previewExpenseClaimPaymentBatchWithCapability(
  anchorClaimId: string,
  claimIds: string[],
  targetScopeKey?: string,
  idempotencyKey?: string
) {
  const capability = await fetchExpenseClaimActionCapability(anchorClaimId, { scopeKey: targetScopeKey });
  const matchesRequestedClaim = capability.claimId === anchorClaimId;
  if (!matchesRequestedClaim) {
    throw new Error("报销单状态已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("record_expense_claim_payment");
  if (!operationAllowed) {
    throw new Error("当前账号无权发起报销合并实付");
  }
  return previewExpenseClaimPaymentBatch({
    claimIds,
    idempotencyKey
  });
}

function clearFrozenDraftStorage() {
  const scope = batchStorageScope.value;
  if (scope) {
    sessionStorage.removeItem(scope);
  }
  frozenBatchDraft.value = null;
}

function applyRecoveredBatchResult(
  batch: NonNullable<ExpenseClaimPaymentBatchPreviewResult["recordedBatch"]>,
  accounts: FundAccount[],
  payeeDisplayName: string,
  payeeIdentityKey: string
) {
  const matchedAccount = accounts.find((acc) => acc.scopeKey === batch.scopeKey);
  const actualPayerName =
    matchedAccount?.name ?? (batch.scopeKey === "public_cash" ? "公共现金" : "已登记公司账户");
  completedResult.value = {
    id: batch.id,
    code: batch.code,
    totalAmountCents: batch.totalAmountCents,
    claimCount: batch.claimCount,
    voucherFileId: frozenBatchDraft.value?.voucherFileId ?? "",
    scopeKey: batch.scopeKey,
    actualPayerCompanyId: matchedAccount?.companyEntityId ?? null,
    actualPayerName,
    payeeIdentityKey,
    payeeDisplayName,
    paidAt: batch.paidAt,
    replayed: true,
    executions: batch.executions
  };
  recoveredFromReload.value = true;
  clearFrozenDraftStorage();
  leaveGuard.markSubmitted();
}

async function loadPage() {
  if (claimCountError.value) {
    loading.value = false;
    preview.value = null;
    return;
  }
  loading.value = true;
  loadError.value = "";
  fundingError.value = "";
  fundingLoading.value = true;
  try {
    const [previewData, accountsData] = await Promise.all([
      previewExpenseClaimPaymentBatchWithCapability(
        selectedClaimIds.value[0]!,
        selectedClaimIds.value,
        canActorExecuteCompanyAccount(effectiveRoleKeys.value) ? undefined : "public_cash",
        frozenBatchDraft.value?.idempotencyKey
      ),
      fetchFundAccounts(undefined, { includeSourceOwnership: true })
    ]);
    fundingAccounts.value = accountsData.accounts;
    if (previewData.alreadyRecorded && previewData.recordedBatch) {
      preview.value = null;
      applyRecoveredBatchResult(
        previewData.recordedBatch,
        accountsData.accounts,
        previewData.payeeCompatibility.effectivePayeeName,
        previewData.payeeCompatibility.payeeIdentityKey
      );
      return;
    }
    preview.value = previewData;
    applyAutoAllocations();
  } catch (failure) {
    if (frozenBatchDraft.value && selectedClaimIds.value[0]) {
      try {
        const anchorDetail = await fetchExpenseClaimDetail(selectedClaimIds.value[0]);
        const matchedExecution = anchorDetail.paymentExecutions.find(
          (exec) =>
            exec.paymentBatch &&
            (exec.paymentBatch.voucherFileId === frozenBatchDraft.value?.voucherFileId ||
              exec.effectiveVoucherFileId === frozenBatchDraft.value?.voucherFileId)
        );
        if (matchedExecution?.paymentBatch) {
          const batch = matchedExecution.paymentBatch;
          completedResult.value = {
            id: batch.id,
            code: batch.code,
            totalAmountCents:
              batch.totalAmountCents ??
              batch.siblingClaims.reduce((sum, s) => sum + BigInt(s.amountCents), 0n).toString(),
            claimCount: batch.claimCount,
            voucherFileId: batch.voucherFileId ?? frozenBatchDraft.value.voucherFileId,
            scopeKey: frozenBatchDraft.value.registeredFunding.scopeKey,
            actualPayerCompanyId: matchedExecution.registeredFunding?.actualPayerCompanyId ?? null,
            actualPayerName:
              matchedExecution.registeredFunding?.actualPayerName ??
              (batch.paymentChannel === "public_cash" ? "公共现金" : "已登记公司账户"),
            payeeIdentityKey: "",
            payeeDisplayName: resolveExpensePayeeDisplay(anchorDetail, "收款人"),
            paidAt: batch.paidAt,
            replayed: true,
            executions: batch.siblingClaims.map((sibling) => ({
              id: sibling.id,
              expenseClaimId: sibling.id,
              amountCents: sibling.amountCents
            }))
          };
          recoveredFromReload.value = true;
          clearFrozenDraftStorage();
          leaveGuard.markSubmitted();
          preview.value = null;
          return;
        }
      } catch {
        // Fall back to standard loadError display with discard option.
      }
    }
    loadError.value = formatUnknownApiError(failure, "读取合并实付预核对数据失败");
  } finally {
    loading.value = false;
    fundingLoading.value = false;
    initialDigest.value = currentDigest();
    leaveGuard.resetSubmitted();
  }
}

onMounted(() => {
  void loadPage();
});

async function copyMatchedBankAccount() {
  const accountText = preview.value?.payeeCompatibility.matchedBankAccount?.trim();
  if (!accountText) return;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(accountText);
    } else if (typeof document !== "undefined") {
      const textarea = document.createElement("textarea");
      textarea.value = accountText;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    toastSuccess("收款银行账号已复制");
  } catch {
    toastError("复制失败，请长按或手动选中账号复制");
  }
}

function removeClaimFromBatch(claimId: string) {
  if (frozenBatchDraft.value) return;
  if (selectedClaimIds.value.length <= MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) return;
  const nextIds = selectedClaimIds.value.filter((id) => id !== claimId);
  selectedClaimIds.value = nextIds;
  void router.replace({
    path: route.path,
    query: { ...route.query, claimIds: nextIds.join(",") }
  });
  void loadPage();
}

function updateClaimSourceAllocation(claimId: string, sourceId: string, cents: string) {
  expandedManualAllocation.value = true;
  sourceAllocationsByClaim.value = {
    ...sourceAllocationsByClaim.value,
    [claimId]: {
      ...(sourceAllocationsByClaim.value[claimId] ?? {}),
      [sourceId]: cents
    }
  };
}

function updateClaimCostAllocation(claimId: string, costImpactId: string, cents: string) {
  costAllocationsByClaim.value = {
    ...costAllocationsByClaim.value,
    [claimId]: {
      ...(costAllocationsByClaim.value[claimId] ?? {}),
      [costImpactId]: cents
    }
  };
}

function otherClaimsUsedForSource(currentClaimId: string, sourceId: string): bigint {
  let sum = 0n;
  for (const [cid, allocs] of Object.entries(sourceAllocationsByClaim.value)) {
    if (cid === currentClaimId) continue;
    sum += safeParseCents(allocs?.[sourceId]);
  }
  return sum;
}

function fillClaimSourceRemaining(claim: ExpenseClaimPaymentBatchPreviewClaim, source: FundAccount["sources"][number]) {
  if (!source.id) return;
  const filled = fillClaimRemainingFromSource({
    claimTargetCents: safeParseCents(claim.remainingPayableCents),
    currentClaimAllocations: sourceAllocationsByClaim.value[claim.id],
    sourceId: source.id,
    totalSourcePoolCents: yuanDecimalToCents(source.amountYuan),
    otherClaimsUsedCents: otherClaimsUsedForSource(claim.id, source.id)
  });
  updateClaimSourceAllocation(claim.id, source.id, filled);
}

function liveSourceHint(claimId: string, source: FundAccount["sources"][number]): string {
  if (!source.id) return "";
  const totalPool = yuanDecimalToCents(source.amountYuan);
  const otherUsed = otherClaimsUsedForSource(claimId, source.id);
  const currentUsed = safeParseCents(sourceAllocationsByClaim.value[claimId]?.[source.id]);
  const totalUsed = otherUsed + currentUsed;
  const remaining = totalPool > totalUsed ? totalPool - totalUsed : 0n;
  const base = `当前池剩 ${formatCentsDisplay(remaining.toString())}`;
  if (otherUsed > 0n) {
    return `${base}（同批其他单已占 ${formatCentsDisplay(otherUsed.toString())}）`;
  }
  return base;
}

async function prepareVoucherFile(files: UploadFile[]) {
  voucherFiles.value = files;
  const raw = files.map((f) => f.raw).find((f): f is File => f instanceof File);
  if (!raw) {
    preparedVoucherFile.value = null;
    voucherPreviewItems.value = [];
    voucherCompressionFeedback.value = "";
    return;
  }
  const [compressed] = await smartCompressFiles([raw]);
  const finalFile = compressed?.file ?? raw;
  preparedVoucherFile.value = finalFile;
  voucherCompressionFeedback.value = compressed ? formatCompressionFeedback([compressed]) : "";
  voucherPreviewItems.value = [
    {
      id: "batch-voucher-local",
      fileName: finalFile.name,
      mimeType: finalFile.type,
      sizeBytes: finalFile.size,
      localFile: finalFile,
      canDownload: false
    }
  ];
}

async function uploadExpenseClaimPaymentBatchVoucherWithCapability(
  anchorClaimId: string,
  file: File,
  targetScopeKey: string,
  idempotencyKey: string
) {
  const capability = await fetchExpenseClaimActionCapability(anchorClaimId, { scopeKey: targetScopeKey });
  const matchesRequestedClaim = capability.claimId === anchorClaimId;
  if (!matchesRequestedClaim) {
    throw new Error("报销单状态已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("record_expense_claim_payment");
  if (!operationAllowed) {
    throw new Error("当前账号无权上传合并实付共同付款凭证");
  }
  return uploadExpenseClaimPaymentBatchVoucherFile(file, file.name, idempotencyKey, targetScopeKey);
}

async function recordExpenseClaimPaymentBatchWithCapability(
  anchorClaimId: string,
  body: RecordExpenseClaimPaymentBatchInput
) {
  const capability = await fetchExpenseClaimActionCapability(anchorClaimId, {
    scopeKey: body.registeredFunding.scopeKey
  });
  const matchesRequestedClaim = capability.claimId === anchorClaimId;
  if (!matchesRequestedClaim) {
    throw new Error("报销单状态已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("record_expense_claim_payment");
  if (!operationAllowed) {
    throw new Error("当前账号无权办理合并实付");
  }
  return recordExpenseClaimPaymentBatch(body);
}

function validateBeforeDialog() {
  if (!preview.value || preview.value.claims.length < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    throw new Error(`合并实付至少需要 ${MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单`);
  }
  if (frozenBatchDraft.value) return;

  if (!paidAt.value.trim()) throw new Error("请选择付款日期");
  if (!paymentMethod.value.trim()) throw new Error("请填写付款方式");
  if (!payer.value?.currentRegistrationId) throw new Error("请选择有效的实际付款账户");
  const policy = openingPolicy.value;
  if (!policy) throw new Error("所选付款账户尚未完成余额核对登记");
  const policyError = validateOperationalPaymentOpeningSelection(
    policy,
    effectiveOpeningTreatment.value,
    openingReason.value
  );
  if (policyError) throw new Error(policyError);

  if (!allocationValidation.value.valid) {
    throw new Error(allocationValidation.value.errors[0] ?? "请核对各单资金来源分配");
  }
  if (!preparedVoucherFile.value) {
    throw new Error("请上传合并实付共同付款凭证 / 银行回单");
  }
  const proxyError = validateDirectorProxyReason(
    directorProxyReason.value,
    isDirectorProxy.value
  );
  if (proxyError) throw new Error(proxyError);
  parseOptionalBankFeeYuanToCentsString(
    bankFeeYuan.value,
    payer.value?.kind === "company"
  );
}

function requestConfirmBatchPayment() {
  actionError.value = "";
  try {
    validateBeforeDialog();
    confirmationPassword.value = "";
    confirmVisible.value = true;
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "请核对合并实付信息后再提交");
  }
}

function discardFrozenDraft() {
  clearFrozenDraftStorage();
  batchIdempotencyKey.value = crypto.randomUUID();
  actionError.value = "";
  applyAutoAllocations();
  if (loadError.value && !preview.value) {
    loadError.value = "";
    void loadPage();
  }
}

async function executeBatchPayment() {
  if (!preview.value || submitting.value) return;
  const anchorClaimId = preview.value.claims[0]?.id;
  if (!anchorClaimId) return;
  if (!confirmationPassword.value.trim()) {
    actionError.value = "请输入当前登录密码以确认本次合并实付";
    return;
  }

  submitting.value = true;
  actionError.value = "";
  const scope = batchStorageScope.value;
  const replaying = Boolean(frozenBatchDraft.value);

  try {
    let draft = frozenBatchDraft.value;
    if (!draft) {
      validateBeforeDialog();
      const activePayer = payer.value!;
      const file = preparedVoucherFile.value!;
      const uploaded = await uploadExpenseClaimPaymentBatchVoucherWithCapability(
        anchorClaimId,
        file,
        activePayer.scopeKey,
        batchIdempotencyKey.value
      );
      const useBatchAutoAllocate =
        effectiveOpeningTreatment.value === "not_included" &&
        !isManualSourceAllocationActive.value;
      const rawItems = buildBatchPaymentItemsPayload({
        claims: previewClaimsAsAllocationInputs.value,
        accountKind: activePayer.kind,
        openingTreatment: effectiveOpeningTreatment.value,
        sourceAllocationsByClaim: sourceAllocationsByClaim.value,
        costAllocationsByClaim: costAllocationsByClaim.value
      });
      const items = useBatchAutoAllocate
        ? rawItems.map((item) => ({
            expenseClaimId: item.expenseClaimId,
            amountCents: item.amountCents,
            ...(item.expectedRemainingCents !== undefined
              ? { expectedRemainingCents: item.expectedRemainingCents }
              : {}),
            autoAllocateSources: true,
            ...(item.costAllocations ? { costAllocations: item.costAllocations } : {})
          }))
        : rawItems;
      const normalizedProxyReason = normalizeDirectorProxyReason(
        directorProxyReason.value,
        isDirectorProxy.value
      );
      const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
        bankFeeYuan.value,
        activePayer.kind === "company"
      );
      draft = {
        idempotencyKey: batchIdempotencyKey.value,
        paidAt: paidAt.value.trim(),
        paymentMethod: paymentMethod.value.trim(),
        voucherFileId: uploaded.id,
        ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
        ...(bankFeeCents ? { bankFeeCents } : {}),
        ...(note.value.trim() ? { note: note.value.trim() } : {}),
        registeredFunding: {
          scopeKey: activePayer.scopeKey,
          expectedRegistrationId: activePayer.currentRegistrationId!,
          openingTreatment: effectiveOpeningTreatment.value,
          ...(useBatchAutoAllocate ? { autoAllocateSources: true } : {}),
          ...(effectiveOpeningTreatment.value === "included_in_opening"
            ? {
                openingReason: openingReason.value.trim(),
                ...(openingEvidence.value.trim() ? { openingEvidence: openingEvidence.value.trim() } : {})
              }
            : {})
        },
        items
      };
      if (scope) {
        sessionStorage.setItem(scope, JSON.stringify(draft));
      }
      frozenBatchDraft.value = draft;
    }

    const result = await recordExpenseClaimPaymentBatchWithCapability(anchorClaimId, {
      ...draft,
      confirmationPassword: confirmationPassword.value
    });

    if (scope) {
      sessionStorage.removeItem(scope);
    }
    frozenBatchDraft.value = null;
    confirmVisible.value = false;
    confirmationPassword.value = "";
    recoveredFromReload.value = false;
    completedResult.value = result;
    leaveGuard.markSubmitted();
    toastSuccess(`合并实付已登记（批次号 ${result.code}）`);
  } catch (failure) {
    const status = (failure as { status?: number })?.status;
    if (!replaying && frozenBatchDraft.value && (status === 400 || status === 403 || status === 409)) {
      if (scope) sessionStorage.removeItem(scope);
      frozenBatchDraft.value = null;
    }
    actionError.value = formatUnknownApiError(failure, "合并实付登记失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

function goBack() {
  void router.push("/统一资金办理工作台");
}
</script>

<template>
  <JgActionPageShell
    title="合并登记报销实付"
    subtitle="同一收款人多张已审批报销单一次性全额结清：支持跨项目与公司日常、1 个出款账户、1 张共同回单与链式原子拆账。"
    back-label="返回资金办理工作台"
    :busy="submitting"
    wide
    @back="goBack"
  >
    <t-alert
      v-if="claimCountError"
      theme="warning"
      :message="claimCountError"
    >
      <template #operation>
        <JgBusinessRecordLink
          to="/统一资金办理工作台"
          label="返回统一资金办理工作台选择报销单"
        />
      </template>
    </t-alert>

    <t-alert
      v-if="loadError && frozenBatchDraft && !claimCountError"
      theme="warning"
      message="检测到本机暂存的合并实付草稿与当前单据状态冲突或已过期，您可以放弃本地暂存草稿后重新加载。"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          @click="discardFrozenDraft"
        >
          放弃本地暂存草稿
        </t-button>
      </template>
    </t-alert>

    <JgResultState
      v-if="!claimCountError"
      :loading="loading"
      :error="loadError"
      :has-results="Boolean(preview || completedResult)"
      empty-title="未找到可合并实付的报销单"
      empty-description="请返回统一资金办理工作台重新勾选同一收款人的待付报销单。"
      @retry="loadPage"
    >
      <div
        v-if="completedResult"
        class="jg-surface-panel batch-payment__done"
      >
        <t-alert
          theme="success"
          :message="recoveredFromReload
            ? `该合并实付批次已登记完成（批次号 ${completedResult.code} · 实付总额 ${formatCentsDisplay(completedResult.totalAmountCents)} · 共 ${completedResult.claimCount} 张报销单）`
            : `合并实付登记完成！批次号 ${completedResult.code} · 实付总额 ${formatCentsDisplay(completedResult.totalAmountCents)} · 共 ${completedResult.claimCount} 张报销单`"
        />
        <div class="batch-payment__done-meta">
          <span>实际付款账户：{{ completedResult.actualPayerName }}</span>
          <span>收款人：{{ completedResult.payeeDisplayName }}</span>
          <span>付款日期：{{ formatBeijingDate(completedResult.paidAt) }}</span>
        </div>
        <div class="batch-payment__done-links">
          <JgBusinessRecordLink
            v-for="exec in completedResult.executions"
            :key="exec.id"
            :to="`/费用与报销/${encodeURIComponent(exec.expenseClaimId)}`"
            appearance="button-outline"
            size="small"
            :label="`查看报销单（${formatCentsDisplay(exec.amountCents)}）`"
            :new-tab="true"
          />
          <t-button
            theme="primary"
            size="small"
            @click="goBack"
          >
            返回资金办理工作台
          </t-button>
        </div>
      </div>

      <div
        v-else-if="preview"
        class="batch-payment__stack"
      >
        <t-alert
          v-if="frozenBatchDraft"
          theme="warning"
          message="检测到本机暂存的未完成合并实付草稿（已保留共同回单与防重复提交标识）。点击「继续确认并提交」输入密码即可继续提交，系统将校验防重复提交标识，绝不会重复扣款。"
        >
          <template #operation>
            <t-button
              size="small"
              variant="text"
              :disabled="submitting"
              @click="discardFrozenDraft"
            >
              放弃草稿重填
            </t-button>
          </template>
        </t-alert>

        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
          close
          @close="actionError = ''"
        />

        <!-- Section 1: Read-only settlement list -->
        <section class="jg-surface-panel batch-payment__section">
          <div class="batch-payment__section-head">
            <div>
              <h2>1. 合并结清清单（只读锁额）</h2>
              <p>每张报销单按当前全部剩余待付余额一次性全额结清，不可拆单部分付款。</p>
            </div>
            <div class="batch-payment__hero-total">
              <span>合并实付总额（共 {{ preview.claimCount }} 张）</span>
              <strong>{{ formatCentsDisplay(preview.totalAmountCents) }}</strong>
            </div>
          </div>

          <div class="batch-payment__payee-card">
            <div class="batch-payment__payee-item">
              <span>收款人</span>
              <strong>{{ preview.payeeCompatibility.effectivePayeeName }}</strong>
            </div>
            <div class="batch-payment__payee-item">
              <span>收款户名</span>
              <strong>{{ preview.payeeCompatibility.matchedAccountName || "未填写" }}</strong>
            </div>
            <div class="batch-payment__payee-item">
              <span>开户行</span>
              <strong>{{ preview.payeeCompatibility.matchedBankName || "未填写" }}</strong>
            </div>
            <div class="batch-payment__payee-item">
              <span>收款银行账号</span>
              <div class="batch-payment__account-copy">
                <strong class="jg-mono-code">{{ preview.payeeCompatibility.matchedBankAccount || "未填写" }}</strong>
                <t-button
                  v-if="preview.payeeCompatibility.matchedBankAccount"
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="copyMatchedBankAccount"
                >
                  复制账号
                </t-button>
              </div>
            </div>
          </div>

          <t-alert
            v-if="preview.payeeCompatibility.missingBankAccountCount > 0"
            theme="warning"
            :message="`其中 ${preview.payeeCompatibility.missingBankAccountCount} 张报销单未填写银行卡号，请核对后再付款。`"
          />

          <div class="batch-payment__claim-list">
            <article
              v-for="claim in preview.claims"
              :key="claim.id"
              class="batch-payment__claim-row"
            >
              <div class="batch-payment__claim-main">
                <div class="batch-payment__claim-title">
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="`/费用与报销/${encodeURIComponent(claim.id)}`"
                    :label="claim.code"
                    mono
                  />
                  <t-tag
                    size="small"
                    :theme="claim.project ? 'primary' : 'default'"
                    variant="light"
                  >
                    {{ claimScopeLabel(claim) }}
                  </t-tag>
                </div>
                <p class="batch-payment__claim-reason">
                  {{ claim.reason }}
                </p>
              </div>
              <div class="batch-payment__claim-right">
                <div class="batch-payment__claim-amount">
                  <span>全额结清</span>
                  <strong>{{ formatCentsDisplay(claim.remainingPayableCents) }}</strong>
                </div>
                <t-button
                  size="small"
                  variant="text"
                  theme="danger"
                  :disabled="preview.claims.length <= MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE || Boolean(frozenBatchDraft) || submitting"
                  @click="removeClaimFromBatch(claim.id)"
                >
                  移出本批
                </t-button>
              </div>
            </article>
          </div>
        </section>

        <!-- Section 2: Payer account & smart source allocation -->
        <section class="jg-surface-panel batch-payment__section">
          <div class="batch-payment__section-head">
            <div>
              <h2>2. 出款账户与智能资金源分配</h2>
              <p>选定实际付款账户后，系统自动优先匹配同项目资金源并跨单扣减共享池余额。</p>
            </div>
          </div>

          <t-alert
            v-if="fundingError"
            theme="error"
            :message="fundingError"
          />

          <t-form
            label-align="top"
            :disabled="Boolean(frozenBatchDraft) || submitting"
          >
            <div class="jg-form-grid--3 batch-payment__account-grid">
              <t-form-item
                label="付款日期"
                required-mark
              >
                <t-date-picker
                  v-model="paidAt"
                  value-type="YYYY-MM-DD"
                  :clearable="false"
                />
              </t-form-item>
              <t-form-item
                label="付款方式"
                required-mark
              >
                <t-input
                  v-model="paymentMethod"
                  placeholder="例如：银行转账 / 现金"
                  @change="paymentMethodTouched = true"
                />
              </t-form-item>
              <t-form-item
                label="实际付款账户"
                required-mark
              >
                <t-select
                  v-model="scopeKey"
                  :loading="fundingLoading"
                  placeholder="请选择已核对资金账户"
                  :options="payerAccounts.map((acc) => ({ label: formatPayerAccountOptionLabel(acc), value: acc.scopeKey }))"
                />
              </t-form-item>
            </div>

            <t-alert
              v-if="!fundingLoading && !fundingError && !payerAccounts.length"
              theme="warning"
              :message="emptyPayerAccountsHint"
            />

            <OperationalPaymentOpeningFieldset
              v-if="payer"
              v-model:opening-treatment="openingTreatment"
              v-model:opening-reason="openingReason"
              v-model:opening-evidence="openingEvidence"
              :as-of-date="payer.asOfDate"
              :balance-yuan="payer.balanceYuan"
              :paid-at="paidAt"
              :has-eligible-sources="hasEligibleSourcesForAllClaims"
              :disabled="Boolean(frozenBatchDraft) || submitting"
              action-label="付款"
            />
          </t-form>

          <template v-if="payer && effectiveOpeningTreatment === 'included_in_opening'">
            <t-alert
              theme="info"
              :message="`当前选择「已含在当前核对余额内」：本批 ${preview.claimCount} 张报销单核销并归档共同回单后，账户当前余额与资金来源池 0 变动。`"
            />
          </template>

          <template v-else-if="payer && effectiveOpeningTreatment === 'not_included' && !frozenBatchDraft">
            <div
              v-if="autoAllocationPreview.totalDeficitCents === '0' && !expandedManualAllocation"
              class="batch-payment__simple-summary"
            >
              <div class="batch-payment__simple-head">
                <div>
                  <strong>
                    {{
                      payer.kind === "public_cash"
                        ? `公共现金当前可用余额 ${formatYuanDisplay(payer.balanceYuan ?? "0.00")}（系统自动扣减）`
                        : `${payer.name} · 可用余额 ${formatYuanDisplay(payer.balanceYuan ?? "0.00")}（系统自动按顺序扣减）`
                    }}
                  </strong>
                  <span>
                    {{
                      payer.kind === "public_cash"
                        ? "系统已按公共现金统一资金池自动完成全额配平，日常批量付款无需逐笔勾选来源批次。"
                        : "系统默认按优先级自动扣减（优先本项目 → 统筹池 → 其余可用余额），无需逐笔手工拆分。"
                    }}
                  </span>
                </div>
                <t-button
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="expandedManualAllocation = true"
                >
                  {{ payer.kind === "public_cash" ? "查看/微调来源明细" : "展开手工微调" }}
                </t-button>
              </div>
              <div
                v-if="payer.kind !== 'public_cash'"
                class="batch-payment__simple-list"
              >
                <div
                  v-for="claim in preview.claims"
                  :key="claim.id"
                  class="batch-payment__simple-row"
                >
                  <span class="jg-mono-code">{{ claim.code }}</span>
                  <span>{{ claimScopeLabel(claim) }}</span>
                  <span>
                    {{
                      (autoAllocationPreview.eligibleSourcesByClaim[claim.id] ?? [])
                        .filter((s) => safeParseCents(sourceAllocationsByClaim[claim.id]?.[s.id!]) > 0n)
                        .map((s) => `${sourceLabel(s)} ${formatCentsDisplay(sourceAllocationsByClaim[claim.id]?.[s.id!] ?? '0')}`)
                        .join(" + ")
                    }}
                  </span>
                </div>
              </div>
            </div>

            <div
              v-else
              class="batch-payment__allocations"
            >
              <div class="batch-payment__allocations-head">
                <strong>逐单资金来源分配</strong>
                <div class="batch-payment__allocations-actions">
                  <t-button
                    size="small"
                    variant="outline"
                    @click="applyAutoAllocations"
                  >
                    重新自动配平
                  </t-button>
                  <t-button
                    v-if="autoAllocationPreview.totalDeficitCents === '0'"
                    size="small"
                    variant="text"
                    @click="applyAutoAllocations"
                  >
                    收起并恢复自动扣减
                  </t-button>
                </div>
              </div>

              <article
                v-for="claim in preview.claims"
                :key="claim.id"
                class="batch-payment__alloc-card"
              >
                <div class="batch-payment__alloc-card-head">
                  <div>
                    <span class="jg-mono-code">{{ claim.code }}</span>
                    <span> · {{ claimScopeLabel(claim) }}</span>
                  </div>
                  <div class="batch-payment__alloc-card-metrics">
                    <span>应结 {{ formatCentsDisplay(claim.remainingPayableCents) }}</span>
                    <span>已配 {{ formatCentsDisplay(allocationValidation.claimAllocatedCents[claim.id] ?? '0') }}</span>
                  </div>
                </div>

                <t-alert
                  v-if="!(autoAllocationPreview.eligibleSourcesByClaim[claim.id]?.length)"
                  theme="warning"
                  message="当前账户下没有适用于本报销单的可用资金来源。"
                />

                <div
                  v-else
                  class="batch-payment__source-rows"
                >
                  <div
                    v-for="source in autoAllocationPreview.eligibleSourcesByClaim[claim.id]"
                    :key="source.id"
                    class="batch-payment__source-row"
                  >
                    <div class="batch-payment__source-meta">
                      <strong>{{ sourceLabel(source) }} · 可用 {{ formatYuanDisplay(source.amountYuan) }}</strong>
                      <small>{{ liveSourceHint(claim.id, source) }}</small>
                    </div>
                    <div class="batch-payment__source-input">
                      <JgMoneyInput
                        unit="cents"
                        :model-value="sourceAllocationsByClaim[claim.id]?.[source.id!] ?? ''"
                        @update:model-value="(val) => updateClaimSourceAllocation(claim.id, source.id!, val)"
                      />
                      <t-button
                        size="small"
                        variant="outline"
                        @click="fillClaimSourceRemaining(claim, source)"
                      >
                        填满本单剩余
                      </t-button>
                    </div>
                  </div>
                </div>

                <p
                  v-if="allocationValidation.claimErrors[claim.id]"
                  class="batch-payment__claim-error"
                >
                  {{ allocationValidation.claimErrors[claim.id] }}
                </p>
              </article>
            </div>

            <!-- Collapsible public cash costAllocations for project claims ONLY -->
            <div
              v-if="payer.kind === 'public_cash' && projectClaimsWithCashCostOptions.length > 0"
              class="batch-payment__cost-box"
            >
              <div class="batch-payment__allocations-head">
                <div>
                  <strong>公共现金原确认费用分摊（仅项目报销单）</strong>
                  <small>公司日常报销单无项目成本明细，系统自动跳过。</small>
                </div>
                <t-button
                  size="small"
                  variant="text"
                  @click="costAllocationsExpanded = !costAllocationsExpanded"
                >
                  {{ costAllocationsExpanded ? "收起费用分摊" : "展开核对费用分摊" }}
                </t-button>
              </div>
              <div
                v-if="costAllocationsExpanded"
                class="batch-payment__cost-list"
              >
                <div
                  v-for="claim in projectClaimsWithCashCostOptions"
                  :key="claim.id"
                  class="batch-payment__cost-claim"
                >
                  <strong class="jg-mono-code">{{ claim.code }} · {{ claimScopeLabel(claim) }}</strong>
                  <div class="jg-form-grid--2">
                    <label
                      v-for="opt in claim.cashCostAllocationOptions"
                      :key="opt.costImpactId"
                      class="batch-payment__cost-field"
                    >
                      <span class="jg-field-label">
                        {{ opt.lineNumber ? `第 ${opt.lineNumber} 行 · ` : "" }}{{ opt.description || "原确认费用" }} · 可分摊 {{ formatCentsDisplay(opt.availableAmountCents) }}
                      </span>
                      <JgMoneyInput
                        unit="cents"
                        :model-value="costAllocationsByClaim[claim.id]?.[opt.costImpactId] ?? ''"
                        @update:model-value="(val) => updateClaimCostAllocation(claim.id, opt.costImpactId, val)"
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            <t-alert
              v-if="!allocationValidation.valid"
              theme="warning"
              :message="allocationValidation.errors[0]"
            />
          </template>
        </section>

        <!-- Section 3: Shared voucher + note + password dialog -->
        <section class="jg-surface-panel batch-payment__section">
          <div class="batch-payment__section-head">
            <div>
              <h2>3. 共同付款凭证与确认提交</h2>
              <p>整批共用 1 张银行回单或付款凭证；提交时需输入当前登录密码二次确认。</p>
            </div>
          </div>

          <div class="jg-form-grid--2 batch-payment__voucher-grid">
            <div v-if="!frozenBatchDraft">
              <span class="jg-field-label">共同付款凭证 / 银行回单（必填）</span>
              <div class="batch-payment__upload-well">
                <t-upload
                  :model-value="voucherFiles"
                  theme="file"
                  :auto-upload="false"
                  :max="1"
                  :disabled="submitting"
                  :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
                  :tips="`支持常见图片（PNG、JPG、JPEG）、PDF 或文档作为共同付款凭证，${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}`"
                  @change="prepareVoucherFile"
                />
                <JgImageCompressToggle
                  :disabled="submitting"
                  :feedback="voucherCompressionFeedback"
                />
                <JgInlineFileGallery
                  v-if="voucherPreviewItems.length"
                  :items="voucherPreviewItems"
                  :busy="submitting"
                />
              </div>
            </div>
            <div v-else>
              <t-alert
                theme="info"
                message="共同付款凭证已上传并冻结在本机待提交草稿中，无需重复上传。"
              />
            </div>

            <div>
              <span class="jg-field-label">批次付款备注（选填）</span>
              <t-textarea
                v-model="note"
                :disabled="Boolean(frozenBatchDraft) || submitting"
                :maxlength="500"
                :autosize="{ minRows: 3, maxRows: 5 }"
                placeholder="可填写银行流水号或统一合并转账说明"
              />
            </div>
          </div>
          <DirectorProxyPaymentField
            v-model="directorProxyReason"
            :visible="isDirectorProxy && !frozenBatchDraft"
            :disabled="submitting"
          />
          <BankFeeOptionalField
            v-model="bankFeeYuan"
            :visible="payer?.kind === 'company' && !frozenBatchDraft"
            :disabled="submitting"
            label="本次批量转账银行手续费（元，默认 0）"
            hint="整批记为 1 条关联本批量付款批次的银行手续费，仅从我方公司对公户余额额外扣减并归入「公司日常 / 财务费用」，绝不拆进任何个人报销单。"
          />
        </section>
      </div>
    </JgResultState>

    <template
      v-if="!loading && preview && !completedResult && !claimCountError"
      #footer
    >
      <t-button
        variant="outline"
        :disabled="submitting"
        @click="goBack"
      >
        取消并返回
      </t-button>
      <t-button
        theme="primary"
        :loading="submitting"
        @click="requestConfirmBatchPayment"
      >
        {{ submitBatchLabel }}
      </t-button>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="confirmVisible"
      header="输入登录密码确认合并实付"
      :confirm-btn="{ content: confirmBatchDialogLabel, theme: 'primary', loading: submitting }"
      :cancel-btn="{ content: '返回核对', disabled: submitting }"
      :close-btn="!submitting"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!submitting"
      @confirm="executeBatchPayment"
    >
      <div
        v-if="preview"
        class="batch-payment__confirm-dialog"
      >
        <dl class="batch-payment__confirm-summary">
          <div>
            <dt>收款人</dt>
            <dd>{{ preview.payeeCompatibility.effectivePayeeName }}</dd>
          </div>
          <div>
            <dt>付款账户</dt>
            <dd>{{ payer?.name ?? (scopeKey === "public_cash" ? "公共现金" : scopeKey.startsWith("company:") ? "公司对公账户" : "已选付款账户") }}</dd>
          </div>
          <div>
            <dt>合并笔数</dt>
            <dd>{{ preview.claimCount }} 张报销单</dd>
          </div>
          <div>
            <dt>涉及项目</dt>
            <dd>{{ involvedProjectsSummary }}</dd>
          </div>
          <div>
            <dt>核对口径</dt>
            <dd>{{ effectiveOpeningTreatment === "included_in_opening" ? "已含在当前核对余额内（不动余额）" : "核对后实付（扣减余额）" }}</dd>
          </div>
          <div>
            <dt>合并实付总额</dt>
            <dd class="batch-payment__confirm-total">{{ formatCentsDisplay(preview.totalAmountCents) }}</dd>
          </div>
          <div v-if="showConfirmBankFeeSummary">
            <dt>随单银行手续费</dt>
            <dd>{{ formatCentsDisplay(confirmBankFeeCents) }}</dd>
          </div>
          <div v-if="showConfirmBankFeeSummary">
            <dt>实际总出账金额</dt>
            <dd class="batch-payment__confirm-total">{{ formatCentsDisplay(confirmTotalOutflowCents) }}</dd>
          </div>
          <div v-if="isDirectorProxy && (frozenBatchDraft?.directorProxyReason || directorProxyReason.trim())">
            <dt>财务主管代办原因</dt>
            <dd>{{ frozenBatchDraft?.directorProxyReason ?? directorProxyReason.trim() }}</dd>
          </div>
        </dl>
        <t-form-item
          label="当前登录密码"
          required-mark
        >
          <t-input
            v-model="confirmationPassword"
            type="password"
            placeholder="请输入本人登录密码完成二次确认"
            @enter="executeBatchPayment"
          />
        </t-form-item>
        <t-alert
          v-if="actionError"
          theme="error"
          :message="actionError"
        />
      </div>
    </t-dialog>
  </JgActionPageShell>
</template>

<style scoped>
.batch-payment__stack,
.batch-payment__done {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.batch-payment__done {
  padding: var(--jg-space-lg-plus);
}

.batch-payment__done-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.batch-payment__done-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.batch-payment__section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg-plus);
}

.batch-payment__section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.batch-payment__section-head h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.batch-payment__section-head p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__hero-total {
  display: grid;
  justify-items: end;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}

.batch-payment__hero-total span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__hero-total strong {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
}

.batch-payment__payee-card {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.batch-payment__payee-item {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.batch-payment__payee-item span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__payee-item strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.batch-payment__account-copy {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.batch-payment__claim-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.batch-payment__claim-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.batch-payment__claim-main {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 260px;
}

.batch-payment__claim-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.batch-payment__claim-reason {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.batch-payment__claim-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.batch-payment__claim-amount {
  display: grid;
  justify-items: end;
  font-variant-numeric: tabular-nums;
}

.batch-payment__claim-amount span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__claim-amount strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.batch-payment__account-grid {
  margin-bottom: var(--jg-space-md);
}

.batch-payment__simple-summary,
.batch-payment__allocations,
.batch-payment__cost-box {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.batch-payment__simple-head,
.batch-payment__allocations-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.batch-payment__simple-head strong,
.batch-payment__allocations-head strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.batch-payment__simple-head span,
.batch-payment__allocations-head small {
  display: block;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__allocations-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.batch-payment__simple-list {
  display: grid;
  gap: var(--jg-space-xs);
}

.batch-payment__simple-row {
  display: grid;
  grid-template-columns: minmax(140px, auto) minmax(0, 1fr) minmax(0, 2fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.batch-payment__alloc-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.batch-payment__alloc-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
}

.batch-payment__alloc-card-metrics {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.batch-payment__source-rows {
  display: grid;
  gap: var(--jg-space-sm);
}

.batch-payment__source-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.batch-payment__source-meta {
  display: grid;
  gap: 2px;
  flex: 1 1 240px;
  min-width: 0;
}

.batch-payment__source-meta strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__source-meta small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.batch-payment__source-input {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--jg-space-xs);
  flex: 0 1 320px;
  min-width: 0;
}

.batch-payment__source-input :deep(.jg-money-input) {
  flex: 1 1 180px;
}

.batch-payment__claim-error {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__cost-list {
  display: grid;
  gap: var(--jg-space-md);
}

.batch-payment__cost-claim {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.batch-payment__cost-field {
  display: grid;
  gap: var(--jg-space-xs);
}

.batch-payment__voucher-grid {
  align-items: start;
}

.batch-payment__upload-well {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.batch-payment__confirm-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.batch-payment__confirm-summary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-control);
}

.batch-payment__confirm-summary div {
  display: grid;
  gap: 2px;
}

.batch-payment__confirm-summary dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.batch-payment__confirm-summary dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.batch-payment__confirm-total {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-bold);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 1023px) {
  .batch-payment__simple-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .batch-payment__confirm-summary {
    grid-template-columns: minmax(0, 1fr);
  }
}

:deep(.t-date-picker) {
  width: 100%;
}
</style>
