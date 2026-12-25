<template>
  <section
    ref="paymentPage"
    class="payment-page jg-responsive-ledger"
  >
    <JgPageHeader title="付款台账">
      <template #actions>
        <JgBusinessHelp
          title="付款台账口径说明"
          placement="bottom-right"
          text="本页展示合同付款申请及历史合同接管确认的期初已付（标明「历史接管期初」，仅用于台账展示与应付核销、不重复扣减当前可用资金）；费用报销、综合采购付款、零星材料付款与暂支放款请在「资金办理工作台」统一办理。"
        />
        <JgBusinessRecordLink
          v-if="canOpenPaymentPlans"
          :to="paymentPlanEntryLocation"
          appearance="button-outline"
          size="medium"
          label="项目资金计划"
        />
        <t-button
          v-if="canOpenFundsWorkbench"
          variant="outline"
          size="medium"
          @click="router.push('/统一资金办理工作台')"
        >
          前往资金办理工作台
        </t-button>
        <JgBusinessRecordLink
          v-if="canCreatePayment"
          :to="createWorkbenchLocation"
          appearance="button-primary"
          size="medium"
          label="新建付款申请"
        />
      </template>
    </JgPageHeader>

    <JgLedgerCard
      :active-tab="activeView"
      class="payment-ledger-card"
      :tabs="paymentTabs"
      title="付款记录"
      :count-text="paymentCountText"
      table-width-mode="auto"
      aria-label="付款台账"
      @update:active-tab="(value) => { activeView = routeLifecycleView(value); }"
    >
      <template #tabs-extra>
        <t-button
          v-if="canExportLedger"
          variant="outline"
          size="medium"
          :disabled="ledgerLoading || Boolean(errorMessage)"
          @click="showExport = true"
        >
          导出当前筛选
        </t-button>
      </template>

      <template #toolbar>
        <JgFilterBar
          v-model:keyword="paymentFilters.keyword"
          v-model:expanded="showFilters"
          filter-mode="server"
          embedded
          keyword-placeholder="搜索编号 / 合同 / 收款方 / 事由 / 经办人"
          keyword-aria-label="搜索付款编号、合同、收款方、事由或经办人"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-search-button="true"
          :show-reset="true"
          :loading="ledgerLoading"
          @search="applyPaymentFilters"
          @reset="resetPaymentFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="payment-filter-select payment-filter-select--project">
              <t-select
                v-model="paymentFilters.projectId"
                :options="optionsForFilter('projectId')"
                size="medium"
                filterable
                clearable
                placeholder="全部项目"
                aria-label="按项目筛选"
                @change="applyPaymentFilters"
              />
            </div>
            <div class="payment-filter-select payment-filter-select--status">
              <t-select
                v-model="paymentFilters.status"
                :options="optionsForFilter('status')"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按审批或实付状态筛选"
                @change="applyPaymentFilters"
              />
            </div>
          </template>

          <template #advanced>
            <div class="payment-advanced-field">
              <span class="payment-advanced-field__label">开始日期</span>
              <t-date-picker
                v-model="paymentFilters.dateFrom"
                value-type="YYYY-MM-DD"
                size="medium"
                clearable
                placeholder="选择开始日期"
                aria-label="筛选开始日期"
                @change="applyPaymentFilters"
              />
            </div>
            <div class="payment-advanced-field">
              <span class="payment-advanced-field__label">结束日期</span>
              <t-date-picker
                v-model="paymentFilters.dateTo"
                value-type="YYYY-MM-DD"
                size="medium"
                clearable
                placeholder="选择结束日期"
                aria-label="筛选结束日期"
                @change="applyPaymentFilters"
              />
            </div>
            <div class="payment-advanced-field mobile-sort jg-mobile-record-list">
              <span class="payment-advanced-field__label">排序</span>
              <t-select
                :value="paymentTablePrefs.sort.value ? `${paymentTablePrefs.sort.value.key}:${paymentTablePrefs.sort.value.direction}` : ''"
                :options="mobileSortOptions"
                size="medium"
                aria-label="选择付款台账排序方式"
                @change="changeMobileSort"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="activeView === 'my_drafts' || errorMessage || exportError"
        #banners
      >
        <t-alert
          v-if="activeView === 'my_drafts'"
          theme="info"
          title="付款申请草稿保存在系统草稿箱"
          message="您在付款工作台填写并暂存的草稿不会进入正式付款台账，请前往付款工作台继续编辑或提交。"
        >
          <template #operation>
            <t-button
              size="small"
              variant="outline"
              @click="router.push('/付款工作台')"
            >
              前往付款工作台
            </t-button>
          </template>
        </t-alert>
        <BusinessFeedback
          v-if="errorMessage"
          state="error"
          title="付款记录暂时无法读取"
          :description="errorMessage"
          action-label="重新加载"
          @action="loadPaymentLedger"
        />
        <p
          v-if="exportError"
          class="ledger-export-error"
          role="alert"
        >
          {{ exportError }}
        </p>
      </template>

      <div
        v-if="!compactRecords && !errorMessage"
        class="jg-desktop-record-list"
      >
        <JgLedgerTable
          v-if="ledgerLoading || filteredPaymentLedgerRows.length"
          scroll-mode="viewport"
          row-key="id"
          size="small"
          :data="filteredPaymentLedgerRows"
          :preferences="paymentTablePrefs"
          :foot-data="paymentPageFootData"
          :loading="ledgerLoading"
          :loading-props="{ delay: 200 }"
          empty-cell-text="—"
          @sort-change="handlePaymentSortChange"
          @reset-preferences="handlePaymentPreferencesReset"
        >
          <template #toolbar-left>
            <span class="payment-toolbar-meta payment-tabular">
              {{ paymentFooterRangeText }}
            </span>
          </template>
          <template #paymentNo="{ row }">
            <div class="payment-no-cell">
              <JgBusinessRecordLink
                :new-tab="!isIntraDomainPaymentPath(row.detailPath)"
                :to="row.detailPath"
                :business-type="row.detailPath ? undefined : 'payment'"
                :record-id="row.detailPath ? undefined : row.id"
                :label="row.paymentNo"
                mono
              />
              <t-tag
                v-if="row.sourceLabel"
                size="small"
                variant="outline"
                theme="warning"
              >
                {{ row.sourceLabel }}
              </t-tag>
              <t-tag
                v-if="row.paymentPlanId"
                size="small"
                variant="light"
                theme="primary"
                data-testid="payment-list-plan-tag"
              >
                <JgBusinessRecordLink
                  :new-tab="false"
                  business-type="project_fund_plan"
                  :record-id="row.paymentPlanId"
                  :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                />
              </t-tag>
              <span
                v-if="row.plannedFundAccountLabel"
                class="payment-no-cell__plan-ref"
              >
                原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel }}
              </span>
            </div>
          </template>
          <template #contractName="{ row }">
            {{ row.contractName || "—" }}
          </template>
          <template #paymentMatter="{ row }">
            <JgLedgerSummaryCell :text="row.paymentMatter" />
          </template>
          <template #counterparty="{ row }">
            {{ row.counterparty || "—" }}
          </template>
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #requestedAmount="{ row }">
            <span class="jg-money">{{ row.requestedAmount }}</span>
          </template>
          <template #paidAmountCents="{ row }">
            <span class="jg-money">{{ formatPaidAmount(row.paidAmountCents) }}</span>
          </template>
          <template #approvalStatus="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.approvalTone)"
              variant="light"
            >
              {{ row.approvalStatus }}
            </t-tag>
          </template>
          <template #paymentStatus="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.paymentTone)"
              variant="light"
            >
              {{ sanitizeLedgerDisplayText(row.paymentStatus, "—") }}
            </t-tag>
          </template>
          <template #pendingOwner="{ row }">
            <JgPendingHandlerCell
              :names="row.currentHandlerNames"
              :mode="row.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle"
              :fallback="row.pendingOwner || row.currentNode"
            />
          </template>
          <template #currentNode="{ row }">
            {{ sanitizeLedgerDisplayText(row.currentNode, "—") }}
          </template>
          <template #createdAt="{ row }">
            <span class="payment-tabular">{{ formatPaymentDateTime(row.createdAt) }}</span>
          </template>
          <template #updatedAt="{ row }">
            <span class="payment-tabular">{{ formatPaymentDateTime(row.updatedAt) }}</span>
          </template>
          <template #returnReason="{ row }">
            <JgLedgerSummaryCell :text="row.returnReason" />
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="!isIntraDomainPaymentPath(row.detailPath)"
              :to="row.detailPath"
              :business-type="row.detailPath ? undefined : 'payment'"
              :record-id="row.detailPath ? undefined : row.id"
              size="small"
              :disabled="ledgerLoading"
              :data-payment-detail-id="row.id"
              :label="row.detailPath ? '查看原单' : '查看详情'"
            />
          </template>
        </JgLedgerTable>

        <JgResultState
          v-else
          empty-title="当前条件下暂无付款记录"
          :empty-description="canCreatePayment ? '可以调整筛选条件；如需发起新申请，请点击下方按钮前往付款工作台。' : '当前岗位为只读或审批查看，暂无可查阅的付款记录，可调整筛选条件。'"
          :empty-actions="canCreatePayment ? [{ label: '新建付款申请', to: '/付款工作台/新建', primary: true }] : []"
        />
      </div>

      <template #mobile>
        <div
          v-if="compactRecords && !errorMessage"
          class="payment-mobile-list"
          :aria-busy="ledgerLoading"
        >
          <JgMobileRecordCard
            v-for="row in filteredPaymentLedgerRows"
            :key="row.id"
            :title="row.counterparty || row.paymentNo"
            :code="row.counterparty ? row.paymentNo : undefined"
            :subtitle="mobilePaymentSubtitle(row)"
            :status-label="sanitizeLedgerDisplayText(row.paymentStatus, '—')"
            :status-tone="statusTagTheme(row.paymentTone)"
            :facts="mobilePaymentFacts(row)"
            :aria-label="row.paymentNo"
          >
            <template #tags>
              <JgStatusTag
                :label="row.approvalStatus"
                :tone="statusTagTheme(row.approvalTone)"
                size="small"
              />
              <t-tag
                v-if="row.sourceLabel"
                size="small"
                variant="outline"
                theme="warning"
              >
                {{ row.sourceLabel }}
              </t-tag>
            </template>
            <template #amount>
              <div class="payment-mobile-amounts">
                <div>
                  <span class="payment-mobile-amounts__label">申请金额</span>
                  <strong class="payment-mobile-amounts__value">
                    <JgAmount
                      :value="normalizeMobileCardAmount(row.requestedAmount)"
                      align="left"
                    />
                  </strong>
                </div>
                <div>
                  <span class="payment-mobile-amounts__label">已实付金额</span>
                  <strong class="payment-mobile-amounts__value">
                    <JgAmount
                      :cents="row.paidAmountCents"
                      align="left"
                    />
                  </strong>
                </div>
              </div>
            </template>
            <template
              v-if="row.paymentPlanId || row.plannedFundAccountLabel"
              #extra
            >
              <div class="payment-mobile-plan-ref">
                <JgBusinessRecordLink
                  v-if="row.paymentPlanId"
                  :new-tab="false"
                  business-type="project_fund_plan"
                  :record-id="row.paymentPlanId"
                  :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                />
                <span v-if="row.plannedFundAccountLabel">
                  原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel }}
                </span>
              </div>
            </template>
            <template #actions>
              <JgBusinessRecordLink
                :new-tab="!isIntraDomainPaymentPath(row.detailPath)"
                :to="row.detailPath"
                :business-type="row.detailPath ? undefined : 'payment'"
                :record-id="row.detailPath ? undefined : row.id"
                appearance="mobile-primary"
                :disabled="ledgerLoading"
                :data-payment-detail-id="row.id"
                :label="row.detailPath ? '查看原单' : '查看详情'"
              />
            </template>
          </JgMobileRecordCard>

          <JgResultState
            v-if="!ledgerLoading && !filteredPaymentLedgerRows.length"
            empty-title="当前条件下暂无付款记录"
            :empty-description="canCreatePayment ? '可以调整筛选条件；如需发起新申请，请点击下方按钮前往付款工作台。' : '当前岗位为只读或审批查看，暂无可查阅的付款记录，可调整筛选条件。'"
            :empty-actions="canCreatePayment ? [{ label: '新建付款申请', to: '/付款工作台/新建', primary: true }] : []"
          />
        </div>
      </template>

      <template #footer>
        <div class="payment-footer-bar">
          <div class="payment-footer-bar__meta">
            <span v-if="!errorMessage">
              {{ paymentFooterRangeText }}
            </span>
            <p class="payment-footer-bar__scope">
              {{ errorMessage
                ? "数据成功加载后，将在此说明本次展示范围。"
                : paymentPaginationBlockReason }}
            </p>
          </div>
          <t-pagination
            v-if="!errorMessage && hasMultiplePaymentPages"
            :current="lifecycleMeta.page"
            :page-size="lifecycleMeta.pageSize"
            :total="lifecycleMeta.total"
            :show-page-size="false"
            @current-change="changeLifecyclePage"
          />
        </div>
      </template>
    </JgLedgerCard>

    <BusinessStatusSummary
      class="ledger-summary"
      :items="summaryValues"
      appearance="metrics"
    />

    <RegisteredPaymentExecutionPanel @recorded="refreshPaymentViews" />
    <ContractRelationshipLedger
      ref="relationshipLedger"
      initial-section="payments"
    />

    <section
      class="payment-rules"
      aria-label="付款办理规则"
    >
      <div>
        <strong>付款办理规则</strong>
        <span>审批通过不等于实际付款。</span>
      </div>
      <t-button
        size="small"
        variant="text"
        @click="showPaymentRules = !showPaymentRules"
      >
        {{ showPaymentRules ? "收起规则" : "查看规则" }}
      </t-button>
      <ul v-if="showPaymentRules">
        <li
          v-for="rule in paymentRules"
          :key="rule"
        >
          {{ rule }}
        </li>
      </ul>
    </section>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出付款台账"
      :row-count="lifecycleMeta.total"
      :filters="exportFilters"
      :columns="exportColumns"
      :visible-column-keys="visibleExportColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />
  </section>
</template>

<script setup lang="ts">
import RegisteredPaymentExecutionPanel from "./RegisteredPaymentExecutionPanel.vue";
import { formatUnknownApiError } from "../../api/error-message";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import { canPerform, hasNavigationEntryAccess, type DraftLedgerView } from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  formatCentsBigIntYuan,
  sumCentsValues,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  downloadPaymentLedgerExport,
  fetchPaymentLifecycleLedger,
  fetchProjects,
  type PaymentLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import { canExportContractSettlementLedger } from "../business-readonly-access";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgAmount from "../../components/JgAmount.vue";
import JgMobileRecordCard, {
  normalizeMobileCardAmount,
  type JgMobileRecordFact
} from "../../components/JgMobileRecordCard.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import { centsTextToYuanText } from "../../lib/money";
import type {
  PaymentFilterKey,
  PaymentLedgerFilters,
  PaymentLedgerRow,
  PaymentTone
} from "./payment-list.config";
import {
  DEFAULT_PAYMENT_LEDGER_SORT,
  PAYMENT_LEDGER_COLUMN_DEFINITIONS,
  emptyPaymentLedgerFilters,
  formatPaymentDateTime,
  normalizePaymentStatusQuery,
  paymentLedgerFilterOptions,
  paymentPaginationBlockReason,
  paymentRules,
  paymentSummaryItems,
  resolveNextPaymentTableSort,
  toPaymentSortQueryParam
} from "./payment-list.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const canOpenFundsWorkbench = computed(() =>
  hasNavigationEntryAccess(
    "fund_handling_workbench",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const canOpenPaymentPlans = computed(() =>
  hasNavigationEntryAccess(
    "project_fund_plan",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const paymentPlanEntryLocation = computed(() =>
  paymentFilters.projectId
    ? { path: "/项目资金计划", query: { projectId: paymentFilters.projectId } }
    : "/项目资金计划"
);
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(auth.user?.roleKeys ?? [])
);
const canCreatePayment = computed(() =>
  canPerform("payment.create", [
    ...(auth.user?.roleKeys ?? []),
    ...(auth.user?.globalRoleKeys ?? [])
  ])
);
const errorMessage = ref("");
const paymentLedgerRows = ref<(PaymentLedgerRow & PaymentLifecycleLedgerRow)[]>([]);
const paymentFilters = reactive(emptyPaymentLedgerFilters());
const paymentPage = ref<HTMLElement | null>(null);
interface PaymentLedgerPosition {
  userId: string;
  paymentId: string;
  filters: PaymentLedgerFilters;
  sort: PersonalTableSort | null;
  page: number;
}

const historyPosition = window.history.state?.paymentLedgerPosition as PaymentLedgerPosition | undefined;
const returnPosition = historyPosition?.userId === auth.user?.id ? historyPosition : undefined;
let pendingReturnFocus = returnPosition?.paymentId;
const displayedFilters = ref({ ...paymentFilters });
const ledgerLoading = ref(false);
let ledgerGeneration = 0;
const relationshipLedger = ref<{ refresh: () => Promise<void> } | null>(null);
const showFilters = ref(false);
const compactRecords = useCompactViewport();
const showPaymentRules = ref(false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");
const mobileSortOptions = [
  { value: "createdAt:desc", label: "最新提交优先（默认）" },
  { value: "createdAt:asc", label: "最早提交优先" },
  { value: "updatedAt:desc", label: "最近更新优先" },
  { value: "updatedAt:asc", label: "最早更新优先" },
  { value: "requestedAmount:desc", label: "申请金额从高到低" },
  { value: "requestedAmount:asc", label: "申请金额从低到高" },
  { value: "paidAmountCents:desc", label: "已实付金额从高到低" },
  { value: "paidAmountCents:asc", label: "已实付金额从低到高" }
];
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const lifecycleViews = new Set<DraftLedgerView>([
  "formal_ledger",
  "my_drafts",
  "returned_for_revision",
  "ended"
]);
function routeLifecycleView(value: unknown): DraftLedgerView {
  return typeof value === "string" && lifecycleViews.has(value as DraftLedgerView)
    ? value as DraftLedgerView
    : "formal_ledger";
}
const activeView = ref<DraftLedgerView>(routeLifecycleView(route.query.view));
const paymentTablePrefs = useTablePreferences<PaymentLedgerRow>({
  pageId: "payment-ledger",
  schemaVersion: 6,
  userId: () => auth.user?.id,
  columns: PAYMENT_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: DEFAULT_PAYMENT_LEDGER_SORT
});
let lastAppliedPaymentSort: PersonalTableSort | null = paymentTablePrefs.sort.value
  ? { ...paymentTablePrefs.sort.value }
  : { ...DEFAULT_PAYMENT_LEDGER_SORT };
const ledgerSummary = ref<{
  formalRequestedAmountCents: string;
  formalPaidAmountCents: string;
  pendingApproval: number;
  pendingPayment: number;
  partiallyPaid?: number;
  paid: number;
}>({
  formalRequestedAmountCents: "0",
  formalPaidAmountCents: "0",
  pendingApproval: 0,
  pendingPayment: 0,
  partiallyPaid: 0,
  paid: 0
});
const lifecycleSummary = ref({
  formal_ledger: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const lifecycleMeta = ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 });

const partiallyPaidCount = computed<number | null>(() => {
  const serverCount = (ledgerSummary.value as { partiallyPaid?: unknown }).partiallyPaid;
  if (typeof serverCount === "number" && Number.isFinite(serverCount) && serverCount >= 0) {
    return serverCount;
  }
  if (
    activeView.value === "formal_ledger" &&
    paymentLedgerRows.value.length === lifecycleSummary.value.formal_ledger
  ) {
    return paymentLedgerRows.value.filter((row) => row.paymentStatus === "部分付款").length;
  }
  return null;
});

const summaryValues = computed(() => {
  const values: Array<string | number | null> = [
    `¥${centsTextToYuanText(ledgerSummary.value.formalRequestedAmountCents)}`,
    `¥${centsTextToYuanText(ledgerSummary.value.formalPaidAmountCents)}`,
    ledgerSummary.value.pendingApproval,
    ledgerSummary.value.pendingPayment,
    partiallyPaidCount.value,
    ledgerSummary.value.paid
  ];

  return paymentSummaryItems.map((item, index) => ({
    ...item,
    value: errorMessage.value || values[index] === null ? "—" : String(values[index] ?? 0)
  }));
});
const filteredPaymentLedgerRows = computed(() => paymentLedgerRows.value);
const paymentPageFootData = computed(() => {
  if (!filteredPaymentLedgerRows.value.length) return [];
  const requested = sumDisplayAmounts(
    filteredPaymentLedgerRows.value.map((row) => row.requestedAmount)
  );
  const paid = sumCentsValues(
    filteredPaymentLedgerRows.value.map((row) => row.paidAmountCents)
  );
  const firstColKey = String(paymentTablePrefs.resolvedColumns.value[0]?.colKey ?? "paymentNo");
  return [
    {
      [firstColKey]: `本页合计（${filteredPaymentLedgerRows.value.length} 笔）`,
      requestedAmount: requested.count > 0 ? formatCentsBigIntYuan(requested.totalCents) : "—",
      paidAmountCents: paid.count > 0 ? formatCentsBigIntYuan(paid.totalCents) : "—"
    }
  ];
});
const syncedPaymentPage = computed({
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});
let syncingExternalPaymentQuery = false;
const paymentUrlSync = useUrlQuerySync({
  route,
  router,
  fields: {
    view: {
      type: "enum",
      state: activeView,
      allowed: ["formal_ledger", "my_drafts", "returned_for_revision", "ended"],
      defaultValue: "formal_ledger",
      parse: routeLifecycleView,
      keepDefault: true,
      debounceMs: 0
    },
    q: { type: "string", state: toRef(paymentFilters, "keyword") },
    projectId: { type: "string", state: toRef(paymentFilters, "projectId"), debounceMs: 0 },
    status: { type: "string", state: toRef(paymentFilters, "status"), debounceMs: 0 },
    dateFrom: { type: "string", state: toRef(paymentFilters, "dateFrom"), debounceMs: 0 },
    dateTo: { type: "string", state: toRef(paymentFilters, "dateTo"), debounceMs: 0 },
    page: { type: "page", state: syncedPaymentPage }
  },
  onExternalSync: () => {
    syncingExternalPaymentQuery = true;
    void loadPaymentLedger();
    queueMicrotask(() => {
      syncingExternalPaymentQuery = false;
    });
  }
});
const filterOptions = computed(() => paymentLedgerFilterOptions(paymentLedgerRows.value));
const serverExportColumns = ref<Array<{ key: string; header: string; required: boolean }>>([]);
const exportColumns = computed(() => serverExportColumns.value.map((column) => ({
  key: column.key,
  label: column.header,
  required: column.required
})));
function exportColumnKey(key: string) {
  if (key === "requestedAmount") return "requestedAmountYuan";
  if (key === "paidAmountCents") return "paidAmountYuan";
  if (key === "createdAt") return "createdAtIso";
  if (key === "updatedAt") return "updatedAtIso";
  return key;
}
const visibleExportColumnKeys = computed(() =>
  paymentTablePrefs.visibleColumnKeys.value
    .filter((key) => key !== "operation")
    .map(exportColumnKey)
);
const paymentTabs = computed<JgLedgerCardTab[]>(() => [
  { value: "formal_ledger", label: "正式台账", count: lifecycleSummary.value.formal_ledger },
  { value: "my_drafts", label: "我的草稿", count: lifecycleSummary.value.my_drafts },
  { value: "returned_for_revision", label: "退回待修改", count: lifecycleSummary.value.returned_for_revision },
  { value: "ended", label: "已结束", count: lifecycleSummary.value.ended }
]);
const activeAdvancedFilterCount = computed(() =>
  [paymentFilters.dateFrom, paymentFilters.dateTo].filter((value) => Boolean(value.trim())).length
);
const hasActiveFilters = computed(() =>
  Boolean(
    paymentFilters.keyword.trim() ||
    paymentFilters.projectId ||
    paymentFilters.status ||
    activeAdvancedFilterCount.value > 0
  )
);
const hasMultiplePaymentPages = computed(() => lifecycleMeta.value.total > lifecycleMeta.value.pageSize);
const paymentFooterRangeText = computed(() => {
  const count = lifecycleMeta.value.total;
  const page = lifecycleMeta.value.page;
  const pages = Math.max(1, lifecycleMeta.value.totalPages);
  return `共 ${count} 条（第 ${page} / ${pages} 页）`;
});
const paymentCountText = computed(() => {
  if (errorMessage.value) return "当前记录暂不可用";
  const count = lifecycleMeta.value.total;
  return hasActiveFilters.value ? `筛选命中 ${count} 条` : "";
});
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (displayedFilters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: displayedFilters.value.keyword.trim() });
  }
  const project = projectOptions.value.find((option) => option.value === displayedFilters.value.projectId);
  if (project) {
    chips.push({ key: "projectId", label: "项目", valueLabel: project.label });
  }
  if (displayedFilters.value.status) {
    chips.push({
      key: "status",
      label: "审批/实付状态",
      valueLabel: sanitizeLedgerDisplayText(displayedFilters.value.status, "已选状态")
    });
  }
  if (displayedFilters.value.dateFrom) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: displayedFilters.value.dateFrom });
  }
  if (displayedFilters.value.dateTo) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: displayedFilters.value.dateTo });
  }
  return chips;
});
const exportFilters = computed(() => {
  const filters: Array<{ label: string; value: string }> = [];
  const project = projectOptions.value.find((option) => option.value === displayedFilters.value.projectId);
  if (project) filters.push({ label: "项目", value: project.label });
  if (displayedFilters.value.dateFrom) filters.push({ label: "开始日期", value: displayedFilters.value.dateFrom });
  if (displayedFilters.value.dateTo) filters.push({ label: "结束日期", value: displayedFilters.value.dateTo });
  if (displayedFilters.value.status) filters.push({ label: "审批/实付状态", value: displayedFilters.value.status });
  if (displayedFilters.value.keyword.trim()) filters.push({ label: "关键词", value: displayedFilters.value.keyword.trim() });
  return filters;
});

function removeFilterChip(key: string) {
  if (key === "keyword") paymentFilters.keyword = "";
  else if (key === "projectId") paymentFilters.projectId = "";
  else if (key === "status") paymentFilters.status = "";
  else if (key === "dateFrom") paymentFilters.dateFrom = "";
  else if (key === "dateTo") paymentFilters.dateTo = "";
  applyPaymentFilters();
}

const FIXED_PAYMENT_LEDGER_STATUS_OPTIONS = [
  "草稿",
  "审批中",
  "已退回",
  "已撤回",
  "已批待付",
  "部分付款",
  "已付款",
  "已通过",
  "已作废",
  "已放弃"
] as const;

function optionsForFilter(key: PaymentFilterKey) {
  if (key === "keyword" || key === "dateFrom" || key === "dateTo") return [];
  if (key === "projectId") {
    return [{ label: "全部项目", value: "" }, ...projectOptions.value];
  }
  const merged = new Set<string>(FIXED_PAYMENT_LEDGER_STATUS_OPTIONS);
  for (const option of filterOptions.value.status) {
    if (option.value) merged.add(option.value);
  }
  const selected = paymentFilters.status.trim();
  if (selected) merged.add(selected);
  return [
    { label: "全部状态", value: "" },
    ...[...merged].map((value) => ({ label: value, value }))
  ];
}

const createWorkbenchLocation = computed(() => {
  const project =
    (typeof route.query.projectId === "string" ? route.query.projectId.trim() : "") ||
    (typeof route.query.project === "string" ? route.query.project.trim() : "");
  return project
    ? { path: "/付款工作台/新建", query: { project } }
    : "/付款工作台/新建";
});

function applyPaymentFilters() {
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function resetPaymentFilters() {
  Object.assign(paymentFilters, emptyPaymentLedgerFilters());
  paymentTablePrefs.setSort({ ...DEFAULT_PAYMENT_LEDGER_SORT });
  lastAppliedPaymentSort = { ...DEFAULT_PAYMENT_LEDGER_SORT };
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function handlePaymentSortChange() {
  const nextSort = resolveNextPaymentTableSort(
    paymentTablePrefs.sort.value,
    lastAppliedPaymentSort,
    DEFAULT_PAYMENT_LEDGER_SORT
  );
  if (
    paymentTablePrefs.sort.value?.key !== nextSort.key ||
    paymentTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    paymentTablePrefs.setSort(nextSort);
  }
  lastAppliedPaymentSort = { ...nextSort };
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function handlePaymentPreferencesReset() {
  lastAppliedPaymentSort = paymentTablePrefs.sort.value
    ? { ...paymentTablePrefs.sort.value }
    : { ...DEFAULT_PAYMENT_LEDGER_SORT };
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function changeMobileSort(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) {
    paymentTablePrefs.setSort({ ...DEFAULT_PAYMENT_LEDGER_SORT });
    lastAppliedPaymentSort = { ...DEFAULT_PAYMENT_LEDGER_SORT };
  } else {
    const [sortBy, direction] = raw.split(":");
    const nextSort: PersonalTableSort | null = sortBy
      ? { key: sortBy, direction: direction === "asc" ? "asc" : "desc" }
      : null;
    paymentTablePrefs.setSort(nextSort);
    lastAppliedPaymentSort = nextSort ? { ...nextSort } : { ...DEFAULT_PAYMENT_LEDGER_SORT };
  }
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function mobilePaymentSubtitle(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  return [
    row.project,
    row.contractName && row.contractName !== "—" ? row.contractName : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function formatMobilePendingHandler(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const names = (row.currentHandlerNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length > 0) {
    const modeHint =
      names.length > 1
        ? row.currentHandlerMode === "any"
          ? "（任一办理）"
          : row.currentHandlerMode === "all"
            ? "（会签）"
            : ""
        : "";
    const joined = `${names.join("、")}${modeHint}`;
    const subtitle = row.currentHandlerSubtitle?.trim();
    return subtitle ? `${joined} · ${subtitle}` : joined;
  }
  const fallback = row.pendingOwner?.trim();
  if (fallback && fallback !== "-" && fallback !== "—") {
    return fallback;
  }
  return sanitizeLedgerDisplayText(row.currentNode, "—");
}

function mobilePaymentFacts(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (row.signingParty && row.signingParty !== "待确定") {
    facts.push({ key: "signingParty", label: "付款主体", value: row.signingParty });
  }
  facts.push(
    { key: "initiatorName", label: "经办人", value: row.initiatorName || "—" },
    { key: "pendingOwner", label: "当前待办人", value: formatMobilePendingHandler(row) },
    { key: "createdAt", label: "提交时间", value: row.createdAt ? formatPaymentDateTime(row.createdAt) : "—", mono: true }
  );
  if (row.paymentMatter && row.paymentMatter !== "—") {
    facts.push({ key: "paymentMatter", label: "付款事由", value: row.paymentMatter, fullWidth: true });
  }
  return facts;
}

function isIntraDomainPaymentPath(detailPath?: string): boolean {
  return !detailPath || detailPath.startsWith("/付款管理");
}

function formatPaidAmount(amountCents: string | undefined) {
  return amountCents == null ? "—" : `¥${centsTextToYuanText(amountCents)}`;
}

function ledgerQueryParams(filters: PaymentLedgerFilters) {
  return {
    projectId: filters.projectId || undefined,
    dateFrom: filters.dateFrom || undefined,
    dateTo: filters.dateTo || undefined,
    status: filters.status || undefined,
    keyword: filters.keyword.trim() || undefined,
    sort: toPaymentSortQueryParam(paymentTablePrefs.sort.value)
  };
}

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    await downloadPaymentLedgerExport(activeView.value, {
      ...ledgerQueryParams(displayedFilters.value),
      columns: visibleExportColumnKeys.value.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出付款台账失败");
  } finally {
    exporting.value = false;
  }
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return;
  const project = projectOptions.value.find(
    (option) => option.value === value.trim() || option.label === value.trim()
  );
  if (project) paymentFilters.projectId = project.value;
}

async function loadPaymentLedger() {
  const request = ++ledgerGeneration;
  const filters = { ...paymentFilters };
  ledgerLoading.value = true;
  errorMessage.value = "";
  try {
    const result = await fetchPaymentLifecycleLedger(
      activeView.value,
      lifecycleMeta.value.page,
      lifecycleMeta.value.pageSize,
      ledgerQueryParams(filters)
    );
    if (request !== ledgerGeneration) return;
    const lastPage = Math.max(1, result.pagination.totalPages);
    if (result.pagination.page > lastPage) {
      lifecycleMeta.value.page = lastPage;
      await loadPaymentLedger();
      return;
    }
    displayedFilters.value = filters;
    serverExportColumns.value = result.columns ?? [];
    paymentLedgerRows.value = result.rows;
    ledgerSummary.value = result.statistics;
    lifecycleSummary.value = result.viewCounts;
    lifecycleMeta.value = result.pagination;
  } catch (error) {
    if (request !== ledgerGeneration) return;
    const reason = formatUnknownApiError(error, "未知错误");
    errorMessage.value = `付款记录读取失败：${reason}。这不代表当前没有付款记录；本页统计与台账暂不可用于判断，请检查网络与权限后重试。`;
  } finally {
    if (request === ledgerGeneration) ledgerLoading.value = false;
  }
  if (request !== ledgerGeneration || !pendingReturnFocus) return;
  await nextTick();
  if (request !== ledgerGeneration || !paymentPage.value) return;
  const rowAction = Array.from(
    paymentPage.value.querySelectorAll<HTMLButtonElement>("[data-payment-detail-id]")
  ).find((button) => button.dataset.paymentDetailId === pendingReturnFocus && button.offsetParent);
  pendingReturnFocus = undefined;
  const keyword = paymentPage.value.querySelector<HTMLInputElement>(".jg-filter-bar__keyword input");
  (rowAction ?? keyword)?.focus();
}

onBeforeUnmount(() => { ledgerGeneration++; });

function refreshPaymentViews() {
  void loadPaymentLedger();
  void relationshipLedger.value?.refresh();
}

function changeLifecyclePage(page: number) {
  lifecycleMeta.value.page = page;
  void loadPaymentLedger();
}

function statusTagTheme(tone: PaymentTone) {
  return tone;
}

watch(
  () => paymentTablePrefs.storageKey.value,
  () => {
    lastAppliedPaymentSort = paymentTablePrefs.sort.value
      ? { ...paymentTablePrefs.sort.value }
      : { ...DEFAULT_PAYMENT_LEDGER_SORT };
  }
);
watch(
  () => [route.query.projectId, route.query.project, route.query.status, route.query.q] as const,
  ([projectIdQuery, legacyProjectQuery, statusQuery, keywordQuery]) => {
    if (typeof projectIdQuery === "string" && projectIdQuery.trim()) {
      paymentFilters.projectId = projectIdQuery.trim();
    } else {
      applyRouteProjectFilter(legacyProjectQuery);
    }
    const normalizedStatus = normalizePaymentStatusQuery(
      Array.isArray(statusQuery) ? statusQuery[0] : statusQuery
    );
    if (normalizedStatus && paymentFilters.status !== normalizedStatus) {
      paymentFilters.status = normalizedStatus;
    }
    const rawKeyword = Array.isArray(keywordQuery) ? keywordQuery[0] : keywordQuery;
    if (typeof rawKeyword === "string" && rawKeyword.trim() && paymentFilters.keyword !== rawKeyword.trim()) {
      paymentFilters.keyword = rawKeyword.trim();
    }
  },
  { immediate: true }
);
watch(activeView, () => {
  if (syncingExternalPaymentQuery) return;
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
});

onMounted(async () => {
  if (route.query.view !== activeView.value) {
    paymentUrlSync.flush();
  }
  try {
    const projects = await fetchProjects();
    projectOptions.value = projects.map((project) => ({ label: project.name, value: project.id }));
  } catch {
    projectOptions.value = [];
  }
  if (returnPosition) {
    Object.assign(paymentFilters, returnPosition.filters);
    paymentTablePrefs.setSort(returnPosition.sort);
    lastAppliedPaymentSort = returnPosition.sort
      ? { ...returnPosition.sort }
      : { ...DEFAULT_PAYMENT_LEDGER_SORT };
    lifecycleMeta.value.page = returnPosition.page;
  } else {
    if (typeof route.query.projectId === "string" && route.query.projectId.trim()) {
      paymentFilters.projectId = route.query.projectId.trim();
    } else {
      applyRouteProjectFilter(route.query.project);
    }
    const normalizedStatus = normalizePaymentStatusQuery(
      Array.isArray(route.query.status) ? route.query.status[0] : route.query.status
    );
    if (normalizedStatus) {
      paymentFilters.status = normalizedStatus;
    }
    const rawQ = Array.isArray(route.query.q) ? route.query.q[0] : route.query.q;
    if (typeof rawQ === "string" && rawQ.trim()) {
      paymentFilters.keyword = rawQ.trim();
    }
  }
  void loadPaymentLedger();
});
</script>

<style scoped>
.payment-page {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.filter-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 150px;
}

.filter-field--keyword {
  min-width: 240px;
  flex: 0 1 var(--jg-layout-filter-keyword-width);
  max-width: 320px;
}

.filter-field > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.column-settings {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.payment-rules {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-rules > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: baseline;
}

.payment-rules strong {
  font-size: var(--jg-font-size-body);
}

.payment-rules span,
.payment-rules li {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-rules ul {
  display: flex;
  flex: 1 0 100%;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-xl);
  margin: 0;
  padding: var(--jg-space-xs) 0 0 var(--jg-space-lg);
}

.column-settings strong {
  font-size: var(--jg-font-size-body);
}

.ledger-section {
  min-width: 0;
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.ledger-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.ledger-heading h2,
.ledger-heading p,
.ledger-footer p {
  margin: 0;
}

.ledger-heading h2 {
  font-size: var(--jg-font-size-section-title);
  line-height: var(--jg-line-height-title);
}

.ledger-heading > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.ledger-footer {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.ledger-error {
  margin: var(--jg-space-md) var(--jg-space-lg);
}

.ledger-section :deep(.t-empty) {
  padding: var(--jg-space-xxl);
}

.ledger-export-error {
  margin: var(--jg-space-md) var(--jg-space-lg) 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.ledger-footer {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.ledger-footer span {
  flex: 0 0 auto;
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within),
:deep(.t-checkbox:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}

.mobile-sort {
  display: none;
}

.applied-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.ledger-summary {
  margin: var(--jg-space-md) var(--jg-space-lg);
}

.payment-mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.payment-mobile-amounts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.payment-mobile-amounts__label {
  display: block;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-mobile-amounts__value {
  display: block;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-bold);
  font-variant-numeric: tabular-nums;
}

.payment-mobile-plan-ref {
  display: grid;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-record {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-record__summary,
.payment-record__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.payment-record__summary > div {
  min-width: 0;
  overflow-wrap: anywhere;
}

.payment-record__summary span {
  display: block;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-record__amounts {
  display: grid;
  flex-shrink: 0;
  gap: var(--jg-space-xs);
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.payment-record__amounts dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-record__amounts dd {
  margin: 0;
  font-weight: var(--jg-font-weight-semibold);
}

.payment-record__actions {
  align-items: center;
}

.payment-record__actions .t-button {
  flex-shrink: 0;
}

.payment-record__statuses {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.payment-ledger-card__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.payment-ledger-tabs {
  min-width: 0;
}

.payment-ledger-tabs :deep(.t-tabs__header) {
  background: transparent;
}

.payment-ledger-tabs :deep(.t-tabs__nav-container::after) {
  display: none;
}

.payment-ledger-card__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-ledger-banner {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.payment-ledger-card :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.payment-toolbar-meta {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-tabular {
  font-variant-numeric: tabular-nums;
}

.payment-filter-select {
  min-width: 150px;
}

.payment-filter-select--project {
  flex: 0 1 196px;
}

.payment-filter-select--status {
  flex: 0 1 164px;
}

.payment-advanced-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 170px;
}

.payment-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.payment-footer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  width: 100%;
}

.payment-footer-bar__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-footer-bar__scope {
  margin: 0;
}

.payment-no-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.payment-no-cell__plan-ref {
  flex-basis: 100%;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 1023px) {
  .filter-field,
  .filter-field--keyword {
    min-width: 0;
    flex: 1 1 var(--jg-layout-form-field-min-width-compact);
    max-width: 100%;
  }
}

@media (max-width: 767px) {
  .payment-ledger-card__count {
    display: none;
  }
  .payment-ledger-card :deep(.t-tabs__nav-item) {
    padding-inline: var(--jg-space-xs);
    font-size: var(--jg-font-size-meta);
  }
  .payment-ledger-card :deep(.t-tabs__nav-wrap.t-is-scrollable .t-tabs__nav-scroll) {
    margin-inline: var(--jg-space-xl);
  }
  .mobile-sort.jg-mobile-record-list {
    display: grid;
  }
  .filter-field,
  .filter-field--keyword {
    min-width: 0;
  }
  .payment-filter-select,
  .payment-filter-select--project,
  .payment-filter-select--status,
  .payment-advanced-field {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
}
</style>
