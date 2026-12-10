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
        <div
          v-for="payment in detail.paymentExecutions"
          :key="payment.id"
          class="expense-claim-detail__payment-row"
        >
          <span>
            {{ formatDate(payment.paidAt) }} · {{ formatPaymentMethod(payment.paymentMethod) }} · {{ formatAmount(payment.amountCents) }}
            <template v-if="payment.registeredFunding">
              · 实际付款账户 {{ payment.registeredFunding.actualPayerName }}
              <JgBusinessRecordLink
                v-if="payment.registeredFunding.relationshipEntryId"
                :to="{ path: '/公司互转台账', query: { projectId: detail.projectId ?? undefined, originalOperationalPaymentId: payment.registeredFunding.relationshipEntryId, view: 'history' } }"
                label="查看公司代付归还"
              />
            </template>
          </span>
          <t-button
            v-if="payment.voucherFileId"
            size="small"
            theme="primary"
            variant="text"
            @click="emit('downloadFile', payment.voucherFileId, '下载费用付款凭证')"
          >
            下载凭证
          </t-button>
        </div>
      </div>
      <span v-else>{{ detail.claimType === 'reimbursement' ? '尚未登记实际补付' : '尚未登记实际付款' }}</span>
    </t-descriptions-item>
    <t-descriptions-item label="付讫归档 PDF">
      <div
        v-if="detail.finalPaymentPdf"
        class="expense-claim-detail__payment-row"
      >
        <span>已归档（{{ formatDate(detail.finalPaymentPdf.createdAt) }}）</span>
        <t-button
          size="small"
          theme="primary"
          variant="text"
          @click="emit('downloadFile', detail.finalPaymentPdf.fileId, '下载费用付讫归档 PDF')"
        >
          下载归档 PDF
        </t-button>
      </div>
      <span v-else>
        待公司补付全部完成后生成
      </span>
    </t-descriptions-item>
    <t-descriptions-item label="付款方式">
      {{ formatPaymentMethod(detail.paymentMethod) }}
    </t-descriptions-item>
  </t-descriptions>
</template>

<script setup lang="ts">
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { centsTextToYuanText } from "../../../lib/money";

defineProps<{
  detail: ExpenseClaimDetailReadModel;
}>();

const emit = defineEmits<{
  downloadFile: [fileId: string, reason: string];
}>();

function formatAmount(value: string) {
  return `¥${centsTextToYuanText(value)}`;
}

function formatDate(value: string | null) {
  return value ? formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" }) : "未记录";
}

function formatPaymentMethod(value: string | null | undefined) {
  if (!value) return "待办理";
  if (value === "bank_transfer") return "银行转账";
  if (value === "cash") return "现金";
  if (value === "wechat") return "微信";
  if (value === "alipay") return "支付宝";
  return value;
}
</script>

<style scoped>
.expense-claim-detail__payment-list {
  display: grid;
  gap: var(--jg-space-xs);
}
.expense-claim-detail__payment-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
</style>
