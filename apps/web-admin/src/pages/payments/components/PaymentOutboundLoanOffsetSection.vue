<template>
  <section
    class="offset-section"
    aria-label="同时抵扣对外出借借款"
  >
    <header class="offset-section__header">
      <div class="offset-section__title-group">
        <t-switch
          :value="enabled"
          :disabled="disabled || loading || !hasCandidates"
          aria-label="同时抵扣对外出借借款"
          @change="onToggle"
        />
        <div>
          <h4>同时抵扣对外出借借款（选填）</h4>
          <p v-if="loading">
            正在读取可抵扣的对外出借借款人列表…
          </p>
          <p v-else-if="loadError">
            {{ loadError }}
          </p>
          <p v-else-if="!hasCandidates">
            当前暂无净待还本金大于 0 的可抵扣对外出借借款人。
          </p>
          <p v-else-if="primarySameParty">
            已优先匹配合同签约方同名借款人：<strong>{{ primarySameParty.borrowerName }}</strong>（净待还 ¥{{ centsTextToYuanText(primarySameParty.maxOffsetCents) }}）
          </p>
          <p v-else>
            未检测到合同签约方同名借款，如需关联抵扣其他借款人请展开选择。
          </p>
        </div>
      </div>
      <t-tag
        v-if="primarySameParty"
        theme="success"
        variant="light"
        size="small"
      >
        同名可抵 ¥{{ centsTextToYuanText(primarySameParty.maxOffsetCents) }}
      </t-tag>
    </header>

    <div
      v-if="enabled && options"
      class="offset-section__body"
    >
      <div
        v-if="options.samePartyMatches.length"
        class="offset-section__same-party-banner"
        aria-label="合同签约方同名借款推荐"
      >
        <div class="offset-section__banner-meta">
          <t-tag
            theme="success"
            variant="light"
            size="small"
          >
            合同签约方同名推荐
          </t-tag>
          <span
            v-for="match in options.samePartyMatches"
            :key="match.counterpartyKey"
            class="offset-section__match-chip"
          >
            <strong>{{ match.borrowerName }}</strong> · 净待还 ¥{{ centsTextToYuanText(match.maxOffsetCents) }}
            <t-tag
              v-if="match.overdueOriginCount > 0"
              theme="danger"
              variant="light"
              size="small"
            >
              已逾期 {{ match.maxOverdueDays }} 天
            </t-tag>
            <t-button
              v-if="counterpartyKey !== match.counterpartyKey"
              size="small"
              variant="text"
              theme="primary"
              :disabled="disabled"
              @click="$emit('update:counterpartyKey', match.counterpartyKey)"
            >
              选用此借款人
            </t-button>
          </span>
        </div>
      </div>

      <div class="offset-section__fields">
        <label aria-label="选择抵扣借款人">
          <span>抵扣借款人<span class="jg-required-mark" aria-hidden="true">*</span></span>
          <t-select
            :value="counterpartyKey"
            :options="candidateSelectOptions"
            :disabled="disabled"
            filterable
            placeholder="请选择要抵扣的对外出借借款人"
            @change="onBorrowerChange"
          />
        </label>

        <div class="offset-section__field">
          <span class="offset-section__amount-label">
            <span>本次抵扣借款金额（元）<span class="jg-required-mark" aria-hidden="true">*</span></span>
            <t-button
              v-if="selectedCandidate && suggestedMaxOffsetYuan"
              size="small"
              variant="text"
              theme="primary"
              :disabled="disabled"
              @click="$emit('update:offsetAmountYuan', suggestedMaxOffsetYuan)"
            >
              按上限填入（{{ formatYuanDisplay(suggestedMaxOffsetYuan) }}）
            </t-button>
          </span>
          <JgMoneyInput
            :model-value="offsetAmountYuan"
            unit="yuan"
            required
            :disabled="disabled"
            placeholder="输入本次抵扣借款本金（元）"
            aria-label="本次抵扣借款金额（元）"
            @update:model-value="onOffsetAmountChange"
          />
        </div>
      </div>

      <section
        v-if="selectedCandidate"
        class="offset-section__candidate-card"
        aria-label="已选抵扣借款人概况"
      >
        <div class="offset-section__candidate-head">
          <div class="offset-section__candidate-tags">
            <strong>{{ selectedCandidate.borrowerName }}</strong>
            <t-tag
              :theme="selectedCandidate.isSamePartyMatch ? 'success' : 'warning'"
              variant="light"
              size="small"
            >
              {{ selectedCandidate.isSamePartyMatch ? '合同签约方同名' : '跨名关联借款人' }}
            </t-tag>
            <t-tag
              v-if="selectedCandidate.overdueOriginCount > 0"
              theme="danger"
              variant="light"
              size="small"
            >
              已逾期 {{ selectedCandidate.maxOverdueDays }} 天（¥{{ centsTextToYuanText(overdueCentsText) }}）
            </t-tag>
          </div>
          <t-button
            size="small"
            variant="text"
            theme="primary"
            @click="$emit('open-loan-ledger', selectedCandidate.counterpartyKey)"
          >
            查看借款总台账
          </t-button>
        </div>
        <p class="offset-section__candidate-stats">
          当前净待还本金：<strong>¥{{ centsTextToYuanText(selectedCandidate.maxOffsetCents) }}</strong>
          · 累计借出 ¥{{ formatYuan4(selectedCandidate.totalPrincipalYuan) }}
          · 已收回 ¥{{ formatYuan4(selectedCandidate.totalConfirmedRepaymentYuan) }}
          · 累计合同抵扣 ¥{{ formatYuan4(selectedCandidate.totalConfirmedContractOffsetYuan) }}
        </p>
      </section>

      <t-alert
        v-if="crossCompanySummary.hasCrossCompany"
        theme="info"
        :title="CROSS_COMPANY_INTER_ENTITY_NOTICE"
        :message="crossCompanyDetailMessage"
      />
      <t-alert
        v-else-if="crossCompanySummary.hasPublicCash"
        theme="info"
        message="所选借款人含公共现金原出借记录，抵扣后将按全公司统筹留痕追溯来源，不自动生成单一公司间欠条。"
      />

      <section
        class="offset-section__formula"
        aria-label="本次冲抵合同应付公式"
      >
        <div class="offset-section__formula-title">
          <strong>本次冲抵合同应付 = 实际打款（现金/转账） + 抵扣借款</strong>
          <t-tag
            v-if="breakdown.isZeroCashFullOffset"
            theme="primary"
            variant="light"
            size="small"
          >
            全额抵扣（实打 ¥0.00）
          </t-tag>
        </div>
        <div class="offset-section__formula-values">
          <span>
            本次冲抵合同应付：
            <strong>{{ breakdown.totalSettlementCents !== null ? formatCentsDisplay(breakdown.totalSettlementCents) : '待核对' }}</strong>
          </span>
          <span>
            实际打款：
            <strong>{{ breakdown.cashPaidCents !== null ? formatCentsDisplay(breakdown.cashPaidCents) : '待核对' }}</strong>
          </span>
          <span>
            抵扣借款：
            <strong>{{ breakdown.offsetAmountCents !== null ? formatCentsDisplay(breakdown.offsetAmountCents) : '待核对' }}</strong>
          </span>
          <span>
            合同剩余可付净余额：
            <strong>{{ formatCentsDisplay(remainingPayableCents) }}</strong>
          </span>
        </div>
        <p
          v-if="breakdown.isZeroCashFullOffset"
          class="offset-section__zero-cash-hint"
        >
          当前实际打款为 ¥0.00，已自动按全额抵扣模式办理：无需选择付款资金账户与来源分摊、无需上传银行回单、无随单银行手续费。
        </p>
      </section>

      <t-alert
        v-if="breakdown.exceedsBorrowerRemaining && selectedCandidate"
        theme="error"
        :message="`抵扣借款金额不能超过所选借款人当前净待还本金（${formatCentsDisplay(selectedCandidate.maxOffsetCents)}）。`"
      />
      <t-alert
        v-if="breakdown.exceedsContractRemaining"
        theme="error"
        :message="`实际打款与抵扣借款之和不能超过合同当前剩余可付净余额（${formatCentsDisplay(remainingPayableCents)}）。`"
      />

      <label
        class="offset-section__wide-field"
        aria-label="抵扣说明"
      >
        <span>抵扣说明<span class="jg-required-mark" aria-hidden="true">*</span></span>
        <t-textarea
          :value="offsetNote"
          :disabled="disabled"
          :maxlength="500"
          placeholder="填写本次合同工程款抵扣对外出借借款的说明（1-500字）"
          @change="onOffsetNoteChange"
        />
      </label>

      <section
        v-if="isCrossParty"
        class="offset-section__cross-party"
        aria-label="跨名抵扣核验"
      >
        <t-alert
          v-if="!canConfirmCrossParty"
          theme="warning"
          title="跨名抵扣办理权限受限"
          :message="CROSS_PARTY_DIRECTOR_ONLY_NOTICE"
        />

        <template v-else>
          <t-alert
            theme="warning"
            title="跨名抵扣借款核验"
            message="当前所选借款人与合同签约方不同名，须填写跨名扣款依据并由财务主管本人输入登录密码二次确认，一步原子生效。"
          />
          <label
            class="offset-section__wide-field"
            aria-label="跨名扣款依据"
          >
            <span>跨名扣款依据<span class="jg-required-mark" aria-hidden="true">*</span></span>
            <t-textarea
              :value="crossPartyBasis"
              :disabled="disabled"
              :maxlength="1000"
              placeholder="说明为何以该合同工程款抵扣非同名借款人借款（如三方书面确认/包工头委托扣款依据）"
              @change="onCrossPartyBasisChange"
            />
          </label>

          <div class="offset-section__evidence">
            <span>对方书面确认单（选填）</span>
            <JgFileUploader
              :model-value="[]"
              variant="compact"
              :max="1"
              :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
              :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
              :disabled="disabled || evidenceUploading"
              :defer-upload="true"
              :show-gallery="false"
              select-button-text="上传跨名扣款确认单"
              hint="支持 PDF、JPG、PNG、WEBP，支持拖拽或粘贴上传"
              @select-files="onEvidenceFilesSelect"
            />
            <JgInlineFileGallery
              v-if="evidenceGalleryItems.length"
              :items="evidenceGalleryItems"
              :busy="disabled || evidenceUploading"
              :confirm-remove="false"
              pdf-preview-mode="dialog"
              use-download-event
              preview-reason="跨名扣款确认单在线预览"
              download-reason="跨名扣款确认单下载"
              @download="handleDownloadEvidence"
              @remove="clearEvidence"
            />
            <t-alert
              v-if="evidenceError"
              theme="error"
              :message="evidenceError"
            />
          </div>

          <label
            class="offset-section__wide-field"
            aria-label="财务主管跨名抵扣确认密码"
          >
            <span>财务主管本人登录密码二次确认<span class="jg-required-mark" aria-hidden="true">*</span></span>
            <t-input
              :value="crossPartyConfirmationPassword"
              type="password"
              autocomplete="off"
              :disabled="disabled"
              placeholder="输入财务主管本人登录密码以确认跨名抵扣（不保存在本地）"
              @change="onCrossPartyPasswordChange"
            />
          </label>
        </template>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  PaymentOutboundLoanOffsetCandidate,
  PaymentOutboundLoanOffsetOptionsReadModel
} from "../../../api/registered-payment-execution.api";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";
import JgFileUploader from "../../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay, yuanTextToCentsText } from "../../../lib/money";
import {
  CROSS_COMPANY_INTER_ENTITY_NOTICE,
  CROSS_PARTY_DIRECTOR_ONLY_NOTICE,
  centsBigIntToPlainYuan,
  computeContractOffsetBreakdown,
  resolveCrossCompanyOriginSummary
} from "../payment-outbound-loan-offset.helpers";

const props = defineProps<{
  options: PaymentOutboundLoanOffsetOptionsReadModel | null;
  loading: boolean;
  loadError: string;
  disabled: boolean;
  cashAmountYuan: string;
  remainingPayableCents: string;
  canConfirmCrossParty: boolean;
  enabled: boolean;
  counterpartyKey: string;
  offsetAmountYuan: string;
  offsetNote: string;
  crossPartyBasis: string;
  crossPartyEvidenceFileId: string;
  crossPartyEvidenceFileName: string;
  crossPartyConfirmationPassword: string;
  evidenceUploading: boolean;
  evidenceError: string;
}>();

const emit = defineEmits<{
  "update:enabled": [value: boolean];
  "update:counterpartyKey": [value: string];
  "update:offsetAmountYuan": [value: string];
  "update:offsetNote": [value: string];
  "update:crossPartyBasis": [value: string];
  "update:crossPartyConfirmationPassword": [value: string];
  "upload-evidence": [file: File];
  "remove-evidence": [];
  "download-evidence": [fileId: string];
  "open-loan-ledger": [counterpartyKey?: string];
}>();

const localEvidenceFile = ref<File | null>(null);

watch(
  () => props.crossPartyEvidenceFileId,
  (next) => {
    if (!next && !props.evidenceUploading) {
      localEvidenceFile.value = null;
    }
  }
);

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  if (props.evidenceUploading && localEvidenceFile.value) {
    return [{
      id: `offset-evidence-uploading-${localEvidenceFile.value.name}`,
      fileName: localEvidenceFile.value.name,
      mimeType: localEvidenceFile.value.type || undefined,
      sizeBytes: localEvidenceFile.value.size,
      localFile: localEvidenceFile.value,
      uploadState: "uploading",
      uploadProgressText: "上传中…",
      canDownload: false,
      canRemove: false
    }];
  }
  if (!props.crossPartyEvidenceFileId) return [];
  return [{
    id: props.crossPartyEvidenceFileId,
    fileId: props.crossPartyEvidenceFileId,
    fileName: props.crossPartyEvidenceFileName || localEvidenceFile.value?.name || "跨名扣款确认单",
    mimeType: localEvidenceFile.value?.type || undefined,
    sizeBytes: localEvidenceFile.value?.size,
    localFile: localEvidenceFile.value,
    uploadState: "uploaded",
    canDownload: Boolean(props.crossPartyEvidenceFileId && props.options?.canConfirmCrossPartyOffset),
    canRemove: !props.disabled && !props.evidenceUploading
  }];
});

const hasCandidates = computed(() => (props.options?.candidates.length ?? 0) > 0);
const primarySameParty = computed(() => props.options?.samePartyMatches[0] ?? null);

const selectedCandidate = computed<PaymentOutboundLoanOffsetCandidate | null>(() => {
  if (!props.options || !props.counterpartyKey) return null;
  return (
    props.options.candidates.find((item) => item.counterpartyKey === props.counterpartyKey) ??
    null
  );
});

const isCrossParty = computed(() =>
  Boolean(selectedCandidate.value && !selectedCandidate.value.isSamePartyMatch)
);

const candidateSelectOptions = computed(() => {
  const candidates = props.options?.candidates ?? [];
  return candidates.map((item) => {
    const prefix = item.isSamePartyMatch ? "【合同签约方同名】" : "【跨名关联】";
    const overdueText =
      item.overdueOriginCount > 0 ? ` · 已逾期${item.maxOverdueDays}天` : "";
    return {
      value: item.counterpartyKey,
      label: `${prefix}${item.borrowerName}（净待还 ${formatCentsDisplay(item.maxOffsetCents)}${overdueText}）`
    };
  });
});

const breakdown = computed(() =>
  computeContractOffsetBreakdown({
    enabled: props.enabled,
    cashAmountYuan: props.cashAmountYuan,
    offsetAmountYuan: props.offsetAmountYuan,
    selectedCandidate: selectedCandidate.value,
    remainingPayableCents: props.remainingPayableCents
  })
);

const crossCompanySummary = computed(() =>
  resolveCrossCompanyOriginSummary(selectedCandidate.value)
);

const crossCompanyDetailMessage = computed(() => {
  const creditors = crossCompanySummary.value.creditorNames.join("、");
  const debtor = props.options?.debtorCompanyName?.trim() || "本合同付款公司";
  return `所选借款人原出借资金含 ${creditors}；由 ${debtor} 合同付款抵扣后，系统将按出借时间顺序自动生成对应公司间往来记录。`;
});

function safeBigInt(value: string | null | undefined): bigint {
  const trimmed = (value ?? "").trim();
  return /^-?\d+$/u.test(trimmed) ? BigInt(trimmed) : 0n;
}

const suggestedMaxOffsetYuan = computed(() => {
  if (!selectedCandidate.value) return "";
  const remaining = safeBigInt(props.remainingPayableCents);
  const cash = breakdown.value.cashPaidCents ?? 0n;
  const availableForOffset = remaining > cash ? remaining - cash : 0n;
  const borrowerMax = safeBigInt(selectedCandidate.value.maxOffsetCents);
  const capped = availableForOffset < borrowerMax ? availableForOffset : borrowerMax;
  return capped > 0n ? centsBigIntToPlainYuan(capped) : "";
});

const overdueCentsText = computed(() => {
  const raw = (selectedCandidate.value?.overdueAmountYuan ?? "").trim().replaceAll(",", "");
  if (!raw) return "0";
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) return "0";
  const intPart = match[1]!;
  const fracPart = match[2] ?? "";
  if (fracPart.length <= 2) {
    try {
      const cents = yuanTextToCentsText(fracPart ? `${intPart}.${fracPart}` : intPart);
      return BigInt(cents) > 0n ? cents : "0";
    } catch {
      return "0";
    }
  }
  const baseCents = BigInt(`${intPart}${fracPart.slice(0, 2)}`);
  const nextDigit = Number(fracPart[2] ?? "0");
  const rounded = nextDigit >= 5 ? baseCents + 1n : baseCents;
  return rounded > 0n ? rounded.toString() : "0";
});

function formatYuan4(raw: string): string {
  return formatYuanDisplay(raw, { currencyPrefix: "", emptyText: "0.00" });
}

function onToggle(value: unknown) {
  emit("update:enabled", Boolean(value));
}

function onBorrowerChange(value: unknown) {
  emit("update:counterpartyKey", typeof value === "string" ? value : "");
}

function onOffsetAmountChange(value: unknown) {
  emit("update:offsetAmountYuan", typeof value === "string" ? value : String(value ?? ""));
}

function onOffsetNoteChange(value: unknown) {
  emit("update:offsetNote", typeof value === "string" ? value : String(value ?? ""));
}

function onCrossPartyBasisChange(value: unknown) {
  emit("update:crossPartyBasis", typeof value === "string" ? value : String(value ?? ""));
}

function onCrossPartyPasswordChange(value: unknown) {
  emit(
    "update:crossPartyConfirmationPassword",
    typeof value === "string" ? value : String(value ?? "")
  );
}

function onEvidenceFilesSelect(files: File[]) {
  const raw = files[0];
  if (raw instanceof File) {
    localEvidenceFile.value = raw;
    emit("upload-evidence", raw);
  }
}

function handleDownloadEvidence(fileId: string) {
  if (!fileId) return;
  emit("download-evidence", fileId);
}

function clearEvidence() {
  localEvidenceFile.value = null;
  emit("remove-evidence");
}
</script>

<style scoped>
.offset-section {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  margin-block: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  min-width: 0;
}

.offset-section__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
  flex-wrap: wrap;
}

.offset-section__title-group {
  display: flex;
  align-items: flex-start;
  gap: var(--jg-space-sm-plus);
  min-width: 0;
}

.offset-section__title-group h4 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.offset-section__title-group p {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.offset-section__body {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.offset-section__same-party-banner {
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-success-soft);
}

.offset-section__banner-meta {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}

.offset-section__match-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-wrap: wrap;
}

.offset-section__fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-md);
}

.offset-section__fields label,
.offset-section__field,
.offset-section__wide-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.offset-section__amount-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.offset-section__candidate-card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.offset-section__candidate-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.offset-section__candidate-tags {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.offset-section__candidate-stats {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.offset-section__formula {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-brand);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-brand-soft);
}

.offset-section__formula-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.offset-section__formula-values {
  display: flex;
  align-items: center;
  gap: var(--jg-space-md);
  flex-wrap: wrap;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.offset-section__formula-values strong {
  color: var(--jg-color-text-primary);
  font-family: var(--jg-font-family-mono);
}

.offset-section__zero-cash-hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-brand);
}

.offset-section__cross-party {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
}

.offset-section__evidence {
  display: grid;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.offset-section__evidence-bound {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}
</style>
