<script lang="ts">
export type InvoiceSlotType = "vat_special" | "vat_general" | "none" | "";

export interface InvoiceSlotDraft {
  invoiceType: InvoiceSlotType;
  invoiceNumber: string;
  taxRatePercent: string;
  taxInclusiveAmountYuan: string;
  attachmentNote: string;
}

export interface VatRateOptionView {
  label: string;
  value: string;
}

export interface VatBreakdownResult {
  taxInclusiveCents: bigint;
  taxExclusiveCents: bigint;
  taxAmountCents: bigint;
  taxRatePercent: string;
  taxInclusiveFormatted: string;
  taxExclusiveFormatted: string;
  taxAmountFormatted: string;
}

export const DEFAULT_VAT_RATE_OPTIONS: ReadonlyArray<VatRateOptionView> = [
  { label: "13%（货物/设备等）", value: "13" },
  { label: "9%（工程服务/运输等）", value: "9" },
  { label: "6%（现代服务/咨询等）", value: "6" },
  { label: "3%（小规模/简易计税）", value: "3" },
  { label: "1%（小规模减按优惠）", value: "1" },
  { label: "0%（免税/零税率）", value: "0" }
];

export const INVOICE_AGREEMENT_KEYWORD_PATTERN = /专票|增值税|发票/u;
const INVOICE_AGREEMENT_NEGATION_PATTERN =
  /(?:暂?(?:无需|无须|不需|不需要|不用|不必|不要求)|暂不|无法|不开具?|不出具?|不提供|不含|不附|不带|免开具?|免提供|免|无)(?:\s{0,2}(?:开具|提供|出具|要求|开|具|附|带|含|收))?(?:\s{0,2}(?:任何|本笔|本次))?(?:\s{0,2}\d+(?:\.\d+)?%?)?(?:\s{0,2}(?:增值税|专用|普通|电子|纸质|数电)){0,4}\s{0,2}(?:专票|普票|增值税|发票|票据|票)(?!\s*(?:不付|不予))/gu;
export const UNSTRUCTURED_INVOICE_REQUIREMENT_LABEL =
  "未单独登记结构化要求（请以付款约定原文为准）";

function hasPositiveInvoiceAgreementKeyword(agreement: string): boolean {
  if (!INVOICE_AGREEMENT_KEYWORD_PATTERN.test(agreement)) {
    return false;
  }
  const withoutNegations = agreement.replace(INVOICE_AGREEMENT_NEGATION_PATTERN, "");
  return INVOICE_AGREEMENT_KEYWORD_PATTERN.test(withoutNegations);
}

export function normalizeTaxRateValue(raw: string | number | null | undefined): string {
  const text = String(raw ?? "").trim().replace(/%$/u, "");
  if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) return "";
  const [whole, frac = ""] = text.split(".");
  const normalizedWhole = whole.replace(/^0+(?=\d)/u, "");
  const normalizedFrac = frac.replace(/0+$/u, "");
  return normalizedFrac ? `${normalizedWhole}.${normalizedFrac}` : normalizedWhole;
}

function roundHalfUpDivide(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return negative && rounded !== 0n ? -rounded : rounded;
}

export function calculateVatBreakdown(
  taxInclusiveAmountYuan: string,
  taxRatePercent: string
): VatBreakdownResult | null {
  const units10k = parseYuanToTenThousandthsBigInt(taxInclusiveAmountYuan);
  if (units10k === null || units10k <= 0n) return null;
  const normalizedRate = normalizeTaxRateValue(taxRatePercent);
  if (!normalizedRate) return null;
  const [rateWhole, rateFrac = ""] = normalizedRate.split(".");
  const rateBps = BigInt(rateWhole) * 100n + BigInt(rateFrac.padEnd(2, "0"));
  if (rateBps < 0n || rateBps > 10_000n) return null;

  const taxInclusiveCents = roundHalfUpDivide(units10k, 100n);
  const taxExclusiveCents =
    rateBps === 0n
      ? taxInclusiveCents
      : roundHalfUpDivide(taxInclusiveCents * 10_000n, 10_000n + rateBps);
  const taxAmountCents = taxInclusiveCents - taxExclusiveCents;

  return {
    taxInclusiveCents,
    taxExclusiveCents,
    taxAmountCents,
    taxRatePercent: normalizedRate,
    taxInclusiveFormatted: formatCentsDisplay(taxInclusiveCents.toString()),
    taxExclusiveFormatted: formatCentsDisplay(taxExclusiveCents.toString()),
    taxAmountFormatted: formatCentsDisplay(taxAmountCents.toString())
  };
}

export function hasInvoiceAgreementConflict(
  rawRequirement: boolean | string | null | undefined,
  paymentAgreementText: string | null | undefined
): boolean {
  const agreement = (paymentAgreementText ?? "").trim();
  if (!agreement || !hasPositiveInvoiceAgreementKeyword(agreement)) {
    return false;
  }
  if (rawRequirement === false) return true;
  if (typeof rawRequirement === "string") {
    const trimmed = rawRequirement.trim();
    return trimmed === "" || trimmed === "不要求发票" || trimmed === "无发票要求";
  }
  return rawRequirement === null || rawRequirement === undefined;
}

export function resolveInvoiceRequirementLabel(
  rawRequirement: boolean | string | null | undefined,
  paymentAgreementText: string | null | undefined
): { label: string; hasConflict: boolean } {
  const conflict = hasInvoiceAgreementConflict(rawRequirement, paymentAgreementText);
  if (conflict) {
    return {
      label: UNSTRUCTURED_INVOICE_REQUIREMENT_LABEL,
      hasConflict: true
    };
  }
  if (typeof rawRequirement === "boolean") {
    return {
      label: rawRequirement ? "需提供发票" : "不要求发票",
      hasConflict: false
    };
  }
  const text = (rawRequirement ?? "").trim();
  return {
    label: text,
    hasConflict: false
  };
}

export function mergeVatRateOptions(
  apiRows: ReadonlyArray<{ rateValue?: string | number; label?: string; enabled?: boolean; sortOrder?: number }>
): VatRateOptionView[] {
  const sorted = [...apiRows]
    .filter((row) => row && row.enabled !== false)
    .sort((left, right) => (left.sortOrder ?? 999) - (right.sortOrder ?? 999));
  const merged: VatRateOptionView[] = [];
  const seen = new Set<string>();
  for (const row of sorted) {
    const normalized = normalizeTaxRateValue(row.rateValue);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const labelText = (row.label ?? "").trim();
    merged.push({
      value: normalized,
      label: labelText && labelText.includes("%")
        ? labelText
        : labelText
          ? `${normalized}%（${labelText}）`
          : `${normalized}%`
    });
  }
  if (!merged.length) {
    return [...DEFAULT_VAT_RATE_OPTIONS];
  }
  for (const fallback of DEFAULT_VAT_RATE_OPTIONS) {
    if (!seen.has(fallback.value)) {
      merged.push(fallback);
    }
  }
  return merged;
}

export function createEmptyInvoiceSlotDraft(): InvoiceSlotDraft {
  return {
    invoiceType: "",
    invoiceNumber: "",
    taxRatePercent: "",
    taxInclusiveAmountYuan: "",
    attachmentNote: ""
  };
}

export function formatInvoiceSlotSummary(draft: InvoiceSlotDraft): string {
  const typeLabels: Record<InvoiceSlotType, string> = {
    vat_special: "增值税专用发票",
    vat_general: "增值税普通发票",
    none: "暂无需发票",
    "": ""
  };
  const invoiceNumber = draft.invoiceNumber.trim();
  const taxInclusiveAmount = draft.taxInclusiveAmountYuan.trim();
  const attachmentNote = draft.attachmentNote.trim();
  const hasPrimaryInput = Boolean(
    (draft.invoiceType && typeLabels[draft.invoiceType]) ||
      invoiceNumber ||
      taxInclusiveAmount ||
      attachmentNote
  );
  if (!hasPrimaryInput) {
    return "";
  }
  const parts: string[] = [];
  if (draft.invoiceType && typeLabels[draft.invoiceType]) {
    parts.push(`票种：${typeLabels[draft.invoiceType]}`);
  }
  if (invoiceNumber) {
    parts.push(`发票号：${invoiceNumber}`);
  }
  const breakdown =
    draft.invoiceType === "none"
      ? null
      : calculateVatBreakdown(taxInclusiveAmount, draft.taxRatePercent);
  if (breakdown) {
    parts.push(
      `税率 ${breakdown.taxRatePercent}% · 不含税 ${breakdown.taxExclusiveFormatted} · 税额 ${breakdown.taxAmountFormatted} · 含税 ${breakdown.taxInclusiveFormatted}`
    );
  } else if (draft.invoiceType !== "none") {
    if (draft.taxRatePercent.trim()) {
      const normalizedRate = normalizeTaxRateValue(draft.taxRatePercent);
      if (normalizedRate) {
        parts.push(`税率 ${normalizedRate}%`);
      }
    }
    if (taxInclusiveAmount) {
      parts.push(`含税金额：${taxInclusiveAmount}元`);
    }
  }
  if (attachmentNote) {
    parts.push(`票据备注：${attachmentNote}`);
  }
  return parts.join("；");
}

import { formatCentsDisplay } from "../lib/money";
import { parseYuanToTenThousandthsBigInt } from "../lib/rmb-uppercase";
</script>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { apiFetch } from "../api/api-fetch";
import { formatUnknownApiError } from "../api/error-message";
import { formatMoneyInputRmbHint } from "../lib/rmb-uppercase";

const props = withDefaults(
  defineProps<{
    modelValue?: InvoiceSlotDraft;
    referenceAmountYuan?: string;
    paymentAgreementText?: string | null;
    structuredRequiresInvoice?: boolean | null;
    defaultExpanded?: boolean;
    disabled?: boolean;
    readonly?: boolean;
    title?: string;
  }>(),
  {
    modelValue: undefined,
    referenceAmountYuan: "",
    paymentAgreementText: null,
    structuredRequiresInvoice: null,
    defaultExpanded: false,
    disabled: false,
    readonly: false,
    title: "发票信息与附件（选填）"
  }
);

const emit = defineEmits<{
  "update:modelValue": [value: InvoiceSlotDraft];
}>();

const expanded = ref(props.defaultExpanded);
const rateOptions = ref<VatRateOptionView[]>([...DEFAULT_VAT_RATE_OPTIONS]);
const ratesLoading = ref(false);
const ratesLoaded = ref(false);
const ratesLoadNotice = ref("");

const localDraft = reactive<InvoiceSlotDraft>(
  props.modelValue ? { ...props.modelValue } : createEmptyInvoiceSlotDraft()
);

watch(
  () => props.modelValue,
  (next) => {
    if (!next) return;
    if (next.invoiceType !== localDraft.invoiceType) localDraft.invoiceType = next.invoiceType;
    if (next.invoiceNumber !== localDraft.invoiceNumber) localDraft.invoiceNumber = next.invoiceNumber;
    if (next.taxRatePercent !== localDraft.taxRatePercent) localDraft.taxRatePercent = next.taxRatePercent;
    if (next.taxInclusiveAmountYuan !== localDraft.taxInclusiveAmountYuan) {
      localDraft.taxInclusiveAmountYuan = next.taxInclusiveAmountYuan;
    }
    if (next.attachmentNote !== localDraft.attachmentNote) localDraft.attachmentNote = next.attachmentNote;
  },
  { deep: true }
);

function emitDraft() {
  emit("update:modelValue", { ...localDraft });
}

const invoiceTypeOptions = [
  { label: "增值税专用发票", value: "vat_special" },
  { label: "增值税普通发票", value: "vat_general" },
  { label: "暂无需发票", value: "none" }
];

const conflictInfo = computed(() =>
  resolveInvoiceRequirementLabel(props.structuredRequiresInvoice, props.paymentAgreementText)
);

const effectiveAmountYuan = computed(() =>
  localDraft.taxInclusiveAmountYuan.trim() || props.referenceAmountYuan.trim()
);

const vatBreakdown = computed(() =>
  localDraft.invoiceType === "none"
    ? null
    : calculateVatBreakdown(effectiveAmountYuan.value, localDraft.taxRatePercent)
);

const rmbHint = computed(() => formatMoneyInputRmbHint(localDraft.taxInclusiveAmountYuan));

const filledSummary = computed(() => formatInvoiceSlotSummary(localDraft));

const canSyncReferenceAmount = computed(() => {
  const refAmount = props.referenceAmountYuan.trim();
  if (!refAmount || props.disabled || props.readonly) return false;
  return refAmount !== localDraft.taxInclusiveAmountYuan.trim();
});

function syncReferenceAmount() {
  if (!canSyncReferenceAmount.value) return;
  localDraft.taxInclusiveAmountYuan = props.referenceAmountYuan.trim();
  emitDraft();
}

async function loadVatRateOptions() {
  if (ratesLoaded.value || ratesLoading.value) return;
  ratesLoading.value = true;
  ratesLoadNotice.value = "";
  try {
    const response = await apiFetch("/vat-rate-options");
    if (!response.ok) {
      ratesLoadNotice.value = "暂未读取到自定义税率字典，已启用常用法定税率。";
      rateOptions.value = [...DEFAULT_VAT_RATE_OPTIONS];
      return;
    }
    const payload = (await response.json()) as unknown;
    if (Array.isArray(payload) && payload.length > 0) {
      rateOptions.value = mergeVatRateOptions(payload);
    } else {
      rateOptions.value = [...DEFAULT_VAT_RATE_OPTIONS];
    }
    ratesLoaded.value = true;
  } catch (failure) {
    ratesLoadNotice.value = formatUnknownApiError(failure, "已启用常用法定税率");
    rateOptions.value = [...DEFAULT_VAT_RATE_OPTIONS];
  } finally {
    ratesLoading.value = false;
  }
}

function toggleExpanded() {
  expanded.value = !expanded.value;
  if (expanded.value) {
    void loadVatRateOptions();
  }
}

onMounted(() => {
  if (expanded.value) {
    void loadVatRateOptions();
  }
});
</script>

<template>
  <section
    class="jg-invoice-slot"
    aria-label="发票信息与附件"
  >
    <div class="jg-invoice-slot__header">
      <div class="jg-invoice-slot__title-group">
        <strong>{{ title }}</strong>
        <t-tag
          size="small"
          variant="light"
          :theme="conflictInfo.hasConflict ? 'warning' : filledSummary ? 'primary' : 'default'"
        >
          {{ conflictInfo.hasConflict ? '待核对发票约定' : filledSummary ? '已填辅助信息' : '可选 · 不阻塞流程' }}
        </t-tag>
      </div>
      <t-button
        size="small"
        variant="text"
        theme="primary"
        :aria-expanded="expanded"
        @click="toggleExpanded"
      >
        {{ expanded ? '收起' : '展开填写 / 演算税额' }}
      </t-button>
    </div>

    <t-alert
      v-if="conflictInfo.hasConflict"
      class="jg-invoice-slot__alert"
      theme="warning"
      :message="`检测到付款约定原文包含发票要求，但结构化字段未开启：${conflictInfo.label}。`"
    />

    <p
      v-if="!expanded && filledSummary"
      class="jg-invoice-slot__preview"
    >
      {{ filledSummary }}
    </p>

    <div
      v-if="expanded"
      class="jg-invoice-slot__body"
    >
      <p class="jg-invoice-slot__hint">
        用于轻量登记发票号码、实时换算不含税金额与税额，并备注票据凭证说明；不填不影响当前保存或审批提交。
      </p>

      <div class="jg-invoice-slot__grid">
        <label class="jg-invoice-slot__field">
          <span>发票类型</span>
          <t-select
            v-model="localDraft.invoiceType"
            clearable
            :disabled="disabled || readonly"
            placeholder="请选择发票类型"
            :options="invoiceTypeOptions"
            @change="emitDraft"
          />
        </label>

        <label class="jg-invoice-slot__field">
          <span>发票号码</span>
          <t-input
            v-model="localDraft.invoiceNumber"
            :disabled="disabled || readonly"
            placeholder="例如：24442000000123456789（多张可逗号分隔）"
            @change="emitDraft"
          />
        </label>

        <label class="jg-invoice-slot__field">
          <span>税率</span>
          <t-select
            v-model="localDraft.taxRatePercent"
            clearable
            :loading="ratesLoading"
            :disabled="disabled || readonly || localDraft.invoiceType === 'none'"
            :options="rateOptions"
            placeholder="请选择税率"
            @change="emitDraft"
          />
        </label>

        <div class="jg-invoice-slot__field">
          <div class="jg-invoice-slot__label-row">
            <span>含税金额（元）</span>
            <t-button
              v-if="canSyncReferenceAmount"
              size="small"
              variant="text"
              theme="primary"
              @click="syncReferenceAmount"
            >
              带入本单金额
            </t-button>
          </div>
          <t-input
            v-model="localDraft.taxInclusiveAmountYuan"
            :disabled="disabled || readonly || localDraft.invoiceType === 'none'"
            inputmode="decimal"
            :tips="rmbHint"
            :placeholder="referenceAmountYuan.trim() ? `留空则按本单 ${referenceAmountYuan.trim()} 元试算` : '请输入含税金额'"
            @change="emitDraft"
          />
        </div>
      </div>

      <p
        v-if="ratesLoadNotice"
        class="jg-invoice-slot__meta"
      >
        {{ ratesLoadNotice }}
        <t-button
          v-if="!ratesLoaded"
          size="small"
          variant="text"
          theme="primary"
          :disabled="ratesLoading"
          @click="loadVatRateOptions"
        >
          重试
        </t-button>
      </p>

      <div
        v-if="vatBreakdown"
        class="jg-invoice-slot__calc"
        aria-label="税额实时演算"
      >
        <div>
          <span>不含税金额</span>
          <strong>{{ vatBreakdown.taxExclusiveFormatted }}</strong>
        </div>
        <div>
          <span>税额（{{ vatBreakdown.taxRatePercent }}%）</span>
          <strong>{{ vatBreakdown.taxAmountFormatted }}</strong>
        </div>
        <div>
          <span>含税合计</span>
          <strong>{{ vatBreakdown.taxInclusiveFormatted }}</strong>
        </div>
      </div>

      <label class="jg-invoice-slot__field">
        <span>发票凭证附件说明 / 电子票据备注</span>
        <t-textarea
          v-model="localDraft.attachmentNote"
          :disabled="disabled || readonly"
          :maxlength="500"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="例如：数电专票原件已随本单附件上传，或注明预计补票日期"
          @change="emitDraft"
        />
      </label>
    </div>
  </section>
</template>

<style scoped>
.jg-invoice-slot {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  min-width: 0;
}

.jg-invoice-slot__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-invoice-slot__title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.jg-invoice-slot__alert {
  margin-top: var(--jg-space-xs);
}

.jg-invoice-slot__preview,
.jg-invoice-slot__hint,
.jg-invoice-slot__meta {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-invoice-slot__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-invoice-slot__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.jg-invoice-slot__field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-invoice-slot__field > span,
.jg-invoice-slot__label-row > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.jg-invoice-slot__label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.jg-invoice-slot__calc {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.jg-invoice-slot__calc > div {
  display: grid;
  gap: var(--jg-space-xs);
}

.jg-invoice-slot__calc span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-invoice-slot__calc strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 767px) {
  .jg-invoice-slot__grid,
  .jg-invoice-slot__calc {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
