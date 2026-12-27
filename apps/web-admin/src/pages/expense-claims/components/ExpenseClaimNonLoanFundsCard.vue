<template>
  <t-descriptions
    :column="1"
    bordered
  >
    <t-descriptions-item label="借款冲销">
      {{ formatAmount(detail.loanOffsetAmountCents) }}
    </t-descriptions-item>
    <t-descriptions-item label="公司应付总额">
      {{ formatAmount(fundsSummary.payableCents) }}
    </t-descriptions-item>
    <t-descriptions-item label="公司净实付">
      <span>{{ formatAmount(fundsSummary.netPaidCents) }}</span>
      <span
        v-if="hasRefunds"
        class="expense-claim-detail__reversal-note"
      >
        （累计实付 {{ formatAmount(fundsSummary.grossFundedCents) }} − 累计退款 {{ formatAmount(fundsSummary.refundedCents) }}）
      </span>
    </t-descriptions-item>
    <t-descriptions-item
      v-if="hasRefunds"
      label="累计退款"
    >
      {{ formatAmount(fundsSummary.refundedCents) }}
    </t-descriptions-item>
    <t-descriptions-item label="剩余待付">
      {{ formatAmount(fundsSummary.remainingPayableCents) }}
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
          class="expense-claim-detail__payment-item"
        >
          <div class="expense-claim-detail__payment-row">
            <span class="expense-claim-detail__payment-summary">
              {{ formatDate(payment.paidAt) }} · {{ formatPaymentMethod(payment.paymentMethod) }} · {{ formatAmount(payment.amountCents) }}
              <t-tag
                v-if="payment.paymentBatch"
                size="small"
                theme="primary"
                variant="light"
              >
                合并实付（{{ payment.paymentBatch.code }}，共 {{ payment.paymentBatch.claimCount }} 张<template v-if="payment.paymentBatch.totalAmountCents != null">合计 {{ formatAmount(payment.paymentBatch.totalAmountCents) }}</template>）
              </t-tag>
              <t-tag
                v-if="payment.status === 'reversed'"
                size="small"
                theme="danger"
                variant="light"
              >
                已冲销
              </t-tag>
              <span
                v-if="payment.status === 'reversed' && payment.reversalReason"
                class="expense-claim-detail__reversal-note"
              >
                （冲销原因：{{ payment.reversalReason }}）
              </span>
              <t-tag
                v-if="payment.registeredFunding?.openingTreatment === 'included_in_opening'"
                size="small"
                theme="warning"
                variant="light"
              >
                已含核对余额内
              </t-tag>
              <template v-if="payment.registeredFunding">
                · 实际付款账户 {{ payment.registeredFunding.actualPayerName }}
                <JgBusinessRecordLink
                  v-if="payment.registeredFunding.relationshipEntryId"
                  :to="{ path: '/公司互转台账', query: { projectId: detail.projectId ?? undefined, originalOperationalPaymentId: payment.registeredFunding.relationshipEntryId, view: 'history' } }"
                  label="查看公司代付归还"
                  :new-tab="true"
                />
              </template>
            </span>
            <div class="expense-claim-detail__payment-actions">
              <t-button
                v-if="effectiveVoucherFileId(payment)"
                size="small"
                theme="primary"
                variant="text"
                @click="emit('downloadFile', effectiveVoucherFileId(payment)!, payment.paymentBatch ? '下载合并实付共同回单' : '下载费用付款凭证')"
              >
                {{ payment.paymentBatch ? "下载共同回单" : "下载凭证" }}
              </t-button>
              <t-button
                v-if="payment.canReverse"
                size="small"
                theme="danger"
                variant="text"
                @click="emit('reversePayment', payment)"
              >
                冲销实付
              </t-button>
            </div>
          </div>
          <div
            v-if="payment.reverseBlockedReason"
            class="expense-claim-detail__reversal-note"
          >
            {{ payment.reverseBlockedReason }}
          </div>
          <div
            v-if="siblingClaims(payment).length"
            class="expense-claim-detail__batch-siblings"
          >
            <span>同批合并报销单：</span>
            <JgBusinessRecordLink
              v-for="sibling in siblingClaims(payment)"
              :key="sibling.id"
              :to="`/费用与报销/${encodeURIComponent(sibling.id)}`"
              :label="`${sibling.code}（${formatAmount(sibling.amountCents)}）`"
              mono
              :new-tab="true"
            />
          </div>
        </div>
      </div>
      <span v-else>{{ detail.claimType === 'reimbursement' ? '尚未登记实际补付' : '尚未登记实际付款' }}</span>
    </t-descriptions-item>
    <t-descriptions-item label="付讫凭证 PDF">
      <div
        v-if="detail.finalPaymentPdf"
        class="expense-claim-detail__payment-row"
      >
        <span>已生成（{{ formatDate(detail.finalPaymentPdf.createdAt) }}）</span>
        <t-button
          size="small"
          theme="primary"
          variant="text"
          @click="emit('downloadFile', detail.finalPaymentPdf.fileId, '下载费用付讫凭证 PDF')"
        >
          下载凭证 PDF
        </t-button>
      </div>
      <span v-else>
        待公司补付全部完成后生成
      </span>
    </t-descriptions-item>
    <t-descriptions-item label="付款方式">
      {{ formatPaymentMethod(detail.paymentMethod ?? detail.paymentExecutions[0]?.paymentMethod) }}
    </t-descriptions-item>
  </t-descriptions>
</template>

<script setup lang="ts">
import { computed } from "vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { centsTextToYuanText } from "../../../lib/money";
import { computeExpenseClaimFundsSummary } from "../expense-claim-money";

const props = defineProps<{
  detail: ExpenseClaimDetailReadModel;
}>();

const fundsSummary = computed(() => computeExpenseClaimFundsSummary(props.detail));
const hasRefunds = computed(() => BigInt(fundsSummary.value.refundedCents) > 0n);

const emit = defineEmits<{
  downloadFile: [fileId: string, reason: string];
  reversePayment: [payment: ExpenseClaimDetailReadModel["paymentExecutions"][number]];
}>();

function effectiveVoucherFileId(
  payment: ExpenseClaimDetailReadModel["paymentExecutions"][number]
) {
  return payment.effectiveVoucherFileId ?? payment.voucherFileId ?? payment.paymentBatch?.voucherFileId ?? null;
}

function siblingClaims(
  payment: ExpenseClaimDetailReadModel["paymentExecutions"][number]
) {
  return (payment.paymentBatch?.siblingClaims ?? []).filter(
    (sibling) => sibling.id !== props.detail.id
  );
}

function formatAmount(value: string) {
  return `¥${centsTextToYuanText(value)}`;
}

function formatDate(value: string | null) {
  return value ? formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" }) : "未记录";
}

function formatPaymentMethod(value: string | null | undefined) {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "待办理";
  if (trimmed === "bank_transfer") return "银行转账";
  if (trimmed === "cash") return "现金";
  if (trimmed === "wechat") return "微信";
  if (trimmed === "alipay") return "支付宝";
  if (trimmed === "check") return "支票";
  if (trimmed === "other") return "其他付款方式";
  return /^[a-z0-9_.-]+$/iu.test(trimmed) ? "其他付款方式" : trimmed;
}
</script>

<style scoped>
.expense-claim-detail__payment-list {
  display: grid;
  gap: var(--jg-space-xs);
}
.expense-claim-detail__payment-item {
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
.expense-claim-detail__payment-summary {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
.expense-claim-detail__batch-siblings {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.expense-claim-detail__payment-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
.expense-claim-detail__reversal-note {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
</style>
