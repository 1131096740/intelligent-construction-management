<template>
  <t-descriptions
    :column="1"
    bordered
  >
    <t-descriptions-item label="借款冲销">
      {{ formatAmount(detail.loanOffsetAmountCents) }}
    </t-descriptions-item>
    <t-descriptions-item label="公司待付">
      {{ formatAmount(detail.companyPayableAmountCents) }}
    </t-descriptions-item>
    <t-descriptions-item label="实际放款">
      {{ formatAmount(detail.fundedAmountCents) }}
    </t-descriptions-item>
    <t-descriptions-item
      :label="detail.claimType === 'reimbursement' ? '公司补付明细' : '实际付款明细'"
    >
      <div
        v-if="detail.paymentExecutions.length"
        class="expense-claim-detail__payment-list"
      >
        <span
          v-for="payment in detail.paymentExecutions"
          :key="payment.id"
        >
          {{ formatDate(payment.paidAt) }} · {{ payment.paymentMethod }} · {{ formatAmount(payment.amountCents) }}
          <template v-if="payment.registeredFunding">
            · 实际付款账户 {{ payment.registeredFunding.actualPayerName }}
            <router-link
              v-if="payment.registeredFunding.relationshipEntryId"
              :to="{ path: '/公司互转台账', query: { projectId: detail.projectId ?? undefined, originalOperationalPaymentId: payment.registeredFunding.relationshipEntryId, view: 'history' } }"
            >
              查看公司代付归还
            </router-link>
          </template>
        </span>
      </div>
      <span v-else>{{ detail.claimType === 'reimbursement' ? '尚未登记实际补付' : '尚未登记实际付款' }}</span>
    </t-descriptions-item>
    <t-descriptions-item label="付讫归档 PDF">
      <span v-if="detail.finalPaymentPdf">
        已归档（{{ formatDate(detail.finalPaymentPdf.createdAt) }}）
      </span>
      <span v-else>
        待公司补付全部完成后生成
      </span>
    </t-descriptions-item>
    <t-descriptions-item label="付款方式">
      {{ detail.paymentMethod ?? '待办理' }}
    </t-descriptions-item>
  </t-descriptions>
</template>

<script setup lang="ts">
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { centsTextToYuanText } from "../../../lib/money";

defineProps<{
  detail: ExpenseClaimDetailReadModel;
}>();

function formatAmount(value: string) {
  return `¥${centsTextToYuanText(value)}`;
}

function formatDate(value: string | null) {
  return value ? formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" }) : "未记录";
}
</script>

<style scoped>
.expense-claim-detail__payment-list {
  display: grid;
  gap: var(--jg-space-xs);
}
</style>
