<script setup lang="ts">
import { ref } from "vue";
import type { PaymentPlanItemDetail } from "@jiangkong/shared-domain";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact
} from "../../../components/JgMobileRecordCard.vue";
import {
  formatPlanMoney,
  paymentPlanSourceLabel,
  safeBigInt
} from "../payment-plan.helpers";

const props = defineProps<{
  items: readonly PaymentPlanItemDetail[];
  subjectType: "our_company" | "affiliate";
  projectId: string;
}>();

const expandedIds = ref<Set<string>>(new Set());

function toggleExpanded(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  expandedIds.value = next;
}

function isOverMaxPayable(item: PaymentPlanItemDetail): boolean {
  if (item.maxPayableCents === null || item.maxPayableCents === undefined) return false;
  return safeBigInt(item.requestedAmountCents) > safeBigInt(item.maxPayableCents);
}

function paymentStatusLabel(status: string | null): string {
  switch (status) {
    case "approval_pending":
      return "审批中";
    case "approved_pending_payment":
      return "已批待付";
    case "partially_paid":
      return "部分实付";
    case "paid":
      return "已付清";
    case "rejected":
      return "已驳回";
    case "withdrawn":
      return "已撤回";
    default:
      return "待提交";
  }
}

function buildItemFacts(item: PaymentPlanItemDetail): JgMobileRecordFact[] {
  const hasPaidAmount = Boolean(item.paidAmountCents && safeBigInt(item.paidAmountCents) > 0n);
  const progressText = hasPaidAmount
    ? `${paymentStatusLabel(item.paymentRequestStatus)} · 已付 ${formatPlanMoney(item.paidAmountCents)}`
    : paymentStatusLabel(item.paymentRequestStatus);

  return [
    {
      key: "contract",
      label: "关联合同",
      value: item.contractNameSnapshot
    },
    {
      key: "payer",
      label: props.subjectType === "our_company" ? "拟出款账户" : "付款主体",
      value:
        props.subjectType === "our_company"
          ? (item.plannedPayerAccountNameSnapshot || "未指定")
          : "施工企业对外支付"
    },
    {
      key: "maxPayable",
      label: "实时可付参考",
      amountCents: item.maxPayableCents ?? null,
      amountTone: isOverMaxPayable(item) ? "risk" : "outflow"
    },
    {
      key: "execution",
      label: "执行进度",
      value: progressText,
      fullWidth: hasPaidAmount
    }
  ];
}
</script>

<template>
  <div
    class="plan-mobile-cards"
    :data-testid="`plan-mobile-cards-${subjectType}`"
  >
    <JgMobileRecordCard
      v-for="item in items"
      :key="item.id"
      class="plan-mobile-card"
      :class="{ 'plan-mobile-card--risk': isOverMaxPayable(item) }"
      :risk="isOverMaxPayable(item)"
      :title="item.payeeNameSnapshot"
      :amount-cents="item.requestedAmountCents"
      amount-label="本次申请"
      :amount-tone="isOverMaxPayable(item) ? 'risk' : 'outflow'"
      :facts="buildItemFacts(item)"
    >
      <template #tags>
        <t-tag
          size="small"
          variant="light"
          :theme="subjectType === 'our_company' ? 'primary' : 'warning'"
        >
          {{ paymentPlanSourceLabel(item.sourceType) }}
        </t-tag>
        <t-tag
          v-if="item.sourceType === 'contract_advance'"
          size="small"
          variant="light"
          theme="warning"
        >
          预付款
        </t-tag>
      </template>

      <template
        v-if="isOverMaxPayable(item) || expandedIds.has(item.id)"
        #extra
      >
        <t-alert
          v-if="isOverMaxPayable(item)"
          theme="error"
          message="本次申请金额高于当前实时可付余额，请注意核对。"
        />

        <div
          v-if="expandedIds.has(item.id)"
          class="plan-mobile-card__details"
          data-testid="plan-mobile-card-details"
        >
          <p v-if="item.paymentMatter">
            <strong>付款事项：</strong>{{ item.paymentMatter }}
          </p>
          <p v-if="item.amountCalculationExplanation">
            <strong>金额计算说明：</strong>{{ item.amountCalculationExplanation }}
          </p>
          <p v-if="item.remark">
            <strong>备注：</strong>{{ item.remark }}
          </p>
          <p v-if="item.remainingWithdrawnCents && safeBigInt(item.remainingWithdrawnCents) > 0n">
            <strong>已撤回未付余款：</strong>{{ formatPlanMoney(item.remainingWithdrawnCents) }}
          </p>

          <div class="plan-mobile-card__links">
            <JgBusinessRecordLink
              v-if="item.contractId"
              :new-tab="true"
              business-type="contract"
              :record-id="item.contractId"
              :version-id="item.contractVersionId"
              label="查看原合同与附件"
            />
            <JgBusinessRecordLink
              v-if="item.settlementId"
              :new-tab="true"
              business-type="settlement"
              :record-id="item.settlementId"
              label="查看关联结算"
            />
            <JgBusinessRecordLink
              v-if="item.paymentRequestId"
              :new-tab="true"
              business-type="payment_request"
              :record-id="item.paymentRequestId"
              :label="`子付款单 ${item.paymentRequestCode || ''}`"
              mono
            />
            <JgBusinessRecordLink
              v-if="subjectType === 'affiliate' && projectId"
              :new-tab="true"
              business-type="project"
              :record-id="projectId"
              label="查看项目表外台账"
            />
          </div>
        </div>
      </template>

      <template #actions>
        <t-button
          size="small"
          variant="text"
          theme="primary"
          :aria-expanded="expandedIds.has(item.id)"
          data-testid="plan-mobile-card-expand-btn"
          @click="toggleExpanded(item.id)"
        >
          {{ expandedIds.has(item.id) ? "收起依据与附件" : "展开依据与附件" }}
        </t-button>
      </template>
    </JgMobileRecordCard>
  </div>
</template>

<style scoped>
.plan-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.plan-mobile-card__details {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.plan-mobile-card__details p {
  margin: 0;
  overflow-wrap: anywhere;
}

.plan-mobile-card__links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-xs);
}
</style>
