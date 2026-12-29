<template>
  <section class="contract-list-page jg-responsive-ledger">
    <JgPageHeader :title="formalLedgerOnly ? '合同台账' : '合同工作台'">
      <template
        v-if="!formalLedgerOnly"
        #actions
      >
        <div
          v-if="canManageContracts || canAccessLegacyDebtOffsets"
          class="contract-header-actions"
        >
          <template v-if="canManageContracts">
            <t-dropdown
              :options="newContractDropdownOptions"
              trigger="click"
              placement="bottom-left"
              :min-column-width="260"
              :max-column-width="380"
              @click="handleNewContractOption"
            >
              <t-button
                theme="primary"
                size="medium"
              >
                新建合同（送审）
                <template #suffix>
                  <svg
                    class="contract-dropdown-chevron"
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
            <t-dropdown
              :options="signedRecordDropdownOptions"
              trigger="click"
              placement="bottom-left"
              :min-column-width="260"
              :max-column-width="400"
              @click="handleSignedRecordOption"
            >
              <t-button
                variant="outline"
                size="medium"
              >
                已签合同补录
              </t-button>
            </t-dropdown>
            <t-dropdown
              :options="takeoverDropdownOptions"
              trigger="click"
              placement="bottom-left"
              :min-column-width="260"
              :max-column-width="400"
              @click="handleTakeoverOption"
            >
              <t-button
                variant="outline"
                size="medium"
              >
                历史合同接管
              </t-button>
            </t-dropdown>
          </template>
          <t-button
            v-if="canAccessLegacyDebtOffsets"
            variant="outline"
            size="medium"
            data-testid="contract-list-legacy-deduct-btn"
            @click="router.push('/合同管理/老项目旧欠抵扣')"
          >
            老项目旧欠抵扣台账
          </t-button>
        </div>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="canAccessLegacyDebtOffsets && pendingLegacyDebtCount > 0"
      theme="warning"
      class="legacy-deduct-reminder"
      :message="`当前有 ${pendingLegacyDebtCount} 笔老项目旧欠抵扣核销待财务主管复核。`"
    >
      <template #operation>
        <t-button size="small" variant="text" theme="primary" @click="router.push('/合同管理/老项目旧欠抵扣')">
          前往处理
        </t-button>
      </template>
    </t-alert>

    <FullContractLedgerPanel
      v-if="showFullFormalLedger"
      :can-export-ledger="canExportLedger"
    />

    <ContractWorkbenchClassificationHub
      v-if="!formalLedgerOnly"
      v-model:selected-category="selectedCategory"
      :inside-count="lifecycleSummary.formal_ledger"
      :inside-lifecycle-rows="hubInsideLifecycleRows"
      :can-manage-contracts="canManageContracts"
      :selected-project-id="serverFilters.projectId"
      :is-selected-project-self-operated="isSelectedProjectSelfOperated"
    />

    <JgLedgerCard
      v-if="!showFullFormalLedger && (formalLedgerOnly || selectedCategory === 'inside')"
      :active-tab="activeTab"
      class="data-section"
      :tabs="formalLedgerOnly ? undefined : workbenchTabs"
      :title="formalLedgerOnly ? '合同记录' : activeLifecycleTitle"
      :count-text="contractCountText"
      table-width-mode="standard"
      :aria-label="formalLedgerOnly ? '合同台账' : activeLifecycleTitle"
      :aria-description="activeLifecycleDescription || undefined"
      @update:active-tab="(value) => { activeTab = routeLifecycleView(value); }"
    >
      <template #tabs-extra>
        <t-button
          v-if="canExportLedger"
          variant="outline"
          size="medium"
          :disabled="ledgerLoading || Boolean(noticeMessage)"
          :loading="exportLoading"
          @click="exportContractLedger"
        >
          导出当前筛选
        </t-button>
      </template>

      <template #toolbar>
        <JgFilterBar
          v-model:keyword="serverFilters.keyword"
          v-model:expanded="showFilters"
          filter-mode="server"
          embedded
          mobile-drawer
          mobile-drawer-title="筛选合同记录"
          :mobile-result-count="lifecycleMeta.total"
          :mobile-active-filter-count="mobileActiveContractFilterCount"
          keyword-placeholder="搜索合同编号、名称、项目或甲乙方"
          keyword-aria-label="搜索合同编号、名称、项目或甲乙方"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-search-button="true"
          :show-reset="true"
          :loading="ledgerLoading"
          @search="applyServerFilters"
          @reset="resetContractFilters"
          @remove-chip="removeFilterChip"
        >
          <template #mobile-quick>
            <t-space
              size="small"
              class="contract-quick-chips"
              role="group"
              aria-label="合同快捷筛选"
            >
              <t-button
                size="small"
                :variant="isContractDatePresetActive('this_month') ? 'base' : 'outline'"
                :theme="isContractDatePresetActive('this_month') ? 'primary' : 'default'"
                @click="applyContractDatePreset('this_month')"
              >
                本月
              </t-button>
              <t-button
                size="small"
                :variant="isContractDatePresetActive('last_30_days') ? 'base' : 'outline'"
                :theme="isContractDatePresetActive('last_30_days') ? 'primary' : 'default'"
                @click="applyContractDatePreset('last_30_days')"
              >
                近30天
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'in_approval' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'in_approval' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('in_approval')"
              >
                审批中
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'approved_pending_seal' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'approved_pending_seal' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('approved_pending_seal')"
              >
                待盖章
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'seal_approved_pending_archive' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'seal_approved_pending_archive' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('seal_approved_pending_archive')"
              >
                待上传双签件
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'pending_archive_confirm' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'pending_archive_confirm' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('pending_archive_confirm')"
              >
                待归档确认
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'effective' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'effective' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('effective')"
              >
                已生效
              </t-button>
            </t-space>
          </template>
          <template #primary>
            <div class="contract-filter-select contract-filter-select--project">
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
            <div class="contract-filter-select contract-filter-select--status">
              <t-select
                v-model="serverFilters.status"
                :options="statusSelectOptions"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按合同状态筛选"
                @change="applyServerFilters"
              />
            </div>
            <t-space
              v-if="!compactRecords"
              size="small"
              class="contract-quick-chips"
              role="group"
              aria-label="合同快捷筛选"
            >
              <t-button
                size="small"
                :variant="isContractDatePresetActive('this_month') ? 'base' : 'outline'"
                :theme="isContractDatePresetActive('this_month') ? 'primary' : 'default'"
                @click="applyContractDatePreset('this_month')"
              >
                本月
              </t-button>
              <t-button
                size="small"
                :variant="isContractDatePresetActive('last_30_days') ? 'base' : 'outline'"
                :theme="isContractDatePresetActive('last_30_days') ? 'primary' : 'default'"
                @click="applyContractDatePreset('last_30_days')"
              >
                近30天
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'in_approval' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'in_approval' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('in_approval')"
              >
                审批中
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'approved_pending_seal' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'approved_pending_seal' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('approved_pending_seal')"
              >
                待盖章
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'seal_approved_pending_archive' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'seal_approved_pending_archive' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('seal_approved_pending_archive')"
              >
                待上传双签件
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'pending_archive_confirm' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'pending_archive_confirm' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('pending_archive_confirm')"
              >
                待归档确认
              </t-button>
              <t-button
                v-if="activeTab !== 'my_drafts'"
                size="small"
                :variant="serverFilters.status === 'effective' ? 'base' : 'outline'"
                :theme="serverFilters.status === 'effective' ? 'primary' : 'default'"
                @click="applyContractStatusPreset('effective')"
              >
                已生效
              </t-button>
            </t-space>
          </template>

          <template #advanced>
            <div class="contract-advanced-field">
              <span class="contract-advanced-field__label">开始日期</span>
              <t-date-picker
                v-model="serverFilters.dateFrom"
                value-type="YYYY-MM-DD"
                size="medium"
                clearable
                placeholder="选择开始日期"
                aria-label="筛选开始日期"
                @change="applyServerFilters"
              />
            </div>
            <div class="contract-advanced-field">
              <span class="contract-advanced-field__label">结束日期</span>
              <t-date-picker
                v-model="serverFilters.dateTo"
                value-type="YYYY-MM-DD"
                size="medium"
                clearable
                placeholder="选择结束日期"
                aria-label="筛选结束日期"
                @change="applyServerFilters"
              />
            </div>
            <div class="contract-advanced-field">
              <span class="contract-advanced-field__label">排序</span>
              <t-select
                v-model="serverFilters.sort"
                :options="formalSortOptions"
                size="medium"
                aria-label="选择合同台账排序方式"
                @change="applyServerFilters"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="noticeMessage || (activeTab === 'ended' && canManageEndedRetention)"
        #banners
      >
        <BusinessStatusSummary
          v-if="noticeMessage"
          :items="summaryValues"
          appearance="metrics"
        />
        <ContractEndedRetentionPanel v-if="activeTab === 'ended' && canManageEndedRetention" />
        <BusinessFeedback
          v-if="noticeMessage"
          class="data-feedback"
          state="error"
          :title="isLedgerView ? '合同记录暂时无法读取' : '合同草稿暂时无法读取'"
          :description="noticeMessage"
          action-label="重新加载"
          @action="loadContractLifecycleLedger"
        />
      </template>

      <div
        v-if="!compactRecords && !noticeMessage"
        class="jg-desktop-record-list"
      >
        <JgLedgerTable
          v-if="ledgerLoading || displayedRows.length"
          scroll-mode="viewport"
          row-key="id"
          size="small"
          :preferences="contractTablePrefs"
          :data="displayedRows"
          :foot-data="contractPageFootData"
          :loading="ledgerLoading"
          :horizontal-scroll-affixed-bottom="true"
          table-width-mode="standard"
          column-settings-label="列设置"
          @sort-change="handleContractTableSortChange"
          @reset-preferences="handleContractPreferencesReset"
        >
          <template #contractNo="{ row }">
            <JgBusinessRecordLink
              :new-tab="false"
              :to="recordRouteLocation(row)"
              :label="row.contractNo"
              mono
            />
          </template>
          <template #partyA="{ row }">
            {{ row.partyA || row.signingParty || "待确定" }}
          </template>
          <template #partyB="{ row }">
            {{ row.partyB || row.counterparty || "待确定" }}
          </template>
          <template #contractRelationshipLabel="{ row }">
            {{ resolveContractRowRelationshipLabel(row) }}
          </template>
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #amount="{ row }">
            <strong class="contract-amount jg-money">{{ formatContractRowAmount(row.amount) }}</strong>
          </template>
          <template #version="{ row }">
            {{ formatContractVersionLabel(row.version) }}
          </template>
          <template #currentNode="{ row }">
            <div class="contract-handler-cell">
              <t-tag
                size="small"
                :theme="statusTagTheme(row.nodeTone)"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.currentNode, "—") }}
              </t-tag>
              <JgPendingHandlerCell
                v-if="hasPendingHandlerInfo(row)"
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :fallback="row.pendingOwner && row.pendingOwner !== '-' ? row.pendingOwner : undefined"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </div>
          </template>
          <template #pendingOwner="{ row }">
            <JgPendingHandlerCell
              :names="row.currentHandlerNames"
              :mode="row.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle"
              :fallback="row.pendingOwner"
              :my-approval-turn-state="row.myApprovalTurnState"
              :nodes-ahead-count="row.nodesAheadCount"
              :my-upcoming-node-name="row.myUpcomingNodeName"
            />
          </template>
          <template #createdAt="{ row }">
            {{ formatContractTimestamp(row.createdAt) }}
          </template>
          <template #updatedAt="{ row }">
            {{ formatContractTimestamp(row.updatedAt) }}
          </template>
          <template #returnReason="{ row }">
            <JgLedgerSummaryCell :text="row.abandonReason || row.returnReason" />
          </template>
          <template #operation="{ row }">
            <div class="record-actions">
              <JgBusinessRecordLink
                v-if="recordRouteLocation(row)"
                :to="recordRouteLocation(row)"
                size="small"
                :label="recordActionLabel(row)"
                :new-tab="false"
              />
              <t-link
                v-else
                theme="primary"
                size="small"
                @click="openRecord(row)"
              >
                {{ recordActionLabel(row) }}
              </t-link>
              <JgBusinessRecordLink
                v-if="canInitiatePayment(row)"
                :to="paymentWorkbenchRouteLocation(row)"
                size="small"
                label="发起付款"
              />
              <JgBusinessRecordLink
                v-if="canOpenSignedChange(row)"
                business-type="contract"
                :record-id="row.id"
                :route-context="{ signedChange: true }"
                size="small"
                label="补充/变更"
                :new-tab="false"
              />
            </div>
          </template>
        </JgLedgerTable>

        <JgResultState
          v-else
          :empty-title="isLedgerView ? '当前条件下暂无合同记录' : `${activeLifecycleTitle}暂无记录`"
          :empty-description="canManageContracts && !formalLedgerOnly ? '可调整筛选条件，或点击下方按钮新建合同送审。' : '当前岗位为只读或审批查看，暂无可查阅的合同记录，可调整筛选条件。'"
          :empty-actions="canManageContracts && !formalLedgerOnly ? [{ label: '新建合同', to: '/合同工作台/新建', primary: true }] : []"
        />
      </div>

      <template #mobile>
        <div
          v-if="compactRecords && !noticeMessage"
          :aria-busy="ledgerLoading"
        >
          <t-loading
            v-if="ledgerLoading && !displayedRows.length"
            class="data-feedback"
            :delay="200"
            text="正在读取合同记录"
          />
          <ul
            v-else-if="displayedRows.length"
            class="record-list"
            aria-label="合同记录"
            role="list"
          >
            <li
              v-for="row in displayedRows"
              :key="row.id"
              class="contract-record"
            >
              <JgMobileRecordCard
                :title="formalLedgerOnly ? row.contractNo : row.name"
                :code="formalLedgerOnly ? undefined : (row.contractNo || undefined)"
                :subtitle="mobileContractSubtitle(row)"
                :status-label="visibleContractColumnKeys.includes('currentNode') ? sanitizeLedgerDisplayText(row.currentNode, '—') : undefined"
                :status-tone="statusTagTheme(row.nodeTone)"
                status-variant="dot"
                :amount="!isLedgerView || visibleContractColumnKeys.includes('amount') ? formatContractRowAmount(row.amount) : undefined"
                :amount-label="!isLedgerView || visibleContractColumnKeys.includes('amount') ? '合同金额' : undefined"
                :parties="mobileContractParties(row)"
                :facts="mobileContractFacts(row)"
                :footer-meta="mobileContractFooterMeta(row)"
              >
                <template
                  v-if="visibleContractColumnKeys.includes('currentNode') && hasPendingHandlerInfo(row)"
                  #extra
                >
                  <div class="contract-mobile-handler">
                    <span class="contract-mobile-handler__label">当前待办人</span>
                    <JgPendingHandlerCell
                      :names="row.currentHandlerNames"
                      :mode="row.currentHandlerMode"
                      :subtitle="row.currentHandlerSubtitle"
                      :fallback="row.pendingOwner && row.pendingOwner !== '-' ? row.pendingOwner : undefined"
                      :my-approval-turn-state="row.myApprovalTurnState"
                      :nodes-ahead-count="row.nodesAheadCount"
                      :my-upcoming-node-name="row.myUpcomingNodeName"
                    />
                  </div>
                </template>
                <template #actions>
                  <JgBusinessRecordLink
                    v-if="canInitiatePayment(row)"
                    :to="paymentWorkbenchRouteLocation(row)"
                    size="small"
                    label="发起付款"
                  />
                  <JgBusinessRecordLink
                    v-if="canOpenSignedChange(row)"
                    business-type="contract"
                    :record-id="row.id"
                    :route-context="{ signedChange: true }"
                    size="small"
                    label="补充/变更"
                    :new-tab="false"
                  />
                  <JgBusinessRecordLink
                    v-if="recordRouteLocation(row)"
                    :to="recordRouteLocation(row)"
                    appearance="mobile-primary"
                    size="small"
                    :label="recordActionLabel(row)"
                    :new-tab="false"
                  />
                  <t-button
                    v-else
                    size="small"
                    variant="outline"
                    theme="primary"
                    @click="openRecord(row)"
                  >
                    {{ recordActionLabel(row) }}
                  </t-button>
                </template>
              </JgMobileRecordCard>
            </li>
          </ul>
          <JgResultState
            v-else
            :empty-title="isLedgerView ? '当前条件下暂无合同记录' : `${activeLifecycleTitle}暂无记录`"
            :empty-description="canManageContracts && !formalLedgerOnly ? '可调整筛选条件，或点击下方按钮新建合同送审。' : '当前岗位为只读或审批查看，暂无可查阅的合同记录，可调整筛选条件。'"
            :empty-actions="canManageContracts && !formalLedgerOnly ? [{ label: '新建合同', to: '/合同工作台/新建', primary: true }] : []"
          />
        </div>
      </template>

      <template
        v-if="!noticeMessage && hasLifecycleRecords"
        #footer
      >
        <span class="contract-footer-range">
          {{ contractFooterRangeText }}
        </span>
        <t-pagination
          v-if="hasMultipleLifecyclePages"
          :current="lifecycleMeta.page"
          :page-size="lifecycleMeta.pageSize"
          :total="lifecycleMeta.total"
          :show-page-size="false"
          @current-change="changeLifecyclePage"
        />
      </template>
    </JgLedgerCard>

    <ContractRelationshipLedger
      v-if="!formalLedgerOnly && selectedCategory === 'relationship'"
      initial-section="contracts"
    />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import type { DropdownOption } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  hasNavigationEntryAccess,
  type DraftLedgerView
} from "@jiangkong/shared-domain";
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from "vue";
const ContractRelationshipLedger = defineAsyncComponent(() =>
  import("../../components/ContractRelationshipLedger.vue").then((m) => m.default)
);
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import {
  downloadContractLedgerExport,
  fetchContractLifecycleLedger,
  fetchProjects,
  type ContractLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgResultState from "../../components/JgResultState.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { formatYuanDisplay } from "../../lib/money";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  buildDateRangePreset,
  isDateRangePresetActive,
  useUrlTableQuery,
  type DateRangePresetKey
} from "../../lib/use-url-table-query";
import ContractEndedRetentionPanel from "./components/ContractEndedRetentionPanel.vue";
import FullContractLedgerPanel from "./components/FullContractLedgerPanel.vue";
import ContractWorkbenchClassificationHub, {
  type ContractWorkbenchCategory
} from "./components/ContractWorkbenchClassificationHub.vue";
import { formatContractVersionLabel } from "./contract-labels";
import { fetchContractLegacyDebtOffsets } from "../../api/core-flow-read.api";
import {
  canExportContractSettlementLedger,
  canManageContractRecords,
  canReadHistoricalContractTakeovers
} from "../business-readonly-access";
import type {
  ContractLedgerRow,
  ContractStatusTone
} from "./contract-list.config";
import {
  CONTRACT_LEDGER_DEFAULT_SORT,
  contractLedgerColumnDefs,
  contractPostApprovalActionLabel,
  contractStatusFilterOptions,
  contractWorkbenchRouteContractId,
  historicalTakeoverOperationLabel,
  historicalTakeoverRouteForContractLedgerRow,
  isHistoricalTakeoverLedgerRow,
  mapContractSortToServerParam,
  parseServerSortToContractSort,
  resolveNextDefaultDescTableSort,
  contractSummaryItems
} from "./contract-list.config";
const props = defineProps<{ formalLedgerOnly?: boolean }>();
const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const globalRoleKeys = computed(() => auth.user?.globalRoleKeys ?? []);
const canManageContracts = computed(() => canManageContractRecords(roleKeys.value));
const canAccessLegacyDebtOffsets = computed(() =>
  hasNavigationEntryAccess("contract_legacy_debt_offset", roleKeys.value, globalRoleKeys.value)
);
const canManageEndedRetention = computed(() => roleKeys.value.includes("contract_director"));
const canReadTakeovers = computed(() =>
  canReadHistoricalContractTakeovers(roleKeys.value)
);
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
const fullContractViewRoles = new Set<string>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);
const showFullFormalLedger = computed(
  () => Boolean(props.formalLedgerOnly) && roleKeys.value.some((role) => fullContractViewRoles.has(role))
);
const noticeMessage = ref("");
const lifecycleViews = new Set<DraftLedgerView>([
  "formal_ledger", "my_drafts", "returned_for_revision", "ended"
]);
const LEGACY_WORKBENCH_VIEW_MAP: Record<string, DraftLedgerView> = {
  pending_action: "returned_for_revision",
  in_approval: "formal_ledger",
  pending_seal: "formal_ledger",
  pending_archive: "formal_ledger",
  effective: "formal_ledger",
  all: "formal_ledger"
};
function routeLifecycleView(value: unknown): DraftLedgerView {
  if (props.formalLedgerOnly) return "formal_ledger";
  const requested = typeof value === "string"
    ? (lifecycleViews.has(value as DraftLedgerView)
      ? value as DraftLedgerView
      : LEGACY_WORKBENCH_VIEW_MAP[value] ?? "formal_ledger")
    : "formal_ledger";
  return !canManageContracts.value && requested === "my_drafts"
    ? "formal_ledger"
    : requested;
}
const activeTab = ref<DraftLedgerView>(routeLifecycleView(route.query.view));
function hasRelationshipLedgerQuery(query: typeof route.query): boolean {
  return Boolean(query.ledgerSection || query.contractHandling || query.reviewId);
}
function hasExplicitSingleQuery(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) {
    return value.some((item) => typeof item === "string" && item.trim().length > 0);
  }
  return false;
}
function hasInsideLifecycleQuery(query: typeof route.query): boolean {
  return hasExplicitSingleQuery(query.view) || hasExplicitSingleQuery(query.status);
}
function resolveInitialContractCategory(): ContractWorkbenchCategory {
  if (props.formalLedgerOnly) return "inside";
  if (hasRelationshipLedgerQuery(route.query)) return "relationship";
  if (hasInsideLifecycleQuery(route.query)) return "inside";
  return "all";
}
const selectedCategory = ref<ContractWorkbenchCategory>(resolveInitialContractCategory());
const isSelectedProjectSelfOperated = ref(false);
let selectedProjectProfileSeq = 0;

const newContractDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表内合同（我方公司 ↔ 下游单位）", value: "inside" },
    { content: "表外合同（施工企业 ↔ 下游单位）", value: "outside" },
    { content: "对上合同（施工企业 ↔ 我方公司）", value: "upward" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value === "inside")
    : base;
});
const signedRecordDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表外合同补录（施工企业 ↔ 下游单位）", value: "outside" },
    { content: "对上合同补录（施工企业 ↔ 我方公司）", value: "upward" },
    { content: "— 业主总包主合同（不属对上合同）—", value: "group_owner", disabled: true, divider: true },
    { content: "业主主合同登记（业主单位 ↔ 施工企业）", value: "owner" }
  ];
  if (!isSelectedProjectSelfOperated.value) return base;
  return [
    { content: "业主主合同登记（业主单位 ↔ 我方总包公司）", value: "owner" }
  ];
});
const takeoverDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表内历史合同接管（我方公司 ↔ 下游单位）", value: "in_ledger" },
    { content: "表外历史合同接管（施工企业 ↔ 下游单位）", value: "affiliate" },
    { content: "对上历史合同接管（施工企业 ↔ 我方公司）", value: "upward" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value === "in_ledger")
    : base;
});
const contractLedgerRows = ref<Array<ContractLedgerRow & ContractLifecycleLedgerRow>>([]);
const hubInsideLifecycleRows = ref<Array<ContractLedgerRow & ContractLifecycleLedgerRow>>([]);
let hubInsideRequestId = 0;
async function loadHubInsideLifecycleRows() {
  if (props.formalLedgerOnly) return;
  const requestId = ++hubInsideRequestId;
  const projectId = serverFilters.projectId.trim();
  try {
    const result = await fetchContractLifecycleLedger(
      "formal_ledger",
      1,
      100,
      projectId ? { projectId } : {}
    );
    if (requestId !== hubInsideRequestId) return;
    hubInsideLifecycleRows.value = result.rows;
  } catch {
    // Hub table degrades gracefully to effective relationship ledger rows if auxiliary fetch fails.
  }
}
const serverFilters = reactive({ projectId: "", dateFrom: "", dateTo: "", status: "", keyword: "", sort: "" });

watch(
  () => serverFilters.projectId,
  async (nextProjectId) => {
    void loadHubInsideLifecycleRows();
    const seq = ++selectedProjectProfileSeq;
    if (!nextProjectId) {
      isSelectedProjectSelfOperated.value = false;
      return;
    }
    try {
      const profile = await fetchProjectOperatingProfile(nextProjectId);
      if (seq !== selectedProjectProfileSeq) return;
      isSelectedProjectSelfOperated.value =
        resolveProjectContractingMode(profile) === "self_operated";
    } catch {
      if (seq !== selectedProjectProfileSeq) return;
      isSelectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);
const formalSortOptions = [
  { label: "提交时间倒序（默认）", value: "" },
  { label: "提交时间正序", value: "createdAt:asc" },
  { label: "最近更新优先", value: "updatedAt:desc" },
  { label: "合同编号顺序", value: "contractNo:asc" },
  { label: "项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amountYuan:desc" },
  { label: "金额从低到高", value: "amountYuan:asc" }
];
const appliedServerFilters = ref({ ...serverFilters });
const formalProjectOptions = ref<Array<{ label: string; value: string }>>([]);
const projectSelectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...formalProjectOptions.value
]);
const statusSelectOptions = computed(() => {
  const base = contractStatusFilterOptions.map((item) => ({ label: item.label, value: item.value as string }));
  const current = serverFilters.status.trim();
  if (current && !base.some((option) => option.value === current)) {
    return [...base, { label: current, value: current }];
  }
  return base;
});
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showFilters = ref(false);
const compactRecords = useCompactViewport();
const activeContractColumns = computed(() =>
  contractLedgerColumnDefs.map((column) =>
    column.key === "returnReason" && activeTab.value === "returned_for_revision"
      ? { ...column, required: true, defaultVisible: true }
      : column
  )
);
const contractTablePrefs = useTablePreferences<ContractLedgerRow & ContractLifecycleLedgerRow>({
  pageId: "contract-ledger",
  schemaVersion: 4,
  userId: () => auth.user?.id,
  columns: activeContractColumns,
  defaultSort: CONTRACT_LEDGER_DEFAULT_SORT
});
const visibleContractColumnKeys = computed(() => contractTablePrefs.visibleColumnKeys.value);
const lifecycleSummary = ref({
  formal_ledger: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const lifecycleMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});
function formatContractRowAmount(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "—";
  const cleaned = trimmed
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1")
    .replace(/元$/u, "");
  if (/^[+-]?\d+(?:\.\d+)?$/u.test(cleaned)) {
    return formatYuanDisplay(cleaned, { mode: "summary" });
  }
  return trimmed;
}

function resolveContractRowRelationshipLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow): string {
  const raw = row.contractRelationshipLabel?.trim() ?? "";
  if (raw && raw !== "待确认分类") {
    return raw;
  }
  if (row.takeoverId || isHistoricalTakeoverLedgerRow(row)) {
    const hint = `${row.name ?? ""} ${row.contractNo ?? ""}`;
    if (hint.includes("对上")) return "对上（施工企业—我方）";
    if (hint.includes("表外")) return "表外（施工企业签约）";
  }
  return "待确认分类";
}

const contractPageFootData = computed(() => {
  if (!displayedRows.value.length) return [];
  const firstColKey = String(contractTablePrefs.resolvedColumns.value[0]?.colKey ?? "contractNo");
  const groups = new Map<string, { label: string; amounts: string[]; count: number }>();
  for (const row of displayedRows.value) {
    const relLabel = resolveContractRowRelationshipLabel(row);
    const bucketKey = relLabel.includes("业主")
      ? "owner"
      : relLabel.includes("对上")
        ? "upward"
        : relLabel.includes("表外")
          ? "outside"
          : relLabel.includes("表内")
            ? "inside"
            : "other";
    const bucketLabel =
      bucketKey === "owner"
        ? "业主主合同"
        : bucketKey === "upward"
          ? "对上合同"
          : bucketKey === "outside"
            ? "表外合同"
            : bucketKey === "inside"
              ? "表内合同"
              : "其他/待确认分类";
    const bucket = groups.get(bucketKey) ?? { label: bucketLabel, amounts: [], count: 0 };
    bucket.count += 1;
    bucket.amounts.push(formatContractRowAmount(row.amount));
    groups.set(bucketKey, bucket);
  }
  if (groups.size === 1) {
    const [only] = groups.values();
    const { totalTenThousandths, count } = sumDisplayAmountsScaled(only.amounts);
    return [
      {
        [firstColKey]: `本页合计·${only.label}（${only.count} 笔）`,
        amount: count > 0 ? formatTenThousandthsBigIntYuan(totalTenThousandths) : "—"
      }
    ];
  }
  const order = ["inside", "outside", "upward", "owner", "other"];
  return order
    .filter((key) => groups.has(key))
    .map((key) => {
      const bucket = groups.get(key)!;
      const { totalTenThousandths, count } = sumDisplayAmountsScaled(bucket.amounts);
      return {
        [firstColKey]: `本页小计·${bucket.label}（${bucket.count} 笔，不同分类不混加）`,
        amount: count > 0 ? formatTenThousandthsBigIntYuan(totalTenThousandths) : "—"
      };
    });
});
const syncedKeyword = computed({
  get: () => serverFilters.keyword,
  set: (value: string) => {
    serverFilters.keyword = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedStatus = computed({
  get: () => serverFilters.status,
  set: (value: string) => {
    serverFilters.status = value;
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
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});
const pendingLegacyProjectAlias = ref(
  typeof route.query.project === "string" ? route.query.project.trim() : ""
);
let syncingExternalContractQuery = false;
const contractUrlSync = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: syncedKeyword,
  projectId: syncedProjectId,
  page: syncedPage,
  stripLegacyProjectAlias: false,
  normalizeLegacyProject: (raw) => {
    const matched = formalProjectOptions.value.find(
      (option) => option.value === raw || option.label === raw
    );
    if (matched) {
      pendingLegacyProjectAlias.value = "";
      return matched.value;
    }
    if (!formalProjectOptions.value.length) {
      pendingLegacyProjectAlias.value = raw;
      return /[\u4e00-\u9fff]/u.test(raw) ? "" : raw;
    }
    pendingLegacyProjectAlias.value = "";
    return "";
  },
  fields: {
    ...(props.formalLedgerOnly
      ? {}
      : {
          view: {
            type: "enum",
            state: activeTab,
            allowed: ["formal_ledger", "my_drafts", "returned_for_revision", "ended"],
            defaultValue: "formal_ledger",
            parse: routeLifecycleView,
            keepDefault: true,
            debounceMs: 0
          }
        }),
    status: { type: "string", state: syncedStatus, debounceMs: 0 },
    dateFrom: { type: "string", state: syncedDateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: syncedDateTo, debounceMs: 0 },
    sort: { type: "string", state: syncedSort, debounceMs: 0 }
  },
  onExternalSync: () => {
    syncingExternalContractQuery = true;
    if (!showFullFormalLedger.value) {
      void loadContractLifecycleLedger();
    }
    queueMicrotask(() => {
      syncingExternalContractQuery = false;
    });
  }
});

const summaryValues = computed(() => {
  const values = [
    lifecycleSummary.value.formal_ledger,
    lifecycleSummary.value.my_drafts,
    lifecycleSummary.value.returned_for_revision,
    lifecycleSummary.value.ended
  ];

  return contractSummaryItems.map((item, index) => ({
    ...item,
    value: noticeMessage.value ? "—" : String(values[index] ?? 0)
  }));
});
const workbenchTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "formal_ledger", label: "正式台账", count: lifecycleSummary.value.formal_ledger }
  ];
  if (canManageContracts.value) {
    tabs.push({ value: "my_drafts", label: "我的草稿", count: lifecycleSummary.value.my_drafts });
  }
  tabs.push(
    { value: "returned_for_revision", label: "退回待修改", count: lifecycleSummary.value.returned_for_revision },
    { value: "ended", label: "已结束", count: lifecycleSummary.value.ended }
  );
  return tabs;
});
const activeAdvancedFilterCount = computed(() =>
  [serverFilters.dateFrom, serverFilters.dateTo, serverFilters.sort].filter((value) => Boolean(value.trim())).length
);
const mobileActiveContractFilterCount = computed(() =>
  [
    serverFilters.projectId,
    serverFilters.status,
    serverFilters.dateFrom,
    serverFilters.dateTo,
    serverFilters.sort
  ].filter((value) => Boolean(value.trim())).length
);
const hasActiveFilters = computed(() =>
  Boolean(
    serverFilters.keyword.trim() ||
    serverFilters.projectId ||
    serverFilters.status ||
    activeAdvancedFilterCount.value > 0
  )
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (appliedServerFilters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: appliedServerFilters.value.keyword.trim() });
  }
  if (appliedServerFilters.value.projectId) {
    const projectLabel =
      formalProjectOptions.value.find((item) => item.value === appliedServerFilters.value.projectId)?.label ??
      "已选项目";
    chips.push({ key: "projectId", label: "项目", valueLabel: projectLabel });
  }
  if (appliedServerFilters.value.status) {
    const statusLabel =
      statusSelectOptions.value.find((item) => item.value === appliedServerFilters.value.status)?.label ??
      sanitizeLedgerDisplayText(appliedServerFilters.value.status, "已选状态");
    chips.push({ key: "status", label: "状态", valueLabel: statusLabel });
  }
  if (appliedServerFilters.value.dateFrom) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: appliedServerFilters.value.dateFrom });
  }
  if (appliedServerFilters.value.dateTo) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: appliedServerFilters.value.dateTo });
  }
  if (appliedServerFilters.value.sort) {
    const sortLabel =
      formalSortOptions.find((item) => item.value === appliedServerFilters.value.sort)?.label ??
      "自定义排序";
    chips.push({ key: "sort", label: "排序", valueLabel: sortLabel });
  }
  return chips;
});
const hasLifecycleRecords = computed(() => lifecycleMeta.value.total > 0);
const hasMultipleLifecyclePages = computed(() => lifecycleMeta.value.total > lifecycleMeta.value.pageSize);
const contractFooterRangeText = computed(() => {
  const count = lifecycleMeta.value.total;
  const page = lifecycleMeta.value.page;
  const pages = Math.max(1, lifecycleMeta.value.totalPages);
  return `共 ${count} 条（第 ${page} / ${pages} 页）`;
});
const contractCountText = computed(() => {
  if (noticeMessage.value) return "当前记录暂不可用";
  const count = lifecycleMeta.value.total;
  return hasActiveFilters.value ? `筛选命中 ${count} 条` : "";
});
const isLedgerView = computed(() => activeTab.value === "formal_ledger" || activeTab.value === "ended");
const displayedRows = computed(() => contractLedgerRows.value);

function hasPendingHandlerInfo(row: ContractLedgerRow & ContractLifecycleLedgerRow): boolean {
  if (hasUpcomingApprovalTurn(row)) return true;
  if (Array.isArray(row.currentHandlerNames) && row.currentHandlerNames.length > 0) return true;
  const owner = (row.pendingOwner ?? "").trim();
  return Boolean(owner && owner !== "-" && owner !== "—" && owner !== "无");
}

function formatContractTimestamp(value?: string | null): string {
  const raw = value?.trim();
  if (!raw) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return raw;
  return formatBeijingDateTime(raw);
}

function mobileContractSubtitle(row: ContractLedgerRow & ContractLifecycleLedgerRow): string {
  const relationship = resolveContractRowRelationshipLabel(row);
  return [
    props.formalLedgerOnly ? row.name : "",
    row.project,
    relationship && relationship !== "—" ? relationship : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileContractParties(row: ContractLedgerRow & ContractLifecycleLedgerRow): JgMobileRecordParties {
  return {
    payerName: row.partyA || row.signingParty || "待确定",
    payeeName: row.partyB || row.counterparty || "待确定",
    payerLabel: "甲方",
    payeeLabel: "乙方"
  };
}

function mobileContractFooterMeta(row: ContractLedgerRow & ContractLifecycleLedgerRow): string {
  return [
    row.initiatorName || "",
    row.updatedAt ? formatContractTimestamp(row.updatedAt) : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileContractFacts(row: ContractLedgerRow & ContractLifecycleLedgerRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (activeTab.value === "returned_for_revision" || activeTab.value === "ended") {
    const rawReason = row.abandonReason?.trim() || row.returnReason?.trim() || "";
    const reason = sanitizeLedgerDisplayText(rawReason, "");
    if (reason && reason !== "—" && reason !== "-") {
      facts.push({
        key: "returnReason",
        label: row.abandonReason?.trim() ? "放弃原因" : "退回原因",
        value: reason,
        fullWidth: true
      });
    }
  }
  return facts;
}

const activeLifecycleTitle = computed(() => ({
  formal_ledger: "正式台账",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束"
})[activeTab.value]);
const activeLifecycleDescription = computed(() => ({
  formal_ledger: "展示审批中、待盖章、待上传双签件、待归档确认及已生效的合同记录，不含草稿与已结束申请。",
  my_drafts: "仅显示当前账号可继续办理的合同草稿；合同部主管与超级管理员可查看全部未提交草稿。",
  returned_for_revision: "只显示退回给当前账号修改的合同草稿，可继续办理或放弃申请。",
  ended: "展示已放弃或最终驳回的合同申请记录；仅保留查看详情能力。"
})[activeTab.value]);

let ledgerRequestId = 0;
async function loadContractLifecycleLedger() {
  const requestId = ++ledgerRequestId;
  const filters = {
    ...appliedServerFilters.value,
    ...(props.formalLedgerOnly ? { scope: "formal_ledger" as const } : {})
  };
  ledgerLoading.value = true;
  noticeMessage.value = "";
  try {
    const result = await fetchContractLifecycleLedger(
      activeTab.value,
      lifecycleMeta.value.page,
      lifecycleMeta.value.pageSize,
      filters
    );
    if (requestId !== ledgerRequestId) return;
    contractLedgerRows.value = result.rows;
    lifecycleSummary.value = result.summary;
    lifecycleMeta.value = result.meta;
  } catch (error) {
    if (requestId !== ledgerRequestId) return;
    const reason = formatUnknownApiError(error, "未知错误");
    noticeMessage.value = `合同记录读取失败：${reason}。这不代表当前没有合同记录；本页统计与台账暂不可用于判断，请检查网络与权限后重试。`;
  } finally {
    if (requestId === ledgerRequestId) ledgerLoading.value = false;
  }
}

function applyServerFilters() {
  const normalizedSort = serverFilters.sort.trim();
  const mappedSort = parseServerSortToContractSort(normalizedSort);
  if (
    (contractTablePrefs.sort.value?.key ?? null) !== (mappedSort?.key ?? null) ||
    (contractTablePrefs.sort.value?.direction ?? null) !== (mappedSort?.direction ?? null)
  ) {
    contractTablePrefs.setSort(mappedSort);
  }
  appliedServerFilters.value = {
    projectId: serverFilters.projectId.trim(),
    dateFrom: serverFilters.dateFrom.trim(),
    dateTo: serverFilters.dateTo.trim(),
    status: serverFilters.status.trim(),
    keyword: serverFilters.keyword.trim(),
    sort: normalizedSort
  };
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
}

function handleContractTableSortChange() {
  const previousSort = parseServerSortToContractSort(appliedServerFilters.value.sort);
  const resolvedSort = resolveNextDefaultDescTableSort(
    contractTablePrefs.sort.value,
    previousSort,
    CONTRACT_LEDGER_DEFAULT_SORT
  );
  if (
    contractTablePrefs.sort.value?.key !== resolvedSort.key ||
    contractTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    contractTablePrefs.setSort(resolvedSort);
  }
  const nextServerSort = mapContractSortToServerParam(resolvedSort);
  if (serverFilters.sort === nextServerSort && appliedServerFilters.value.sort === nextServerSort) {
    return;
  }
  serverFilters.sort = nextServerSort;
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: nextServerSort
  };
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
}

function handleContractPreferencesReset() {
  if (!serverFilters.sort && !appliedServerFilters.value.sort) return;
  serverFilters.sort = "";
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: ""
  };
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
}

function removeFilterChip(key: string) {
  if (key === "keyword") serverFilters.keyword = "";
  else if (key === "projectId") serverFilters.projectId = "";
  else if (key === "status") serverFilters.status = "";
  else if (key === "dateFrom") serverFilters.dateFrom = "";
  else if (key === "dateTo") serverFilters.dateTo = "";
  else if (key === "sort") serverFilters.sort = "";
  applyServerFilters();
}

const loadContractLedger = loadContractLifecycleLedger;

function changeLifecyclePage(page: number) {
  lifecycleMeta.value.page = page;
  void loadContractLifecycleLedger();
}

async function exportContractLedger() {
  exportLoading.value = true;
  try {
    await downloadContractLedgerExport({
      ...appliedServerFilters.value,
      ...(props.formalLedgerOnly ? { scope: "formal_ledger" as const } : {}),
      columns: visibleContractColumnKeys.value.filter((key) => key !== "operation")
    });
    toastSuccess(
      "合同台账已按当前筛选与显示列导出，内容仅包含当前账号可见范围。"
    );
  } catch (error) {
    toastError(
      formatUnknownApiError(error, "合同台账导出失败，请检查网络与权限后重试。")
    );
  } finally {
    exportLoading.value = false;
  }
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return;
  const trimmed = value.trim();
  const matched = formalProjectOptions.value.find(
    (option) => option.value === trimmed || option.label === trimmed
  );
  if (matched) {
    serverFilters.projectId = matched.value;
    appliedServerFilters.value = { ...serverFilters };
    activeTab.value = "formal_ledger";
  } else if (!formalProjectOptions.value.length && !/[\u4e00-\u9fff]/u.test(trimmed)) {
    serverFilters.projectId = trimmed;
    appliedServerFilters.value = { ...serverFilters };
    activeTab.value = "formal_ledger";
  }
}

function isContractDatePresetActive(preset: DateRangePresetKey) {
  return isDateRangePresetActive(preset, serverFilters.dateFrom, serverFilters.dateTo);
}

function applyContractDatePreset(preset: DateRangePresetKey) {
  const active = isContractDatePresetActive(preset);
  contractUrlSync.applyPreset(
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

function applyContractStatusPreset(status: string) {
  const nextStatus = serverFilters.status === status ? "" : status;
  contractUrlSync.applyPreset(
    () => {
      serverFilters.status = nextStatus;
      appliedServerFilters.value = { ...serverFilters };
    },
    { afterApply: () => applyServerFilters() }
  );
}

function goNewContract() {
  void router.push("/合同工作台/新建");
}

function handleNewContractOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "inside") {
    goNewContract();
    return;
  }
  if ((value === "outside" || value === "upward") && !isSelectedProjectSelfOperated.value) {
    void router.push({
      path: "/合同工作台/表外对上新建",
      query: {
        type: value,
        ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
      }
    });
  }
}

function handleSignedRecordOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "owner" || ((value === "outside" || value === "upward") && !isSelectedProjectSelfOperated.value)) {
    openQuickRecordPicker(value);
  }
}

function handleTakeoverOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "in_ledger" || ((value === "affiliate" || value === "upward") && !isSelectedProjectSelfOperated.value)) {
    void router.push({
      path: "/历史合同接管",
      query: {
        relationship: value,
        ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
      }
    });
  }
}

function openQuickRecordPicker(target: "outside" | "upward" | "owner") {
  const effectiveTarget = isSelectedProjectSelfOperated.value ? "owner" : target;
  void router.push({
    path: "/合同工作台/已签补录",
    query: {
      type: effectiveTarget,
      ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
    }
  });
}

function recordRouteLocation(row: ContractLedgerRow & ContractLifecycleLedgerRow): RouteLocationRaw | null {
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
    if (
      !canReadTakeovers.value ||
      row.takeoverReadable === false ||
      row.takeoverStatus === "abandoned"
    ) {
      return { path: `/合同管理/${encodeURIComponent(row.id)}` };
    }
    return historicalTakeoverRouteForContractLedgerRow(row);
  }
  if (!isLedgerView.value) {
    return {
      path: `/合同工作台/${encodeURIComponent(contractWorkbenchRouteContractId(row))}`,
      query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined
    };
  }
  const versionId = activeTab.value === "ended" ? row.contractVersionId : undefined;
  return {
    path: `/合同管理/${encodeURIComponent(row.id)}`,
    query: versionId ? { versionId } : undefined
  };
}

function paymentWorkbenchRouteLocation(row: ContractLedgerRow & ContractLifecycleLedgerRow): RouteLocationRaw | null {
  const projectId = row.projectId?.trim();
  const contractId = contractWorkbenchRouteContractId(row);
  if (!projectId || !contractId) return null;
  return {
    path: "/付款工作台",
    query: {
      project: projectId,
      contract: contractId
    }
  };
}

function recordActionLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!isLedgerView.value) {
    if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
      return historicalTakeoverLedgerOperationLabel(row);
    }
    return activeTab.value === "my_drafts"
      ? (canDeleteDraftFromLedger(row) ? "进入工作台删除草稿" : "进入工作台")
      : "继续办理";
  }
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
    return historicalTakeoverLedgerOperationLabel(row);
  }
  return contractPostApprovalActionLabel(row);
}

function openRecord(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
    return openHistoricalTakeoverRow(row);
  }
  if (!isLedgerView.value) return openLifecycleRow(row);
  openDetail(row.id, activeTab.value === "ended" ? row.contractVersionId : undefined);
}

function canOpenSignedChange(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return !props.formalLedgerOnly && activeTab.value === "formal_ledger" && canManageContracts.value && !isHistoricalTakeoverLedgerRow(row);
}

function canInitiatePayment(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return (
    activeTab.value === "formal_ledger" &&
    row.canCreatePayment === true &&
    Boolean(row.projectId?.trim())
  );
}

function openDetail(contractId: string, versionId?: string, signedChange = false) {
  void router.push({
    path: `/合同管理/${encodeURIComponent(contractId)}`,
    query: signedChange ? { signedChange: "1" } : versionId ? { versionId } : undefined
  });
}

function openLifecycleRow(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  void router.push({
    path: `/合同工作台/${encodeURIComponent(contractWorkbenchRouteContractId(row))}`,
    query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined
  });
}

function historicalTakeoverLedgerOperationLabel(
  row: ContractLedgerRow & ContractLifecycleLedgerRow
) {
  return canReadTakeovers.value && row.takeoverReadable !== false
    ? historicalTakeoverOperationLabel(row)
    : "查看详情";
}

async function openHistoricalTakeoverRow(
  row: ContractLedgerRow & ContractLifecycleLedgerRow
) {
  if (
    !canReadTakeovers.value ||
    row.takeoverReadable === false ||
    row.takeoverStatus === "abandoned"
  ) {
    openDetail(row.id);
    return;
  }
  const target = historicalTakeoverRouteForContractLedgerRow(row);
  if (!target) {
    toastError(
      "历史接管关联未完整读取，已停止进入普通合同工作台，请刷新后重试或联系管理员。"
    );
    return;
  }
  void router.push(target);
}

function canDeleteDraftFromLedger(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return activeTab.value === "my_drafts" &&
    row.lifecycleKind === "pristine_draft" &&
    row.status === "draft" &&
    row.workbenchEditable === true &&
    Boolean(row.contractVersionId) &&
    Number.isInteger(row.draftRevision);
}

function resetContractFilters() {
  contractUrlSync.resetFilters(
    () => {
      serverFilters.projectId = "";
      serverFilters.dateFrom = "";
      serverFilters.dateTo = "";
      serverFilters.status = "";
      serverFilters.keyword = "";
      serverFilters.sort = "";
      contractTablePrefs.setSort({ ...CONTRACT_LEDGER_DEFAULT_SORT });
    },
    { preserveKeys: ["view"], afterReset: () => applyServerFilters() }
  );
}

function syncPersistedSortIntoServerFilters() {
  const persistedSort = mapContractSortToServerParam(contractTablePrefs.sort.value);
  serverFilters.sort = persistedSort;
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: persistedSort
  };
}

function statusTagTheme(tone: ContractStatusTone) {
  return tone;
}

async function loadFormalProjects() {
  try {
    formalProjectOptions.value = (await fetchProjects()).map((project) => ({ label: project.name, value: project.id }));
    const rawAlias =
      pendingLegacyProjectAlias.value ||
      (typeof route.query.project === "string" ? route.query.project.trim() : "");
    if (rawAlias) {
      applyRouteProjectFilter(rawAlias);
      pendingLegacyProjectAlias.value = "";
      if (serverFilters.projectId) {
        const nextQuery = { ...route.query } as Record<string, unknown>;
        delete nextQuery.project;
        nextQuery.projectId = serverFilters.projectId;
        void router.replace({ path: route.path, query: nextQuery as Record<string, string>, hash: route.hash });
      }
    }
  } catch (error) {
    if (props.formalLedgerOnly) toastError(formatUnknownApiError(error, "读取授权项目失败"));
  }
}

watch(() => route.query.project, applyRouteProjectFilter, { immediate: true });
watch(() => props.formalLedgerOnly, (formal, previousFormal) => {
  if (formal) {
    activeTab.value = "formal_ledger";
  }
  if (formal !== previousFormal) {
    lifecycleMeta.value.page = 1;
    void loadContractLedger();
  }
  if (formal && !previousFormal) void loadFormalProjects();
});
watch(contractTablePrefs.storageKey, syncPersistedSortIntoServerFilters, { immediate: true });
watch(activeTab, (nextTab) => {
  if (syncingExternalContractQuery) return;
  if (nextTab === "my_drafts" && (serverFilters.status === "in_approval" || serverFilters.status === "effective")) {
    serverFilters.status = "";
    appliedServerFilters.value = { ...appliedServerFilters.value, status: "" };
  }
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
});
watch(canManageContracts, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "formal_ledger";
});
watch(
  () => [route.query.ledgerSection, route.query.contractHandling, route.query.reviewId] as const,
  ([ledgerSection, contractHandling, reviewId]) => {
    if (!props.formalLedgerOnly && (ledgerSection || contractHandling || reviewId)) {
      selectedCategory.value = "relationship";
    }
  }
);
watch(
  () => [route.query.view, route.query.status] as const,
  ([view, status]) => {
    if (props.formalLedgerOnly || hasRelationshipLedgerQuery(route.query)) return;
    if (hasExplicitSingleQuery(view) || hasExplicitSingleQuery(status)) {
      selectedCategory.value = "inside";
    }
  }
);

const pendingLegacyDebtCount = ref(0);

onMounted(() => {
  if (canAccessLegacyDebtOffsets.value) {
    void fetchContractLegacyDebtOffsets({ status: "pending_review", includeReversed: false })
      .then((res) => {
        pendingLegacyDebtCount.value = res?.summary?.pendingCount ?? res?.items?.length ?? 0;
      })
      .catch(() => {
        pendingLegacyDebtCount.value = 0;
      });
  }
  if (!props.formalLedgerOnly && selectedCategory.value === "inside" && route.query.view !== activeTab.value) {
    contractUrlSync.flush();
  }
  if (!showFullFormalLedger.value) {
    void loadContractLedger();
    void loadHubInsideLifecycleRows();
    void loadFormalProjects();
  }
});
</script>

<style scoped>
.contract-list-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.contract-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-dropdown-chevron {
  display: block;
  flex-shrink: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.contract-card-tabs {
  min-height: 44px;
}

.contract-card-tabs h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.contract-card-count {
  flex-shrink: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.contract-tabs {
  flex: 1;
  min-width: 0;
}

.contract-tabs :deep(.t-tabs__nav-container::after),
.contract-tabs :deep(.t-tabs__content) {
  display: none;
}

.contract-tabs :deep(.t-tabs__bar) {
  height: 2px;
  background: var(--jg-color-brand);
}

.contract-tabs :deep(.t-tabs__nav-item) {
  min-height: 44px;
  padding: 0 var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.contract-tabs :deep(.t-tabs__nav-item.t-is-active) {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.contract-relationship-tab {
  min-width: 0;
}

.contract-inline-banner {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.contract-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.contract-toolbar__fields {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.contract-quick-chips {
  flex-wrap: wrap;
}

.contract-toolbar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-shrink: 0;
}

.filter-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 170px;
}

.filter-field--keyword {
  min-width: min(100%, 260px);
  max-width: 340px;
  flex: 1;
}

.filter-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.contract-filter-select {
  min-width: 150px;
}

.contract-filter-select--project {
  flex: 0 1 196px;
}

.contract-filter-select--status {
  flex: 0 1 164px;
}

.contract-advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 170px;
}

.contract-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.contract-footer-range {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.data-section {
  min-width: 0;
}

.data-feedback {
  margin: var(--jg-space-md);
}

.data-section :deep(.t-table th.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-muted);
}

.data-section :deep(.t-table tbody > tr > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-surface);
}

.data-section :deep(.t-table tbody > tr:nth-child(even) > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-zebra);
}

.data-section :deep(.t-table tbody > tr:hover > td.t-table__cell--fixed-right),
.data-section :deep(.t-table tbody > tr.t-table__row--hover > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-table-hover);
}

.data-section :deep(.t-table__content--scrollable-to-right .t-table__cell--fixed-right-first) {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
}

.data-section :deep(.t-table th) {
  height: 40px;
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.data-section :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

.contract-amount {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.data-section :deep(.t-empty) {
  padding: var(--jg-space-xxl);
}

.record-list {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.contract-record {
  min-width: 0;
}

.contract-mobile-handler {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.contract-mobile-handler__label {
  color: var(--jg-color-text-tertiary);
}

.record-summary {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.record-secondary {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.record-summary dl,
.record-details dl,
.record-summary dd,
.record-details dd {
  margin: 0;
}

.record-summary dt,
.record-details dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.record-amount-status {
  display: grid;
  gap: var(--jg-space-xs);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.record-details {
  margin-top: var(--jg-space-sm);
}

.record-details summary {
  color: var(--jg-color-text-secondary);
  cursor: pointer;
}

.record-details dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding-block: var(--jg-space-sm);
}

.record-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-record .record-actions {
  justify-content: flex-end;
}

.record-details summary {
  align-content: center;
  min-height: 44px;
}

.data-footer {
  display: flex;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.data-footer span {
  flex: 0 0 auto;
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select-input:focus-within) {
  outline: 2px solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

@media (max-width: 767px) {
  .contract-card-count {
    display: none;
  }

  .contract-filter-select--project,
  .contract-filter-select--status,
  .contract-advanced-field {
    flex: 1 1 100%;
    min-width: 0;
    width: 100%;
  }

  .data-heading,
  .data-footer {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
