<script setup lang="ts">
import { ref } from "vue";
import type { PaymentPlanItemDetail } from "@jiangkong/shared-domain";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import {
  formatPlanMoney,
  paymentPlanSourceLabel,
  safeBigInt
} from "../payment-plan.helpers";

defineProps<{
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
</script>

<template>
  <div
    class="plan-mobile-cards"
    :data-testid="`plan-mobile-cards-${subjectType}`"
  >
    <article
      v-for="item in items"
      :key="item.id"
      class="plan-mobile-card"
      :class="{ 'plan-mobile-card--risk': isOverMaxPayable(item) }"
    >
      <!-- 第一层：收款方 + 类型标签 + 右上角本次申请粗体金额 -->
      <header class="plan-mobile-card__top">
        <div class="plan-mobile-card__identity">
          <strong class="plan-mobile-card__payee">{{ item.payeeNameSnapshot }}</strong>
          <div class="plan-mobile-card__tags">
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
          </div>
        </div>
        <div class="plan-mobile-card__amount-box">
          <span class="plan-mobile-card__amount-label">本次申请</span>
          <strong
            class="plan-mobile-card__amount"
            :class="isOverMaxPayable(item) ? 'jg-money--risk' : 'jg-money--outflow'"
          >
            {{ formatPlanMoney(item.requestedAmountCents) }}
          </strong>
        </div>
      </header>

      <!-- 第二层：2x2 关键数 -->
      <dl class="plan-mobile-card__grid">
        <div class="plan-mobile-card__cell">
          <dt>关联合同</dt>
          <dd>{{ item.contractNameSnapshot }}</dd>
        </div>
        <div class="plan-mobile-card__cell">
          <dt>{{ subjectType === "our_company" ? "拟出款账户" : "付款主体" }}</dt>
          <dd>
            {{
              subjectType === "our_company"
                ? (item.plannedPayerAccountNameSnapshot || "未指定")
                : "施工企业对外支付"
            }}
          </dd>
        </div>
        <div class="plan-mobile-card__cell">
          <dt>实时可付参考</dt>
          <dd :class="isOverMaxPayable(item) ? 'jg-money--risk' : 'jg-money--outflow'">
            {{ formatPlanMoney(item.maxPayableCents) }}
          </dd>
        </div>
        <div class="plan-mobile-card__cell">
          <dt>执行进度</dt>
          <dd>
            {{ paymentStatusLabel(item.paymentRequestStatus) }}
            <template v-if="item.paidAmountCents && safeBigInt(item.paidAmountCents) > 0n">
              · 已付 {{ formatPlanMoney(item.paidAmountCents) }}
            </template>
          </dd>
        </div>
      </dl>

      <t-alert
        v-if="isOverMaxPayable(item)"
        theme="error"
        message="本次申请金额高于当前实时可付余额，请注意核对。"
      />

      <!-- 第三层：展开依据与附件折叠区 -->
      <footer class="plan-mobile-card__footer">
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
      </footer>
    </article>
  </div>
</template>

<style scoped>
.plan-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.plan-mobile-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.plan-mobile-card--risk {
  border-color: var(--jg-color-danger);
}

.plan-mobile-card__top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.plan-mobile-card__identity {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 160px;
}

.plan-mobile-card__payee {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  overflow-wrap: anywhere;
}

.plan-mobile-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.plan-mobile-card__amount-box {
  display: grid;
  justify-items: end;
  flex-shrink: 0;
}

.plan-mobile-card__amount-label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}

.plan-mobile-card__amount {
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
}

.plan-mobile-card__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.plan-mobile-card__cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.plan-mobile-card__cell dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}

.plan-mobile-card__cell dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.plan-mobile-card__footer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.plan-mobile-card__details {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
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
