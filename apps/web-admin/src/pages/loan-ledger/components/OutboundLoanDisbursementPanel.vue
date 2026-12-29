<script setup lang="ts">
import {
  chinaDateOnly,
  normalizeBusinessAmount,
  sumBusinessAmounts
} from "@jiangkong/shared-domain";
import { computed, reactive, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  disburseOutboundLoan,
  fetchOutboundLoanDetail,
  uploadOutboundLoanDisbursementVoucherFile,
  type OutboundLoanAccountOption,
  type OutboundLoanDeductOpeningTreatment,
  type OutboundLoanPrivateFile,
  type OutboundLoanRecord
} from "../../../api/outbound-loan.api";
import { useAuthStore } from "../../../auth/auth.store";
import BankFeeOptionalField from "../../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../../components/DirectorProxyPaymentField.vue";
import JgVoidRemainingAfterPayField from "../../../components/JgVoidRemainingAfterPayField.vue";
import DurableFilePicker from "../../../components/DurableFilePicker.vue";
import FundSourceAutoPoolFieldset from "../../../components/FundSourceAutoPoolFieldset.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../../lib/bank-fee-input";
import {
  normalizeDirectorProxyReason,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../../lib/payment-execution-role";
import {
  formatAccountBalanceYuan as formatLedgerMoney,
  formatTenThousandthsToDecimal,
  parseYuanToTenThousandths,
  useOutboundLoanDeductOpeningTreatment,
  type OutboundLoanDeductAccountContext
} from "./OutboundLoanFormHelpers";
import { formatLoanLedgerYuan } from "../loan-ledger.helpers";

const props = defineProps<{
  loan: OutboundLoanRecord;
  accounts: OutboundLoanAccountOption[];
}>();

const emit = defineEmits<{
  disbursed: [loan: OutboundLoanRecord];
}>();

const auth = useAuthStore();
const voucherPickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedVoucherFiles = ref<UploadFile[]>([]);
const voucherPickerScope = ref(`outbound-loan-disbursement:${crypto.randomUUID()}`);
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const submitting = ref(false);
const uploading = ref(false);
const errorMessage = ref("");
const voucherFile = ref<OutboundLoanPrivateFile | null>(null);
const allocationInputs = reactive<Record<string, string>>({});

const form = reactive({
  scopeKey: "",
  amountYuan: props.loan.remainingToDisburseYuan,
  paidOn: chinaDateOnly(),
  openingTreatment: "post_opening_deduct" as OutboundLoanDeductOpeningTreatment,
  paymentMethod: "银行转账",
  evidenceReference: "",
  note: "",
  directorProxyReason: "",
  confirmationPassword: "",
  voidRemainingAfterPayment: false,
  voidRemainingReason: "",
  bankFeeYuan: "",
  idempotencyKey: crypto.randomUUID()
});

const paymentMethodOptions = [
  { label: "银行转账", value: "银行转账" },
  { label: "网银汇款", value: "网银汇款" },
  { label: "现金支付", value: "现金支付" },
  { label: "支票/票据", value: "支票/票据" },
  { label: "其他方式", value: "其他方式" }
];

const disbursableAccounts = computed(() =>
  props.accounts.filter((acc) => acc.disbursementGovernance.canDisburse)
);

const accountOptions = computed(() =>
  disbursableAccounts.value.map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate} · ${
      acc.disbursementGovernance.executionMode === "director_proxy"
        ? "财务主管代办"
        : acc.disbursementGovernance.executionMode === "public_cash_custodian"
          ? "公共现金保管人"
          : "出纳办理"
    }）`,
    value: acc.scopeKey
  }))
);

const selectedAccount = computed(
  () => disbursableAccounts.value.find((acc) => acc.scopeKey === form.scopeKey) ?? null
);

const isDirectorProxy = computed(() =>
  Boolean(selectedAccount.value?.disbursementGovernance.requiresDirectorProxyReason)
);

const supportsAttachedBankFee = computed(
  () =>
    Boolean(selectedAccount.value?.disbursementGovernance.supportsAttachedBankFee) &&
    selectedAccount.value?.kind === "company" &&
    form.openingTreatment === "post_opening_deduct"
);

const paymentChannelRef = computed<"company" | "public_cash" | "external_channel">(
  () => selectedAccount.value?.kind ?? "company"
);

const remainingAfterDisburseYuan = computed<string | null>(() => {
  const totalUnits = parseYuanToTenThousandths(props.loan.remainingToDisburseYuan);
  const cleanedInput = form.amountYuan.replaceAll(",", "").trim();
  if (!cleanedInput || !/^\d+(?:\.\d{1,4})?$/u.test(cleanedInput)) {
    return null;
  }
  const enteredUnits = parseYuanToTenThousandths(cleanedInput);
  if (totalUnits === null || totalUnits <= 0n || enteredUnits === null || enteredUnits <= 0n) {
    return null;
  }
  if (enteredUnits >= totalUnits) return null;
  return formatTenThousandthsToDecimal(totalUnits - enteredUnits);
});

watch(remainingAfterDisburseYuan, (val) => {
  if (val === null) {
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
  }
});

const accountContextRef = computed<OutboundLoanDeductAccountContext | null>(() => {
  const acc = selectedAccount.value;
  if (!acc) return null;
  const canDeduct =
    acc.balanceYuan !== null && !acc.hasPendingCorrection && !acc.hasAmbiguousHold;
  const allowed: OutboundLoanDeductOpeningTreatment[] = ["included_in_opening"];
  if (canDeduct) allowed.push("post_opening_deduct");
  return {
    asOfDate: acc.asOfDate,
    balanceYuan: acc.balanceYuan,
    hasPendingCorrection: acc.hasPendingCorrection,
    hasAmbiguousHold: acc.hasAmbiguousHold,
    allowedOpeningTreatments: allowed,
    canDeductPostOpening: canDeduct,
    canRecordHistorical: true,
    directConfirmForPostOpening: true,
    directConfirmForHistorical: true,
    requiresPasswordForPostOpening: isDirectorProxy.value,
    requiresPasswordForHistorical: isDirectorProxy.value
  };
});

const externalPolicyRef = computed(() => ({
  allowed: false,
  directConfirm: false,
  requiresPassword: false
}));

const paidOnRef = computed({
  get: () => form.paidOn,
  set: (value: string) => {
    form.paidOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: OutboundLoanDeductOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useOutboundLoanDeductOpeningTreatment({
  fundingChannel: paymentChannelRef,
  account: accountContextRef,
  externalChannelPolicy: externalPolicyRef,
  occurredOn: paidOnRef,
  openingTreatment: openingTreatmentRef
});

const normalizedPositiveAmount = computed<string | null>(() => {
  const raw = form.amountYuan.trim();
  if (!raw) return null;
  try {
    const normalized = normalizeBusinessAmount(raw);
    return normalized && normalized !== "0.0000" ? normalized : null;
  } catch {
    return null;
  }
});

const targetAmountUnits = computed(() =>
  parseYuanToTenThousandths(normalizedPositiveAmount.value ?? "")
);

const eligibleSources = computed(() => {
  if (!selectedAccount.value) return [];
  return selectedAccount.value.sources.filter((source) => {
    const units = parseYuanToTenThousandths(source.amountYuan);
    return units !== null && units > 0n && !source.isPendingAllocated;
  });
});

const manualSourceMode = ref(false);
watch(() => form.scopeKey, () => {
  manualSourceMode.value = false;
});
const autoPoolSources = computed(() =>
  eligibleSources.value.map((source) => ({
    id: source.id,
    label: source.sourceName || "待核对来源",
    amountYuan: source.amountYuan
  }))
);
const allocationsModel = computed<Record<string, string>>({
  get: () => allocationInputs,
  set: (next) => {
    for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
    Object.assign(allocationInputs, next);
  }
});

const totalAllocatedUnits = computed(() => {
  let sum = 0n;
  for (const source of eligibleSources.value) {
    const units = parseYuanToTenThousandths(allocationInputs[source.id] ?? "");
    if (units !== null && units > 0n) sum += units;
  }
  return sum;
});

const allocationRemainingUnits = computed(() => {
  if (targetAmountUnits.value === null) return null;
  return targetAmountUnits.value - totalAllocatedUnits.value;
});

const submitLabel = computed(() =>
  resolvePaymentSubmitLabel("确认登记放款", isDirectorProxy.value, "代出纳登记放款")
);

watch(
  disbursableAccounts,
  (list) => {
    if (!list.length) {
      form.scopeKey = "";
      return;
    }
    if (!list.some((acc) => acc.scopeKey === form.scopeKey)) {
      const preferred =
        list.find((acc) => acc.kind === props.loan.preferredFundingChannel) ?? list[0]!;
      form.scopeKey = preferred.scopeKey;
      form.paymentMethod = preferred.kind === "public_cash" ? "现金支付" : "银行转账";
    }
  },
  { immediate: true }
);

watch(
  () => props.loan.id,
  () => {
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
    form.confirmationPassword = "";
    errorMessage.value = "";
  }
);

watch(
  () => props.loan.remainingToDisburseYuan,
  (remaining) => {
    form.amountYuan = remaining;
  }
);

watch(
  [() => form.scopeKey, () => form.openingTreatment, normalizedPositiveAmount],
  () => {
    if (selectedAccount.value?.kind === "public_cash" && form.paymentMethod === "银行转账") {
      form.paymentMethod = "现金支付";
    } else if (selectedAccount.value?.kind === "company" && form.paymentMethod === "现金支付") {
      form.paymentMethod = "银行转账";
    }
    const eligible = eligibleSources.value;
    const eligibleIds = new Set(eligible.map((item) => item.id));
    for (const key of Object.keys(allocationInputs)) {
      if (!eligibleIds.has(key)) delete allocationInputs[key];
    }
    if (
      form.openingTreatment === "post_opening_deduct" &&
      eligible.length === 1 &&
      normalizedPositiveAmount.value
    ) {
      const only = eligible[0]!;
      const avail = parseYuanToTenThousandths(only.amountYuan) ?? 0n;
      const need = targetAmountUnits.value ?? 0n;
      if (need > 0n && need <= avail) {
        allocationInputs[only.id] = normalizedPositiveAmount.value;
      }
    }
  }
);

function autoDistributeSources() {
  const target = targetAmountUnits.value;
  if (!target || target <= 0n) return;
  for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
  let remaining = target;
  for (const source of eligibleSources.value) {
    if (remaining <= 0n) break;
    const available = parseYuanToTenThousandths(source.amountYuan) ?? 0n;
    if (available <= 0n) continue;
    const take = available < remaining ? available : remaining;
    allocationInputs[source.id] = formatTenThousandthsToDecimal(take);
    remaining -= take;
  }
}

async function uploadDisbursementVoucherWithCapability(
  loanId: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanDetail(loanId);
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位或单据状态无权上传放款回单");
  return uploadOutboundLoanDisbursementVoucherFile(file, idempotencyKey);
}

async function disburseOutboundLoanWithCapability(
  loanId: string,
  payload: Parameters<typeof disburseOutboundLoan>[1]
) {
  const capability = await fetchOutboundLoanDetail(loanId);
  const operationAllowed = capability.canDisburse;
  if (!operationAllowed) throw new Error("当前岗位或单据状态无权登记对外出借放款");
  return disburseOutboundLoan(loanId, payload);
}

async function onVoucherFilesChange(files: UploadFile[]) {
  stagedVoucherFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  uploading.value = true;
  errorMessage.value = "";
  try {
    voucherFile.value = await uploadDisbursementVoucherWithCapability(
      props.loan.id,
      raw,
      crypto.randomUUID()
    );
  } catch (failure) {
    errorMessage.value = formatUnknownApiError(failure, "放款回单上传失败，请重新选择");
  } finally {
    if (requestKey) await voucherPickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function buildValidatedSourceAllocations(
  expectedAmountYuan: string
): Array<{ sourceBatchId: string; amountYuan: string }> {
  const lines: Array<{ sourceBatchId: string; amountYuan: string }> = [];
  for (const source of eligibleSources.value) {
    const raw = (allocationInputs[source.id] ?? "").trim();
    if (!raw) continue;
    let normalized: string | null = null;
    try {
      normalized = normalizeBusinessAmount(raw);
    } catch {
      normalized = null;
    }
    if (!normalized || normalized === "0.0000") {
      throw new Error(`资金来源批次「${source.sourceName || "待核对来源"}」分摊金额无效`);
    }
    const lineUnits = parseYuanToTenThousandths(normalized);
    const maxUnits = parseYuanToTenThousandths(source.amountYuan);
    if (lineUnits === null || maxUnits === null || lineUnits > maxUnits) {
      throw new Error(`资金来源批次「${source.sourceName || "待核对来源"}」分摊金额超过可用余额`);
    }
    lines.push({ sourceBatchId: source.id, amountYuan: normalized });
  }
  if (!lines.length || sumBusinessAmounts(lines.map((line) => line.amountYuan)) !== expectedAmountYuan) {
    throw new Error("核对后扣减余额时，资金来源批次分摊合计必须严格等于本次放款金额");
  }
  return lines;
}

async function submitDisbursement() {
  errorMessage.value = "";
  if (!selectedAccount.value) {
    errorMessage.value = "请选择有放款权限的系统资金账户";
    return;
  }
  const normalizedAmount = normalizedPositiveAmount.value;
  if (!normalizedAmount) {
    errorMessage.value = "请填写大于 0 的放款金额";
    return;
  }
  const amountUnits = parseYuanToTenThousandths(normalizedAmount);
  const remainingUnits = parseYuanToTenThousandths(props.loan.remainingToDisburseYuan);
  if (amountUnits !== null && remainingUnits !== null && amountUnits > remainingUnits) {
    errorMessage.value = `本次放款金额不得超过剩余可放款金额 ${formatLoanLedgerYuan(props.loan.remainingToDisburseYuan)}`;
    return;
  }
  if (!form.paidOn) {
    errorMessage.value = "请选择实际放款日期";
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    errorMessage.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.paymentMethod.trim()) {
    errorMessage.value = "请填写放款方式";
    return;
  }
  if (!form.evidenceReference.trim()) {
    errorMessage.value = "请填写放款核对依据（如银行回单号或签收单据号）";
    return;
  }

  const proxyError = validateDirectorProxyReason(form.directorProxyReason, isDirectorProxy.value);
  if (proxyError) {
    errorMessage.value = proxyError;
    return;
  }
  const shouldVoidRemaining =
    form.voidRemainingAfterPayment && remainingAfterDisburseYuan.value !== null;
  const trimmedVoidReason = form.voidRemainingReason.trim();
  if (shouldVoidRemaining && (trimmedVoidReason.length < 2 || trimmedVoidReason.length > 500)) {
    errorMessage.value = "勾选作废剩余未放款额度时，请填写作废原因（2-500字）";
    return;
  }
  if ((isDirectorProxy.value || shouldVoidRemaining) && !form.confirmationPassword.trim()) {
    errorMessage.value = shouldVoidRemaining
      ? "勾选作废剩余未放款额度必须输入本人当前登录密码二次确认"
      : "财务主管代出纳办理对公放款必须输入本人当前登录密码二次确认";
    return;
  }

  let bankFeeCents: string | undefined;
  try {
    bankFeeCents = parseOptionalBankFeeYuanToCentsString(
      form.bankFeeYuan,
      supportsAttachedBankFee.value
    );
  } catch (failure) {
    errorMessage.value = formatUnknownApiError(failure, "随单银行手续费金额无效");
    return;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }> | undefined;
  let autoAllocateSources = false;
  if (form.openingTreatment === "post_opening_deduct") {
    if (!manualSourceMode.value) {
      if (eligibleSources.value.length === 0) {
        errorMessage.value = "所选资金账户当前没有可直接扣减的可用资金来源批次，请核对账户余额";
        return;
      }
      autoAllocateSources = true;
    } else {
      try {
        sourceAllocations = buildValidatedSourceAllocations(normalizedAmount);
      } catch (failure) {
        errorMessage.value = formatUnknownApiError(failure, "请核对资金来源批次分摊");
        return;
      }
    }
  }

  const passwordToSubmit =
    isDirectorProxy.value || shouldVoidRemaining ? form.confirmationPassword : undefined;
  const directorProxyReason = normalizeDirectorProxyReason(
    form.directorProxyReason,
    isDirectorProxy.value
  );
  form.confirmationPassword = "";

  submitting.value = true;
  try {
    const response = await disburseOutboundLoanWithCapability(props.loan.id, {
      scopeKey: selectedAccount.value.scopeKey,
      openingTreatment: form.openingTreatment,
      ...(form.openingTreatment === "post_opening_deduct"
        ? { expectedRegistrationId: selectedAccount.value.currentRegistrationId }
        : {}),
      amountYuan: normalizedAmount,
      paidOn: form.paidOn,
      paymentMethod: form.paymentMethod.trim(),
      evidenceReference: form.evidenceReference.trim(),
      ...(voucherFile.value ? { voucherFileId: voucherFile.value.id } : {}),
      ...(form.note.trim() ? { note: form.note.trim() } : {}),
      ...(autoAllocateSources ? { autoAllocateSources: true } : sourceAllocations ? { sourceAllocations } : {}),
      ...(directorProxyReason ? { directorProxyReason } : {}),
      ...(passwordToSubmit ? { confirmationPassword: passwordToSubmit } : {}),
      ...(bankFeeCents ? { bankFeeCents } : {}),
      ...(shouldVoidRemaining
        ? { voidRemainingAfterPayment: true, voidRemainingReason: trimmedVoidReason }
        : {}),
      idempotencyKey: form.idempotencyKey
    });
    form.evidenceReference = "";
    form.note = "";
    form.bankFeeYuan = "";
    form.directorProxyReason = "";
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
    form.idempotencyKey = crypto.randomUUID();
    voucherFile.value = null;
    stagedVoucherFiles.value = [];
    voucherPickerScope.value = `outbound-loan-disbursement:${crypto.randomUUID()}`;
    for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
    emit("disbursed", response.loan);
  } catch (failure) {
    errorMessage.value = formatUnknownApiError(failure, "对外出借放款登记失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <t-card
    title="登记实际放款（支持分次与跨账户放款）"
    :bordered="true"
  >
    <div
      v-if="disbursableAccounts.length === 0"
      class="outbound-loan-disbursement__empty"
    >
      <t-alert
        theme="info"
        message="当前账号暂无可办理该笔对外出借放款的资金账户权限（对公户由出纳办理或财务主管代办，公共现金仅限在任公共现金保管人办理）。"
      />
    </div>

    <div
      v-else
      class="outbound-loan-disbursement"
    >
      <t-alert
        theme="info"
        :message="`本单已审批金额 ${formatLoanLedgerYuan(loan.amountYuan)}，已放款 ${formatLoanLedgerYuan(loan.disbursedYuan)}，剩余可放款 ${formatLoanLedgerYuan(loan.remainingToDisburseYuan)}。`"
      />

      <div class="outbound-loan-disbursement__grid">
        <div class="outbound-loan-disbursement__field">
          <label class="outbound-loan-disbursement__label">放款资金账户（必填）</label>
          <t-select
            v-model="form.scopeKey"
            :options="accountOptions"
            placeholder="请选择放款账户"
            :disabled="submitting"
          />
        </div>

        <div class="outbound-loan-disbursement__field">
          <label class="outbound-loan-disbursement__label">本次放款金额（元，必填）</label>
          <JgMoneyInput
            v-model="form.amountYuan"
            unit="yuan"
            :max-decimals="4"
            required
            placeholder="输入本次实际放款金额"
            :disabled="submitting"
            aria-label="本次放款金额（元）"
          />
        </div>

        <div class="outbound-loan-disbursement__field">
          <label class="outbound-loan-disbursement__label">实际放款日期（必填，不可晚于今日）</label>
          <t-date-picker
            v-model="form.paidOn"
            value-type="YYYY-MM-DD"
            :disabled="submitting"
          />
        </div>

        <div class="outbound-loan-disbursement__field">
          <label class="outbound-loan-disbursement__label">放款方式（必填）</label>
          <t-select
            v-model="form.paymentMethod"
            :options="paymentMethodOptions"
            creatable
            filterable
            :disabled="submitting"
          />
        </div>
      </div>

      <div
        v-if="selectedAccount"
        class="outbound-loan-disbursement__anchor"
      >
        <span>账户最近余额核对日：<strong class="jg-mono-code">{{ selectedAccount.asOfDate }}</strong></span>
        <span>当前可用登记余额：<strong class="jg-amount">{{ formatLedgerMoney(selectedAccount.balanceYuan) }}</strong></span>
      </div>

      <div class="outbound-loan-disbursement__field">
        <label class="outbound-loan-disbursement__label">余额口径（按核对基准日自动防错锁定）</label>
        <t-radio-group
          v-model="form.openingTreatment"
          :disabled="submitting"
        >
          <t-radio
            v-for="item in openingPolicy.openingTreatmentOptions.value"
            :key="item.value"
            :value="item.value"
            :disabled="item.disabled"
          >
            {{ item.label }}
          </t-radio>
        </t-radio-group>
        <p
          v-if="openingPolicy.postOpeningDisabledReason.value"
          class="outbound-loan-disbursement__hint"
        >
          {{ openingPolicy.postOpeningDisabledReason.value }}
        </p>
        <p
          v-if="openingPolicy.includedInOpeningDisabledReason.value"
          class="outbound-loan-disbursement__hint"
        >
          {{ openingPolicy.includedInOpeningDisabledReason.value }}
        </p>
      </div>

      <t-alert
        v-if="openingPolicy.sameDayReminder.value"
        theme="warning"
        :message="openingPolicy.sameDayReminder.value"
      />
      <t-alert
        v-if="openingPolicy.datePolicyError.value"
        theme="error"
        :message="openingPolicy.datePolicyError.value"
      />

      <FundSourceAutoPoolFieldset
        v-if="form.openingTreatment === 'post_opening_deduct' && selectedAccount"
        v-model:manual-mode="manualSourceMode"
        v-model:allocations="allocationsModel"
        :account-kind="selectedAccount.kind"
        :account-name="selectedAccount.name"
        :available-balance-yuan="selectedAccount.balanceYuan"
        :sources="autoPoolSources"
        unit="yuan"
        :disabled="submitting"
        :show-auto-fill-button="Boolean(targetAmountUnits && eligibleSources.length > 0)"
        @auto-fill="autoDistributeSources"
      >
        <template #manual-footer>
          <p class="outbound-loan-disbursement__hint">
            已分摊：<span class="jg-amount">{{ formatLedgerMoney(formatTenThousandthsToDecimal(totalAllocatedUnits)) }}</span>
            <template v-if="allocationRemainingUnits !== null">
              · 剩余待分摊：<span class="jg-amount">{{ formatLedgerMoney(formatTenThousandthsToDecimal(allocationRemainingUnits < 0n ? 0n : allocationRemainingUnits)) }}</span>
            </template>
          </p>
        </template>
      </FundSourceAutoPoolFieldset>

      <BankFeeOptionalField
        v-model="form.bankFeeYuan"
        :visible="supportsAttachedBankFee"
        :disabled="submitting"
      />

      <DirectorProxyPaymentField
        v-model="form.directorProxyReason"
        :visible="isDirectorProxy"
        :disabled="submitting"
      />

      <JgVoidRemainingAfterPayField
        v-if="remainingAfterDisburseYuan !== null"
        v-model:checked="form.voidRemainingAfterPayment"
        v-model:reason="form.voidRemainingReason"
        :remaining-after-pay-yuan-text="remainingAfterDisburseYuan"
        :disabled="submitting"
      />

      <div
        v-if="isDirectorProxy || (form.voidRemainingAfterPayment && remainingAfterDisburseYuan !== null)"
        class="outbound-loan-disbursement__field"
      >
        <label class="outbound-loan-disbursement__label">本人当前登录密码二次确认（{{ form.voidRemainingAfterPayment ? "作废剩余额度必填" : "财务主管代办必填" }}，绝不缓存在本地）</label>
        <t-input
          v-model="form.confirmationPassword"
          type="password"
          autocomplete="off"
          placeholder="请输入本人当前登录密码"
          :disabled="submitting"
        />
      </div>

      <div class="outbound-loan-disbursement__field">
        <label class="outbound-loan-disbursement__label">放款核对依据（必填）</label>
        <t-textarea
          v-model="form.evidenceReference"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="请填写银行电子回单号、现金收据号或打款流水核对信息"
          :disabled="submitting"
        />
      </div>

      <div class="outbound-loan-disbursement__field">
        <label class="outbound-loan-disbursement__label">放款回单凭证（选填，支持放款后补传）</label>
        <DurableFilePicker
          ref="voucherPickerRef"
          :model-value="stagedVoucherFiles"
          :owner="auth.user?.id || 'outbound-loan-disbursement'"
          :scope="voucherPickerScope"
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          :limit-bytes="20 * 1024 * 1024"
          :disabled="uploading || submitting"
          :run-mutation="runAttachmentMutation"
          @update:model-value="onVoucherFilesChange"
        />
        <div
          v-if="voucherFile"
          class="outbound-loan-disbursement__file-row"
        >
          <span>已上传：{{ voucherFile.originalName }}</span>
          <t-button
            variant="text"
            size="small"
            :disabled="submitting"
            @click="voucherFile = null; stagedVoucherFiles = []"
          >
            移除
          </t-button>
        </div>
      </div>

      <div class="outbound-loan-disbursement__field">
        <label class="outbound-loan-disbursement__label">放款备注（选填）</label>
        <t-textarea
          v-model="form.note"
          :autosize="{ minRows: 2, maxRows: 3 }"
          placeholder="可补充银行流水说明或分次放款安排"
          :disabled="submitting"
        />
      </div>

      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />

      <div class="outbound-loan-disbursement__actions">
        <t-button
          theme="primary"
          :loading="submitting"
          :disabled="uploading || Boolean(openingPolicy.datePolicyError.value)"
          @click="submitDisbursement"
        >
          {{ submitLabel }}
        </t-button>
      </div>
    </div>
  </t-card>
</template>

<style scoped>
.outbound-loan-disbursement {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-disbursement__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
}

.outbound-loan-disbursement__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.outbound-loan-disbursement__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-disbursement__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-disbursement__anchor {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-disbursement__allocations {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.outbound-loan-disbursement__allocations-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.outbound-loan-disbursement__source-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.outbound-loan-disbursement__source-row {
  display: grid;
  grid-template-columns: minmax(200px, 1fr) minmax(150px, 220px);
  gap: var(--jg-space-md);
  align-items: center;
}

.outbound-loan-disbursement__file-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.outbound-loan-disbursement__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .outbound-loan-disbursement__source-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
