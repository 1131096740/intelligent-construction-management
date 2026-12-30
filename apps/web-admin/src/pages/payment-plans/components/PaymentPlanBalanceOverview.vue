<script setup lang="ts">
import { computed, ref } from "vue";
import type {
  PaymentPlanAccountSubtotal,
  PaymentPlanBalancePreview,
  PaymentPlanItemDetail,
  PaymentPlanStatus
} from "@jiangkong/shared-domain";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  computeAccountBalanceRows,
  computeAffiliateOverviewMetrics,
  describeBalanceVisibilityHint,
  formatPlanMoney,
  safeBigInt
} from "../payment-plan.helpers";

const props = withDefaults(
  defineProps<{
    balancePreview: PaymentPlanBalancePreview | null;
    accountSubtotals: readonly PaymentPlanAccountSubtotal[];
    ourCompanyTotalCents: string;
    ourCompanyItemCount: number;
    affiliateTotalCents: string;
    affiliateItemCount: number;
    planStatus?: PaymentPlanStatus | string | null;
    ourCompanyItems?: readonly PaymentPlanItemDetail[];
    affiliateItems?: readonly PaymentPlanItemDetail[];
    hideAffiliateSection?: boolean;
    /** 手机端是否默认折叠为 1 张总览卡 + 手风琴展开（详情审阅页默认 true） */
    collapsibleOnMobile?: boolean;
  }>(),
  {
    planStatus: null,
    ourCompanyItems: undefined,
    affiliateItems: undefined,
    hideAffiliateSection: false,
    collapsibleOnMobile: true
  }
);

const isCompact = useCompactViewport();
const mobileExpanded = ref(false);

const visibility = computed(() => props.balancePreview?.balanceVisibility ?? "hidden");
const showFullBalances = computed(
  () => visibility.value === "full" && props.balancePreview?.accountBalances !== null
);

const accountBalanceRows = computed(() =>
  computeAccountBalanceRows(props.balancePreview, props.accountSubtotals, {
    planStatus: props.planStatus,
    ourCompanyItems: props.ourCompanyItems
  })
);

const affiliateOverview = computed(() =>
  computeAffiliateOverviewMetrics(
    props.balancePreview,
    props.hideAffiliateSection,
    props.affiliateTotalCents,
    props.affiliateItemCount,
    {
      planStatus: props.planStatus,
      affiliateItems: props.affiliateItems
    }
  )
);

const isVoidedPlan = computed(() => props.planStatus === "voided");
const isApprovedFullySettled = computed(() => {
  if (props.planStatus !== "approved") return false;
  if (!props.ourCompanyItems && !props.affiliateItems) return false;
  const ourRemaining = accountBalanceRows.value.reduce(
    (sum, row) => sum + safeBigInt(row.remainingPlannedAmountCents ?? row.plannedAmountCents),
    0n
  );
  const affRemaining = affiliateOverview.value
    ? safeBigInt(
        affiliateOverview.value.remainingPlannedAmountCents ??
          affiliateOverview.value.plannedAmountCents
      )
    : 0n;
  return ourRemaining === 0n && affRemaining === 0n;
});

const riskSummaryAlerts = computed(() => {
  const alerts: string[] = [];
  if (showFullBalances.value) {
    for (const row of accountBalanceRows.value) {
      if (row.hasPendingReview) {
        alerts.push(`${row.accountName}存在待复核的财务更正，账面余额可能变动`);
      }
      if (row.afterCurrentInsufficient) {
        alerts.push(
          `${row.accountName}扣本期后预计不足 ${formatPlanMoney(row.afterCurrentPlanCents)}`
        );
      } else if (row.comprehensiveInsufficient) {
        alerts.push(
          `${row.accountName}综合净剩余不足 ${formatPlanMoney(row.comprehensiveNetCents)}`
        );
      }
    }
  }
  if (affiliateOverview.value?.afterCurrentInsufficient) {
    alerts.push(
      `施工企业留存资金扣本期表外计划后不足 ${formatPlanMoney(affiliateOverview.value.afterCurrentPlanCents)}`
    );
  } else if (affiliateOverview.value?.comprehensiveInsufficient) {
    alerts.push(
      `施工企业留存资金扣除冻结及在途表外付款后预计不足 ${formatPlanMoney(affiliateOverview.value.comprehensiveAvailableCents)}`
    );
  }
  return alerts;
});

const hasExpandableDetails = computed(
  () =>
    accountBalanceRows.value.length > 0 ||
    props.accountSubtotals.length > 0 ||
    Boolean(affiliateOverview.value)
);

const showDetailPanels = computed(() => {
  if (!isCompact.value || !props.collapsibleOnMobile) return true;
  return mobileExpanded.value;
});
</script>

<template>
  <section
    class="plan-balance-overview jg-surface-panel"
    aria-label="资金计划汇总与余额测算"
    :data-balance-visibility="visibility"
  >
    <header class="plan-balance-overview__header">
      <div class="plan-balance-overview__heading">
        <h2 class="plan-balance-overview__title">
          {{ showFullBalances ? "拟出款账户双口径余额测算" : "资金计划分板块小计" }}
        </h2>
        <p class="plan-balance-overview__hint">
          {{ describeBalanceVisibilityHint(visibility) }}
        </p>
      </div>
      <t-tag
        size="small"
        variant="light"
        theme="default"
      >
        表内与表外独立小计、绝不混算
      </t-tag>
    </header>

    <div class="plan-balance-overview__summary-strip">
      <div class="plan-balance-overview__sector">
        <span class="plan-balance-overview__sector-label">
          我方公司付款（表内 · {{ ourCompanyItemCount }} 笔）
        </span>
        <strong class="plan-balance-overview__sector-amount jg-money--outflow">
          {{ formatPlanMoney(ourCompanyTotalCents, "¥0.00") }}
        </strong>
      </div>
      <div
        v-if="!hideAffiliateSection"
        class="plan-balance-overview__sector"
      >
        <span class="plan-balance-overview__sector-label">
          施工企业付款（表外 · {{ affiliateItemCount }} 笔）
        </span>
        <strong class="plan-balance-overview__sector-amount jg-money--outflow">
          {{ formatPlanMoney(affiliateTotalCents, "¥0.00") }}
        </strong>
      </div>
    </div>

    <div
      v-if="isVoidedPlan || isApprovedFullySettled"
      class="plan-balance-overview__status-note"
      data-testid="plan-balance-settled-note"
    >
      <t-alert
        theme="info"
        :message="
          isVoidedPlan
            ? '本资金计划已作废，不再从各账户实时余额中扣减计划金额。'
            : '本资金计划明细已全部实付或结清，当前实时余额已反映实际出款，不再重复扣减。'
        "
      />
    </div>

    <div
      v-if="riskSummaryAlerts.length > 0"
      class="plan-balance-overview__risk-banner"
      role="alert"
      data-testid="plan-balance-risk-banner"
    >
      <t-alert
        theme="error"
        title="资金余额风险提示（仅提示不阻断提交或审批）"
        :message="riskSummaryAlerts.join('；')"
      />
    </div>

    <div
      v-if="isCompact && collapsibleOnMobile && hasExpandableDetails"
      class="plan-balance-overview__mobile-toggle"
    >
      <t-button
        size="medium"
        variant="outline"
        block
        :aria-expanded="mobileExpanded"
        data-testid="plan-balance-mobile-toggle"
        @click="mobileExpanded = !mobileExpanded"
      >
        {{
          mobileExpanded
            ? "收起各账户明细"
            : showFullBalances
              ? "展开各账户余额测算"
              : "展开各账户本期计划小计"
        }}
      </t-button>
    </div>

    <div
      v-if="showDetailPanels"
      class="plan-balance-overview__panels"
    >
      <!-- Full visibility: dual-caliber account cards -->
      <div
        v-if="showFullBalances && accountBalanceRows.length > 0"
        class="plan-balance-overview__grid"
        data-testid="plan-balance-full-grid"
      >
        <article
          v-for="row in accountBalanceRows"
          :key="row.scopeKey"
          class="account-card"
          :class="{
            'account-card--risk':
              row.hasPendingReview || row.afterCurrentInsufficient || row.comprehensiveInsufficient
          }"
        >
          <header class="account-card__head">
            <div class="account-card__title-group">
              <strong class="account-card__name">{{ row.accountName }}</strong>
              <t-tag
                size="small"
                variant="light"
                theme="default"
              >
                {{ row.kind === "public_cash" ? "公共现金" : "公司对公户" }}
              </t-tag>
            </div>
            <div class="account-card__badges">
              <t-tag
                v-if="row.hasPendingReview"
                size="small"
                theme="danger"
                variant="light"
                data-testid="account-pending-review-tag"
              >
                存在待复核更正
              </t-tag>
              <t-tag
                v-if="row.balanceStatus === 'unknown'"
                size="small"
                theme="warning"
                variant="light"
                data-testid="account-balance-unknown-tag"
              >
                待登记
              </t-tag>
              <t-tag
                v-else-if="row.afterCurrentInsufficient || row.comprehensiveInsufficient"
                size="small"
                theme="danger"
                variant="light"
              >
                余量不足
              </t-tag>
            </div>
          </header>

          <dl class="account-card__metrics">
            <div class="account-card__metric">
              <dt>当前可用余额</dt>
              <dd
                v-if="row.balanceStatus === 'known'"
                class="jg-money"
              >
                {{ formatPlanMoney(row.currentBalanceCents) }}
              </dd>
              <dd
                v-else
                class="account-card__unknown"
              >
                待登记
              </dd>
            </div>
            <div class="account-card__metric">
              <dt>本期计划拟付（{{ row.itemCount }} 笔）</dt>
              <dd class="jg-money--outflow">
                {{ formatPlanMoney(row.plannedAmountCents, "¥0.00") }}
                <template
                  v-if="
                    props.planStatus === 'approved' &&
                    row.remainingPlannedAmountCents !== undefined &&
                    row.remainingPlannedAmountCents !== row.plannedAmountCents
                  "
                >
                  （尚待付 {{ formatPlanMoney(row.remainingPlannedAmountCents, "¥0.00") }}）
                </template>
              </dd>
            </div>
            <div class="account-card__metric">
              <dt>口径一 · 仅扣本期剩余</dt>
              <dd
                v-if="isVoidedPlan"
                class="account-card__unknown"
              >
                已作废不扣减
              </dd>
              <dd
                v-else-if="row.balanceStatus === 'known'"
                :class="row.afterCurrentInsufficient ? 'jg-money--risk' : 'jg-money'"
              >
                {{ formatPlanMoney(row.afterCurrentPlanCents) }}
              </dd>
              <dd
                v-else
                class="account-card__unknown"
              >
                待登记
              </dd>
            </div>
            <div class="account-card__metric">
              <dt>口径二 · 综合净剩余</dt>
              <dd
                v-if="isVoidedPlan"
                class="account-card__unknown"
              >
                已作废不扣减
              </dd>
              <dd
                v-else-if="row.balanceStatus === 'known'"
                :class="row.comprehensiveInsufficient ? 'jg-money--risk' : 'jg-money'"
              >
                {{ formatPlanMoney(row.comprehensiveNetCents) }}
              </dd>
              <dd
                v-else
                class="account-card__unknown"
              >
                待登记
              </dd>
            </div>
          </dl>

          <footer class="account-card__foot">
            <span class="jg-money">
              全站既有已批待付：{{ formatPlanMoney(row.existingApprovedPendingCents, "¥0.00") }}
            </span>
            <span class="jg-money">
              他表在审占额：{{ formatPlanMoney(row.otherInApprovalPlansCents, "¥0.00") }}
            </span>
            <span v-if="row.asOfDate">余额基准日：{{ row.asOfDate }}</span>
            <span v-if="row.caliberNote">{{ row.caliberNote }}</span>
          </footer>
        </article>
      </div>

      <!-- Non-full visibility (affiliate_only / hidden): ONLY per-account planned subtotals, ZERO balance box -->
      <div
        v-else-if="!showFullBalances && accountSubtotals.length > 0"
        class="plan-balance-overview__subtotals"
        data-testid="plan-account-subtotals-only"
      >
        <h3 class="plan-balance-overview__sub-title">
          表内按拟出款账户本期计划小计
        </h3>
        <div class="subtotal-grid">
          <div
            v-for="item in accountSubtotals"
            :key="item.scopeKey"
            class="subtotal-item"
          >
            <span class="subtotal-item__name">{{ item.accountName }}</span>
            <span class="subtotal-item__count">{{ item.itemCount }} 笔</span>
            <strong class="subtotal-item__amount jg-money--outflow">
              {{ formatPlanMoney(item.plannedAmountCents, "¥0.00") }}
            </strong>
          </div>
        </div>
      </div>

      <!-- Affiliate retained funds reference (visible for full & affiliate_only on non-self-operated projects) -->
      <article
        v-if="affiliateOverview"
        class="affiliate-funds-card"
        data-testid="plan-affiliate-funds-card"
      >
        <header class="affiliate-funds-card__head">
          <div class="account-card__title-group">
            <strong class="account-card__name">
              施工企业留存资金参考
              <template v-if="affiliateOverview.constructionEnterpriseName">
                · {{ affiliateOverview.constructionEnterpriseName }}
              </template>
            </strong>
            <t-tag
              v-if="affiliateOverview.isDataIncomplete"
              size="small"
              theme="warning"
              variant="light"
            >
              资料待补充，仅含已确认口径
            </t-tag>
          </div>
          <span class="affiliate-funds-card__sub">仅用于表外付款对照，不并入我方账户测算</span>
        </header>

        <dl class="account-card__metrics">
          <div class="account-card__metric">
            <dt>施工企业账上留存资金</dt>
            <dd class="jg-money">
              {{
                affiliateOverview.retainedFundsCents !== null
                  ? formatPlanMoney(affiliateOverview.retainedFundsCents)
                  : affiliateOverview.isDataIncomplete
                    ? "待核实"
                    : "待补充"
              }}
            </dd>
          </div>
          <div class="account-card__metric">
            <dt>本期表外计划拟付（{{ affiliateOverview.itemCount }} 笔）</dt>
            <dd class="jg-money--outflow">
              {{ formatPlanMoney(affiliateOverview.plannedAmountCents, "¥0.00") }}
              <template
                v-if="
                  props.planStatus === 'approved' &&
                  affiliateOverview.remainingPlannedAmountCents !== undefined &&
                  affiliateOverview.remainingPlannedAmountCents !== affiliateOverview.plannedAmountCents
                "
              >
                （尚待付 {{ formatPlanMoney(affiliateOverview.remainingPlannedAmountCents, "¥0.00") }}）
              </template>
            </dd>
          </div>
          <div class="account-card__metric">
            <dt>施工企业冻结 / 项目级预留 / 项目级争议</dt>
            <dd
              v-if="affiliateOverview.isDataIncomplete && affiliateOverview.retainedFundsCents === null"
              class="account-card__unknown"
            >
              待核实
            </dd>
            <dd
              v-else
              class="account-card__money-group"
            >
              <span class="jg-money">{{ formatPlanMoney(affiliateOverview.frozenFundsCents, "¥0.00") }}</span>
              <span
                class="account-card__money-sep"
                aria-hidden="true"
              >/</span>
              <span class="jg-money">{{ formatPlanMoney(affiliateOverview.necessaryExpenseReserveCents, "¥0.00") }}</span>
              <span
                class="account-card__money-sep"
                aria-hidden="true"
              >/</span>
              <span class="jg-money">{{ formatPlanMoney(affiliateOverview.disputedFundsCents, "¥0.00") }}</span>
            </dd>
          </div>
          <div class="account-card__metric">
            <dt>既有表外已批待付 / 他表在审</dt>
            <dd class="account-card__money-group">
              <span class="jg-money--outflow">{{ formatPlanMoney(affiliateOverview.existingApprovedPendingCents, "¥0.00") }}</span>
              <span
                class="account-card__money-sep"
                aria-hidden="true"
              >/</span>
              <span class="jg-money--outflow">{{ formatPlanMoney(affiliateOverview.otherInApprovalPlansCents, "¥0.00") }}</span>
            </dd>
          </div>
        </dl>

        <p
          v-if="affiliateOverview.isDataIncomplete && affiliateOverview.incompleteNotice"
          class="affiliate-funds-card__notice"
        >
          {{ affiliateOverview.incompleteNotice }}
        </p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.plan-balance-overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
}

.plan-balance-overview__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.plan-balance-overview__heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.plan-balance-overview__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.plan-balance-overview__hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.plan-balance-overview__summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
}

.plan-balance-overview__sector {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.plan-balance-overview__sector-label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.plan-balance-overview__sector-amount {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  font-variant-numeric: tabular-nums lining-nums;
}

.plan-balance-overview__risk-banner {
  min-width: 0;
}

.plan-balance-overview__mobile-toggle {
  min-width: 0;
}

.plan-balance-overview__panels {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.plan-balance-overview__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: var(--jg-space-md);
}

.account-card,
.affiliate-funds-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.account-card--risk {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.account-card__head,
.affiliate-funds-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.account-card__title-group,
.account-card__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.account-card__name {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.account-card__metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
}

.account-card__metric {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.account-card__metric dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.account-card__metric dd {
  margin: 0;
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums lining-nums;
  overflow-wrap: anywhere;
}

.account-card__metric dd.jg-money,
.account-card__metric dd.jg-money--outflow,
.account-card__metric dd.jg-money--risk {
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: keep-all;
}

.account-card__metric dd.account-card__money-group {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
  overflow-wrap: normal;
}

.account-card__money-group .jg-money,
.account-card__money-group .jg-money--outflow {
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: keep-all;
  font-variant-numeric: tabular-nums lining-nums;
}

.account-card__money-sep {
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-regular);
}

.account-card__unknown {
  color: var(--jg-status-warning-ink);
}

.account-card__foot {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}

.plan-balance-overview__subtotals {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.plan-balance-overview__sub-title {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.subtotal-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-sm);
}

.subtotal-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.subtotal-item__name {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.subtotal-item__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}

.subtotal-item__amount {
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums lining-nums;
}

.affiliate-funds-card__sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.affiliate-funds-card__notice {
  margin: 0;
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .plan-balance-overview {
    padding: var(--jg-space-md);
  }

  .plan-balance-overview__grid,
  .plan-balance-overview__summary-strip,
  .subtotal-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .account-card__metrics {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
