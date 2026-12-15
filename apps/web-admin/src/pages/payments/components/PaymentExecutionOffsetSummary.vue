<template>
  <section
    class="offset-summary"
    aria-label="借款抵扣明细"
  >
    <div class="offset-summary__tags">
      <t-tag
        theme="primary"
        variant="light"
        size="small"
      >
        抵扣对外出借
      </t-tag>
      <t-tag
        :theme="statusBadge.theme"
        variant="light"
        size="small"
      >
        {{ statusBadge.label }}
      </t-tag>
      <t-tag
        v-if="offset.isCrossParty"
        theme="warning"
        variant="light"
        size="small"
      >
        跨名抵扣
      </t-tag>
      <t-tag
        v-if="zeroCash"
        theme="default"
        variant="light"
        size="small"
      >
        全额抵扣（实打 ¥0.00）
      </t-tag>
      <t-tag
        v-if="hasCrossCompanyInterEntity"
        theme="primary"
        variant="outline"
        size="small"
      >
        含跨公司往来
      </t-tag>
    </div>

    <div class="offset-summary__metrics">
      <span>现金实付：<strong>¥{{ centsTextToYuanText(offset.cashPaidCents) }}</strong></span>
      <span>抵扣借款：<strong>¥{{ centsTextToYuanText(offset.offsetAmountCents) }}</strong></span>
      <span>借款人：<strong>{{ borrowerDisplayName }}</strong></span>
      <span v-if="offset.code">抵扣单号：{{ offset.code }}</span>
    </div>

    <p
      v-if="offset.offsetNote"
      class="offset-summary__note"
    >
      抵扣说明：{{ offset.offsetNote }}
    </p>
    <p
      v-if="offset.isCrossParty && offset.crossPartyBasis"
      class="offset-summary__note"
    >
      跨名扣款依据：{{ offset.crossPartyBasis }}
    </p>

    <div class="offset-summary__actions">
      <t-button
        v-if="offset.crossPartyEvidenceFileId"
        size="small"
        variant="outline"
        :loading="downloadingEvidence"
        @click="$emit('download-evidence', offset.crossPartyEvidenceFileId)"
      >
        下载跨名依据附件
      </t-button>
      <t-button
        size="small"
        variant="text"
        theme="primary"
        @click="$emit('open-loan-ledger', offset.counterpartyKey)"
      >
        查看借款总台账
      </t-button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type {
  PaymentExecutionOutboundLoanOffsetReadModel,
  RegisteredPaymentIntercompanyEntry
} from "../../../api/registered-payment-execution.api";
import { centsTextToYuanText } from "../../../lib/money";
import {
  formatCounterpartyDisplayName,
  formatOffsetStatusBadge,
  isZeroCashOffsetRecord
} from "../payment-outbound-loan-offset.helpers";

const props = defineProps<{
  offset: PaymentExecutionOutboundLoanOffsetReadModel;
  intercompany?: RegisteredPaymentIntercompanyEntry[];
  downloadingEvidence?: boolean;
}>();

defineEmits<{
  "download-evidence": [fileId: string];
  "open-loan-ledger": [counterpartyKey: string];
}>();

const borrowerDisplayName = computed(() =>
  formatCounterpartyDisplayName(props.offset.borrowerNameSnapshot, props.offset.counterpartyKey)
);

const statusBadge = computed(() => formatOffsetStatusBadge(props.offset.status));

const zeroCash = computed(() => isZeroCashOffsetRecord(props.offset));

const hasCrossCompanyInterEntity = computed(
  () =>
    props.offset.hasCrossCompanyInterEntity === true ||
    (props.offset.interEntityEntryIds?.length ?? 0) > 0 ||
    (props.intercompany ?? []).some((entry) => entry.entryKind === "outbound_loan_offset")
);
</script>

<style scoped>
.offset-summary {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  margin-top: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  flex-basis: 100%;
  min-width: 0;
}

.offset-summary__tags,
.offset-summary__metrics,
.offset-summary__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.offset-summary__metrics {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.offset-summary__metrics strong {
  color: var(--jg-color-text-primary);
  font-family: var(--jg-font-family-mono);
}

.offset-summary__note {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
