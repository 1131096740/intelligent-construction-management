<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { chinaDateOnly, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../../api/error-message";
import { fetchFundAccounts, type FundAccount } from "../../../api/fund-account.api";
import {
  adjustExpenseClaimLoanFundingChannel,
  fetchExpenseClaimActionCapability,
  fetchExpenseClaimRepaymentActionCapability,
  generateExpenseClaimLoanFinalDisbursementPdf,
  recordExpenseClaimLoanDisbursement,
  recordExpenseClaimLoanRepayment,
  reverseExpenseClaimLoanRepayment,
  uploadExpenseClaimDisbursementVoucherFile,
  uploadExpenseClaimRepaymentVoucherFile,
  type ExpenseClaimDetailReadModel
} from "../../../api/expense-claim.api";
import { formatBeijingDate, formatBeijingDateTime } from "../../../lib/date-display";
import { toastSuccess } from "../../../lib/feedback-toast";
import {
  formatExpenseOwnerDisplay,
  formatExpensePaymentMethodLabel,
  resolveExpensePayeeDisplay
} from "../../../lib/expense-payee-display";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../../lib/money";
import {
  resolveOperationalPaymentOpeningPolicy,
  validateOperationalPaymentOpeningSelection,
  type OperationalPaymentOpeningTreatment
} from "../../../lib/operational-payment-opening";
import OperationalPaymentOpeningFieldset from "../../../components/OperationalPaymentOpeningFieldset.vue";
import BankFeeOptionalField from "../../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../../components/DirectorProxyPaymentField.vue";
import JgVoidRemainingAfterPayField from "../../../components/JgVoidRemainingAfterPayField.vue";
import FundSourceAutoPoolFieldset from "../../../components/FundSourceAutoPoolFieldset.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { planOperationalAutoAllocations } from "../../../lib/registered-operational-funding";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";
import { parseOptionalBankFeeYuanToCentsString } from "../../../lib/bank-fee-input";
import { useAuthStore } from "../../../auth/auth.store";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  canExecuteFundAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../../lib/payment-execution-role";

const props = defineProps<{
  detail: ExpenseClaimDetailReadModel;
  mode?: "actions" | "ledger";
  autoOpenDisburse?: boolean;
}>();

const emit = defineEmits<{
  updated: [];
  downloadFile: [fileId: string, reason: string];
}>();

const auth = useAuthStore();
const isCompact = useCompactViewport();
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const error = ref("");
const channelError = ref("");
const disburseError = ref("");
const repayError = ref("");
const reverseError = ref("");
const accounts = ref<FundAccount[]>([]);
const accountsLoading = ref(false);
const accountsError = ref("");

// 1. 留痕改换放款渠道
const channelDialogVisible = ref(false);
const channelSubmitting = ref(false);
const channelForm = ref<{ fundingChannel: "public_cash" | "company"; reason: string }>({
  fundingChannel: "company",
  reason: ""
});

// 2. 暂支放款
const disburseDialogVisible = ref(false);
const disburseSubmitting = ref(false);
const disburseForm = ref({
  scopeKey: "",
  amountYuan: "",
  paidAt: chinaDateOnly(new Date()),
  paymentMethod: "银行转账",
  note: "",
  directorProxyReason: "",
  bankFeeYuan: "",
  confirmationPassword: ""
});
const disburseOpeningTreatment = ref<OperationalPaymentOpeningTreatment>("not_included");
const disburseOpeningReason = ref("");
const disburseOpeningEvidence = ref("");
const disburseAllocations = ref<Record<string, string>>({});
const disburseVoucherFiles = ref<JgUploaderFileItem[]>([]);

// 3. 一步登记余款退回
const repayDialogVisible = ref(false);
const repaySubmitting = ref(false);
const repayForm = ref({
  accountScopeKey: "",
  amountYuan: "",
  repaidAt: chinaDateOnly(new Date()),
  paymentMethod: "银行转账",
  note: "",
  confirmationPassword: ""
});
const repayVoucherFiles = ref<JgUploaderFileItem[]>([]);

// 4. 财务主管冲销退回记录
const reverseDialogVisible = ref(false);
const reverseSubmitting = ref(false);
const reverseTarget = ref<ExpenseClaimDetailReadModel["loanRepayments"][number] | null>(null);
const reverseForm = ref({ reason: "", confirmationPassword: "" });

// 5. 生成放款凭证 PDF
const pdfGenerating = ref(false);

const effectiveChannel = computed<"public_cash" | "company">(() =>
  props.detail.loanFundingChannel === "public_cash" ? "public_cash" : "company"
);
const canDisburse = computed(() =>
  Boolean(
    props.detail.fundsPermissions?.canRecordLoanDisbursement ||
      props.detail.fundsPermissions?.canRecordLoanPublicCashDisbursement
  )
);
const canRepay = computed(() =>
  Boolean(
    props.detail.fundsPermissions?.canRecordLoanRepayment ||
      props.detail.fundsPermissions?.canRecordLoanPublicCashRepayment
  )
);
const remainingDisburseCents = computed(() => {
  const remaining =
    BigInt(props.detail.requestedAmountCents) -
    BigInt(props.detail.fundedAmountCents) -
    BigInt(props.detail.voidedRemainingAmountCents ?? "0");
  return remaining > 0n ? remaining.toString() : "0";
});
const availableRepayCents = computed(() => {
  if (props.detail.loanAccount?.availableToRepayCents !== undefined) {
    return props.detail.loanAccount.availableToRepayCents;
  }
  if (!props.detail.loanAccount) return "0";
  const available =
    BigInt(props.detail.loanAccount.balanceAmountCents) -
    BigInt(props.detail.loanAccount.reservedOffsetAmountCents);
  return available > 0n ? available.toString() : "0";
});

function formatMoney(cents: string) {
  return formatCentsDisplay(cents);
}

function formatDate(value: string | null | undefined) {
  return value ? formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" }) : "未记录";
}

function formatPaymentMethod(value: string | null | undefined) {
  return formatExpensePaymentMethodLabel(value, "未记录方式");
}

const disburseBorrowerDisplay = computed(
  () =>
    formatExpenseOwnerDisplay(
      props.detail.applicantNameSnapshot,
      props.detail.handledByNameSnapshot
    ) || "未填写"
);
const disbursePayeeDisplay = computed(() => resolveExpensePayeeDisplay(props.detail));
const disbursePaymentMethodDisplay = computed(() =>
  formatExpensePaymentMethodLabel(props.detail.paymentMethod)
);
const disbursePayeeAccountName = computed(
  () => props.detail.payeeAccountNameSnapshot?.trim() ?? ""
);
const disbursePayeeBankName = computed(
  () => props.detail.payeeBankNameSnapshot?.trim() ?? ""
);
const disbursePayeeBankAccount = computed(
  () => props.detail.payeeBankAccountSnapshot?.trim() ?? ""
);

function eligibleLoanDisbursementSources(account: FundAccount) {
  return account.sources.filter((source) => {
    if (!source.id || source.pendingAllocation === true || !source.amountYuan) return false;
    const normalized = normalizeBusinessAmount(source.amountYuan);
    if (!normalized || BigInt(normalized.replace(".", "")) <= 0n) return false;
    return (
      source.projectStatus === "project" ||
      source.projectStatus === "pending" ||
      source.projectStatus === "company_daily"
    );
  });
}

function sourceDisplayLabel(source: FundAccount["sources"][number]) {
  const scopeLabel =
    source.projectStatus === "project"
      ? props.detail.projectId && source.projectId === props.detail.projectId
        ? "本项目专款"
        : "同账户其他项目专款"
      : source.projectStatus === "company_daily"
        ? "公司日常资金"
        : "统筹/待归属资金";
  return `${source.sourceName || "已登记来源"}（${scopeLabel}）`;
}

const disburseManualSourceMode = ref(false);
const disburseAutoPoolSources = computed(() =>
  selectedDisburseSources.value
    .filter((source): source is FundAccount["sources"][number] & { id: string } => Boolean(source.id))
    .map((source) => ({
      id: source.id,
      label: sourceDisplayLabel(source),
      amountYuan: source.amountYuan ?? "0.00"
    }))
);

const eligibleDisburseAccounts = computed(() =>
  accounts.value.filter((account) => {
    const channelMatch =
      effectiveChannel.value === "public_cash"
        ? account.kind === "public_cash"
        : account.kind === "company" && Boolean(account.companyEntityId);
    const roleAllowed = canExecuteFundAccount(account, effectiveRoles.value, {
      backendAllowsPublicCash: props.detail.fundsPermissions?.canRecordLoanPublicCashDisbursement,
      backendAllowsCompany: props.detail.fundsPermissions?.canRecordLoanDisbursement
    });
    return (
      channelMatch &&
      roleAllowed &&
      account.active &&
      Boolean(account.currentRegistrationId) &&
      Boolean(account.asOfDate)
    );
  })
);

const selectedDisburseAccount = computed(() =>
  eligibleDisburseAccounts.value.find((account) => account.scopeKey === disburseForm.value.scopeKey) ?? null
);
const isDirectorProxyDisburse = computed(() =>
  requiresDirectorProxyReason(
    selectedDisburseAccount.value?.kind ?? (effectiveChannel.value === "company" ? "company" : null),
    effectiveRoles.value
  )
);
const disburseTriggerLabel = computed(() => {
  if (props.detail.fundsPermissions?.canRecordLoanPublicCashDisbursement && !isDirectorProxyDisburse.value) {
    return "登记现金放款";
  }
  return resolvePaymentSubmitLabel("登记公司放款", isDirectorProxyDisburse.value);
});
const disburseConfirmButtonLabel = computed(() => {
  const defaultLabel =
    disburseOpeningTreatment.value === "included_in_opening"
      ? "确认历史放款核销（不扣余额）"
      : "确认放款并扣减资金账户";
  return resolvePaymentSubmitLabel(defaultLabel, isDirectorProxyDisburse.value);
});
const selectedDisburseSources = computed(() =>
  selectedDisburseAccount.value ? eligibleLoanDisbursementSources(selectedDisburseAccount.value) : []
);
const disburseOpeningPolicy = computed(() =>
  selectedDisburseAccount.value
    ? resolveOperationalPaymentOpeningPolicy({
        asOfDate: selectedDisburseAccount.value.asOfDate,
        balanceYuan: selectedDisburseAccount.value.balanceYuan,
        paidAt: disburseForm.value.paidAt,
        hasEligibleSources: selectedDisburseSources.value.length > 0,
        actionLabel: "放款"
      })
    : null
);

function formatDisburseAccountOptionLabel(account: FundAccount) {
  const asOf = formatBeijingDate(account.asOfDate, "未核对");
  const bal = account.balanceYuan !== null ? `可用余额 ${formatYuanDisplay(account.balanceYuan)}` : "余额待核对";
  return `${account.name}（核对日 ${asOf} · ${bal}）`;
}

const eligibleRepayAccounts = computed(() =>
  accounts.value.filter((account) => {
    const allowed =
      account.kind === "public_cash"
        ? Boolean(props.detail.fundsPermissions?.canRecordLoanPublicCashRepayment)
        : account.kind === "company" &&
          Boolean(account.companyEntityId) &&
          Boolean(props.detail.fundsPermissions?.canRecordLoanRepayment);
    return (
      allowed &&
      account.active &&
      Boolean(account.currentRegistrationId) &&
      account.balanceYuan !== null &&
      Boolean(account.asOfDate) &&
      formatBeijingDate(account.asOfDate, "") < repayForm.value.repaidAt
    );
  })
);

const selectedRepayAccount = computed(() =>
  eligibleRepayAccounts.value.find((account) => account.scopeKey === repayForm.value.accountScopeKey) ?? null
);

watch(eligibleDisburseAccounts, (list) => {
  if (disburseForm.value.scopeKey && !list.some((account) => account.scopeKey === disburseForm.value.scopeKey)) {
    disburseForm.value.scopeKey = "";
  }
});

watch(
  () => disburseForm.value.scopeKey,
  () => {
    disburseAllocations.value = {};
    if (disburseOpeningTreatment.value === "not_included") autoFillSingleSource();
  }
);

watch(
  () => disburseOpeningPolicy.value?.forcedTreatment,
  (forced) => {
    if (forced) disburseOpeningTreatment.value = forced;
  },
  { immediate: true }
);

watch(disburseOpeningTreatment, (treatment) => {
  if (treatment === "included_in_opening") {
    disburseAllocations.value = {};
  } else if (selectedDisburseSources.value.length === 1) {
    autoFillSingleSource();
  }
});

watch(
  () => disburseForm.value.amountYuan,
  () => {
    if (selectedDisburseSources.value.length === 1) {
      autoFillSingleSource();
    }
  }
);

watch(
  () => repayForm.value.accountScopeKey,
  (scopeKey) => {
    if (scopeKey === "public_cash") {
      repayForm.value.paymentMethod = "现金";
    } else if (scopeKey.startsWith("company:") && repayForm.value.paymentMethod === "现金") {
      repayForm.value.paymentMethod = "银行转账";
    }
  }
);

function autoFillSingleSource() {
  const sources = selectedDisburseSources.value;
  if (sources.length === 1 && sources[0]?.id && disburseForm.value.amountYuan.trim()) {
    disburseAllocations.value = { [sources[0].id]: disburseForm.value.amountYuan.trim() };
  }
}

async function loadAccounts() {
  accountsLoading.value = true;
  accountsError.value = "";
  try {
    const res = await fetchFundAccounts(() => true);
    accounts.value = res.accounts;
  } catch (cause) {
    accountsError.value = formatUnknownApiError(cause, "读取资金账户失败，请刷新重试");
  } finally {
    accountsLoading.value = false;
  }
}

function openChannelDialog() {
  channelError.value = "";
  channelForm.value = {
    fundingChannel: effectiveChannel.value === "public_cash" ? "company" : "public_cash",
    reason: ""
  };
  channelDialogVisible.value = true;
}

async function adjustLoanFundingChannelWithCapability(
  claimId: string,
  body: Parameters<typeof adjustExpenseClaimLoanFundingChannel>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("adjust_expense_claim_loan_funding_channel");
  if (!operationAllowed) throw new Error("当前暂支单不能改换放款渠道，请刷新后核对");
  return adjustExpenseClaimLoanFundingChannel(claimId, body);
}

async function uploadLoanDisbursementVoucherWithCapability(
  claimId: string,
  file: File,
  scopeKey?: string
) {
  const capability = await fetchExpenseClaimActionCapability(claimId, { scopeKey });
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_loan_disbursement");
  if (!operationAllowed) throw new Error("当前暂支单放款状态或权限已变化，请刷新后核对");
  return uploadExpenseClaimDisbursementVoucherFile(claimId, file, file.name, undefined, scopeKey);
}

async function recordLoanDisbursementWithCapability(
  claimId: string,
  body: Parameters<typeof recordExpenseClaimLoanDisbursement>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId, body.registeredFunding);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_loan_disbursement");
  if (!operationAllowed) throw new Error("当前暂支单放款状态或权限已变化，请刷新后核对");
  return recordExpenseClaimLoanDisbursement(claimId, body);
}

async function uploadLoanRepaymentVoucherWithCapability(
  claimId: string,
  file: File,
  scopeKey?: string
) {
  const capability = await fetchExpenseClaimActionCapability(claimId, { scopeKey });
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_loan_repayment");
  if (!operationAllowed) throw new Error("当前借款余额或收款权限已变化，请刷新后核对");
  return uploadExpenseClaimRepaymentVoucherFile(claimId, file, file.name, undefined, scopeKey);
}

async function recordLoanRepaymentWithCapability(
  claimId: string,
  body: Parameters<typeof recordExpenseClaimLoanRepayment>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId, { scopeKey: body.accountScopeKey });
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_expense_claim_loan_repayment");
  if (!operationAllowed) throw new Error("当前借款余额或收款权限已变化，请刷新后核对");
  return recordExpenseClaimLoanRepayment(claimId, body);
}

async function reverseLoanRepaymentWithCapability(
  claimId: string,
  repaymentId: string,
  body: Parameters<typeof reverseExpenseClaimLoanRepayment>[2]
) {
  const capability = await fetchExpenseClaimRepaymentActionCapability(claimId, repaymentId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("退还记录所属单据已变化，请刷新后重试");
  const matchesRequestedRepayment = capability.repaymentId === repaymentId;
  if (!matchesRequestedRepayment) throw new Error("退还记录已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("reverse_expense_claim_loan_repayment");
  if (!operationAllowed) throw new Error("当前退还记录不能冲销，请刷新后核对");
  return reverseExpenseClaimLoanRepayment(claimId, repaymentId, body);
}

async function generateLoanFinalDisbursementPdfWithCapability(claimId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("暂支申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("generate_expense_claim_loan_final_disbursement_pdf");
  if (!operationAllowed) throw new Error("当前暂支单不能生成放款凭证 PDF，请刷新后核对");
  return generateExpenseClaimLoanFinalDisbursementPdf(claimId);
}

async function submitChannelAdjustment() {
  if (channelSubmitting.value) return;
  if (!channelForm.value.reason.trim()) {
    channelError.value = "请填写改换放款渠道的原因";
    return;
  }
  channelSubmitting.value = true;
  channelError.value = "";
  try {
    await adjustLoanFundingChannelWithCapability(props.detail.id, {
      fundingChannel: channelForm.value.fundingChannel,
      reason: channelForm.value.reason.trim()
    });
    channelDialogVisible.value = false;
    toastSuccess("放款渠道已变更并留痕");
    emit("updated");
  } catch (cause) {
    channelError.value = formatUnknownApiError(cause, "改换放款渠道失败");
  } finally {
    channelSubmitting.value = false;
  }
}

const disburseVoidRemainingAfterPay = ref(false);
const disburseVoidRemainingReason = ref("");

const disburseRemainingAfterEnterCents = computed(() => {
  const totalRem = BigInt(remainingDisburseCents.value || "0");
  if (totalRem <= 0n) return 0n;
  try {
    const entered = BigInt(yuanTextToCentsText(disburseForm.value.amountYuan.trim()));
    if (entered <= 0n || entered >= totalRem) return 0n;
    return totalRem - entered;
  } catch {
    return 0n;
  }
});

watch(disburseRemainingAfterEnterCents, (rem) => {
  if (rem <= 0n) {
    disburseVoidRemainingAfterPay.value = false;
    disburseVoidRemainingReason.value = "";
  }
});

function formatLoanPlainYuan(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  return `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

async function openDisburseDialog() {
  disburseError.value = "";
  disburseVoidRemainingAfterPay.value = false;
  disburseVoidRemainingReason.value = "";
  const remainingYuan = centsTextToYuanText(remainingDisburseCents.value).replaceAll(",", "");
  disburseForm.value = {
    scopeKey: "",
    amountYuan: remainingDisburseCents.value === "0" ? "" : remainingYuan,
    paidAt: chinaDateOnly(new Date()),
    paymentMethod: effectiveChannel.value === "public_cash" ? "现金" : "银行转账",
    note: "",
    directorProxyReason: "",
    bankFeeYuan: "",
    confirmationPassword: ""
  };
  disburseOpeningTreatment.value = "not_included";
  disburseOpeningReason.value = "";
  disburseOpeningEvidence.value = "";
  disburseAllocations.value = {};
  disburseVoucherFiles.value = [];
  disburseDialogVisible.value = true;
  await loadAccounts();
  if (eligibleDisburseAccounts.value.length === 1) {
    disburseForm.value.scopeKey = eligibleDisburseAccounts.value[0]!.scopeKey;
    autoFillSingleSource();
  }
}

let autoOpenedDisburseClaimId = "";
watch(
  [() => props.autoOpenDisburse, () => props.detail.id, () => props.mode, canDisburse],
  ([shouldOpen, claimId, mode, allowed]) => {
    if (!shouldOpen || mode !== "actions") {
      autoOpenedDisburseClaimId = "";
      return;
    }
    if (!allowed || autoOpenedDisburseClaimId === claimId) return;
    autoOpenedDisburseClaimId = claimId;
    void openDisburseDialog();
  },
  { immediate: true, flush: "post" }
);

async function submitDisbursement() {
  if (disburseSubmitting.value) return;
  disburseError.value = "";
  try {
    if (!disburseForm.value.amountYuan.trim()) throw new Error("请填写本次放款金额（元）");
    const amountCents = yuanTextToCentsText(disburseForm.value.amountYuan.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("放款金额必须大于 0");
    if (!disburseForm.value.paidAt) throw new Error("请选择放款日期");
    if (!disburseForm.value.paymentMethod.trim()) throw new Error("请填写放款方式");
    if (!disburseForm.value.confirmationPassword) throw new Error("请输入当前登录密码完成二次确认");
    const account = selectedDisburseAccount.value;
    if (!account?.currentRegistrationId) throw new Error("请选择可用的放款资金账户");
    const proxyError = validateDirectorProxyReason(
      disburseForm.value.directorProxyReason,
      isDirectorProxyDisburse.value
    );
    if (proxyError) throw new Error(proxyError);
    const normalizedProxyReason = normalizeDirectorProxyReason(
      disburseForm.value.directorProxyReason,
      isDirectorProxyDisburse.value
    );
    const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
      disburseForm.value.bankFeeYuan,
      account.kind === "company"
    );
    const voucher = disburseVoucherFiles.value
      .map((file) => file.localFile)
      .find((file): file is File => file instanceof File);
    if (!voucher) throw new Error("请上传本次放款凭证");

    const policy = disburseOpeningPolicy.value;
    if (!policy) throw new Error("所选资金账户尚未完成余额核对登记");
    const effectiveTreatment = policy.forcedTreatment ?? disburseOpeningTreatment.value;
    const policyError = validateOperationalPaymentOpeningSelection(
      policy,
      effectiveTreatment,
      disburseOpeningReason.value
    );
    if (policyError) throw new Error(policyError);

    let sourceAllocations: Array<{ sourceBatchId: string; amountCents: string }> | undefined = [];
    let autoAllocateSources = false;
    if (effectiveTreatment === "not_included") {
      if (!disburseManualSourceMode.value) {
        planOperationalAutoAllocations({
          account,
          amountCents: BigInt(amountCents),
          projectId: props.detail.projectId,
          originalDebtorCompanyId: null
        });
        sourceAllocations = undefined;
        autoAllocateSources = true;
      } else {
        sourceAllocations = selectedDisburseSources.value.flatMap((source) => {
          const yuan = (disburseAllocations.value[source.id!] ?? "").trim();
          if (!yuan) return [];
          const cents = yuanTextToCentsText(yuan);
          if (BigInt(cents) <= 0n) return [];
          return [{ sourceBatchId: source.id!, amountCents: cents }];
        });
        const allocatedTotal = sourceAllocations.reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
        if (!sourceAllocations.length || allocatedTotal !== BigInt(amountCents)) {
          throw new Error("请填写资金来源分摊，且合计必须等于本次放款金额");
        }
      }
    }

    const shouldVoidLoanRemaining =
      disburseVoidRemainingAfterPay.value && disburseRemainingAfterEnterCents.value > 0n;
    const loanVoidReason = disburseVoidRemainingReason.value.trim();
    if (shouldVoidLoanRemaining && (loanVoidReason.length < 2 || loanVoidReason.length > 500)) {
      throw new Error("勾选作废剩余未放款额度时，请填写作废原因（2-500字）");
    }

    disburseSubmitting.value = true;
    const scopeParam = account.kind === "public_cash" ? "public_cash" : undefined;
    const uploaded = await uploadLoanDisbursementVoucherWithCapability(
      props.detail.id,
      voucher,
      scopeParam
    );
    await recordLoanDisbursementWithCapability(props.detail.id, {
      amountCents,
      paidAt: disburseForm.value.paidAt,
      paymentMethod: disburseForm.value.paymentMethod.trim(),
      voucherFileId: uploaded.id,
      confirmationPassword: disburseForm.value.confirmationPassword,
      ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
      ...(bankFeeCents ? { bankFeeCents } : {}),
      ...(disburseForm.value.note.trim() ? { note: disburseForm.value.note.trim() } : {}),
      ...(shouldVoidLoanRemaining
        ? { voidRemainingAfterPayment: true, voidRemainingReason: loanVoidReason }
        : {}),
      registeredFunding: {
        scopeKey: account.scopeKey,
        expectedRegistrationId: account.currentRegistrationId,
        openingTreatment: effectiveTreatment,
        ...(effectiveTreatment === "included_in_opening"
          ? {
              openingReason: disburseOpeningReason.value.trim(),
              ...(disburseOpeningEvidence.value.trim()
                ? { openingEvidence: disburseOpeningEvidence.value.trim() }
                : {})
            }
          : {}),
        ...(autoAllocateSources ? { autoAllocateSources: true } : { sourceAllocations })
      }
    });
    disburseDialogVisible.value = false;
    toastSuccess("暂支放款已登记");
    emit("updated");
  } catch (cause) {
    disburseError.value = formatUnknownApiError(cause, "登记暂支放款失败");
  } finally {
    disburseSubmitting.value = false;
  }
}

async function openRepayDialog() {
  repayError.value = "";
  const availableYuan = centsTextToYuanText(availableRepayCents.value).replaceAll(",", "");
  repayForm.value = {
    accountScopeKey: "",
    amountYuan: availableRepayCents.value === "0" ? "" : availableYuan,
    repaidAt: chinaDateOnly(new Date()),
    paymentMethod: props.detail.fundsPermissions?.canRecordLoanPublicCashRepayment && !props.detail.fundsPermissions?.canRecordLoanRepayment ? "现金" : "银行转账",
    note: "",
    confirmationPassword: ""
  };
  repayVoucherFiles.value = [];
  repayDialogVisible.value = true;
  await loadAccounts();
  if (eligibleRepayAccounts.value.length === 1) {
    repayForm.value.accountScopeKey = eligibleRepayAccounts.value[0]!.scopeKey;
  }
}

async function submitRepayment() {
  if (repaySubmitting.value) return;
  repayError.value = "";
  try {
    if (!repayForm.value.amountYuan.trim()) throw new Error("请填写退还金额（元）");
    const amountCents = yuanTextToCentsText(repayForm.value.amountYuan.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("退还金额必须大于 0");
    if (!repayForm.value.repaidAt) throw new Error("请选择退还日期");
    if (!repayForm.value.paymentMethod.trim()) throw new Error("请填写退还方式");
    if (!repayForm.value.confirmationPassword) throw new Error("请输入当前登录密码完成二次确认");
    const account = selectedRepayAccount.value;
    if (!account?.currentRegistrationId) throw new Error("请选择实际收款的资金账户");
    const voucher = repayVoucherFiles.value
      .map((file) => file.localFile)
      .find((file): file is File => file instanceof File);
    if (!voucher) throw new Error("请上传收款凭据或转账回单");

    repaySubmitting.value = true;
    const scopeParam = account.kind === "public_cash" ? "public_cash" : undefined;
    const uploaded = await uploadLoanRepaymentVoucherWithCapability(
      props.detail.id,
      voucher,
      scopeParam
    );
    await recordLoanRepaymentWithCapability(props.detail.id, {
      amountCents,
      repaidAt: repayForm.value.repaidAt,
      paymentMethod: repayForm.value.paymentMethod.trim(),
      voucherFileId: uploaded.id,
      accountScopeKey: account.scopeKey,
      expectedRegistrationId: account.currentRegistrationId,
      confirmationPassword: repayForm.value.confirmationPassword,
      ...(repayForm.value.note.trim() ? { note: repayForm.value.note.trim() } : {})
    });
    repayDialogVisible.value = false;
    toastSuccess("余款退回已登记并加回资金账户");
    emit("updated");
  } catch (cause) {
    repayError.value = formatUnknownApiError(cause, "登记余款退回失败");
  } finally {
    repaySubmitting.value = false;
  }
}

function openReverseDialog(repayment: ExpenseClaimDetailReadModel["loanRepayments"][number]) {
  reverseError.value = "";
  reverseTarget.value = repayment;
  reverseForm.value = { reason: "", confirmationPassword: "" };
  reverseDialogVisible.value = true;
}

async function submitReverseRepayment() {
  const target = reverseTarget.value;
  if (!target || reverseSubmitting.value) return;
  reverseError.value = "";
  try {
    if (!reverseForm.value.reason.trim()) throw new Error("请填写冲销原因");
    if (!reverseForm.value.confirmationPassword) throw new Error("请输入当前登录密码完成二次确认");
    reverseSubmitting.value = true;
    await reverseLoanRepaymentWithCapability(props.detail.id, target.id, {
      reason: reverseForm.value.reason.trim(),
      confirmationPassword: reverseForm.value.confirmationPassword
    });
    reverseDialogVisible.value = false;
    toastSuccess("已冲销该笔余款退回记录");
    emit("updated");
  } catch (cause) {
    reverseError.value = formatUnknownApiError(cause, "冲销退还记录失败");
  } finally {
    reverseSubmitting.value = false;
  }
}

async function generateFinalDisbursementPdf() {
  if (pdfGenerating.value) return;
  pdfGenerating.value = true;
  error.value = "";
  try {
    await generateLoanFinalDisbursementPdfWithCapability(props.detail.id);
    toastSuccess("放款凭证 PDF 已生成");
    emit("updated");
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "生成放款凭证 PDF 失败");
  } finally {
    pdfGenerating.value = false;
  }
}
</script>

<template>
  <template v-if="mode === 'actions'">
    <t-button
      v-if="canDisburse"
      theme="primary"
      @click="openDisburseDialog"
    >
      {{ disburseTriggerLabel }}
    </t-button>
    <t-button
      v-if="detail.fundsPermissions?.canAdjustLoanFundingChannel"
      variant="outline"
      @click="openChannelDialog"
    >
      改换放款渠道
    </t-button>
    <t-button
      v-if="canRepay"
      theme="primary"
      variant="outline"
      @click="openRepayDialog"
    >
      登记余款退回
    </t-button>
    <t-button
      v-if="detail.fundsPermissions?.canGenerateLoanFinalDisbursementPdf && !detail.finalPaymentPdf"
      variant="outline"
      :loading="pdfGenerating"
      @click="generateFinalDisbursementPdf"
    >
      生成放款凭证 PDF
    </t-button>
  </template>

  <div
    v-else
    class="loan-funds-panel"
  >
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
      close
      @close="error = ''"
    />

    <div
      v-if="canDisburse || detail.fundsPermissions?.canAdjustLoanFundingChannel || canRepay"
      class="loan-funds-panel__actions"
    >
      <t-button
        v-if="canDisburse"
        theme="primary"
        @click="openDisburseDialog"
      >
        {{ disburseTriggerLabel }}
      </t-button>
      <t-button
        v-if="detail.fundsPermissions?.canAdjustLoanFundingChannel"
        variant="outline"
        @click="openChannelDialog"
      >
        改换放款渠道
      </t-button>
      <t-button
        v-if="canRepay"
        theme="primary"
        variant="outline"
        @click="openRepayDialog"
      >
        登记余款退回
      </t-button>
    </div>

    <t-descriptions
      :column="1"
      bordered
    >
      <t-descriptions-item label="当前放款渠道">
        {{ effectiveChannel === "public_cash" ? "现金（综合部主管现金放款）" : "公司（财务/出纳公司放款）" }}
        <span
          v-if="detail.loanFundingChannelAdjustmentReason"
          class="loan-funds-panel__note"
        >
          （已留痕变更：{{ detail.loanFundingChannelAdjustmentReason }} · {{ detail.loanFundingChannelAdjustedByName || "主管" }} · {{ formatDate(detail.loanFundingChannelAdjustedAt) }}）
        </span>
      </t-descriptions-item>
      <t-descriptions-item label="本单放款进度">
        已放款 {{ formatMoney(detail.fundedAmountCents) }} / 批准 {{ formatMoney(detail.requestedAmountCents) }}（待放 {{ formatMoney(remainingDisburseCents) }}）
      </t-descriptions-item>
      <t-descriptions-item
        v-if="detail.loanAccount"
        label="个人暂支余额"
      >
        待结清 <strong>{{ formatMoney(detail.loanAccount.balanceAmountCents) }}</strong>
        （累计放款 {{ formatMoney(detail.loanAccount.fundedAmountCents) }}、报销冲销 {{ formatMoney(detail.loanAccount.offsetAmountCents) }}、已退还 {{ formatMoney(detail.loanAccount.repaidAmountCents) }}、报销审批中预留 {{ formatMoney(detail.loanAccount.reservedOffsetAmountCents) }}、当前可退 {{ formatMoney(availableRepayCents) }}）
      </t-descriptions-item>
      <t-descriptions-item label="本单放款明细">
        <div
          v-if="detail.loanDisbursements.length"
          class="loan-funds-panel__list"
        >
          <div
            v-for="item in detail.loanDisbursements"
            :key="item.id"
            class="loan-funds-panel__row"
          >
            <span>
              {{ formatDate(item.occurredAt) }} · {{ item.fundAccountName || (item.fundingChannel === "public_cash" ? "公共现金" : "公司账户") }} · {{ formatPaymentMethod(item.paymentMethod) }} · {{ formatMoney(item.amountCents) }}
              <template v-if="item.note">（{{ item.note }}）</template>
            </span>
            <t-button
              v-if="item.voucherFileId"
              size="small"
              theme="primary"
              variant="text"
              @click="emit('downloadFile', item.voucherFileId, '下载暂支放款凭证')"
            >
              下载凭证
            </t-button>
          </div>
        </div>
        <span v-else>尚未登记实际放款</span>
      </t-descriptions-item>
      <t-descriptions-item label="余款退回记录">
        <div
          v-if="detail.loanRepayments.length"
          class="loan-funds-panel__list"
        >
          <div
            v-for="repayment in detail.loanRepayments"
            :key="repayment.id"
            class="loan-funds-panel__row"
          >
            <span>
              {{ formatDate(repayment.repaidAt) }} · {{ repayment.fundAccountName || (repayment.fundingChannel === "public_cash" ? "公共现金" : "公司账户") }} · {{ formatPaymentMethod(repayment.paymentMethod) }} · {{ formatMoney(repayment.amountCents) }} ·
              {{ repayment.status === "confirmed" ? "已收款生效" : repayment.status === "reversed" ? "已冲销" : "待确认" }}
              <template v-if="repayment.confirmedByName">（收款人：{{ repayment.confirmedByName }}）</template>
              <template v-if="repayment.reversalReason">（冲销原因：{{ repayment.reversalReason }}）</template>
            </span>
            <div class="loan-funds-panel__row-actions">
              <t-button
                v-if="repayment.voucherFileId"
                size="small"
                theme="primary"
                variant="text"
                @click="emit('downloadFile', repayment.voucherFileId, '下载暂支退还收款凭据')"
              >
                下载凭证
              </t-button>
              <t-button
                v-if="repayment.status === 'confirmed' && detail.fundsPermissions?.canReverseLoanRepayment"
                size="small"
                theme="danger"
                variant="text"
                @click="openReverseDialog(repayment)"
              >
                冲销
              </t-button>
            </div>
          </div>
        </div>
        <span v-else>尚无余款退回记录</span>
      </t-descriptions-item>
      <t-descriptions-item label="放款凭证 PDF">
        <div
          v-if="detail.finalPaymentPdf"
          class="loan-funds-panel__row"
        >
          <span>已生成（{{ formatDate(detail.finalPaymentPdf.createdAt) }}）</span>
          <t-button
            size="small"
            theme="primary"
            variant="text"
            @click="emit('downloadFile', detail.finalPaymentPdf.fileId, '下载暂支放款凭证 PDF')"
          >
            下载凭证 PDF
          </t-button>
        </div>
        <span v-else>待全部放款完成后自动生成</span>
      </t-descriptions-item>
    </t-descriptions>
  </div>

  <!-- 1. 留痕改换放款渠道弹窗 -->
  <t-dialog
    attach="body"
    v-model:visible="channelDialogVisible"
    header="改换放款渠道（留痕）"
    width="min(480px, 94vw)"
    :confirm-btn="{ content: '确认变更', loading: channelSubmitting }"
    :close-on-overlay-click="false"
    @confirm="submitChannelAdjustment"
  >
    <t-alert
      v-if="channelError"
      theme="error"
      :message="channelError"
    />
    <t-form label-align="top">
      <t-form-item label="当前渠道">
        <span>{{ effectiveChannel === "public_cash" ? "现金（综合部主管现金放款）" : "公司（财务/出纳公司放款）" }}</span>
      </t-form-item>
      <t-form-item
        label="变更为"
        required-mark
      >
        <t-radio-group v-model="channelForm.fundingChannel">
          <t-radio value="public_cash">
            现金（综合部主管现金放款）
          </t-radio>
          <t-radio value="company">
            公司（财务/出纳公司放款）
          </t-radio>
        </t-radio-group>
      </t-form-item>
      <t-form-item
        label="变更原因"
        required-mark
      >
        <t-textarea
          v-model="channelForm.reason"
          placeholder="请填写改换放款渠道的原因，系统将永久留痕并同步切换放款待办"
        />
      </t-form-item>
    </t-form>
  </t-dialog>

  <!-- 2. 登记暂支放款弹窗 -->
  <t-dialog
    attach="body"
    v-model:visible="disburseDialogVisible"
    :header="effectiveChannel === 'public_cash' ? '登记公共现金放款' : '登记公司账户放款'"
    width="min(640px, 94vw)"
    :confirm-btn="{
      content: disburseConfirmButtonLabel,
      loading: disburseSubmitting
    }"
    :close-on-overlay-click="false"
    @confirm="submitDisbursement"
  >
    <t-alert
      v-if="disburseError || accountsError"
      theme="error"
      :message="disburseError || accountsError"
    />
    <t-loading :loading="accountsLoading" :delay="200">
      <div
        class="loan-funds-panel__disburse-summary"
        aria-label="放款收款信息核对"
      >
        <dl class="loan-funds-panel__meta-list">
          <div>
            <dt>借款人</dt>
            <dd>{{ disburseBorrowerDisplay }}</dd>
          </div>
          <div>
            <dt>收款方</dt>
            <dd>{{ disbursePayeeDisplay }}</dd>
          </div>
          <div>
            <dt>收款方式</dt>
            <dd>{{ disbursePaymentMethodDisplay }}</dd>
          </div>
          <div v-if="disbursePayeeAccountName">
            <dt>收款户名</dt>
            <dd>{{ disbursePayeeAccountName }}</dd>
          </div>
          <div v-if="disbursePayeeBankName">
            <dt>开户银行</dt>
            <dd>{{ disbursePayeeBankName }}</dd>
          </div>
          <div
            v-if="disbursePayeeBankAccount"
            class="loan-funds-panel__meta-wide"
          >
            <dt>银行账号</dt>
            <dd class="jg-mono-code">
              {{ disbursePayeeBankAccount }}
            </dd>
          </div>
        </dl>
      </div>
      <t-form label-align="top">
        <div class="jg-form-grid--2">
          <t-form-item
            label="本次放款金额（元）"
            required-mark
          >
            <JgMoneyInput
              v-model="disburseForm.amountYuan"
              unit="yuan"
              required
              placeholder="例如 2000.00"
            />
          </t-form-item>
          <t-form-item
            label="放款日期"
            required-mark
          >
            <t-date-picker
              v-model="disburseForm.paidAt"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              :allow-input="!isCompact"
              placeholder="选择或输入放款日期"
            />
          </t-form-item>
        </div>

        <t-form-item
          label="放款资金账户"
          required-mark
        >
          <t-select
            v-model="disburseForm.scopeKey"
            :options="eligibleDisburseAccounts.map((acc) => ({
              label: formatDisburseAccountOptionLabel(acc),
              value: acc.scopeKey
            }))"
            placeholder="请选择已完成期初核对的放款资金账户"
          />
          <p
            v-if="!accountsLoading && !accountsError && !eligibleDisburseAccounts.length"
            class="loan-funds-panel__hint"
          >
            暂无满足条件的放款资金账户：请确认对应账户已在「资金账户」完成期初余额登记。
          </p>
        </t-form-item>

        <OperationalPaymentOpeningFieldset
          v-if="selectedDisburseAccount"
          v-model:opening-treatment="disburseOpeningTreatment"
          v-model:opening-reason="disburseOpeningReason"
          v-model:opening-evidence="disburseOpeningEvidence"
          :as-of-date="selectedDisburseAccount.asOfDate"
          :balance-yuan="selectedDisburseAccount.balanceYuan"
          :paid-at="disburseForm.paidAt"
          :has-eligible-sources="selectedDisburseSources.length > 0"
          action-label="放款"
        />

        <FundSourceAutoPoolFieldset
          v-if="selectedDisburseAccount && disburseOpeningTreatment === 'not_included'"
          v-model:manual-mode="disburseManualSourceMode"
          v-model:allocations="disburseAllocations"
          :account-kind="selectedDisburseAccount.kind"
          :account-name="selectedDisburseAccount.name"
          :available-balance-yuan="selectedDisburseAccount.balanceYuan"
          :sources="disburseAutoPoolSources"
          unit="yuan"
          :disabled="disburseSubmitting"
        />

        <div class="jg-form-grid--2">
          <t-form-item
            label="放款方式"
            required-mark
          >
            <t-input
              v-model="disburseForm.paymentMethod"
              placeholder="现金 / 银行转账 / 微信等"
            />
          </t-form-item>
          <t-form-item label="备注（选填）">
            <t-input
              v-model="disburseForm.note"
              placeholder="补充说明"
            />
          </t-form-item>
        </div>

        <t-form-item
          label="放款凭证（收条 / 付款回单）"
          required-mark
        >
          <JgFileUploader
            v-model="disburseVoucherFiles"
            variant="compact"
            :max="1"
            :defer-upload="true"
            :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
            :disabled="disburseSubmitting"
            select-button-text="选择或拖入放款凭证"
            hint="上传放款收条或银行付款回单"
            preview-reason="核对暂支放款凭证"
            download-reason="下载暂支放款凭证"
          />
        </t-form-item>

        <DirectorProxyPaymentField
          v-model="disburseForm.directorProxyReason"
          :visible="isDirectorProxyDisburse"
          :disabled="disburseSubmitting"
        />

        <BankFeeOptionalField
          v-model="disburseForm.bankFeeYuan"
          :visible="selectedDisburseAccount?.kind === 'company'"
          :disabled="disburseSubmitting"
        />

        <JgVoidRemainingAfterPayField
          v-if="disburseRemainingAfterEnterCents > 0n"
          v-model:checked="disburseVoidRemainingAfterPay"
          v-model:reason="disburseVoidRemainingReason"
          :remaining-after-pay-yuan-text="formatLoanPlainYuan(disburseRemainingAfterEnterCents)"
          :disabled="disburseSubmitting"
        />

        <t-form-item
          label="当前登录密码（二次确认）"
          required-mark
        >
          <t-input
            v-model="disburseForm.confirmationPassword"
            type="password"
            placeholder="请输入当前登录密码确认扣减资金账户并入账"
          />
        </t-form-item>
      </t-form>
    </t-loading>
  </t-dialog>

  <!-- 3. 一步登记余款退回弹窗 -->
  <t-dialog
    attach="body"
    v-model:visible="repayDialogVisible"
    header="登记暂支余款退回（收款方一步生效）"
    width="min(640px, 94vw)"
    :confirm-btn="{ content: '确认收款并加回资金账户', loading: repaySubmitting }"
    :close-on-overlay-click="false"
    @confirm="submitRepayment"
  >
    <t-alert
      v-if="repayError || accountsError"
      theme="error"
      :message="repayError || accountsError"
    />
    <t-alert
      theme="info"
      :message="`当前可退余额 ${formatMoney(availableRepayCents)}（已扣除在途报销预留冲抵）；允许按实际收到钱的渠道入回公共现金或公司账户。`"
    />
    <t-loading :loading="accountsLoading" :delay="200">
      <t-form label-align="top">
        <div class="jg-form-grid--2">
          <t-form-item
            label="退还金额（元）"
            required-mark
          >
            <JgMoneyInput
              v-model="repayForm.amountYuan"
              unit="yuan"
              required
              placeholder="输入实际收到退回金额"
            />
          </t-form-item>
          <t-form-item
            label="退还收款日期"
            required-mark
          >
            <t-date-picker
              v-model="repayForm.repaidAt"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              :allow-input="!isCompact"
              placeholder="选择或输入退还收款日期"
            />
          </t-form-item>
        </div>

        <t-form-item
          label="实际收款资金账户"
          required-mark
        >
          <t-select
            v-model="repayForm.accountScopeKey"
            :options="eligibleRepayAccounts.map((acc) => ({
              label: `${acc.name}（当前余额 ${formatYuanDisplay(acc.balanceYuan)}）`,
              value: acc.scopeKey
            }))"
            placeholder="选择实际收到退回款项的资金账户"
          />
          <p
            v-if="!accountsLoading && !accountsError && !eligibleRepayAccounts.length"
            class="loan-funds-panel__hint"
          >
            暂无可登记收款的资金账户：请确认对应账户已完成期初登记且核对日期早于退还日期。
          </p>
        </t-form-item>

        <div class="jg-form-grid--2">
          <t-form-item
            label="退还方式"
            required-mark
          >
            <t-input
              v-model="repayForm.paymentMethod"
              placeholder="现金 / 银行转账 / 微信转账等"
            />
          </t-form-item>
          <t-form-item label="备注（选填）">
            <t-input
              v-model="repayForm.note"
              placeholder="收款说明"
            />
          </t-form-item>
        </div>

        <t-form-item
          label="收款凭据（现金收据 / 银行回单）"
          required-mark
        >
          <JgFileUploader
            v-model="repayVoucherFiles"
            variant="compact"
            :max="1"
            :defer-upload="true"
            :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
            :disabled="repaySubmitting"
            select-button-text="选择或拖入收款凭据"
            hint="上传退还收款凭据"
            preview-reason="核对暂支余款退回收款凭据"
            download-reason="下载暂支余款退回收款凭据"
          />
        </t-form-item>

        <t-form-item
          label="当前登录密码（二次确认）"
          required-mark
        >
          <t-input
            v-model="repayForm.confirmationPassword"
            type="password"
            placeholder="请输入当前登录密码确认收款并加回资金账户余额"
          />
        </t-form-item>
      </t-form>
    </t-loading>
  </t-dialog>

  <!-- 4. 财务主管冲销退回记录弹窗 -->
  <t-dialog
    attach="body"
    v-model:visible="reverseDialogVisible"
    header="冲销误登的余款退回记录"
    width="min(480px, 94vw)"
    :confirm-btn="{ content: '确认冲销并扣回资金账户', theme: 'danger', loading: reverseSubmitting }"
    :close-on-overlay-click="false"
    @confirm="submitReverseRepayment"
  >
    <t-alert
      v-if="reverseError"
      theme="error"
      :message="reverseError"
    />
    <p v-if="reverseTarget">
      将冲销 {{ formatDate(reverseTarget.repaidAt) }} · {{ reverseTarget.fundAccountName || "资金账户" }} · {{ formatMoney(reverseTarget.amountCents) }} 的退还记录，同步恢复员工借款余额并从原收款资金账户扣回。
    </p>
    <t-form label-align="top">
      <t-form-item
        label="冲销原因"
        required-mark
      >
        <t-textarea
          v-model="reverseForm.reason"
          placeholder="请填写冲销纠错原因"
        />
      </t-form-item>
      <t-form-item
        label="当前登录密码（二次确认）"
        required-mark
      >
        <t-input
          v-model="reverseForm.confirmationPassword"
          type="password"
          placeholder="请输入当前登录密码确认冲销"
        />
      </t-form-item>
    </t-form>
  </t-dialog>
</template>

<style scoped>
.loan-funds-panel {
  display: grid;
  gap: var(--jg-space-md);
}

.loan-funds-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.loan-funds-panel__list {
  display: grid;
  gap: var(--jg-space-sm);
}

.loan-funds-panel__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.loan-funds-panel__row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.loan-funds-panel__note,
.loan-funds-panel__hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  margin: var(--jg-space-xs) 0 0;
}

.loan-funds-panel__sources {
  display: grid;
  gap: var(--jg-space-sm);
  width: 100%;
}

.loan-funds-panel__source-item {
  display: grid;
  gap: var(--jg-space-xs);
}

.loan-funds-panel__disburse-summary {
  margin-bottom: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.loan-funds-panel__meta-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  min-width: 0;
}

.loan-funds-panel__meta-list > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.loan-funds-panel__meta-list dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.loan-funds-panel__meta-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.loan-funds-panel__meta-wide {
  grid-column: 1 / -1;
}

@media (max-width: 767px) {
  .loan-funds-panel__meta-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
