<template>
  <section
    ref="paymentPage"
    class="payment-page jg-responsive-ledger"
  >
    <JgPageHeader title="合同付款台账">
      <template #actions>
        <JgBusinessHelp
          title="合同付款台账口径说明"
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

    <BusinessStatusSummary
      class="ledger-summary"
      :items="summaryValues"
      appearance="metrics"
    />

    <t-tabs
      :value="activePageTab"
      aria-label="合同付款台账模块切换"
      @change="handlePageTabChange"
    >
      <t-tab-panel
        value="records"
        label="付款记录"
      >
        <template #label>
          <span
            role="tab"
            :aria-selected="activePageTab === 'records' ? 'true' : 'false'"
          >付款记录</span>
        </template>
      </t-tab-panel>
      <t-tab-panel
        v-if="canViewRegisteredExecutions"
        value="executions"
        :label="executionTabLabel"
      >
        <template #label>
          <span
            role="tab"
            :aria-selected="activePageTab === 'executions' ? 'true' : 'false'"
          >{{ executionTabLabel }}</span>
        </template>
      </t-tab-panel>
      <t-tab-panel
        value="relationship"
        label="签约关系对账"
      >
        <template #label>
          <span
            role="tab"
            :aria-selected="activePageTab === 'relationship' ? 'true' : 'false'"
          >签约关系对账</span>
        </template>
      </t-tab-panel>
    </t-tabs>

    <JgLedgerCard
      v-if="activePageTab === 'records'"
      :active-tab="activeView"
      class="payment-ledger-card"
      :tabs="paymentTabs"
      title="付款记录"
      :count-text="paymentCountText"
      table-width-mode="auto"
      aria-label="合同付款台账"
      @update:active-tab="handleLifecycleViewChange"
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
          mobile-drawer
          mobile-drawer-title="筛选付款记录"
          :mobile-result-count="lifecycleMeta.total"
          :mobile-active-filter-count="mobileActivePaymentFilterCount"
          keyword-placeholder="搜索编号 / 合同 / 付款方 / 收款方 / 事由 / 经办人"
          keyword-aria-label="搜索付款编号、合同、付款方、收款方、事由或经办人"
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
          <template
            v-if="activeView === 'formal_ledger'"
            #mobile-quick
          >
            <t-button
              v-for="statusLabel in MOBILE_PAYMENT_QUICK_STATUSES"
              :key="statusLabel"
              size="small"
              :variant="paymentFilters.status === statusLabel ? 'base' : 'outline'"
              :theme="paymentFilters.status === statusLabel ? 'primary' : 'default'"
              @click="togglePaymentQuickStatus(statusLabel)"
            >
              {{ statusLabel }}
            </t-button>
          </template>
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
                aria-label="选择合同付款台账排序方式"
                @change="changeMobileSort"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="legacyDraftViewNoticeVisible || errorMessage || exportError"
        #banners
      >
        <t-alert
          v-if="legacyDraftViewNoticeVisible"
          theme="info"
          close
          message="付款申请草稿已统一保存在付款工作台草稿箱，当前已自动切回正式台账。"
          @close="legacyDraftViewNoticeVisible = false"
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
          @row-click="handlePaymentRowClick"
        >
          <template #matterSummary="{ row }">
            <JgRecordSummaryCell
              :title="paymentMatterTitle(row)"
              :eyebrow="row.sourceLabel || undefined"
              :eyebrow-tone="row.sourceLabel ? 'warning' : 'default'"
              :code="row.paymentNo"
              :code-to="row.detailPath || undefined"
              :code-business-type="row.detailPath ? undefined : 'payment'"
              :code-record-id="row.detailPath ? undefined : row.id"
              :code-new-tab="!isIntraDomainPaymentPath(row.detailPath)"
              :subtitle="row.project || undefined"
              :secondary-items="paymentMatterSecondaryItems(row)"
            >
              <template
                v-if="paymentNatureSummaryText(row)"
                #eyebrow-extra
              >
                <span class="payment-nature-summary">{{ paymentNatureSummaryText(row) }}</span>
              </template>
              <template
                v-if="row.paymentPlanId || row.plannedFundAccountLabel"
                #extra
              >
                <span
                  v-if="row.paymentPlanId"
                  data-testid="payment-list-plan-tag"
                >
                  <JgBusinessRecordLink
                    :new-tab="false"
                    business-type="project_fund_plan"
                    :record-id="row.paymentPlanId"
                    :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                    size="small"
                    stop-propagation
                  />
                </span>
                <span v-if="row.plannedFundAccountLabel">
                  原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel }}
                </span>
              </template>
            </JgRecordSummaryCell>
          </template>
          <template #counterparty="{ row }">
            <JgPartyPair
              :payer-name="row.signingParty"
              :payee-name="row.counterparty"
              payer-label="付款方"
              payee-label="收款方"
              layout="stack"
            />
          </template>
          <template #requestedAmount="{ row }">
            <div
              v-if="row?.__isFoot || !row?.id"
              class="payment-amount-cell"
            >
              <span>{{ row?.requestedAmount || "—" }}</span>
              <span
                v-if="row?.paidAmountCents"
                class="payment-amount-cell__sub"
              >
                已实付 {{ row.paidAmountCents }}
              </span>
            </div>
            <div
              v-else
              class="payment-amount-cell"
            >
              <JgAmount
                :value="normalizeMobileCardAmount(row.requestedAmount)"
                hide-symbol
              />
              <span class="payment-amount-cell__sub">
                已实付
                <JgAmount
                  :cents="row.paidAmountCents"
                  hide-symbol
                />
              </span>
            </div>
          </template>
          <template #requestedAmountFoot="{ row }">
            <div class="payment-amount-cell">
              <JgAmount
                v-if="row?.requestedTotalCents !== null && row?.requestedTotalCents !== undefined"
                :cents="row.requestedTotalCents"
                hide-symbol
              />
              <span v-else>{{ row?.requestedAmount || "—" }}</span>
              <span
                v-if="row?.paidTotalCents !== null && row?.paidTotalCents !== undefined"
                class="payment-amount-cell__sub"
              >
                已实付
                <JgAmount
                  :cents="row.paidTotalCents"
                  hide-symbol
                />
              </span>
            </div>
          </template>
          <template #initiatorName="{ row }">
            <div class="payment-dual-cell">
              <span class="payment-dual-cell__primary payment-dual-cell__nowrap">
                {{ row.initiatorName || "—" }}
              </span>
              <span class="payment-dual-cell__sub payment-dual-cell__nowrap payment-tabular">
                {{ formatPaymentDateTime(row.createdAt) }}
              </span>
            </div>
          </template>
          <template #paymentStatus="{ row }">
            <div class="payment-status-cell">
              <div class="payment-status-cell__head">
                <JgStatusTag
                  variant="dot"
                  :label="sanitizeLedgerDisplayText(row.paymentStatus, '—')"
                  :tone="statusTagTheme(row.paymentTone)"
                />
                <span
                  v-if="secondaryApprovalStatusText(row)"
                  class="payment-status-cell__approval"
                >
                  {{ secondaryApprovalStatusText(row) }}
                </span>
              </div>
              <JgPendingHandlerCell
                v-if="hasPaymentPendingHandler(row)"
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :fallback="row.pendingOwner || row.currentNode"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </div>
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
                stop-propagation
              />
              <span
                v-if="row.sourceLabel"
                class="payment-source-eyebrow"
              >
                {{ row.sourceLabel }}
              </span>
            </div>
          </template>
          <template #contractName="{ row }">
            {{ row.contractName || "—" }}
          </template>
          <template #paymentMatter="{ row }">
            <JgLedgerSummaryCell :text="row.paymentMatter" />
          </template>
          <template #paidAmountCents="{ row }">
            <JgAmount
              :cents="row.paidAmountCents"
              hide-symbol
            />
          </template>
          <template #paidAmountFoot="{ row }">
            <div class="payment-amount-cell">
              <JgAmount
                v-if="row?.paidTotalCents !== null && row?.paidTotalCents !== undefined"
                :cents="row.paidTotalCents"
                hide-symbol
              />
              <span v-else>{{ row?.paidAmountCents || "—" }}</span>
            </div>
          </template>
          <template #approvalStatus="{ row }">
            <JgStatusTag
              variant="dot"
              :label="sanitizeLedgerDisplayText(row.approvalStatus, '—')"
              :tone="statusTagTheme(row.approvalTone)"
            />
          </template>
          <template #pendingOwner="{ row }">
            <JgPendingHandlerCell
              :names="row.currentHandlerNames"
              :mode="row.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle"
              :fallback="row.pendingOwner || row.currentNode"
              :my-approval-turn-state="row.myApprovalTurnState"
              :nodes-ahead-count="row.nodesAheadCount"
              :my-upcoming-node-name="row.myUpcomingNodeName"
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
              stop-propagation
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
            :title="paymentMatterTitle(row)"
            :code="row.paymentNo || undefined"
            :subtitle="mobilePaymentSubtitle(row)"
            :status-label="sanitizeLedgerDisplayText(row.paymentStatus, '—')"
            :status-tone="statusTagTheme(row.paymentTone)"
            status-variant="dot"
            :amount="row.requestedAmount"
            :secondary-amounts="mobilePaymentSecondaryAmounts(row)"
            :parties="mobilePaymentParties(row)"
            :facts="mobilePaymentInlineFacts(row)"
            facts-layout="inline"
            :footer-meta="mobilePaymentFooterMeta(row)"
            :aria-label="row.paymentNo"
          >
            <template
              v-if="secondaryApprovalStatusText(row) || row.sourceLabel"
              #tags
            >
              <JgStatusTag
                v-if="secondaryApprovalStatusText(row)"
                variant="dot"
                :label="secondaryApprovalStatusText(row)"
                :tone="statusTagTheme(row.approvalTone)"
                size="small"
              />
              <span
                v-else-if="row.sourceLabel"
                class="payment-source-eyebrow"
              >
                {{ row.sourceLabel }}
              </span>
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
                :new-tab="false"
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
            :total-content="false"
            :show-page-size="false"
            @current-change="changeLifecyclePage"
          />
        </div>
      </template>
    </JgLedgerCard>

    <div
      v-if="canViewRegisteredExecutions && executionsMounted"
      v-show="activePageTab === 'executions'"
    >
      <RegisteredPaymentExecutionPanel @recorded="refreshPaymentViews" />
    </div>

    <div
      v-if="relationshipMounted"
      v-show="activePageTab === 'relationship'"
    >
      <ContractRelationshipLedger
        ref="relationshipLedger"
        initial-section="payments"
      />
    </div>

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
      title="导出合同付款台账"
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
import { useRoute, useRouter, type LocationQuery } from "vue-router";
import {
  formatCentsBigIntYuan,
  sumCentsValues,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import JgRecordSummaryCell from "../../components/JgRecordSummaryCell.vue";
import { openRouteInNewTab, readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { resolveEffectiveRoleKeys } from "../../lib/payment-execution-role";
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
  type JgMobileRecordFact,
  type JgMobileRecordParties,
  type JgMobileRecordSecondaryAmount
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
import { formatCentsDisplay } from "../../lib/money";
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
  expandPaymentExportColumnKeys,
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
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const canViewRegisteredExecutions = computed(() =>
  effectiveRoles.value.some((role) =>
    ["finance_staff", "finance_director", "comprehensive_director"].includes(role)
  )
);
type PaymentPageTab = "records" | "executions" | "relationship";
function hasRelationshipDeepLinkQuery(query: LocationQuery | Record<string, unknown>): boolean {
  return Boolean(
    readSingleRouteQuery(query, "ledgerSection") ||
    readSingleRouteQuery(query, "contractHandling") ||
    readSingleRouteQuery(query, "reviewId")
  );
}
function resolvePaymentPageTab(
  rawTab: unknown,
  query: LocationQuery | Record<string, unknown> = {}
): PaymentPageTab {
  const normalized = typeof rawTab === "string" ? rawTab.trim() : "";
  if (normalized === "relationship") return "relationship";
  if (normalized === "executions") {
    return canViewRegisteredExecutions.value ? "executions" : "records";
  }
  if (normalized === "records") return "records";
  if (hasRelationshipDeepLinkQuery(query)) return "relationship";
  return "records";
}
const activePageTab = ref<PaymentPageTab>(
  resolvePaymentPageTab(readSingleRouteQuery(route.query, "tab"), route.query)
);
const executionsMounted = ref(
  activePageTab.value === "executions" && canViewRegisteredExecutions.value
);
const relationshipMounted = ref(activePageTab.value === "relationship");
const legacyDraftViewNoticeVisible = ref(
  readSingleRouteQuery(route.query, "view") === "my_drafts"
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
type PaymentVisibleLifecycleView = Exclude<DraftLedgerView, "my_drafts">;
const lifecycleViews = new Set<PaymentVisibleLifecycleView>([
  "formal_ledger",
  "returned_for_revision",
  "ended"
]);
function routeLifecycleView(value: unknown): PaymentVisibleLifecycleView {
  return typeof value === "string" && lifecycleViews.has(value as PaymentVisibleLifecycleView)
    ? value as PaymentVisibleLifecycleView
    : "formal_ledger";
}
const activeView = ref<PaymentVisibleLifecycleView>(routeLifecycleView(route.query.view));
const paymentTablePrefs = useTablePreferences<PaymentLedgerRow>({
  pageId: "payment-ledger",
  schemaVersion: 8,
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
    formatCentsDisplay(ledgerSummary.value.formalRequestedAmountCents),
    formatCentsDisplay(ledgerSummary.value.formalPaidAmountCents),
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
  const resolvedCols = paymentTablePrefs.resolvedColumns.value;
  const hasVisibleAmountCol = resolvedCols.some(
    (col) => col.colKey === "requestedAmount" || col.colKey === "paidAmountCents"
  );
  if (!hasVisibleAmountCol) return [];
  const requested = sumDisplayAmounts(
    filteredPaymentLedgerRows.value.map((row) => row.requestedAmount)
  );
  const paid = sumCentsValues(
    filteredPaymentLedgerRows.value.map((row) => row.paidAmountCents)
  );
  const labelCol = resolvedCols.find(
    (col) =>
      col.colKey !== "requestedAmount" &&
      col.colKey !== "paidAmountCents" &&
      col.colKey !== "operation"
  );
  const firstColKey = String(labelCol?.colKey ?? "matterSummary");
  return [
    {
      __isFoot: true,
      [firstColKey]: `本页合计（${filteredPaymentLedgerRows.value.length} 笔）`,
      requestedAmount: requested.count > 0 ? formatCentsBigIntYuan(requested.totalCents, "") : "—",
      paidAmountCents: paid.count > 0 ? formatCentsBigIntYuan(paid.totalCents, "") : "—",
      requestedTotalCents: requested.count > 0 ? requested.totalCents.toString() : null,
      paidTotalCents: paid.count > 0 ? paid.totalCents.toString() : null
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
    tab: {
      type: "enum",
      state: activePageTab,
      allowed: ["records", "executions", "relationship"],
      defaultValue: "records",
      parse: (raw) => resolvePaymentPageTab(raw, route.query),
      keepDefault: false,
      debounceMs: 0
    },
    view: {
      type: "enum",
      state: activeView,
      allowed: ["formal_ledger", "returned_for_revision", "ended"],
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
const pendingExecutionBadgeCount = computed(() => {
  if (errorMessage.value) return 0;
  return Math.max(
    0,
    (ledgerSummary.value.pendingPayment ?? 0) + (partiallyPaidCount.value ?? 0)
  );
});
const executionTabLabel = computed(() =>
  pendingExecutionBadgeCount.value > 0
    ? `实付登记与已付 ${pendingExecutionBadgeCount.value}`
    : "实付登记与已付"
);
function handlePageTabChange(nextValue: string | number) {
  const normalized = resolvePaymentPageTab(String(nextValue), {});
  if (normalized === "executions" && !canViewRegisteredExecutions.value) return;
  if (normalized !== activePageTab.value) {
    legacyDraftViewNoticeVisible.value = false;
  }
  activePageTab.value = normalized;
  if (normalized === "executions") {
    executionsMounted.value = true;
  } else if (normalized === "relationship") {
    relationshipMounted.value = true;
  }
  if (normalized !== "relationship" && hasRelationshipDeepLinkQuery(route.query)) {
    const cleanedQuery = { ...route.query };
    delete cleanedQuery.ledgerSection;
    delete cleanedQuery.contractHandling;
    delete cleanedQuery.reviewId;
    if (normalized === "executions") {
      cleanedQuery.tab = "executions";
    } else {
      delete cleanedQuery.tab;
    }
    void router.replace({ path: route.path, query: cleanedQuery, hash: route.hash });
  }
}
function handleLifecycleViewChange(value: string) {
  legacyDraftViewNoticeVisible.value = false;
  activeView.value = routeLifecycleView(value);
}
const filterOptions = computed(() => paymentLedgerFilterOptions(paymentLedgerRows.value));
const serverExportColumns = ref<Array<{ key: string; header: string; required: boolean }>>([]);
const exportColumns = computed(() => serverExportColumns.value.map((column) => ({
  key: column.key,
  label: column.header,
  required: column.required
})));
const visibleExportColumnKeys = computed(() =>
  expandPaymentExportColumnKeys(paymentTablePrefs.visibleColumnKeys.value)
);
const paymentTabs = computed<JgLedgerCardTab[]>(() => [
  { value: "formal_ledger", label: "正式台账", count: lifecycleSummary.value.formal_ledger },
  { value: "returned_for_revision", label: "退回待修改", count: lifecycleSummary.value.returned_for_revision },
  { value: "ended", label: "已结束", count: lifecycleSummary.value.ended }
]);
const activeAdvancedFilterCount = computed(() =>
  [paymentFilters.dateFrom, paymentFilters.dateTo].filter((value) => Boolean(value.trim())).length
);
const mobileActivePaymentFilterCount = computed(() =>
  [paymentFilters.projectId, paymentFilters.status, paymentFilters.dateFrom, paymentFilters.dateTo]
    .filter((value) => Boolean(value.trim()))
    .length
);
const MOBILE_PAYMENT_QUICK_STATUSES = ["审批中", "已批待付", "部分付款", "已付款"] as const;

function togglePaymentQuickStatus(statusLabel: string) {
  paymentFilters.status = paymentFilters.status === statusLabel ? "" : statusLabel;
  applyPaymentFilters();
}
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

function paymentNatureSummaryText(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const sourceLabel = row.sourceLabel?.trim() || "";
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const raw of [row.contractRelationshipLabel, row.contractTypeLabel, row.paymentSourceLabel]) {
    const text = raw?.trim() || "";
    if (!text || text === "-" || text === "—" || text === sourceLabel || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  return parts.join(" · ");
}

function mobilePaymentSubtitle(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  return [
    row.project,
    paymentNatureSummaryText(row)
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobilePaymentParties(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): JgMobileRecordParties {
  return {
    payerName: row.signingParty || "待确定",
    payeeName: row.counterparty || "—",
    payerLabel: "付款方",
    payeeLabel: "收款方"
  };
}

function mobilePaymentSecondaryAmounts(
  row: PaymentLedgerRow & PaymentLifecycleLedgerRow
): JgMobileRecordSecondaryAmount[] {
  return [
    {
      label: "已实付",
      value: formatCentsDisplay(row.paidAmountCents)
    }
  ];
}

function mobilePaymentFooterMeta(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const initiator = sanitizeLedgerDisplayText(row.initiatorName, "");
  const createdAt = row.createdAt ? formatPaymentDateTime(row.createdAt) : "";
  return [
    initiator && initiator !== "—" ? `经办人：${initiator}` : "",
    createdAt && createdAt !== "—" ? createdAt : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function formatMobilePendingHandler(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const names = (row.currentHandlerNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  let baseText: string;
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
    baseText = subtitle ? `${joined} · ${subtitle}` : joined;
  } else {
    const fallback = row.pendingOwner?.trim();
    if (fallback && fallback !== "-" && fallback !== "—") {
      baseText = fallback;
    } else {
      baseText = sanitizeLedgerDisplayText(row.currentNode, "—");
    }
  }
  return appendUpcomingTurnMobileText(baseText, row);
}

function mobilePaymentInlineFacts(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): JgMobileRecordFact[] {
  if (!hasPaymentPendingHandler(row)) return [];
  return [
    { key: "pendingOwner", label: "当前待办", value: formatMobilePendingHandler(row) }
  ];
}

function isIntraDomainPaymentPath(detailPath?: string): boolean {
  return !detailPath || detailPath.startsWith("/付款管理");
}

function paymentMatterTitle(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const matter = row.paymentMatter?.trim();
  if (matter && matter !== "—" && matter !== "-") return matter;
  const contract = row.contractName?.trim();
  if (contract && contract !== "—" && contract !== "-") return contract;
  return row.paymentNo || "—";
}

function paymentMatterSecondaryItems(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string[] {
  const matter = row.paymentMatter?.trim();
  const hasMatter = Boolean(matter && matter !== "—" && matter !== "-");
  const contract = row.contractName?.trim();
  if (hasMatter && contract && contract !== "—" && contract !== "-") {
    return [contract];
  }
  return [];
}

function secondaryApprovalStatusText(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): string {
  const approval = sanitizeLedgerDisplayText(row.approvalStatus, "");
  const payment = sanitizeLedgerDisplayText(row.paymentStatus, "");
  if (!approval || approval === "—" || approval === payment) return "";
  return approval;
}

function hasPaymentPendingHandler(row: PaymentLedgerRow & PaymentLifecycleLedgerRow): boolean {
  if (hasUpcomingApprovalTurn(row)) {
    return true;
  }
  if ((row.currentHandlerNames ?? []).some((name) => Boolean(name && name.trim()))) {
    return true;
  }
  const owner = sanitizeLedgerDisplayText(row.pendingOwner, "");
  return Boolean(owner && owner !== "-" && owner !== "—");
}

function handlePaymentRowClick(context: unknown) {
  if (ledgerLoading.value || !context || typeof context !== "object") return;
  const { e, row } = context as {
    e?: MouseEvent;
    row?: (PaymentLedgerRow & PaymentLifecycleLedgerRow & { __isFoot?: boolean }) | null;
  };
  if (!row || !row.id || row.__isFoot) return;
  if (e) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
    if (selection && String(selection).trim()) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      typeof target.closest === "function" &&
      target.closest(
        "a, button, input, select, textarea, label, [role='button'], [role='link'], .jg-business-link, .t-link, .t-button"
      )
    ) {
      return;
    }
  }
  const targetLocation = row.detailPath || `/付款管理/${encodeURIComponent(row.id)}`;
  if (!isIntraDomainPaymentPath(row.detailPath)) {
    openRouteInNewTab(router, targetLocation);
    return;
  }
  void router.push(targetLocation);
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
    exportError.value = formatUnknownApiError(cause, "导出合同付款台账失败");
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
  ).find((button) => {
    if (!button.offsetParent) return false;
    if (button.dataset.paymentDetailId === pendingReturnFocus) return true;
    return paymentLedgerRows.value.some(
      (row) => row.id === button.dataset.paymentDetailId && row.code === pendingReturnFocus
    );
  });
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
  () => [route.query.projectId, route.query.project, route.query.status, route.query.q, route.query.payment] as const,
  ([projectIdQuery, legacyProjectQuery, statusQuery, keywordQuery, paymentQuery]) => {
    let changed = false;
    if (typeof projectIdQuery === "string" && projectIdQuery.trim()) {
      if (paymentFilters.projectId !== projectIdQuery.trim()) {
        paymentFilters.projectId = projectIdQuery.trim();
        changed = true;
      }
    } else {
      applyRouteProjectFilter(legacyProjectQuery);
    }
    const normalizedStatus = normalizePaymentStatusQuery(
      Array.isArray(statusQuery) ? statusQuery[0] : statusQuery
    );
    if (normalizedStatus && paymentFilters.status !== normalizedStatus) {
      paymentFilters.status = normalizedStatus;
      changed = true;
    }
    const rawKeyword = Array.isArray(keywordQuery) ? keywordQuery[0] : keywordQuery;
    const rawPayment = Array.isArray(paymentQuery) ? paymentQuery[0] : paymentQuery;
    const effectiveKeyword =
      (typeof rawKeyword === "string" && rawKeyword.trim()) ||
      (typeof rawPayment === "string" && rawPayment.trim()) ||
      "";
    if (typeof rawPayment === "string" && rawPayment.trim()) {
      pendingReturnFocus = rawPayment.trim();
    }
    if (effectiveKeyword && paymentFilters.keyword !== effectiveKeyword) {
      paymentFilters.keyword = effectiveKeyword;
      changed = true;
    }
    if (changed && ledgerGeneration > 0) {
      lifecycleMeta.value.page = 1;
      void loadPaymentLedger();
    }
  },
  { immediate: true }
);
watch(
  activePageTab,
  (tab) => {
    if (tab === "executions" && canViewRegisteredExecutions.value) {
      executionsMounted.value = true;
    } else if (tab === "relationship") {
      relationshipMounted.value = true;
    }
  },
  { immediate: true }
);
watch(canViewRegisteredExecutions, (allowed) => {
  if (!allowed && activePageTab.value === "executions") {
    activePageTab.value = "records";
  } else if (allowed && activePageTab.value === "executions") {
    executionsMounted.value = true;
  }
});
watch(
  () => readSingleRouteQuery(route.query, "view"),
  (rawView) => {
    if (rawView === "my_drafts") {
      legacyDraftViewNoticeVisible.value = true;
    }
  }
);
watch(
  () => [
    readSingleRouteQuery(route.query, "ledgerSection"),
    readSingleRouteQuery(route.query, "contractHandling"),
    readSingleRouteQuery(route.query, "reviewId")
  ] as const,
  ([ledgerSection, contractHandling, reviewId]) => {
    if (ledgerSection || contractHandling || reviewId) {
      activePageTab.value = "relationship";
      relationshipMounted.value = true;
    }
  }
);
watch(activeView, () => {
  if (syncingExternalPaymentQuery) return;
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
});

onMounted(async () => {
  const rawTab = readSingleRouteQuery(route.query, "tab");
  const expectedTab = activePageTab.value === "records" ? "" : activePageTab.value;
  if (route.query.view !== activeView.value || rawTab !== expectedTab) {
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
    const rawPayment = Array.isArray(route.query.payment) ? route.query.payment[0] : route.query.payment;
    if (typeof rawPayment === "string" && rawPayment.trim()) {
      pendingReturnFocus = rawPayment.trim();
    }
    if (typeof rawQ === "string" && rawQ.trim()) {
      paymentFilters.keyword = rawQ.trim();
    } else if (typeof rawPayment === "string" && rawPayment.trim()) {
      paymentFilters.keyword = rawPayment.trim();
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

.payment-ledger-card :deep(.t-table tbody > tr) { cursor: pointer; }

.payment-dual-cell,
.payment-status-cell,
.payment-amount-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.payment-amount-cell {
  align-items: flex-end;
  text-align: right;
  font-variant-numeric: tabular-nums lining-nums;
}

.payment-dual-cell__primary {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}

.payment-dual-cell__sub,
.payment-amount-cell__sub,
.payment-status-cell__approval,
.payment-status-cell :deep(.jg-pending-handler-cell__primary) {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.payment-dual-cell__nowrap { white-space: nowrap; }

.payment-amount-cell__sub {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  font-weight: var(--jg-font-weight-regular);
  white-space: nowrap;
}

.payment-status-cell__head,
.payment-no-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
}

.payment-source-eyebrow {
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-body);
}

.payment-nature-summary { color: var(--jg-color-text-secondary); }
.payment-rules, .payment-footer-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm) var(--jg-space-md); }

.payment-rules {
  padding: var(--jg-space-sm) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-rules > div,
.payment-footer-bar__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-sm);
}

.payment-rules strong { font-size: var(--jg-font-size-body); }

.payment-rules span,
.payment-rules li,
.payment-footer-bar__meta,
.payment-mobile-amounts__label,
.payment-mobile-plan-ref {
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

.ledger-export-error {
  margin: var(--jg-space-md) var(--jg-space-lg) 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.mobile-sort { display: none; }

.payment-mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.payment-mobile-amounts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.payment-mobile-amounts__label,
.payment-mobile-amounts__value { display: block; }

.payment-mobile-amounts__value {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.payment-mobile-plan-ref,
.payment-advanced-field {
  display: grid;
  gap: var(--jg-space-xs);
}

.payment-tabular,
.payment-footer-bar__meta { font-variant-numeric: tabular-nums; }

.payment-filter-select { min-width: 150px; }
.payment-filter-select--project { flex: 0 1 196px; }
.payment-filter-select--status { flex: 0 1 164px; }
.payment-advanced-field { min-width: 170px; }

.payment-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.payment-footer-bar {
  justify-content: space-between;
  width: 100%;
}

.payment-footer-bar__scope { margin: 0; }

@media (max-width: 767px) {
  .mobile-sort.jg-mobile-record-list { display: grid; }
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
