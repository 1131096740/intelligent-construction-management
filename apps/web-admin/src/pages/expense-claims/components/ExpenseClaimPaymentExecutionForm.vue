<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import type { FundAccount } from "../../../api/fund-account.api";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";
import BankFeeOptionalField from "../../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../../components/DirectorProxyPaymentField.vue";
import FundSourceAutoPoolFieldset from "../../../components/FundSourceAutoPoolFieldset.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import OperationalPaymentOpeningFieldset from "../../../components/OperationalPaymentOpeningFieldset.vue";
import { centsTextToYuanText } from "../../../lib/money";
import { resolveExpensePayeeDisplay } from "../../../lib/expense-payee-display";
import type { OperationalPaymentOpeningTreatment } from "../../../lib/operational-payment-opening";

const props = withDefaults(defineProps<{
  detail: ExpenseClaimDetailReadModel;
  amountCents: string;
  paidAt: string;
  paymentMethod: string;
  note: string;
  voucherFiles: UploadFile[];
  fundingScopeKey: string;
  fundingOpeningTreatment: OperationalPaymentOpeningTreatment;
  fundingOpeningReason: string;
  fundingOpeningEvidence: string;
  fundingAllocations: Record<string, string>;
  manualSourceMode?: boolean;
  isCrossCompanyProxy?: boolean;
  cashCostAllocations: Record<string, string>;
  frozenPayment: boolean;
  actionError: string;
  directorProxyReason?: string;
  isDirectorProxy?: boolean;
  bankFeeYuan?: string;
  remainingHint?: string;
  amountLabel?: string;
  voucherRequired?: boolean;
  voucherTips?: string;
  payerAccounts: FundAccount[];
  payer?: FundAccount;
  fundingSources: FundAccount["sources"];
  fundingLoading: boolean;
  fundingError: string;
  emptyFundingAccountsHint: string;
  formatPaymentMethodLabel: (value: string | null | undefined) => string;
  formatPayerAccountOptionLabel: (account: FundAccount) => string;
  fundingSourceLabel: (source: FundAccount["sources"][number]) => string;
}>(), {
  remainingHint: "",
  manualSourceMode: false,
  isCrossCompanyProxy: false,
  directorProxyReason: "",
  isDirectorProxy: false,
  bankFeeYuan: "",
  amountLabel: "本次实际付款金额（元）",
  voucherRequired: true,
  voucherTips: `付款凭证：${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptText}`,
  payer: undefined
});

const emit = defineEmits<{
  "update:amountCents": [value: string];
  "update:paidAt": [value: string];
  "update:paymentMethod": [value: string];
  "update:note": [value: string];
  "update:voucherFiles": [value: UploadFile[]];
  "update:fundingScopeKey": [value: string];
  "update:fundingOpeningTreatment": [value: OperationalPaymentOpeningTreatment];
  "update:fundingOpeningReason": [value: string];
  "update:fundingOpeningEvidence": [value: string];
  "update:fundingAllocations": [value: Record<string, string>];
  "update:manualSourceMode": [value: boolean];
  "update:cashCostAllocations": [value: string extends never ? never : Record<string, string>];
  "update:directorProxyReason": [value: string];
  "update:bankFeeYuan": [value: string];
  "clear-action-error": [];
  "copy-bank-account": [accountNumber: string | null | undefined];
}>();

const amountCentsModel = computed({
  get: () => props.amountCents,
  set: (value: string) => emit("update:amountCents", value)
});

const paidAtModel = computed({
  get: () => props.paidAt,
  set: (value: string) => emit("update:paidAt", value)
});

const paymentMethodModel = computed({
  get: () => props.paymentMethod,
  set: (value: string) => emit("update:paymentMethod", value)
});

const noteModel = computed({
  get: () => props.note,
  set: (value: string) => emit("update:note", value)
});

const voucherUploaderItems = ref<JgUploaderFileItem[]>([]);

watch(
  () => props.voucherFiles,
  (nextFiles) => {
    const rawFiles = nextFiles
      .map((entry) => entry.raw)
      .filter((raw): raw is File => raw instanceof File);
    if (rawFiles.length === 0) {
      if (voucherUploaderItems.value.length > 0) {
        voucherUploaderItems.value = [];
      }
      return;
    }
    const alreadySynced =
      rawFiles.length === voucherUploaderItems.value.length &&
      rawFiles.every((file, idx) => voucherUploaderItems.value[idx]?.localFile === file);
    if (alreadySynced) return;
    voucherUploaderItems.value = rawFiles.map((file, idx) => ({
      id: `expense-payment-voucher-${idx}-${file.name}-${file.size}`,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size,
      localFile: file,
      uploadState: "pending"
    }));
  },
  { immediate: true }
);

function onVoucherUploaderChange(items: JgUploaderFileItem[]) {
  voucherUploaderItems.value = items;
  emit(
    "update:voucherFiles",
    items
      .filter((item): item is JgUploaderFileItem & { localFile: File } => item.localFile instanceof File)
      .map((item) => ({
        name: item.fileName,
        size: item.sizeBytes ?? item.localFile.size,
        raw: item.localFile
      }))
  );
}

const fundingScopeKeyModel = computed({
  get: () => props.fundingScopeKey,
  set: (value: string) => emit("update:fundingScopeKey", value)
});

const fundingOpeningTreatmentModel = computed({
  get: () => props.fundingOpeningTreatment,
  set: (value: OperationalPaymentOpeningTreatment) => emit("update:fundingOpeningTreatment", value)
});

const fundingOpeningReasonModel = computed({
  get: () => props.fundingOpeningReason,
  set: (value: string) => emit("update:fundingOpeningReason", value)
});

const fundingOpeningEvidenceModel = computed({
  get: () => props.fundingOpeningEvidence,
  set: (value: string) => emit("update:fundingOpeningEvidence", value)
});

const directorProxyReasonModel = computed({
  get: () => props.directorProxyReason,
  set: (value: string) => emit("update:directorProxyReason", value)
});

const bankFeeYuanModel = computed({
  get: () => props.bankFeeYuan,
  set: (value: string) => emit("update:bankFeeYuan", value)
});

const resolvedPayeeName = computed(() => resolveExpensePayeeDisplay(props.detail));

const hasPayeeStrip = computed(() => Boolean(
  props.detail.payeeNameSnapshot ||
  props.detail.payeeAccountNameSnapshot ||
  props.detail.payeeBankNameSnapshot ||
  props.detail.payeeBankAccountSnapshot ||
  props.detail.applicantNameSnapshot
));

const payerAccountOptions = computed(() =>
  props.payerAccounts.map((account) => ({
    value: account.scopeKey,
    label: props.formatPayerAccountOptionLabel(account)
  }))
);

const manualSourceModeModel = computed({
  get: () => props.manualSourceMode,
  set: (value: boolean) => emit("update:manualSourceMode", value)
});

const fundingAllocationsModel = computed({
  get: () => props.fundingAllocations,
  set: (value: Record<string, string>) => emit("update:fundingAllocations", value)
});

const autoPoolSources = computed(() =>
  props.fundingSources
    .filter((source): source is FundAccount["sources"][number] & { id: string } => Boolean(source.id))
    .map((source) => ({
      id: source.id,
      label: props.fundingSourceLabel(source),
      amountYuan: source.amountYuan ?? "0.00"
    }))
);

function updateCashCostAllocation(costImpactId: string, value: string) {
  emit("update:cashCostAllocations", {
    ...props.cashCostAllocations,
    [costImpactId]: value
  });
}
</script>

<template>
  <t-form
    label-align="top"
    :colon="false"
    class="expense-payment-execution-form"
  >
    <t-alert
      v-if="actionError"
      theme="error"
      :message="actionError"
      close
      @close="emit('clear-action-error')"
    />
    <t-alert
      v-if="remainingHint"
      theme="warning"
      :message="remainingHint"
    />
    <t-alert
      v-if="frozenPayment"
      theme="warning"
      message="原款项尚未确认。请核对后使用原付款凭证继续，不会重新上传或另起一笔。"
    />
    <div
      v-if="hasPayeeStrip"
      class="expense-payment-execution-form__payee-strip"
    >
      <dl class="expense-payment-execution-form__meta-list">
        <div>
          <dt>收款方式</dt>
          <dd>{{ formatPaymentMethodLabel(detail.paymentMethod) }}</dd>
        </div>
        <div>
          <dt>收款对象</dt>
          <dd>{{ resolvedPayeeName }}</dd>
        </div>
        <div v-if="detail.payeeAccountNameSnapshot">
          <dt>收款户名</dt>
          <dd>{{ detail.payeeAccountNameSnapshot }}</dd>
        </div>
        <div v-if="detail.payeeBankNameSnapshot">
          <dt>开户行</dt>
          <dd>{{ detail.payeeBankNameSnapshot }}</dd>
        </div>
        <div v-if="detail.payeeBankAccountSnapshot">
          <dt>收款银行账号</dt>
          <dd class="expense-payment-execution-form__bank-row">
            <span class="jg-mono-code">{{ detail.payeeBankAccountSnapshot }}</span>
            <t-button
              size="small"
              theme="primary"
              variant="text"
              @click="emit('copy-bank-account', detail.payeeBankAccountSnapshot)"
            >
              复制账号
            </t-button>
          </dd>
        </div>
      </dl>
    </div>

    <div class="expense-payment-execution-form__fields">
      <t-form-item
        :label="amountLabel"
        required-mark
      >
        <JgMoneyInput
          v-model="amountCentsModel"
          unit="cents"
          align="right"
          :disabled="frozenPayment"
          placeholder="例如 1250"
        />
      </t-form-item>
      <t-form-item
        label="付款日期"
        required-mark
      >
        <t-date-picker
          v-model="paidAtModel"
          value-type="YYYY-MM-DD"
          format="YYYY-MM-DD"
          :disabled="frozenPayment"
          placeholder="YYYY-MM-DD"
        />
      </t-form-item>
      <t-form-item
        label="付款方式"
        required-mark
      >
        <t-input
          v-model="paymentMethodModel"
          :disabled="frozenPayment"
          placeholder="例如：银行转账"
        />
      </t-form-item>
    </div>

    <div
      v-if="!frozenPayment"
      class="expense-payment-execution-form__section"
    >
      <t-alert
        v-if="fundingError"
        theme="error"
        :message="fundingError"
      />
      <div class="expense-payment-execution-form__form-row jg-form-grid--2">
        <t-form-item
          label="实际付款账户"
          required-mark
        >
          <t-select
            v-model="fundingScopeKeyModel"
            :loading="fundingLoading"
            :options="payerAccountOptions"
            placeholder="请选择实际付款的已登记账户"
            aria-label="实际付款账户"
          />
        </t-form-item>
      </div>
      <FundSourceAutoPoolFieldset
        v-if="payer && fundingOpeningTreatment === 'not_included'"
        v-model:manual-mode="manualSourceModeModel"
        v-model:allocations="fundingAllocationsModel"
        :account-kind="payer.kind"
        :account-name="payer.name"
        :available-balance-yuan="payer.balanceYuan"
        :sources="autoPoolSources"
        unit="cents"
        :is-cross-company-proxy="isCrossCompanyProxy"
        :disabled="frozenPayment"
      />
      <OperationalPaymentOpeningFieldset
        v-if="payer"
        v-model:opening-treatment="fundingOpeningTreatmentModel"
        v-model:opening-reason="fundingOpeningReasonModel"
        v-model:opening-evidence="fundingOpeningEvidenceModel"
        :as-of-date="payer.asOfDate"
        :balance-yuan="payer.balanceYuan"
        :paid-at="paidAt"
        :has-eligible-sources="fundingSources.length > 0"
        action-label="付款"
      />
      <t-alert
        v-if="!fundingLoading && !fundingError && !payerAccounts.length"
        theme="warning"
        :message="emptyFundingAccountsHint"
      />
      <template v-if="payer?.kind === 'public_cash' && fundingOpeningTreatment === 'not_included' && detail.cashCostAllocationOptions?.length">
        <p class="expense-payment-execution-form__muted-note">
          可填写本次实际支付对应的原费用，有待核对的金额可以留空。
        </p>
        <div class="expense-payment-execution-form__form-row jg-form-grid--2">
          <t-form-item
            v-for="line in detail.cashCostAllocationOptions"
            :key="line.costImpactId"
            :label="`${line.lineNumber ? `第 ${line.lineNumber} 行 · ` : ''}${line.description || '原确认费用'} · 可分摊 ¥${centsTextToYuanText(line.availableAmountCents)}`"
          >
            <JgMoneyInput
              :model-value="cashCostAllocations[line.costImpactId] ?? ''"
              unit="cents"
              align="right"
              @update:model-value="updateCashCostAllocation(line.costImpactId, $event)"
            />
          </t-form-item>
        </div>
      </template>
    </div>

    <DirectorProxyPaymentField
      v-model="directorProxyReasonModel"
      :visible="isDirectorProxy && !frozenPayment"
      :disabled="frozenPayment"
    />

    <BankFeeOptionalField
      v-model="bankFeeYuanModel"
      :visible="payer?.kind === 'company' && !frozenPayment"
      :disabled="frozenPayment"
    />

    <div class="expense-payment-execution-form__section expense-payment-execution-form__form-row jg-form-grid--2">
      <t-form-item
        v-if="!frozenPayment"
        label="付款凭证"
        :required-mark="voucherRequired"
      >
        <div class="expense-payment-execution-form__upload-well">
          <JgFileUploader
            :model-value="voucherUploaderItems"
            variant="compact"
            :max="1"
            :defer-upload="true"
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :disabled="frozenPayment"
            select-button-text="选择或拖入付款凭证"
            :hint="voucherTips"
            preview-reason="核对费用实付凭证"
            download-reason="下载费用实付凭证"
            @update:model-value="onVoucherUploaderChange"
          />
        </div>
      </t-form-item>
      <div class="expense-payment-execution-form__confirm-column">
        <t-form-item label="备注（可选）">
          <t-textarea
            v-model="noteModel"
            :disabled="frozenPayment"
            placeholder="可补充转账说明或回单编号"
          />
        </t-form-item>
        <p class="expense-payment-execution-form__muted-note">
          点击确认登记后将弹出资金核对卡，需输入当前登录密码完成实付写入。
        </p>
      </div>
    </div>
  </t-form>
</template>

<style scoped>
.expense-payment-execution-form {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.expense-payment-execution-form :deep(.t-form__item) {
  margin-bottom: 0;
}

.expense-payment-execution-form :deep(.t-form__label) {
  padding-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.expense-payment-execution-form :deep(.t-select),
.expense-payment-execution-form :deep(.t-date-picker),
.expense-payment-execution-form :deep(.t-input__wrap) {
  width: 100%;
  min-width: 0;
}

.expense-payment-execution-form__payee-strip {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-payment-execution-form__meta-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md) var(--jg-space-xl);
  margin: 0;
  min-width: 0;
}

.expense-payment-execution-form__meta-list > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-payment-execution-form__meta-list dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-payment-execution-form__meta-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.expense-payment-execution-form__bank-row {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-payment-execution-form__fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-md);
}

.expense-payment-execution-form__section {
  display: grid;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.expense-payment-execution-form__form-row {
  align-items: start;
}

.expense-payment-execution-form__upload-well {
  width: 100%;
  box-sizing: border-box;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.expense-payment-execution-form__confirm-column {
  display: grid;
  gap: var(--jg-space-md);
  align-content: start;
  min-width: 0;
}

.expense-payment-execution-form__muted-note {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
</style>
