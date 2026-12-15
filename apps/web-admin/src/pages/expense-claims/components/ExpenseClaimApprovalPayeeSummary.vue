<script setup lang="ts">
import { computed } from "vue";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import {
  formatExpensePaymentMethodLabel,
  isExpenseProxySubmission,
  resolveExpensePayeeDisplay
} from "../../../lib/expense-payee-display";

const props = withDefaults(
  defineProps<{
    detail: ExpenseClaimDetailReadModel;
    compact?: boolean;
  }>(),
  {
    compact: false
  }
);

const resolvedPayee = computed(() => resolveExpensePayeeDisplay(props.detail));
const paymentMethodLabel = computed(() => formatExpensePaymentMethodLabel(props.detail.paymentMethod));
const accountName = computed(() => props.detail.payeeAccountNameSnapshot?.trim() ?? "");
const bankName = computed(() => props.detail.payeeBankNameSnapshot?.trim() ?? "");
const bankAccount = computed(() => props.detail.payeeBankAccountSnapshot?.trim() ?? "");
const isProxy = computed(() =>
  isExpenseProxySubmission(props.detail.applicantNameSnapshot, props.detail.handledByNameSnapshot)
);
const proxyDescription = computed(() => {
  const reason = props.detail.proxyReason?.trim() ?? "";
  if (isProxy.value) {
    const base = `由 ${props.detail.handledByNameSnapshot} 代 ${props.detail.applicantNameSnapshot} 办理`;
    return reason ? `${base}（${reason}）` : base;
  }
  return reason;
});
</script>

<template>
  <div
    class="expense-approval-payee-summary"
    :class="{ 'expense-approval-payee-summary--compact': compact }"
    aria-label="收款方与代办核对信息"
  >
    <div
      v-if="compact"
      class="expense-approval-payee-summary__title-row"
    >
      <span class="expense-approval-payee-summary__title">收款方与代办核对</span>
      <t-tag
        v-if="isProxy"
        theme="warning"
        variant="light"
        size="small"
      >
        代办申请
      </t-tag>
    </div>
    <dl class="expense-approval-payee-summary__grid">
      <div>
        <dt>收款方</dt>
        <dd>{{ resolvedPayee }}</dd>
      </div>
      <div>
        <dt>付款方式</dt>
        <dd>{{ paymentMethodLabel }}</dd>
      </div>
      <div v-if="accountName">
        <dt>收款户名</dt>
        <dd>{{ accountName }}</dd>
      </div>
      <div v-if="bankName">
        <dt>开户银行</dt>
        <dd>{{ bankName }}</dd>
      </div>
      <div
        v-if="bankAccount"
        class="expense-approval-payee-summary__wide"
      >
        <dt>收款银行账号</dt>
        <dd class="jg-mono-code">
          {{ bankAccount }}
        </dd>
      </div>
      <div
        v-if="proxyDescription"
        class="expense-approval-payee-summary__wide"
      >
        <dt>代办说明</dt>
        <dd class="expense-approval-payee-summary__proxy-value">
          <t-tag
            v-if="!compact && isProxy"
            theme="warning"
            variant="light"
            size="small"
          >
            代办
          </t-tag>
          <span>{{ proxyDescription }}</span>
        </dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.expense-approval-payee-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  min-width: 0;
}

.expense-approval-payee-summary__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.expense-approval-payee-summary__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-approval-payee-summary__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-lg);
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-approval-payee-summary__grid > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-approval-payee-summary__grid dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-approval-payee-summary__grid dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.expense-approval-payee-summary__wide {
  grid-column: 1 / -1;
}

.expense-approval-payee-summary__proxy-value {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

@container jg-page (max-width: 840px) {
  .expense-approval-payee-summary__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .expense-approval-payee-summary__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
