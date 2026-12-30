<template>
  <JgWorkbenchShell
    class="payment-workbench-list-page"
    title="付款工作台"
    skeleton="ledger"
  >
    <template #actions>
      <div class="payment-header-actions">
        <JgBusinessRecordLink
          v-if="canOpenPaymentPlans"
          :to="paymentPlanEntryLocation"
          appearance="button-outline"
          size="medium"
          label="项目资金计划"
          :new-tab="false"
        />
        <t-button
          v-if="canOpenFundsWorkbench"
          variant="outline"
          size="medium"
          data-testid="payment-workbench-funds-btn"
          @click="router.push('/统一资金办理工作台')"
        >
          前往资金办理工作台
        </t-button>
        <JgBusinessRecordLink
          v-if="canCreatePayment"
          :to="createPaymentLocation"
          appearance="button-primary"
          size="medium"
          label="新建付款申请"
          :new-tab="false"
          data-testid="payment-workbench-create-btn"
        />
        <t-dropdown
          v-if="moreActionDropdownOptions.length"
          :options="moreActionDropdownOptions"
          trigger="click"
          placement="bottom-right"
          :min-column-width="200"
          :max-column-width="320"
          @click="handleMoreActionOption"
        >
          <t-button
            variant="outline"
            size="medium"
            data-testid="payment-workbench-more-btn"
          >
            更多
            <template #suffix>
              <svg
                class="payment-dropdown-chevron"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6.5 9.5L12 15L17.5 9.5"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="square"
                />
              </svg>
            </template>
          </t-button>
        </t-dropdown>
      </div>
    </template>

    <div class="payment-workbench-body">
      <div
        class="jg-scope-cross-bar"
        role="status"
        data-testid="payment-workbench-cross-bar"
      >
        <template v-if="showPaidLedgerCrossLink">
          <span class="jg-scope-cross-bar__text">
            管理合同付款申请的发起、审批与打款进度；已实际付出的 {{ paidLedgerCrossCount.paidTotal }} 笔正式付款 →
          </span>
          <JgBusinessRecordLink
            :to="formalLedgerRouteLocation"
            size="small"
            label="查看合同付款台账"
            :new-tab="false"
            data-testid="payment-workbench-to-ledger-link"
          />
        </template>
        <span
          v-else
          class="jg-scope-cross-bar__text"
          data-testid="payment-workbench-scoped-subtitle"
        >
          查看与跟进本人发起的合同付款申请与草稿。
        </span>
      </div>

      <t-alert
        v-if="isSelectedProjectSelfOperated"
        theme="info"
        :close="false"
        message="当前所选项目为我方自营总包项目，仅包含表内合同付款与无合同支出，无表外施工企业付款。"
      />

      <div
        class="payment-stage-strip"
        role="group"
        aria-label="付款办理进度快捷筛选"
        data-testid="payment-workbench-stage-strip"
      >
        <t-button
          v-for="pill in stageSummaryPills"
          :key="pill.key"
          size="small"
          :variant="pill.active ? 'base' : 'outline'"
          :theme="pill.active ? 'primary' : 'default'"
          :aria-pressed="pill.active"
          :data-stage-pill="pill.key"
          @click="handleStagePillClick(pill.key)"
        >
          {{ pill.label }} {{ pill.count }}
        </t-button>
      </div>

      <JgLedgerCard
        :active-tab="activeTab"
        class="payment-workbench-card"
        :tabs="workbenchTabs"
        :title="activeWorkbenchTitle"
        :count-text="workbenchCountText"
        table-width-mode="standard"
        :aria-label="activeWorkbenchTitle"
        :aria-description="activeWorkbenchDescription"
        @update:active-tab="(value) => { activeTab = routeWorkbenchView(value); }"
      >
        <template #toolbar>
          <JgFilterBar
            v-model:keyword="serverFilters.keyword"
            v-model:expanded="showFilters"
            filter-mode="server"
            embedded
            mobile-drawer
            mobile-drawer-title="筛选付款办理记录"
            :mobile-result-count="workbenchMeta.total"
            :mobile-active-filter-count="mobileActiveFilterCount"
            keyword-placeholder="搜索付款编号、合同、项目、收款方或付款事由"
            keyword-aria-label="搜索付款编号、合同、项目、收款方或付款事由"
            :active-filter-count="activeAdvancedFilterCount"
            :active-chips="activeFilterChips"
            :has-active-filters="hasActiveFilters"
            :show-search-button="true"
            :show-reset="true"
            :loading="ledgerLoading"
            @search="applyServerFilters"
            @reset="resetWorkbenchFilters"
            @remove-chip="removeFilterChip"
          >
            <template #mobile-quick>
              <t-space
                size="small"
                break-line
                class="payment-quick-chips"
                role="group"
                aria-label="付款快捷时间筛选"
              >
                <t-button
                  size="small"
                  :variant="isPaymentDatePresetActive('this_month') ? 'base' : 'outline'"
                  :theme="isPaymentDatePresetActive('this_month') ? 'primary' : 'default'"
                  @click="applyPaymentDatePreset('this_month')"
                >
                  本月
                </t-button>
                <t-button
                  size="small"
                  :variant="isPaymentDatePresetActive('last_30_days') ? 'base' : 'outline'"
                  :theme="isPaymentDatePresetActive('last_30_days') ? 'primary' : 'default'"
                  @click="applyPaymentDatePreset('last_30_days')"
                >
                  近30天
                </t-button>
              </t-space>
            </template>

            <template #primary>
              <div class="payment-filter-select payment-filter-select--relationship">
                <t-select
                  v-model="serverFilters.relationship"
                  :options="relationshipSelectOptions"
                  size="medium"
                  clearable
                  placeholder="全部合同分类"
                  aria-label="按合同分类筛选"
                  @change="applyServerFilters"
                />
              </div>
              <div class="payment-filter-select payment-filter-select--project">
                <t-select
                  v-model="serverFilters.projectId"
                  :options="projectSelectOptions"
                  size="medium"
                  filterable
                  clearable
                  placeholder="全部项目"
                  aria-label="按所属项目筛选"
                  @change="applyServerFilters"
                />
              </div>
            </template>

            <template #advanced>
              <div class="payment-advanced-field">
                <span class="payment-advanced-field__label">发起开始日期</span>
                <t-date-picker
                  v-model="serverFilters.dateFrom"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择开始日期"
                  aria-label="筛选发起开始日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="payment-advanced-field">
                <span class="payment-advanced-field__label">发起结束日期</span>
                <t-date-picker
                  v-model="serverFilters.dateTo"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择结束日期"
                  aria-label="筛选发起结束日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="payment-advanced-field">
                <span class="payment-advanced-field__label">排序</span>
                <t-select
                  v-model="serverFilters.sort"
                  :options="workbenchSortSelectOptions"
                  size="medium"
                  aria-label="选择付款工作台排序方式"
                  @change="applyServerFilters"
                />
              </div>
            </template>
          </JgFilterBar>
        </template>

        <template
          v-if="noticeMessage"
          #banners
        >
          <BusinessFeedback
            class="data-feedback"
            state="error"
            title="付款工作台记录暂时无法读取"
            :description="noticeMessage"
            action-label="重新加载"
            @action="loadUnifiedWorkbench"
          />
        </template>

        <div
          v-if="!compactRecords && !noticeMessage"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            v-if="ledgerLoading || unifiedRows.length"
            scroll-mode="viewport"
            row-key="rowKey"
            size="small"
            :preferences="unifiedTablePrefs"
            :data="unifiedRows"
            :foot-data="workbenchPageFootData"
            :loading="ledgerLoading"
            table-width-mode="standard"
            column-settings-label="列设置"
            @sort-change="handleUnifiedTableSortChange"
            @reset-preferences="handleUnifiedPreferencesReset"
            @row-click="handleUnifiedRowClick"
          >
            <template #relationship="{ row }">
              <JgStatusTag
                :label="row.relationshipLabel || resolveRelationshipLabel(row.relationship)"
                :tone="relationshipTone(row.relationship)"
                size="small"
                :dot="false"
              />
            </template>
            <template #sourceMode="{ row }">
              <JgStatusTag
                :label="row.sourceModeLabel || resolveSourceModeLabel(row.sourceMode)"
                :tone="sourceModeTone(row.sourceMode)"
                size="small"
                :dot="false"
              />
            </template>
            <template #matterSummary="{ row }">
              <JgRecordSummaryCell
                :title="row.title || row.contractName || row.code || '付款申请'"
                :eyebrow="row.sourceModeLabel || resolveSourceModeLabel(row.sourceMode)"
                :eyebrow-tone="sourceModeEyebrowTone(row.sourceMode)"
                :code="row.code || '草稿待编号'"
                :code-to="hasUnifiedTargetPath(row) ? safeUnifiedTargetPath(row) : undefined"
                :code-new-tab="false"
                :subtitle="row.projectName || undefined"
                :secondary-items="matterSecondaryItems(row)"
              >
                <template
                  v-if="row.paymentPlanId"
                  #extra
                >
                  <JgBusinessRecordLink
                    :new-tab="false"
                    business-type="project_fund_plan"
                    :record-id="row.paymentPlanId"
                    :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                    size="small"
                    stop-propagation
                  />
                </template>
              </JgRecordSummaryCell>
            </template>
            <template #parties="{ row }">
              <JgPartyPair
                :payer-name="row.signingParty || '待确定'"
                :payee-name="row.payeeName || '待确定'"
                payer-label="付款方"
                payee-label="收款方"
                layout="stack"
              />
            </template>
            <template #amountDisplay="{ row }">
              <div
                v-if="row.__isFoot"
                class="payment-amount-cell"
              >
                <strong class="payment-amount jg-money">{{ row.amountDisplay || "—" }}</strong>
              </div>
              <div
                v-else
                class="payment-amount-cell"
              >
                <strong class="payment-amount jg-money">{{ formatWorkbenchRowAmount(row) }}</strong>
                <span
                  v-if="resolveProgressSubtext(row)"
                  class="payment-amount-cell__sub"
                >
                  {{ resolveProgressSubtext(row) }}
                </span>
              </div>
            </template>
            <template #statusLabel="{ row }">
              <div class="payment-status-cell">
                <JgStatusTag
                  variant="dot"
                  :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :tone="unifiedStatusTone(row)"
                  size="small"
                />
                <JgPendingHandlerCell
                  v-if="hasUnifiedPendingHandlerInfo(row)"
                  :names="row.currentHandlerNames"
                  :mode="row.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle"
                  :fallback="row.currentHandlerLabel || undefined"
                  :my-approval-turn-state="row.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName"
                />
                <JgLedgerSummaryCell
                  v-if="(row.bucket === 'returned_for_revision' || row.bucket === 'ended') && row.returnReason"
                  :text="row.returnReason"
                />
              </div>
            </template>
            <template #ownerName="{ row }">
              <div class="payment-dual-cell">
                <span class="payment-dual-cell__primary">{{ row.ownerName || "—" }}</span>
                <span class="payment-dual-cell__sub payment-tabular">
                  {{ formatPaymentDateTime(row.createdAt) }}
                </span>
              </div>
            </template>
            <template #projectName="{ row }">
              {{ row.projectName || "—" }}
            </template>
            <template #returnReason="{ row }">
              <JgLedgerSummaryCell :text="row.returnReason || '—'" />
            </template>
            <template #updatedAt="{ row }">
              <span class="payment-tabular">{{ formatPaymentDateTime(row.updatedAt) }}</span>
            </template>
            <template #operation="{ row }">
              <div class="record-actions">
                <JgBusinessRecordLink
                  v-if="hasUnifiedTargetPath(row)"
                  :to="safeUnifiedTargetPath(row)"
                  size="small"
                  :label="resolvedActionLabel(row)"
                  :new-tab="false"
                  stop-propagation
                />
                <t-button
                  v-else
                  variant="text"
                  theme="primary"
                  size="small"
                  data-testid="payment-workbench-readonly-btn"
                  @click.stop="openReadonlySummary(row)"
                >
                  {{ resolvedActionLabel(row) }}
                </t-button>
                <t-button
                  v-if="canDeleteDraftRow(row)"
                  variant="text"
                  theme="danger"
                  size="small"
                  data-testid="payment-workbench-delete-draft-btn"
                  @click.stop="requestDeleteDraft(row)"
                >
                  删除草稿
                </t-button>
              </div>
            </template>
          </JgLedgerTable>

          <JgResultState
            v-else
            :empty-title="`${activeWorkbenchTitle}暂无记录`"
            :empty-description="emptyStateDescription"
            :empty-actions="emptyStateActions"
          />
        </div>

        <template #mobile>
          <div
            v-if="compactRecords && !noticeMessage"
            :aria-busy="ledgerLoading"
          >
            <t-loading
              v-if="ledgerLoading && !unifiedRows.length"
              class="data-feedback"
              :delay="200"
              text="正在读取付款工作台记录"
            />
            <ul
              v-else-if="unifiedRows.length"
              class="record-list"
              aria-label="付款工作台记录"
              role="list"
            >
              <li
                v-for="row in unifiedRows"
                :key="row.rowKey"
                class="payment-record"
              >
                <JgMobileRecordCard
                  :title="row.title || row.contractName || row.code || '付款申请'"
                  :code="row.code || undefined"
                  :subtitle="mobileRowSubtitle(row)"
                  :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :status-tone="unifiedStatusTone(row)"
                  status-variant="dot"
                  :amount="formatWorkbenchRowAmount(row)"
                  amount-label="申请/批复金额"
                  :parties="mobileRowParties(row)"
                  :facts="mobileRowFacts(row)"
                  :footer-meta="mobileRowFooterMeta(row)"
                >
                  <template
                    v-if="hasUnifiedPendingHandlerInfo(row) || row.paymentPlanId"
                    #extra
                  >
                    <div
                      v-if="hasUnifiedPendingHandlerInfo(row)"
                      class="payment-mobile-handler"
                    >
                      <span class="payment-mobile-handler__label">当前待办人</span>
                      <JgPendingHandlerCell
                        :names="row.currentHandlerNames"
                        :mode="row.currentHandlerMode"
                        :subtitle="row.currentHandlerSubtitle"
                        :fallback="row.currentHandlerLabel || undefined"
                        :my-approval-turn-state="row.myApprovalTurnState"
                        :nodes-ahead-count="row.nodesAheadCount"
                        :my-upcoming-node-name="row.myUpcomingNodeName"
                      />
                    </div>
                    <JgBusinessRecordLink
                      v-if="row.paymentPlanId"
                      :new-tab="false"
                      business-type="project_fund_plan"
                      :record-id="row.paymentPlanId"
                      :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                      size="small"
                    />
                  </template>
                  <template #actions>
                    <t-button
                      v-if="canDeleteDraftRow(row)"
                      variant="outline"
                      theme="danger"
                      size="small"
                      @click="requestDeleteDraft(row)"
                    >
                      删除草稿
                    </t-button>
                    <JgBusinessRecordLink
                      v-if="hasUnifiedTargetPath(row)"
                      :to="safeUnifiedTargetPath(row)"
                      appearance="mobile-primary"
                      size="small"
                      :label="resolvedActionLabel(row)"
                      :new-tab="false"
                    />
                    <t-button
                      v-else
                      theme="primary"
                      variant="outline"
                      size="small"
                      @click="openReadonlySummary(row)"
                    >
                      {{ resolvedActionLabel(row) }}
                    </t-button>
                  </template>
                </JgMobileRecordCard>
              </li>
            </ul>
            <JgResultState
              v-else
              :empty-title="`${activeWorkbenchTitle}暂无记录`"
              :empty-description="emptyStateDescription"
              :empty-actions="emptyStateActions"
            />
          </div>
        </template>

        <template
          v-if="!noticeMessage && hasWorkbenchRecords"
          #footer
        >
          <span class="payment-footer-range">
            {{ workbenchFooterRangeText }}
          </span>
          <t-pagination
            v-if="hasMultipleWorkbenchPages"
            :current="workbenchMeta.page"
            :page-size="workbenchMeta.pageSize"
            :total="workbenchMeta.total"
            :total-content="false"
            :show-page-size="false"
            @current-change="changeWorkbenchPage"
          />
        </template>
      </JgLedgerCard>
    </div>

    <t-dialog
      v-model:visible="readonlySummaryVisible"
      attach="body"
      header="付款办理只读摘要"
      width="560px"
      :cancel-btn="null"
      confirm-btn="关闭"
      @confirm="readonlySummaryVisible = false"
    >
      <t-descriptions
        v-if="readonlySummaryRow"
        :column="2"
        bordered
        size="small"
        data-testid="payment-workbench-readonly-dialog"
      >
        <t-descriptions-item label="合同分类">
          {{ readonlySummaryRow.relationshipLabel || resolveRelationshipLabel(readonlySummaryRow.relationship) }}
        </t-descriptions-item>
        <t-descriptions-item label="来源类型">
          {{ readonlySummaryRow.sourceModeLabel || resolveSourceModeLabel(readonlySummaryRow.sourceMode) }}
        </t-descriptions-item>
        <t-descriptions-item label="付款编号">
          {{ readonlySummaryRow.code || "草稿待编号" }}
        </t-descriptions-item>
        <t-descriptions-item label="当前状态">
          {{ sanitizeLedgerDisplayText(readonlySummaryRow.statusLabel, "—") }}
        </t-descriptions-item>
        <t-descriptions-item
          label="事项摘要"
          :span="2"
        >
          {{ readonlySummaryRow.title || readonlySummaryRow.contractName || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="所属项目">
          {{ readonlySummaryRow.projectName || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="申请/批复金额">
          {{ formatWorkbenchRowAmount(readonlySummaryRow) }}
        </t-descriptions-item>
        <t-descriptions-item
          v-if="resolveProgressSubtext(readonlySummaryRow)"
          label="实付进度"
          :span="2"
        >
          {{ resolveProgressSubtext(readonlySummaryRow) }}
        </t-descriptions-item>
        <t-descriptions-item label="付款方">
          {{ readonlySummaryRow.signingParty || "待确定" }}
        </t-descriptions-item>
        <t-descriptions-item label="收款方">
          {{ readonlySummaryRow.payeeName || "待确定" }}
        </t-descriptions-item>
        <t-descriptions-item label="当前待办人">
          {{ readonlySummaryRow.currentHandlerLabel || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="经办人">
          {{ readonlySummaryRow.ownerName || "—" }}
        </t-descriptions-item>
        <t-descriptions-item
          v-if="readonlySummaryRow.returnReason"
          label="退回/作废原因"
          :span="2"
        >
          {{ readonlySummaryRow.returnReason }}
        </t-descriptions-item>
        <t-descriptions-item
          label="最近更新"
          :span="2"
        >
          {{ formatPaymentDateTime(readonlySummaryRow.updatedAt) }}
        </t-descriptions-item>
      </t-descriptions>
    </t-dialog>

    <SensitiveActionDialog
      v-model="deleteDraftDialogVisible"
      title="确认删除付款申请草稿？"
      :description="deleteDraftDialogDescription"
      confirm-text="确认删除草稿"
      confirm-theme="danger"
      :requires-password="false"
      :busy="deletingDraft"
      @confirm="confirmDeleteDraft"
      @cancel="pendingDeleteDraftRow = null"
    />
  </JgWorkbenchShell>
</template>

<script setup lang="ts">
import {
  canPerform,
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess
} from "@jiangkong/shared-domain";
import type { DropdownOption } from "tdesign-vue-next";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import {
  exportPaymentWorkbenchUnified,
  fetchPaymentWorkbenchUnified,
  fetchProjects,
  type PaymentPaidLedgerCrossCount,
  type PaymentWorkbenchStageCounts,
  type PaymentWorkbenchUnifiedRelationship,
  type PaymentWorkbenchUnifiedRow,
  type PaymentWorkbenchUnifiedStageFilter,
  type PaymentWorkbenchUnifiedView,
  type PaymentWorkbenchViewCounts
} from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import { deleteUserFormDraft, listUserFormDrafts } from "../../api/user-form-draft.api";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import JgRecordSummaryCell from "../../components/JgRecordSummaryCell.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import {
  formatCentsBigIntYuan,
  sumCentsValues
} from "../../lib/ledger-totals";
import { formatCentsDisplay } from "../../lib/money";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  buildDateRangePreset,
  isDateRangePresetActive,
  useUrlTableQuery,
  type DateRangePresetKey
} from "../../lib/use-url-table-query";
import "./payment-workbench-list.css";
import {
  PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT,
  expandPaymentWorkbenchExportColumnKeys,
  formatPaymentDateTime,
  hasLegacyPaymentCreateQuery,
  mapPaymentWorkbenchSortToServerParam,
  parseServerSortToPaymentWorkbenchSort,
  paymentWorkbenchSortOptions,
  paymentWorkbenchStageFilterOptions,
  paymentWorkbenchUnifiedColumnDefs,
  resolveNextPaymentTableSort,
  type PaymentTone
} from "./payment-list.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const globalRoleKeys = computed(() => auth.user?.globalRoleKeys ?? []);
const combinedRoleKeys = computed(() => [...roleKeys.value, ...globalRoleKeys.value]);

const canCreatePayment = computed(() =>
  canPerform("payment.create", combinedRoleKeys.value)
);
const canOpenPaymentLedger = computed(() =>
  hasNavigationEntryAccess("ledger_payment", roleKeys.value, globalRoleKeys.value)
);
const canOpenFundsWorkbench = computed(() =>
  hasNavigationEntryAccess("fund_handling_workbench", roleKeys.value, globalRoleKeys.value)
);
const canOpenPaymentPlans = computed(() =>
  hasNavigationEntryAccess("project_fund_plan", roleKeys.value, globalRoleKeys.value)
);
const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
const canReadOperatingProfile = computed(() =>
  combinedRoleKeys.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canExportLedger = computed(() => canOpenPaymentLedger.value);

function redirectLegacyCreateDeepLink(): boolean {
  if (!hasLegacyPaymentCreateQuery(route.query as Record<string, unknown>)) {
    return false;
  }
  void router.replace({
    path: "/付款工作台/新建",
    query: route.query
  });
  return true;
}

const WORKBENCH_VIEWS = new Set<PaymentWorkbenchUnifiedView>([
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
]);
const LEGACY_VIEW_MAP: Record<string, PaymentWorkbenchUnifiedView> = {
  formal_ledger: "in_progress",
  pending_action: "returned_for_revision",
  in_approval: "in_progress",
  approved_pending_payment: "in_progress",
  partially_paid: "in_progress",
  all: "in_progress"
};

function routeWorkbenchView(value: unknown): PaymentWorkbenchUnifiedView {
  const requested = typeof value === "string"
    ? (WORKBENCH_VIEWS.has(value as PaymentWorkbenchUnifiedView)
      ? value as PaymentWorkbenchUnifiedView
      : LEGACY_VIEW_MAP[value] ?? "in_progress")
    : "in_progress";
  return !canCreatePayment.value && requested === "my_drafts"
    ? "in_progress"
    : requested;
}

const activeTab = ref<PaymentWorkbenchUnifiedView>(routeWorkbenchView(route.query.view));
const isSelectedProjectSelfOperated = ref(false);
let selectedProjectProfileSeq = 0;

const noticeMessage = ref("");
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showFilters = ref(false);
const compactRecords = useCompactViewport();

const serverFilters = reactive<{
  projectId: string;
  relationship: "" | "inside" | "outside" | "non_contract";
  stage: "" | Exclude<PaymentWorkbenchUnifiedStageFilter, "returned_for_revision">;
  dateFrom: string;
  dateTo: string;
  keyword: string;
  sort: string;
}>({
  projectId: "",
  relationship: "",
  stage: "",
  dateFrom: "",
  dateTo: "",
  keyword: "",
  sort: ""
});
const appliedServerFilters = ref({ ...serverFilters });

const projectOptionsRaw = ref<Array<{ label: string; value: string }>>([]);
const projectSelectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projectOptionsRaw.value
]);

const relationshipSelectOptions = computed(() => {
  const base = [
    { label: "全部合同分类", value: "" },
    { label: "表内合同", value: "inside" },
    { label: "表外合同", value: "outside" },
    { label: "无合同支出", value: "non_contract" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value !== "outside")
    : base;
});

const stageSelectOptions = computed(() =>
  paymentWorkbenchStageFilterOptions.map((item) => ({ label: item.label, value: item.value }))
);
const workbenchSortSelectOptions = computed(() =>
  paymentWorkbenchSortOptions.map((item) => ({ label: item.label, value: item.value }))
);

const createPaymentLocation = computed<RouteLocationRaw>(() =>
  serverFilters.projectId
    ? { path: "/付款工作台/新建", query: { project: serverFilters.projectId } }
    : "/付款工作台/新建"
);
const paymentPlanEntryLocation = computed<RouteLocationRaw>(() =>
  serverFilters.projectId
    ? { path: "/项目资金计划", query: { projectId: serverFilters.projectId } }
    : "/项目资金计划"
);
const formalLedgerRouteLocation = computed<RouteLocationRaw>(() => ({
  path: "/付款管理",
  ...(serverFilters.projectId ? { query: { projectId: serverFilters.projectId } } : {})
}));

const moreActionDropdownOptions = computed<DropdownOption[]>(() => {
  const options: DropdownOption[] = [];
  if (canExportLedger.value) {
    options.push({
      value: "export_current",
      content: exportLoading.value ? "正在导出当前筛选..." : "导出当前筛选",
      disabled: ledgerLoading.value || Boolean(noticeMessage.value) || exportLoading.value
    });
  }
  return options;
});

const unifiedRows = ref<PaymentWorkbenchUnifiedRow[]>([]);
const viewCounts = ref<PaymentWorkbenchViewCounts>({
  in_progress: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const stageCounts = ref<PaymentWorkbenchStageCounts>({
  in_approval: 0,
  approved_pending_payment: 0,
  partially_paid: 0,
  pending_confirm: 0,
  returned_for_revision: 0
});
const paidLedgerCrossCount = ref<PaymentPaidLedgerCrossCount>({
  canReadLedger: false,
  paidTotal: 0,
  paidByCategory: { inside: 0, outside: 0, non_contract: 0 },
  unclassifiedCount: 0
});
const workbenchMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});

const hasLoadedWorkbench = ref(false);
const showPaidLedgerCrossLink = computed(
  () =>
    canOpenPaymentLedger.value &&
    (hasLoadedWorkbench.value ? paidLedgerCrossCount.value.canReadLedger : true)
);

const stageSummaryPills = computed(() => [
  {
    key: "in_approval" as const,
    label: "审批中",
    count: stageCounts.value.in_approval,
    active: activeTab.value === "in_progress" && serverFilters.stage === "in_approval"
  },
  {
    key: "approved_pending_payment" as const,
    label: "已批待付",
    count: stageCounts.value.approved_pending_payment,
    active: activeTab.value === "in_progress" && serverFilters.stage === "approved_pending_payment"
  },
  {
    key: "partially_paid" as const,
    label: "部分付款",
    count: stageCounts.value.partially_paid,
    active: activeTab.value === "in_progress" && serverFilters.stage === "partially_paid"
  },
  {
    key: "pending_confirm" as const,
    label: "待确认补录/更正",
    count: stageCounts.value.pending_confirm,
    active: activeTab.value === "in_progress" && serverFilters.stage === "pending_confirm"
  }
]);

const workbenchTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "in_progress", label: "办理中", count: viewCounts.value.in_progress }
  ];
  if (canCreatePayment.value) {
    tabs.push({ value: "my_drafts", label: "我的草稿", count: viewCounts.value.my_drafts });
  }
  tabs.push(
    { value: "returned_for_revision", label: "退回待修改", count: viewCounts.value.returned_for_revision },
    { value: "ended", label: "已结束/已作废", count: viewCounts.value.ended }
  );
  return tabs;
});

const activeWorkbenchTitle = computed(() => ({
  in_progress: "办理中",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束/已作废"
})[activeTab.value]);

const activeWorkbenchDescription = computed(() => ({
  in_progress: "展示审批中、已批待付、部分付款、结算调减暂停中及待确认补录/更正记录；全额付清或短结作废后自动迁出。",
  my_drafts: "展示本人保存的付款申请表单草稿与未提交草稿，支持继续编辑或删除。",
  returned_for_revision: "展示审批退回或撤回待修改重提的付款申请（含关联资金计划退回子单）。",
  ended: "展示已驳回、已放弃、整单作废及部分实付短结结案的付款申请记录。"
})[activeTab.value]);

const emptyStateDescription = computed(() => {
  if (canCreatePayment.value) {
    return canOpenPaymentLedger.value
      ? "可调整筛选条件，或点击下方按钮新建付款申请；已实际付出的正式付款请前往「合同付款台账」查看。"
      : "可调整筛选条件，或点击下方按钮新建付款申请。";
  }
  return canOpenPaymentLedger.value
    ? "当前筛选条件下暂无在办记录；已实际付出的正式付款请前往「合同付款台账」查看。"
    : "当前筛选条件下暂无可查阅的付款办理记录。";
});

const emptyStateActions = computed(() => {
  if (canCreatePayment.value) {
    return [{ label: "新建付款申请", to: "/付款工作台/新建", primary: true }];
  }
  if (canOpenPaymentLedger.value) {
    return [{ label: "查看合同付款台账", to: "/付款管理" }];
  }
  return [];
});

const activeUnifiedColumns = computed(() =>
  paymentWorkbenchUnifiedColumnDefs.map((column) =>
    column.key === "returnReason" && activeTab.value === "returned_for_revision"
      ? { ...column, required: true, defaultVisible: true }
      : column
  )
);

const unifiedTablePrefs = useTablePreferences<PaymentWorkbenchUnifiedRow>({
  pageId: "payment-workbench-unified",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: activeUnifiedColumns,
  defaultSort: PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT
});
const visibleWorkbenchColumnKeys = computed(() => {
  const keys = [...unifiedTablePrefs.visibleColumnKeys.value];
  if (activeTab.value === "returned_for_revision" && !keys.includes("returnReason")) {
    keys.push("returnReason");
  }
  return keys;
});

function resolveRelationshipLabel(rel: PaymentWorkbenchUnifiedRelationship): string {
  if (rel === "inside") return "表内合同";
  if (rel === "outside") return "表外合同";
  if (rel === "non_contract") return "无合同支出";
  return "待确认分类";
}

function relationshipTone(rel: PaymentWorkbenchUnifiedRelationship): PaymentTone {
  if (rel === "inside") return "primary";
  if (rel === "non_contract") return "warning";
  if (rel === "unclassified") return "danger";
  return "default";
}

function resolveSourceModeLabel(mode?: string): string {
  if (mode === "payment_request") return "合同付款申请";
  if (mode === "fund_plan_payment") return "资金计划子单";
  if (mode === "form_draft") return "表单草稿";
  if (mode === "affiliate_payment_record") return "表外实付待确认";
  if (mode === "proxy_execution") return "跨主体代付待确认";
  if (mode === "execution_correction") return "实付更正待复核";
  return "付款办理";
}

function sourceModeTone(mode?: string): PaymentTone {
  if (mode === "payment_request" || mode === "fund_plan_payment") return "primary";
  if (mode === "affiliate_payment_record" || mode === "proxy_execution" || mode === "execution_correction") {
    return "warning";
  }
  return "default";
}

function sourceModeEyebrowTone(mode?: string): "default" | "warning" {
  if (mode === "affiliate_payment_record" || mode === "proxy_execution" || mode === "execution_correction") {
    return "warning";
  }
  return "default";
}

function unifiedStatusTone(row: PaymentWorkbenchUnifiedRow): PaymentTone {
  if (row.bucket === "returned_for_revision" || row.stage === "returned" || row.capacitySuspended || row.stage === "paused") {
    return "warning";
  }
  if (row.bucket === "ended" || row.stage === "ended") {
    return row.closureKind === "short_closed_void" || row.closureKind === "short_closed_withdrawn"
      ? "warning"
      : "danger";
  }
  if (row.stage === "draft" || row.bucket === "my_drafts") {
    return "default";
  }
  if (row.stage === "partially_paid" || row.stage === "pending_confirm") {
    return "warning";
  }
  return "primary";
}

function formatWorkbenchRowAmount(row: PaymentWorkbenchUnifiedRow): string {
  const display = typeof row.amountDisplay === "string" ? row.amountDisplay.trim() : "";
  if (display) return display;
  const fallbackCents = row.payableAmountCents ?? row.approvedAmountCents ?? row.requestedAmountCents;
  if (fallbackCents !== null && fallbackCents !== undefined && fallbackCents !== "") {
    return formatCentsDisplay(fallbackCents);
  }
  return "—";
}

function parseBigIntSafe(raw?: string | null): bigint {
  if (!raw) return 0n;
  try {
    return BigInt(raw.trim());
  } catch {
    return 0n;
  }
}

function resolveProgressSubtext(row: PaymentWorkbenchUnifiedRow): string {
  const explicit = typeof row.paymentProgressSummary === "string" ? row.paymentProgressSummary.trim() : "";
  if (explicit) return explicit;
  const paid = parseBigIntSafe(row.paidAmountCents);
  const remaining = parseBigIntSafe(row.remainingAmountCents);
  const voided = parseBigIntSafe(row.voidedRemainingAmountCents);
  if (row.isRemainingVoided && voided > 0n) {
    if (paid > 0n) {
      return `已实付 ${formatCentsDisplay(paid.toString())} · 余款 ${formatCentsDisplay(voided.toString())} 作废`;
    }
    return "已整单作废（未实付）";
  }
  if (row.stage === "partially_paid" || (paid > 0n && remaining > 0n)) {
    return `已付 ${formatCentsDisplay(paid.toString())} · 待付 ${formatCentsDisplay(remaining.toString())}`;
  }
  return "";
}

function matterSecondaryItems(row: PaymentWorkbenchUnifiedRow): string[] {
  const items: string[] = [];
  if (row.contractNo) items.push(row.contractNo);
  if (row.contractName && row.contractName !== row.title) items.push(row.contractName);
  return items;
}

function hasUnifiedPendingHandlerInfo(row: PaymentWorkbenchUnifiedRow): boolean {
  if (row.bucket === "ended") return false;
  if (hasUpcomingApprovalTurn(row)) return true;
  if (Array.isArray(row.currentHandlerNames) && row.currentHandlerNames.length > 0) return true;
  const label = (row.currentHandlerLabel ?? "").trim();
  return Boolean(label && label !== "-" && label !== "—" && label !== "无");
}

function hasUnifiedTargetPath(row: PaymentWorkbenchUnifiedRow): boolean {
  const path = row.targetPath?.trim();
  if (path) {
    return path !== "/付款工作台";
  }
  if (row.paymentRequestId?.trim()) return true;
  if (row.draftId?.trim()) return true;
  return false;
}

function safeUnifiedTargetPath(row: PaymentWorkbenchUnifiedRow): string {
  const path = row.targetPath?.trim();
  if (path) {
    if (path.startsWith("/付款工作台?")) {
      return `/付款工作台/新建${path.slice("/付款工作台".length)}`;
    }
    return path;
  }
  if (row.draftId?.trim()) {
    return `/付款工作台/新建?draftId=${encodeURIComponent(row.draftId.trim())}`;
  }
  if (row.paymentRequestId?.trim()) {
    return `/付款管理/${encodeURIComponent(row.paymentRequestId.trim())}`;
  }
  return "/付款工作台";
}

function resolvedActionLabel(row: PaymentWorkbenchUnifiedRow): string {
  if (!hasUnifiedTargetPath(row)) return "查看摘要";
  const label = row.primaryActionLabel?.trim();
  return label || "查看详情";
}

function canDeleteDraftRow(row: PaymentWorkbenchUnifiedRow): boolean {
  return (
    activeTab.value === "my_drafts" &&
    row.canDeleteDraft === true &&
    Boolean(row.draftId?.trim())
  );
}

const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<PaymentWorkbenchUnifiedRow | null>(null);

function openReadonlySummary(row: PaymentWorkbenchUnifiedRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

const deleteDraftDialogVisible = ref(false);
const pendingDeleteDraftRow = ref<PaymentWorkbenchUnifiedRow | null>(null);
const deletingDraft = ref(false);
const deleteDraftDialogDescription = computed(() => {
  const target = pendingDeleteDraftRow.value;
  if (!target) return "删除后该付款申请草稿不可恢复。";
  return `即将删除草稿「${target.title || target.code || "未命名付款草稿"}」，删除后不可恢复。`;
});

function requestDeleteDraft(row: PaymentWorkbenchUnifiedRow) {
  if (!row.draftId?.trim()) return;
  pendingDeleteDraftRow.value = row;
  deleteDraftDialogVisible.value = true;
}

async function deletePaymentWorkbenchUserFormDraftWithCapability(draftId: string) {
  const capability = await listUserFormDrafts();
  const operationAllowed = capability.availableActions.includes("delete_draft");
  if (!operationAllowed) throw new Error("当前账号无权删除草稿");
  return deleteUserFormDraft(draftId);
}

async function confirmDeleteDraft() {
  const target = pendingDeleteDraftRow.value;
  const draftId = target?.draftId?.trim();
  if (!draftId || deletingDraft.value) return;
  deletingDraft.value = true;
  try {
    await deletePaymentWorkbenchUserFormDraftWithCapability(draftId);
    deleteDraftDialogVisible.value = false;
    pendingDeleteDraftRow.value = null;
    toastSuccess("付款申请草稿已删除。");
    await loadUnifiedWorkbench();
  } catch (error) {
    toastError(formatUnknownApiError(error, "删除付款草稿失败，请刷新后重试"));
  } finally {
    deletingDraft.value = false;
  }
}

function handleUnifiedRowClick(context: unknown) {
  const payload = context as { row?: PaymentWorkbenchUnifiedRow & { __isFoot?: boolean }; e?: Event } | null | undefined;
  const row = payload?.row;
  if (!row || row.__isFoot) return;
  const target = payload?.e?.target as { closest?: (selector: string) => unknown } | null | undefined;
  if (target?.closest?.("a, button, .t-link, .t-button")) return;
  if (hasUnifiedTargetPath(row)) {
    void router.push(safeUnifiedTargetPath(row));
    return;
  }
  openReadonlySummary(row);
}

const workbenchPageFootData = computed(() => {
  if (!unifiedRows.value.length) return [];
  const firstColKey = String(unifiedTablePrefs.resolvedColumns.value[0]?.colKey ?? "matterSummary");
  const isEndedTab = activeTab.value === "ended";
  const groups = new Map<
    string,
    { label: string; cents: string[]; shortClosedPaidCents: string[]; count: number }
  >();
  for (const row of unifiedRows.value) {
    const key = row.relationship || "unclassified";
    const label = resolveRelationshipLabel(row.relationship);
    const bucket = groups.get(key) ?? { label, cents: [], shortClosedPaidCents: [], count: 0 };
    bucket.count += 1;
    if (isEndedTab) {
      const paidCents = row.paidAmountCents?.trim();
      const isShortClosedWithPaid =
        (row.closureKind === "short_closed_void" ||
          row.closureKind === "short_closed_withdrawn" ||
          row.isRemainingVoided) &&
        paidCents !== undefined &&
        /^\d+$/u.test(paidCents) &&
        BigInt(paidCents) > 0n;
      if (isShortClosedWithPaid) {
        bucket.shortClosedPaidCents.push(paidCents);
      }
    } else {
      const rawCents = row.payableAmountCents ?? row.approvedAmountCents ?? row.requestedAmountCents;
      if (rawCents !== null && rawCents !== undefined && rawCents !== "") {
        bucket.cents.push(rawCents);
      }
    }
    groups.set(key, bucket);
  }
  const formatBucketFoot = (
    bucket: { label: string; cents: string[]; shortClosedPaidCents: string[]; count: number },
    multiGroup: boolean
  ) => {
    const prefix = multiGroup ? "本页小计" : "本页合计";
    if (isEndedTab) {
      const shortClosed = sumCentsValues(bucket.shortClosedPaidCents);
      const shortClosedNote =
        shortClosed.count > 0
          ? `；其中 ${shortClosed.count} 笔短结实付 ${formatCentsBigIntYuan(shortClosed.totalCents)}`
          : "";
      return {
        __isFoot: true,
        [firstColKey]: `本页已结束/作废·${bucket.label}（${bucket.count} 笔，驳回/作废原始金额不计入有效合计${shortClosedNote}）`,
        amountDisplay: "—"
      };
    }
    const { totalCents, count } = sumCentsValues(bucket.cents);
    const unpricedCount = Math.max(0, bucket.count - count);
    const countPart =
      unpricedCount === 0
        ? `${bucket.count} 笔`
        : count > 0
          ? `${count} 笔有额，另 ${unpricedCount} 笔无固定金额`
          : `共 ${bucket.count} 笔无固定金额`;
    const suffix = multiGroup ? "，不同分类不混加" : "";
    return {
      __isFoot: true,
      [firstColKey]: `${prefix}·${bucket.label}（${countPart}${suffix}）`,
      amountDisplay: count > 0 ? formatCentsBigIntYuan(totalCents) : "—"
    };
  };
  if (groups.size === 1) {
    const [only] = groups.values();
    return [formatBucketFoot(only, false)];
  }
  const order: PaymentWorkbenchUnifiedRelationship[] = ["inside", "outside", "non_contract", "unclassified"];
  return order
    .filter((key) => groups.has(key))
    .map((key) => formatBucketFoot(groups.get(key)!, true));
});

const syncedKeyword = computed({
  get: () => serverFilters.keyword,
  set: (value: string) => {
    serverFilters.keyword = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedProjectId = computed({
  get: () => serverFilters.projectId,
  set: (value: string) => {
    serverFilters.projectId = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedRelationship = computed({
  get: () => serverFilters.relationship,
  set: (value: string) => {
    serverFilters.relationship = value as typeof serverFilters.relationship;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedStage = computed({
  get: () => serverFilters.stage,
  set: (value: string) => {
    serverFilters.stage = value as typeof serverFilters.stage;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedDateFrom = computed({
  get: () => serverFilters.dateFrom,
  set: (value: string) => {
    serverFilters.dateFrom = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedDateTo = computed({
  get: () => serverFilters.dateTo,
  set: (value: string) => {
    serverFilters.dateTo = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedSort = computed({
  get: () => serverFilters.sort,
  set: (value: string) => {
    serverFilters.sort = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedPage = computed({
  get: () => workbenchMeta.value.page,
  set: (value: number) => {
    workbenchMeta.value.page = value;
  }
});

let syncingExternalQuery = false;

const workbenchUrlSync = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: syncedKeyword,
  projectId: syncedProjectId,
  page: syncedPage,
  stripLegacyProjectAlias: false,
  fields: {
    view: {
      type: "enum",
      state: activeTab,
      allowed: ["in_progress", "my_drafts", "returned_for_revision", "ended"],
      defaultValue: "in_progress",
      parse: routeWorkbenchView,
      keepDefault: true,
      debounceMs: 0
    },
    relationship: { type: "string", state: syncedRelationship, debounceMs: 0 },
    stage: { type: "string", state: syncedStage, debounceMs: 0 },
    dateFrom: { type: "string", state: syncedDateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: syncedDateTo, debounceMs: 0 },
    sort: { type: "string", state: syncedSort, debounceMs: 0 }
  },
  onExternalSync: () => {
    if (redirectLegacyCreateDeepLink()) return;
    syncingExternalQuery = true;
    void loadUnifiedWorkbench();
    queueMicrotask(() => {
      syncingExternalQuery = false;
    });
  }
});

const activeAdvancedFilterCount = computed(() =>
  [serverFilters.dateFrom, serverFilters.dateTo, serverFilters.sort].filter((v) => Boolean(v.trim())).length
);
const mobileActiveFilterCount = computed(() =>
  [
    serverFilters.relationship,
    serverFilters.projectId,
    serverFilters.stage,
    serverFilters.dateFrom,
    serverFilters.dateTo,
    serverFilters.sort
  ].filter((v) => Boolean(v.trim())).length
);
const hasActiveFilters = computed(() =>
  Boolean(
    serverFilters.keyword.trim() ||
    serverFilters.relationship ||
    serverFilters.projectId ||
    serverFilters.stage ||
    activeAdvancedFilterCount.value > 0
  )
);

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (appliedServerFilters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: appliedServerFilters.value.keyword.trim() });
  }
  if (appliedServerFilters.value.relationship) {
    chips.push({
      key: "relationship",
      label: "合同分类",
      valueLabel: resolveRelationshipLabel(appliedServerFilters.value.relationship)
    });
  }
  if (appliedServerFilters.value.projectId) {
    const label =
      projectOptionsRaw.value.find((item) => item.value === appliedServerFilters.value.projectId)?.label ??
      "已选项目";
    chips.push({ key: "projectId", label: "项目", valueLabel: label });
  }
  if (appliedServerFilters.value.stage) {
    const label =
      stageSelectOptions.value.find((item) => item.value === appliedServerFilters.value.stage)?.label ??
      appliedServerFilters.value.stage;
    chips.push({ key: "stage", label: "阶段", valueLabel: label });
  }
  if (appliedServerFilters.value.dateFrom) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: appliedServerFilters.value.dateFrom });
  }
  if (appliedServerFilters.value.dateTo) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: appliedServerFilters.value.dateTo });
  }
  if (appliedServerFilters.value.sort) {
    const label =
      workbenchSortSelectOptions.value.find((item) => item.value === appliedServerFilters.value.sort)?.label ??
      "自定义排序";
    chips.push({ key: "sort", label: "排序", valueLabel: label });
  }
  return chips;
});

const hasWorkbenchRecords = computed(() => workbenchMeta.value.total > 0);
const hasMultipleWorkbenchPages = computed(() => workbenchMeta.value.total > workbenchMeta.value.pageSize);
const workbenchFooterRangeText = computed(() => {
  const count = workbenchMeta.value.total;
  const page = workbenchMeta.value.page;
  const pages = Math.max(1, workbenchMeta.value.totalPages);
  return `共 ${count} 条（第 ${page} / ${pages} 页）`;
});
const workbenchCountText = computed(() => {
  if (noticeMessage.value) return "当前记录暂不可用";
  return hasActiveFilters.value ? `筛选命中 ${workbenchMeta.value.total} 条` : "";
});

function mobileRowSubtitle(row: PaymentWorkbenchUnifiedRow): string {
  return [
    row.projectName,
    row.relationshipLabel || resolveRelationshipLabel(row.relationship),
    row.sourceModeLabel || resolveSourceModeLabel(row.sourceMode)
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileRowParties(row: PaymentWorkbenchUnifiedRow): JgMobileRecordParties {
  return {
    payerName: row.signingParty || "待确定",
    payeeName: row.payeeName || "待确定",
    payerLabel: "付款方",
    payeeLabel: "收款方"
  };
}

function mobileRowFooterMeta(row: PaymentWorkbenchUnifiedRow): string {
  return [
    row.ownerName || "",
    row.updatedAt ? formatPaymentDateTime(row.updatedAt) : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileRowFacts(row: PaymentWorkbenchUnifiedRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  const progress = resolveProgressSubtext(row);
  if (progress) {
    facts.push({ key: "progress", label: "实付进度", value: progress, fullWidth: true });
  }
  if (activeTab.value === "returned_for_revision" || activeTab.value === "ended") {
    const reason = sanitizeLedgerDisplayText(row.returnReason?.trim() ?? "", "");
    if (reason && reason !== "—" && reason !== "-") {
      facts.push({
        key: "returnReason",
        label: activeTab.value === "ended" ? "结束/作废原因" : "退回原因",
        value: reason,
        fullWidth: true
      });
    }
  }
  return facts;
}

let workbenchRequestId = 0;
async function loadUnifiedWorkbench() {
  if (hasLegacyPaymentCreateQuery(route.query as Record<string, unknown>)) return;
  const requestId = ++workbenchRequestId;
  ledgerLoading.value = true;
  noticeMessage.value = "";
  try {
    const result = await fetchPaymentWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.projectId ? { projectId: appliedServerFilters.value.projectId } : {}),
      ...(appliedServerFilters.value.keyword ? { keyword: appliedServerFilters.value.keyword } : {}),
      ...(appliedServerFilters.value.dateFrom ? { dateFrom: appliedServerFilters.value.dateFrom } : {}),
      ...(appliedServerFilters.value.dateTo ? { dateTo: appliedServerFilters.value.dateTo } : {}),
      ...(appliedServerFilters.value.sort ? { sort: appliedServerFilters.value.sort } : {}),
      page: workbenchMeta.value.page,
      pageSize: workbenchMeta.value.pageSize
    });
    if (requestId !== workbenchRequestId) return;
    const safeItems = Array.isArray(result?.items) ? result.items : [];
    const safeMeta = result?.meta;
    const safeViewCounts = result?.viewCounts;
    const safeStageCounts = result?.stageCounts;
    const safeCross = result?.paidLedgerCrossCount;
    unifiedRows.value = safeItems;
    workbenchMeta.value = {
      page: typeof safeMeta?.page === "number" ? safeMeta.page : workbenchMeta.value.page,
      pageSize: typeof safeMeta?.pageSize === "number" ? safeMeta.pageSize : workbenchMeta.value.pageSize,
      total: typeof safeMeta?.total === "number" ? safeMeta.total : safeItems.length,
      totalPages: typeof safeMeta?.totalPages === "number" ? safeMeta.totalPages : (safeItems.length ? 1 : 0)
    };
    viewCounts.value = {
      in_progress: safeViewCounts?.in_progress ?? 0,
      my_drafts: safeViewCounts?.my_drafts ?? 0,
      returned_for_revision: safeViewCounts?.returned_for_revision ?? 0,
      ended: safeViewCounts?.ended ?? 0
    };
    stageCounts.value = {
      in_approval: safeStageCounts?.in_approval ?? 0,
      approved_pending_payment: safeStageCounts?.approved_pending_payment ?? 0,
      partially_paid: safeStageCounts?.partially_paid ?? 0,
      pending_confirm: safeStageCounts?.pending_confirm ?? 0,
      returned_for_revision: safeStageCounts?.returned_for_revision ?? 0
    };
    paidLedgerCrossCount.value = {
      canReadLedger: safeCross?.canReadLedger === true && canOpenPaymentLedger.value,
      paidTotal: safeCross?.paidTotal ?? 0,
      paidByCategory: {
        inside: safeCross?.paidByCategory?.inside ?? 0,
        outside: safeCross?.paidByCategory?.outside ?? 0,
        non_contract: safeCross?.paidByCategory?.non_contract ?? 0
      },
      unclassifiedCount: safeCross?.unclassifiedCount ?? 0
    };
    hasLoadedWorkbench.value = true;
  } catch (error) {
    if (requestId !== workbenchRequestId) return;
    const reason = formatUnknownApiError(error, "未知错误");
    noticeMessage.value = `付款工作台记录读取失败：${reason}。请检查网络与权限后重试。`;
  } finally {
    if (requestId === workbenchRequestId) ledgerLoading.value = false;
  }
}

function applyServerFilters() {
  const normalizedSort = serverFilters.sort.trim();
  const mappedSort = parseServerSortToPaymentWorkbenchSort(normalizedSort);
  if (
    (unifiedTablePrefs.sort.value?.key ?? null) !== mappedSort.key ||
    (unifiedTablePrefs.sort.value?.direction ?? null) !== mappedSort.direction
  ) {
    unifiedTablePrefs.setSort(mappedSort);
  }
  appliedServerFilters.value = {
    projectId: serverFilters.projectId.trim(),
    relationship: serverFilters.relationship,
    stage: activeTab.value === "in_progress" ? serverFilters.stage : "",
    dateFrom: serverFilters.dateFrom.trim(),
    dateTo: serverFilters.dateTo.trim(),
    keyword: serverFilters.keyword.trim(),
    sort: normalizedSort
  };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function handleUnifiedTableSortChange() {
  const previousSort = parseServerSortToPaymentWorkbenchSort(appliedServerFilters.value.sort);
  const resolvedSort = resolveNextPaymentTableSort(
    unifiedTablePrefs.sort.value,
    previousSort,
    PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT
  );
  if (
    unifiedTablePrefs.sort.value?.key !== resolvedSort.key ||
    unifiedTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    unifiedTablePrefs.setSort(resolvedSort);
  }
  const nextServerSort = mapPaymentWorkbenchSortToServerParam(resolvedSort);
  if (serverFilters.sort === nextServerSort && appliedServerFilters.value.sort === nextServerSort) {
    return;
  }
  serverFilters.sort = nextServerSort;
  appliedServerFilters.value = { ...appliedServerFilters.value, sort: nextServerSort };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function handleUnifiedPreferencesReset() {
  if (!serverFilters.sort && !appliedServerFilters.value.sort) return;
  serverFilters.sort = "";
  appliedServerFilters.value = { ...appliedServerFilters.value, sort: "" };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function removeFilterChip(key: string) {
  if (key === "keyword") serverFilters.keyword = "";
  else if (key === "relationship") serverFilters.relationship = "";
  else if (key === "projectId") serverFilters.projectId = "";
  else if (key === "stage") serverFilters.stage = "";
  else if (key === "dateFrom") serverFilters.dateFrom = "";
  else if (key === "dateTo") serverFilters.dateTo = "";
  else if (key === "sort") serverFilters.sort = "";
  applyServerFilters();
}

function changeWorkbenchPage(page: number) {
  workbenchMeta.value.page = page;
  void loadUnifiedWorkbench();
}

function resetWorkbenchFilters() {
  workbenchUrlSync.resetFilters(
    () => {
      serverFilters.projectId = "";
      serverFilters.relationship = "";
      serverFilters.stage = "";
      serverFilters.dateFrom = "";
      serverFilters.dateTo = "";
      serverFilters.keyword = "";
      serverFilters.sort = "";
      unifiedTablePrefs.setSort({ ...PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT });
    },
    { preserveKeys: ["view"], afterReset: () => applyServerFilters() }
  );
}

function handleStagePillClick(stageKey: PaymentWorkbenchUnifiedStageFilter) {
  if (stageKey === "returned_for_revision") {
    serverFilters.stage = "";
    appliedServerFilters.value = { ...appliedServerFilters.value, stage: "" };
    activeTab.value = activeTab.value === "returned_for_revision" ? "in_progress" : "returned_for_revision";
    return;
  }
  const nextStage = activeTab.value === "in_progress" && serverFilters.stage === stageKey ? "" : stageKey;
  const switchingTab = activeTab.value !== "in_progress";
  serverFilters.stage = nextStage;
  appliedServerFilters.value = { ...appliedServerFilters.value, stage: nextStage };
  if (switchingTab) {
    activeTab.value = "in_progress";
    return;
  }
  applyServerFilters();
}

function isPaymentDatePresetActive(preset: DateRangePresetKey) {
  return isDateRangePresetActive(preset, serverFilters.dateFrom, serverFilters.dateTo);
}

function applyPaymentDatePreset(preset: DateRangePresetKey) {
  const active = isPaymentDatePresetActive(preset);
  workbenchUrlSync.applyPreset(
    () => {
      if (active) {
        serverFilters.dateFrom = "";
        serverFilters.dateTo = "";
      } else {
        const range = buildDateRangePreset(preset);
        serverFilters.dateFrom = range.dateFrom;
        serverFilters.dateTo = range.dateTo;
      }
      appliedServerFilters.value = { ...serverFilters };
    },
    { afterApply: () => applyServerFilters() }
  );
}

async function exportCurrentWorkbench() {
  exportLoading.value = true;
  try {
    await exportPaymentWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.projectId ? { projectId: appliedServerFilters.value.projectId } : {}),
      ...(appliedServerFilters.value.keyword ? { keyword: appliedServerFilters.value.keyword } : {}),
      ...(appliedServerFilters.value.dateFrom ? { dateFrom: appliedServerFilters.value.dateFrom } : {}),
      ...(appliedServerFilters.value.dateTo ? { dateTo: appliedServerFilters.value.dateTo } : {}),
      ...(appliedServerFilters.value.sort ? { sort: appliedServerFilters.value.sort } : {}),
      columns: expandPaymentWorkbenchExportColumnKeys(visibleWorkbenchColumnKeys.value)
    });
    toastSuccess("付款工作台记录已按当前页签与筛选条件导出。");
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出付款工作台失败，请检查网络与权限后重试。"));
  } finally {
    exportLoading.value = false;
  }
}

function handleMoreActionOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "export_current" && canExportLedger.value) {
    void exportCurrentWorkbench();
  }
}

async function loadProjects() {
  try {
    const projects = await fetchProjects();
    projectOptionsRaw.value = projects.map((project) => ({
      label: project.code ? `${project.code} · ${project.name}` : project.name,
      value: project.id
    }));
  } catch {
    projectOptionsRaw.value = [];
  }
}

function syncPersistedSort() {
  const rawRouteSort = Array.isArray(route.query.sort) ? route.query.sort[0] : route.query.sort;
  const urlSort = typeof rawRouteSort === "string" ? rawRouteSort.trim() : "";
  if (urlSort) {
    const mappedSort = parseServerSortToPaymentWorkbenchSort(urlSort);
    if (
      (unifiedTablePrefs.sort.value?.key ?? null) !== mappedSort.key ||
      (unifiedTablePrefs.sort.value?.direction ?? null) !== mappedSort.direction
    ) {
      unifiedTablePrefs.setSort(mappedSort);
    }
    serverFilters.sort = urlSort;
    appliedServerFilters.value = { ...appliedServerFilters.value, sort: urlSort };
    return;
  }
  const persistedSort = mapPaymentWorkbenchSortToServerParam(unifiedTablePrefs.sort.value);
  serverFilters.sort = persistedSort;
  appliedServerFilters.value = { ...appliedServerFilters.value, sort: persistedSort };
}

watch(
  () => serverFilters.projectId,
  async (nextProjectId) => {
    const seq = ++selectedProjectProfileSeq;
    if (!nextProjectId || !canReadOperatingProfile.value) {
      isSelectedProjectSelfOperated.value = false;
      return;
    }
    try {
      const profile = await fetchProjectOperatingProfile(nextProjectId);
      if (seq !== selectedProjectProfileSeq) return;
      const selfOperated = resolveProjectContractingMode(profile) === "self_operated";
      isSelectedProjectSelfOperated.value = selfOperated;
      if (selfOperated && serverFilters.relationship === "outside") {
        serverFilters.relationship = "";
        appliedServerFilters.value = { ...appliedServerFilters.value, relationship: "" };
        workbenchMeta.value.page = 1;
        void loadUnifiedWorkbench();
      }
    } catch {
      if (seq !== selectedProjectProfileSeq) return;
      isSelectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);

watch(
  () => [
    route.query.draftId,
    route.query.editPaymentId,
    route.query.resubmitPaymentId,
    route.query.contract,
    route.query.project
  ],
  () => {
    redirectLegacyCreateDeepLink();
  }
);
watch(unifiedTablePrefs.storageKey, syncPersistedSort, { immediate: true });
watch(activeTab, (nextTab) => {
  if (syncingExternalQuery) return;
  if (nextTab !== "in_progress" && serverFilters.stage) {
    serverFilters.stage = "";
    appliedServerFilters.value = { ...appliedServerFilters.value, stage: "" };
  }
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
});
watch(canCreatePayment, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "in_progress";
});

onMounted(() => {
  if (redirectLegacyCreateDeepLink()) return;
  if (route.query.view !== activeTab.value) {
    workbenchUrlSync.flush();
  }
  void loadUnifiedWorkbench();
  void loadProjects();
});
</script>
