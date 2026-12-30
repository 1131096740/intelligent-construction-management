<template>
  <JgWorkbenchShell
    class="settlement-workbench-list-page"
    title="结算工作台"
    skeleton="ledger"
  >
    <template #actions>
      <div class="settlement-header-actions">
        <JgActionButton
          v-if="canExportLedger"
          variant="outline"
          size="medium"
          :loading="exportLoading"
          :disabled="exportDisabled"
          :disabled-reason="exportDisabledReason"
          data-testid="settlement-workbench-export-btn"
          @click="exportCurrentWorkbench"
        >
          导出当前筛选
        </JgActionButton>
        <JgBusinessRecordLink
          v-if="canRegisterSignedSettlement"
          :to="registerSignedSettlementLocation"
          appearance="button-primary"
          size="medium"
          label="已签结算登记"
          :new-tab="false"
          data-testid="settlement-workbench-register-btn"
        />
      </div>
    </template>

    <div class="settlement-workbench-body">
      <div
        class="jg-scope-cross-bar"
        role="status"
        data-testid="settlement-workbench-cross-bar"
      >
        <template v-if="showFormalLedgerCrossLink">
          <span class="jg-scope-cross-bar__text">
            管理已签结算登记与各分类待确认结算的复核进度；已确认生效的 {{ effectiveCrossCount.effectiveTotal }} 笔正式结算 →
          </span>
          <JgBusinessRecordLink
            :to="formalLedgerRouteLocation"
            size="small"
            label="查看结算台账"
            :new-tab="false"
            data-testid="settlement-workbench-to-ledger-link"
          />
        </template>
        <span
          v-else
          class="jg-scope-cross-bar__text"
          data-testid="settlement-workbench-scoped-subtitle"
        >
          管理已签结算登记与本人参与的结算办理进度。
        </span>
      </div>

      <t-alert
        v-if="isSelectedProjectSelfOperated"
        theme="info"
        :close="false"
        message="当前所选项目为我方自营总包项目，仅包含表内下游结算与业主收入结算，无表外/对上结算。"
      />

      <div
        class="settlement-stage-strip"
        role="group"
        aria-label="结算办理进度快捷筛选"
        data-testid="settlement-workbench-stage-strip"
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
        class="settlement-workbench-card"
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
            mobile-drawer-title="筛选结算办理记录"
            :mobile-result-count="workbenchMeta.total"
            :mobile-active-filter-count="mobileActiveFilterCount"
            keyword-placeholder="搜索结算编号、合同、项目、甲乙方或经办人"
            keyword-aria-label="搜索结算编号、合同、项目、甲乙方或经办人"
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
                class="settlement-quick-chips"
                role="group"
                aria-label="结算快捷时间筛选"
              >
                <t-button
                  size="small"
                  :variant="isSettlementDatePresetActive('this_month') ? 'base' : 'outline'"
                  :theme="isSettlementDatePresetActive('this_month') ? 'primary' : 'default'"
                  @click="applySettlementDatePreset('this_month')"
                >
                  本月
                </t-button>
                <t-button
                  size="small"
                  :variant="isSettlementDatePresetActive('last_30_days') ? 'base' : 'outline'"
                  :theme="isSettlementDatePresetActive('last_30_days') ? 'primary' : 'default'"
                  @click="applySettlementDatePreset('last_30_days')"
                >
                  近30天
                </t-button>
              </t-space>
            </template>

            <template #primary>
              <div class="settlement-filter-select settlement-filter-select--relationship">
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
              <div class="settlement-filter-select settlement-filter-select--project">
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
              <div class="settlement-filter-select settlement-filter-select--direction">
                <t-select
                  v-model="serverFilters.direction"
                  :options="directionSelectOptions"
                  size="medium"
                  clearable
                  placeholder="全部方向"
                  aria-label="按结算方向筛选"
                  @change="applyServerFilters"
                />
              </div>
            </template>

            <template #advanced>
              <div
                v-if="activeTab === 'in_progress'"
                class="settlement-advanced-field"
              >
                <span class="settlement-advanced-field__label">当前阶段</span>
                <t-select
                  v-model="serverFilters.stage"
                  :options="stageSelectOptions"
                  size="medium"
                  clearable
                  placeholder="全部阶段"
                  aria-label="按当前阶段筛选"
                  @change="applyServerFilters"
                />
              </div>
              <div class="settlement-advanced-field">
                <span class="settlement-advanced-field__label">创建开始日期</span>
                <t-date-picker
                  v-model="serverFilters.dateFrom"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择开始日期"
                  aria-label="筛选创建开始日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="settlement-advanced-field">
                <span class="settlement-advanced-field__label">创建结束日期</span>
                <t-date-picker
                  v-model="serverFilters.dateTo"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择结束日期"
                  aria-label="筛选创建结束日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="settlement-advanced-field">
                <span class="settlement-advanced-field__label">排序</span>
                <t-select
                  v-model="serverFilters.sort"
                  :options="workbenchSortSelectOptions"
                  size="medium"
                  aria-label="选择结算工作台排序方式"
                  @change="applyServerFilters"
                />
              </div>
            </template>
          </JgFilterBar>
        </template>

        <template
          v-if="noticeMessage || unclassifiedCount > 0"
          #banners
        >
          <t-alert
            v-if="unclassifiedCount > 0"
            theme="warning"
            data-testid="settlement-workbench-unclassified-alert"
            :message="`另有 ${unclassifiedCount} 笔「待确认分类」结算未归入常规四类，建议点击筛选核对`"
          >
            <template #operation>
              <t-button
                size="small"
                variant="outline"
                data-testid="settlement-workbench-unclassified-btn"
                @click="toggleUnclassifiedFilter"
              >
                {{ serverFilters.relationship === "unclassified" ? "取消筛选" : "点击筛选核对" }}
              </t-button>
            </template>
          </t-alert>
          <BusinessFeedback
            v-if="noticeMessage"
            class="data-feedback"
            state="error"
            title="结算工作台记录暂时无法读取"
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
            v-if="ledgerLoading || !hasLoadedWorkbench || unifiedRows.length"
            scroll-mode="viewport"
            row-key="rowKey"
            size="small"
            :preferences="unifiedTablePrefs"
            :data="unifiedRows"
            :foot-data="workbenchPageFootData"
            :loading="ledgerLoading"
            :loading-props="{ delay: 200 }"
            table-width-mode="standard"
            column-settings-label="列设置"
            empty-cell-text="—"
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
                :title="row.title || row.contractName || row.code || '结算单'"
                :eyebrow="row.sourceModeLabel || resolveSourceModeLabel(row.sourceMode)"
                :eyebrow-tone="sourceModeEyebrowTone(row.sourceMode)"
                :code="row.code || '草稿待编号'"
                :code-to="hasUnifiedTargetPath(row) ? safeUnifiedTargetPath(row) : undefined"
                :code-new-tab="false"
                :subtitle="row.projectName || undefined"
                :secondary-items="matterSecondaryItems(row)"
              />
            </template>
            <template #parties="{ row }">
              <JgPartyPair
                :payer-name="row.signingParty || '待确定'"
                :payee-name="row.counterparty || '待确定'"
                payer-label="甲方"
                payee-label="乙方"
                layout="stack"
              />
            </template>
            <template #amountDisplay="{ row }">
              <div
                v-if="row.__isFoot"
                class="settlement-amount-cell"
              >
                <strong class="settlement-amount jg-money">{{ row.amountDisplay || "—" }}</strong>
              </div>
              <div
                v-else
                class="settlement-amount-cell"
              >
                <div class="settlement-amount-cell__main">
                  <JgStatusTag
                    v-if="row.direction === 'negative'"
                    label="冲减"
                    tone="warning"
                    size="small"
                    :dot="false"
                  />
                  <strong
                    class="settlement-amount jg-money"
                    :class="{ 'settlement-amount--negative': row.direction === 'negative' }"
                  >
                    {{ formatWorkbenchRowAmount(row) }}
                  </strong>
                </div>
                <span
                  v-if="resolveAmountSubtext(row)"
                  class="settlement-amount-cell__sub"
                >
                  {{ resolveAmountSubtext(row) }}
                </span>
              </div>
            </template>
            <template #statusLabel="{ row }">
              <div class="settlement-status-cell">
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
              <div class="settlement-dual-cell">
                <span class="settlement-dual-cell__primary">{{ row.ownerName || "—" }}</span>
                <span class="settlement-dual-cell__sub settlement-tabular">
                  {{ formatSettlementUpdatedAt(row.createdAt) }}
                </span>
              </div>
            </template>
            <template #period="{ row }">
              {{ row.period || "—" }}
            </template>
            <template #projectName="{ row }">
              {{ row.projectName || "—" }}
            </template>
            <template #returnReason="{ row }">
              <JgLedgerSummaryCell :text="row.returnReason || '—'" />
            </template>
            <template #updatedAt="{ row }">
              <span class="settlement-tabular">{{ formatSettlementUpdatedAt(row.updatedAt) }}</span>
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
                  data-testid="settlement-workbench-readonly-btn"
                  @click.stop="openReadonlySummary(row)"
                >
                  {{ resolvedActionLabel(row) }}
                </t-button>
                <t-button
                  v-if="canDeleteDraftRow(row)"
                  variant="text"
                  theme="danger"
                  size="small"
                  data-testid="settlement-workbench-delete-draft-btn"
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
              text="正在读取结算工作台记录"
            />
            <ul
              v-else-if="unifiedRows.length"
              class="record-list"
              aria-label="结算工作台记录"
              role="list"
            >
              <li
                v-for="row in unifiedRows"
                :key="row.rowKey"
                class="settlement-record"
              >
                <JgMobileRecordCard
                  :title="row.title || row.contractName || row.code || '结算单'"
                  :code="row.code || undefined"
                  :subtitle="mobileRowSubtitle(row)"
                  :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :status-tone="unifiedStatusTone(row)"
                  status-variant="dot"
                  :amount="formatWorkbenchRowAmount(row)"
                  :amount-label="row.direction === 'negative' ? '负数冲减金额' : '结算金额'"
                  :parties="mobileRowParties(row)"
                  :facts="mobileRowFacts(row)"
                  :footer-meta="mobileRowFooterMeta(row)"
                >
                  <template
                    v-if="hasUnifiedPendingHandlerInfo(row)"
                    #extra
                  >
                    <div class="settlement-mobile-handler">
                      <span class="settlement-mobile-handler__label">当前待办人</span>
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
          <span class="settlement-footer-range">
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
      header="结算办理只读摘要"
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
        data-testid="settlement-workbench-readonly-dialog"
      >
        <t-descriptions-item label="合同分类">
          {{ readonlySummaryRow.relationshipLabel || resolveRelationshipLabel(readonlySummaryRow.relationship) }}
        </t-descriptions-item>
        <t-descriptions-item label="来源类型">
          {{ readonlySummaryRow.sourceModeLabel || resolveSourceModeLabel(readonlySummaryRow.sourceMode) }}
        </t-descriptions-item>
        <t-descriptions-item label="结算编号">
          {{ readonlySummaryRow.code || "草稿待编号" }}
        </t-descriptions-item>
        <t-descriptions-item label="结算方向">
          {{ resolveDirectionLabel(readonlySummaryRow.direction) }}
        </t-descriptions-item>
        <t-descriptions-item label="结算期间">
          {{ readonlySummaryRow.period || "—" }}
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
        <t-descriptions-item label="结算金额">
          {{ formatWorkbenchRowAmount(readonlySummaryRow) }}
        </t-descriptions-item>
        <t-descriptions-item
          v-if="readonlySummaryRow.contractNo || readonlySummaryRow.contractName"
          label="关联合同"
          :span="2"
        >
          {{ [readonlySummaryRow.contractNo, readonlySummaryRow.contractName].filter(Boolean).join(" · ") }}
        </t-descriptions-item>
        <t-descriptions-item label="甲方">
          {{ readonlySummaryRow.signingParty || "待确定" }}
        </t-descriptions-item>
        <t-descriptions-item label="乙方">
          {{ readonlySummaryRow.counterparty || "待确定" }}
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
          {{ formatSettlementUpdatedAt(readonlySummaryRow.updatedAt) }}
        </t-descriptions-item>
      </t-descriptions>
    </t-dialog>

    <SensitiveActionDialog
      v-model="deleteDraftDialogVisible"
      title="确认删除结算草稿？"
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
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess
} from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import {
  exportSettlementWorkbenchUnified,
  fetchProjects,
  fetchSettlementWorkbenchUnified,
  type SettlementEffectiveLedgerCrossCount,
  type SettlementWorkbenchStageCounts,
  type SettlementWorkbenchUnifiedDirection,
  type SettlementWorkbenchUnifiedDirectionFilter,
  type SettlementWorkbenchUnifiedRelationship,
  type SettlementWorkbenchUnifiedRow,
  type SettlementWorkbenchUnifiedStageFilter,
  type SettlementWorkbenchUnifiedView,
  type SettlementWorkbenchViewCounts
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import {
  deleteSignedSettlement,
  fetchSignedSettlementOverview,
  type SignedContractKind,
  type SignedContractOption,
  type SignedSettlementRow
} from "../../api/signed-contract-settlement.api";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgActionButton from "../../components/JgActionButton.vue";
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
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";
import { formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  buildDateRangePreset,
  isDateRangePresetActive,
  useUrlTableQuery,
  type DateRangePresetKey
} from "../../lib/use-url-table-query";
import { canExportContractSettlementLedger } from "../business-readonly-access";
import "./settlement-workbench-list.css";
import {
  SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT,
  expandSettlementWorkbenchExportColumnKeys,
  formatSettlementUpdatedAt,
  mapSettlementWorkbenchSortToServerParam,
  parseServerSortToSettlementWorkbenchSort,
  resolveNextSettlementTableSort,
  settlementWorkbenchDirectionFilterOptions,
  settlementWorkbenchSortOptions,
  settlementWorkbenchStageFilterOptions,
  settlementWorkbenchUnifiedColumnDefs,
  type SettlementTone
} from "./settlement-list.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const globalRoleKeys = computed(() => auth.user?.globalRoleKeys ?? []);
const allActorRoleKeys = computed(() => [...roleKeys.value, ...globalRoleKeys.value]);

const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
const canReadOperatingProfile = computed(() =>
  allActorRoleKeys.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canViewSettlementLedger = computed(() =>
  hasNavigationEntryAccess("ledger_settlement", roleKeys.value, globalRoleKeys.value)
);
const canRegisterSignedSettlement = computed(() =>
  roleKeys.value.some((role) => role === "contract_staff" || role === "contract_director")
);
const canExportLedger = computed(() => canExportContractSettlementLedger(roleKeys.value));

const WORKBENCH_VIEWS = new Set<SettlementWorkbenchUnifiedView>([
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
]);
const LEGACY_VIEW_MAP: Record<string, SettlementWorkbenchUnifiedView> = {
  formal_ledger: "in_progress",
  pending_action: "in_progress",
  in_approval: "in_progress",
  pending_archive: "in_progress",
  effective: "in_progress",
  all: "in_progress"
};

function routeWorkbenchView(value: unknown): SettlementWorkbenchUnifiedView {
  const requested = typeof value === "string"
    ? (WORKBENCH_VIEWS.has(value as SettlementWorkbenchUnifiedView)
      ? value as SettlementWorkbenchUnifiedView
      : LEGACY_VIEW_MAP[value] ?? "in_progress")
    : "in_progress";
  return !canRegisterSignedSettlement.value && requested === "my_drafts"
    ? "in_progress"
    : requested;
}

const activeTab = ref<SettlementWorkbenchUnifiedView>(routeWorkbenchView(route.query.view));
const isSelectedProjectSelfOperated = ref(false);
let selectedProjectProfileSeq = 0;

const noticeMessage = ref("");
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showFilters = ref(false);
const compactRecords = useCompactViewport();

const serverFilters = reactive<{
  projectId: string;
  relationship: "" | "inside" | "outside" | "upward" | "owner" | "unclassified";
  stage: "" | Exclude<SettlementWorkbenchUnifiedStageFilter, "returned_for_revision">;
  direction: "" | SettlementWorkbenchUnifiedDirectionFilter;
  dateFrom: string;
  dateTo: string;
  keyword: string;
  sort: string;
}>({
  projectId: "",
  relationship: "",
  stage: "",
  direction: "",
  dateFrom: "",
  dateTo: "",
  keyword: "",
  sort: ""
});
const appliedServerFilters = ref({ ...serverFilters });

const projectOptionsRaw = ref<Array<{ id: string; name: string; label: string; value: string }>>([]);
const projectSelectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projectOptionsRaw.value.map((item) => ({ label: item.label, value: item.value }))
]);

const unclassifiedCount = computed(() =>
  Math.max(
    effectiveCrossCount.value.unclassifiedCount,
    unifiedRows.value.filter((row) => row.relationship === "unclassified").length
  )
);

const relationshipSelectOptions = computed(() => {
  const base = [
    { label: "全部合同分类", value: "" },
    { label: "表内下游", value: "inside" },
    { label: "表外下游", value: "outside" },
    { label: "对上应收", value: "upward" },
    { label: "业主收入", value: "owner" }
  ];
  const filtered = isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value !== "outside" && item.value !== "upward")
    : base;
  if (unclassifiedCount.value > 0 || serverFilters.relationship === "unclassified") {
    return [...filtered, { label: "待确认分类", value: "unclassified" }];
  }
  return filtered;
});

function toggleUnclassifiedFilter() {
  serverFilters.relationship = serverFilters.relationship === "unclassified" ? "" : "unclassified";
  applyServerFilters();
}

const directionSelectOptions = computed(() =>
  settlementWorkbenchDirectionFilterOptions.map((item) => ({ label: item.label, value: item.value }))
);
const stageSelectOptions = computed(() =>
  settlementWorkbenchStageFilterOptions
    .filter(
      (item) =>
        item.value !== "legacy_in_progress" ||
        stageCounts.value.legacy_in_progress > 0 ||
        serverFilters.stage === "legacy_in_progress"
    )
    .map((item) => ({ label: item.label, value: item.value }))
);
const workbenchSortSelectOptions = computed(() =>
  settlementWorkbenchSortOptions.map((item) => ({ label: item.label, value: item.value }))
);

const registerSignedSettlementLocation = computed<RouteLocationRaw>(() =>
  serverFilters.projectId
    ? { path: "/结算工作台/已签登记", query: { projectId: serverFilters.projectId } }
    : "/结算工作台/已签登记"
);
const formalLedgerRouteLocation = computed<RouteLocationRaw>(() => ({
  path: "/结算台账",
  ...(serverFilters.projectId ? { query: { projectId: serverFilters.projectId } } : {})
}));

const unifiedRows = ref<SettlementWorkbenchUnifiedRow[]>([]);
const viewCounts = ref<SettlementWorkbenchViewCounts>({
  in_progress: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const stageCounts = ref<SettlementWorkbenchStageCounts>({
  pending_review: 0,
  pending_confirm: 0,
  legacy_in_progress: 0,
  returned_for_revision: 0
});
const effectiveCrossCount = ref<SettlementEffectiveLedgerCrossCount>({
  canReadLedger: false,
  effectiveTotal: 0,
  effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
  unclassifiedCount: 0
});
const workbenchMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});

const hasLoadedWorkbench = ref(false);
const showFormalLedgerCrossLink = computed(
  () =>
    canViewSettlementLedger.value &&
    (hasLoadedWorkbench.value ? effectiveCrossCount.value.canReadLedger : true)
);

const stageSummaryPills = computed(() => {
  const pills: Array<{
    key: SettlementWorkbenchUnifiedStageFilter;
    label: string;
    count: number;
    active: boolean;
  }> = [
    {
      key: "pending_review",
      label: "待合同主管复核",
      count: stageCounts.value.pending_review,
      active: activeTab.value === "in_progress" && serverFilters.stage === "pending_review"
    },
    {
      key: "pending_confirm",
      label: "表外/对上/业主待确认",
      count: stageCounts.value.pending_confirm,
      active: activeTab.value === "in_progress" && serverFilters.stage === "pending_confirm"
    }
  ];
  if (stageCounts.value.legacy_in_progress > 0 || serverFilters.stage === "legacy_in_progress") {
    pills.push({
      key: "legacy_in_progress",
      label: "旧流程在办",
      count: stageCounts.value.legacy_in_progress,
      active: activeTab.value === "in_progress" && serverFilters.stage === "legacy_in_progress"
    });
  }
  return pills;
});

const workbenchTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "in_progress", label: "办理中", count: viewCounts.value.in_progress }
  ];
  if (canRegisterSignedSettlement.value) {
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
  in_progress: "展示待合同主管复核的已签结算、表外/对上/业主待确认结算及遗留旧流程在办单；确认生效后自动迁入「结算台账」。",
  my_drafts: "展示尚未提交复核的已签结算草稿，支持继续登记或删除。",
  returned_for_revision: "展示被退回或撤回待修改重提的结算办理记录，并默认展示退回原因。",
  ended: "展示已驳回、已作废及已放弃的结算历史记录。"
})[activeTab.value]);

const exportDisabled = computed(() => ledgerLoading.value || Boolean(noticeMessage.value));
const exportDisabledReason = computed(() => {
  if (noticeMessage.value) return "结算记录暂不可用，请先重新加载后再导出";
  if (ledgerLoading.value) return "正在读取结算记录，请稍候";
  return "";
});

const emptyStateDescription = computed(() => {
  if (canRegisterSignedSettlement.value) {
    return showFormalLedgerCrossLink.value
      ? "可调整筛选条件，或点击「已签结算登记」发起新登记；已确认生效的正式结算请前往「结算台账」查看。"
      : "可调整筛选条件，或点击「已签结算登记」发起新登记。";
  }
  return showFormalLedgerCrossLink.value
    ? "当前筛选条件下暂无在办记录；已确认生效的正式结算请前往「结算台账」查看。"
    : "当前筛选条件下暂无可查阅的结算办理记录。";
});

const emptyStateActions = computed(() => {
  if (canRegisterSignedSettlement.value) {
    return [{ label: "已签结算登记", to: "/结算工作台/已签登记", primary: true }];
  }
  if (showFormalLedgerCrossLink.value) {
    return [{ label: "查看结算台账", to: "/结算台账" }];
  }
  return [];
});

const activeUnifiedColumns = computed(() =>
  settlementWorkbenchUnifiedColumnDefs.map((column) =>
    column.key === "returnReason" && activeTab.value === "returned_for_revision"
      ? { ...column, required: true, defaultVisible: true }
      : column
  )
);

const unifiedTablePrefs = useTablePreferences<SettlementWorkbenchUnifiedRow>({
  pageId: "settlement-workbench-unified",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: activeUnifiedColumns,
  defaultSort: SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT
});
const visibleWorkbenchColumnKeys = computed(() => {
  const keys = [...unifiedTablePrefs.visibleColumnKeys.value];
  if (activeTab.value === "returned_for_revision" && !keys.includes("returnReason")) {
    keys.push("returnReason");
  }
  return keys;
});

function resolveRelationshipLabel(rel: SettlementWorkbenchUnifiedRelationship): string {
  if (rel === "inside") return "表内下游";
  if (rel === "outside") return "表外下游";
  if (rel === "upward") return "对上应收";
  if (rel === "owner") return "业主收入";
  return "待确认分类";
}

function relationshipTone(rel: SettlementWorkbenchUnifiedRelationship): SettlementTone {
  if (rel === "inside") return "primary";
  if (rel === "upward") return "warning";
  if (rel === "owner") return "success";
  if (rel === "unclassified") return "danger";
  return "default";
}

function resolveSourceModeLabel(mode?: string): string {
  if (mode === "signed_settlement") return "已签结算登记";
  if (mode === "affiliate_settlement_record") return "表外/对上结算待确认";
  if (mode === "owner_settlement_record") return "业主结算待确认";
  if (mode === "legacy_system_settlement") return "旧系统结算";
  return "结算办理";
}

function sourceModeTone(mode?: string): SettlementTone {
  if (mode === "signed_settlement") return "primary";
  if (mode === "affiliate_settlement_record" || mode === "owner_settlement_record") return "warning";
  return "default";
}

function sourceModeEyebrowTone(mode?: string): "default" | "warning" {
  if (mode === "affiliate_settlement_record" || mode === "owner_settlement_record") {
    return "warning";
  }
  return "default";
}

function resolveDirectionLabel(direction?: SettlementWorkbenchUnifiedDirection): string {
  if (direction === "positive") return "正数结算";
  if (direction === "negative") return "负数冲减";
  return "待确定";
}

function unifiedStatusTone(row: SettlementWorkbenchUnifiedRow): SettlementTone {
  if (row.bucket === "returned_for_revision" || row.stage === "returned") {
    return "warning";
  }
  if (row.bucket === "ended" || row.stage === "ended") {
    return "danger";
  }
  if (row.stage === "draft" || row.bucket === "my_drafts") {
    return "default";
  }
  if (row.stage === "pending_confirm" || row.stage === "legacy_in_progress") {
    return "warning";
  }
  return "primary";
}

function formatWorkbenchRowAmount(row: SettlementWorkbenchUnifiedRow): string {
  const display = typeof row.amountDisplay === "string" ? row.amountDisplay.trim() : "";
  if (display) return display;
  if (row.amountYuan) return formatYuanDisplay(row.amountYuan, { mode: "summary" });
  if (row.amountCents !== null && row.amountCents !== undefined && row.amountCents !== "") {
    return formatCentsDisplay(row.amountCents);
  }
  return "—";
}

function resolveAmountSubtext(row: SettlementWorkbenchUnifiedRow): string {
  const parts: string[] = [];
  if (row.settlementCategoryLabel?.trim()) {
    parts.push(row.settlementCategoryLabel.trim());
  }
  if (row.payableAmountYuan?.trim() && row.payableAmountYuan.trim() !== row.amountYuan?.trim()) {
    parts.push(`应付款 ${formatYuanDisplay(row.payableAmountYuan, { mode: "summary" })}`);
  }
  return parts.join(" · ");
}

function matterSecondaryItems(row: SettlementWorkbenchUnifiedRow): string[] {
  const items: string[] = [];
  if (row.period && row.period !== "—" && row.period !== "-") items.push(`期间 ${row.period}`);
  if (row.contractNo) items.push(row.contractNo);
  if (row.contractName && row.contractName !== row.title) items.push(row.contractName);
  return items;
}

function hasUnifiedPendingHandlerInfo(row: SettlementWorkbenchUnifiedRow): boolean {
  if (row.bucket === "ended") return false;
  if (hasUpcomingApprovalTurn(row)) return true;
  if (Array.isArray(row.currentHandlerNames) && row.currentHandlerNames.length > 0) return true;
  const label = (row.currentHandlerLabel ?? "").trim();
  return Boolean(label && label !== "-" && label !== "—" && label !== "无");
}

function hasUnifiedTargetPath(row: SettlementWorkbenchUnifiedRow): boolean {
  const path = row.targetPath?.trim();
  if (!path || path === "/结算工作台") return false;
  return true;
}

function safeUnifiedTargetPath(row: SettlementWorkbenchUnifiedRow): string {
  return row.targetPath?.trim() || "/结算工作台";
}

function resolvedActionLabel(row: SettlementWorkbenchUnifiedRow): string {
  if (!hasUnifiedTargetPath(row)) return "查看摘要";
  const label = row.primaryActionLabel?.trim();
  return label || "查看详情";
}

function canDeleteDraftRow(row: SettlementWorkbenchUnifiedRow): boolean {
  return (
    activeTab.value === "my_drafts" &&
    row.canDeleteDraft === true &&
    row.recordKind === "signed_contract_settlement" &&
    Boolean(row.projectId?.trim()) &&
    Boolean(row.entityId?.trim()) &&
    Boolean(row.contractId?.trim()) &&
    (row.contractKind === "downstream" ||
      row.contractKind === "outside_fact" ||
      row.contractKind === "upward") &&
    typeof row.draftRevision === "number"
  );
}

const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<SettlementWorkbenchUnifiedRow | null>(null);

function openReadonlySummary(row: SettlementWorkbenchUnifiedRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

const deleteDraftDialogVisible = ref(false);
const pendingDeleteDraftRow = ref<SettlementWorkbenchUnifiedRow | null>(null);
const deletingDraft = ref(false);
const deleteDraftDialogDescription = computed(() => {
  const target = pendingDeleteDraftRow.value;
  if (!target) return "删除后该已签结算草稿不可恢复。";
  return `即将删除草稿「${target.title || target.code || "未命名结算草稿"}」，删除后不可恢复。`;
});

function requestDeleteDraft(row: SettlementWorkbenchUnifiedRow) {
  if (!canDeleteDraftRow(row)) return;
  pendingDeleteDraftRow.value = row;
  deleteDraftDialogVisible.value = true;
}

async function deleteSignedSettlementDraftWithCapability(
  projectId: string,
  contractOption: SignedContractOption,
  draftRow: SignedSettlementRow
) {
  const capability = await fetchSignedSettlementOverview(projectId, contractOption);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前账号无权删除该已签结算草稿");
  return deleteSignedSettlement(projectId, draftRow);
}

async function confirmDeleteDraft() {
  const target = pendingDeleteDraftRow.value;
  if (!target || !canDeleteDraftRow(target) || deletingDraft.value) return;
  deletingDraft.value = true;
  try {
    const contractOption: SignedContractOption = {
      kind: target.contractKind as SignedContractKind,
      id: target.contractId as string,
      label: target.contractName ?? target.title,
      relationship:
        target.relationship === "outside" || target.relationship === "upward"
          ? target.relationship
          : "inside"
    };
    const draftRow = {
      id: target.entityId,
      revision: target.draftRevision as number
    } as SignedSettlementRow;
    await deleteSignedSettlementDraftWithCapability(target.projectId, contractOption, draftRow);
    deleteDraftDialogVisible.value = false;
    pendingDeleteDraftRow.value = null;
    toastSuccess("结算草稿已删除。");
    await loadUnifiedWorkbench();
  } catch (error) {
    toastError(formatUnknownApiError(error, "删除结算草稿失败，请刷新后重试"));
  } finally {
    deletingDraft.value = false;
  }
}

function handleUnifiedRowClick(context: unknown) {
  const payload = context as { row?: SettlementWorkbenchUnifiedRow & { __isFoot?: boolean }; e?: Event } | null | undefined;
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
  const groups = new Map<string, { label: string; amounts: string[]; count: number }>();
  for (const row of unifiedRows.value) {
    const key = row.relationship || "unclassified";
    const label = row.relationshipLabel || resolveRelationshipLabel(row.relationship);
    const bucket = groups.get(key) ?? { label, amounts: [], count: 0 };
    bucket.count += 1;
    if (!isEndedTab) {
      const rawAmount = row.amountYuan?.trim()
        ? formatYuanDisplay(row.amountYuan, { mode: "exact" })
        : formatWorkbenchRowAmount(row);
      if (rawAmount && rawAmount !== "—") {
        bucket.amounts.push(rawAmount);
      }
    }
    groups.set(key, bucket);
  }
  const formatBucketFoot = (
    bucket: { label: string; amounts: string[]; count: number },
    multiGroup: boolean
  ) => {
    if (isEndedTab) {
      return {
        __isFoot: true,
        [firstColKey]: `本页已结束/作废·${bucket.label}（${bucket.count} 笔，驳回/作废原始金额不计入有效合计）`,
        amountDisplay: "—"
      };
    }
    const { totalTenThousandths, count } = sumDisplayAmountsScaled(bucket.amounts);
    const unpricedCount = Math.max(0, bucket.count - count);
    const prefix = multiGroup ? "本页小计" : "本页合计";
    const countPart =
      unpricedCount === 0
        ? `${bucket.count} 笔`
        : count > 0
          ? `${count} 笔固定额，另 ${unpricedCount} 笔无固定金额`
          : `共 ${bucket.count} 笔无固定金额`;
    const suffix = multiGroup ? "，不同分类不混加" : "";
    return {
      __isFoot: true,
      [firstColKey]: `${prefix}·${bucket.label}（${countPart}${suffix}）`,
      amountDisplay: count > 0 ? formatTenThousandthsBigIntYuan(totalTenThousandths) : "—"
    };
  };
  if (groups.size === 1) {
    const [only] = groups.values();
    return [formatBucketFoot(only, false)];
  }
  const order: SettlementWorkbenchUnifiedRelationship[] = [
    "inside",
    "outside",
    "upward",
    "owner",
    "unclassified"
  ];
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
const syncedDirection = computed({
  get: () => serverFilters.direction,
  set: (value: string) => {
    serverFilters.direction = value as typeof serverFilters.direction;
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

const pendingLegacyProjectAlias = ref(
  typeof route.query.project === "string" ? route.query.project.trim() : ""
);
let syncingExternalQuery = false;

const workbenchUrlSync = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: syncedKeyword,
  projectId: syncedProjectId,
  page: syncedPage,
  stripLegacyProjectAlias: false,
  normalizeLegacyProject: (raw) => {
    const matched = projectOptionsRaw.value.find(
      (project) => project.id === raw || project.name === raw
    );
    if (matched) {
      pendingLegacyProjectAlias.value = "";
      return matched.id;
    }
    if (!projectOptionsRaw.value.length) {
      pendingLegacyProjectAlias.value = raw;
      return /[\u4e00-\u9fff]/u.test(raw) ? "" : raw;
    }
    pendingLegacyProjectAlias.value = "";
    return "";
  },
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
    direction: { type: "string", state: syncedDirection, debounceMs: 0 },
    dateFrom: { type: "string", state: syncedDateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: syncedDateTo, debounceMs: 0 },
    sort: { type: "string", state: syncedSort, debounceMs: 0 }
  },
  onExternalSync: () => {
    syncingExternalQuery = true;
    void loadUnifiedWorkbench();
    queueMicrotask(() => {
      syncingExternalQuery = false;
    });
  }
});

const activeAdvancedFilterCount = computed(() =>
  [
    activeTab.value === "in_progress" ? serverFilters.stage : "",
    serverFilters.dateFrom,
    serverFilters.dateTo,
    serverFilters.sort
  ].filter((v) => Boolean(v.trim())).length
);
const mobileActiveFilterCount = computed(() =>
  [
    serverFilters.relationship,
    serverFilters.projectId,
    serverFilters.direction,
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
    serverFilters.direction ||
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
    chips.push({ key: "projectId", label: "所属项目", valueLabel: label });
  }
  if (appliedServerFilters.value.direction) {
    chips.push({
      key: "direction",
      label: "结算方向",
      valueLabel: resolveDirectionLabel(appliedServerFilters.value.direction)
    });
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
  const count = workbenchMeta.value.total;
  return hasActiveFilters.value ? `筛选命中 ${count} 条` : "";
});

function mobileRowSubtitle(row: SettlementWorkbenchUnifiedRow): string {
  return [
    row.projectName,
    row.relationshipLabel || resolveRelationshipLabel(row.relationship),
    row.sourceModeLabel || resolveSourceModeLabel(row.sourceMode)
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileRowParties(row: SettlementWorkbenchUnifiedRow): JgMobileRecordParties {
  return {
    payerName: row.signingParty || "待确定",
    payeeName: row.counterparty || "待确定",
    payerLabel: "甲方",
    payeeLabel: "乙方"
  };
}

function mobileRowFooterMeta(row: SettlementWorkbenchUnifiedRow): string {
  return [
    row.ownerName || "",
    row.updatedAt ? formatSettlementUpdatedAt(row.updatedAt) : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileRowFacts(row: SettlementWorkbenchUnifiedRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (row.period && row.period !== "—" && row.period !== "-") {
    facts.push({ key: "period", label: "结算期间", value: row.period });
  }
  if (row.contractNo) {
    facts.push({ key: "contractNo", label: "关联合同", value: row.contractNo, mono: true });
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
  const requestId = ++workbenchRequestId;
  ledgerLoading.value = true;
  noticeMessage.value = "";
  try {
    const result = await fetchSettlementWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.direction ? { direction: appliedServerFilters.value.direction } : {}),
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
    const safeCross = result?.effectiveCrossCount;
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
      pending_review: safeStageCounts?.pending_review ?? 0,
      pending_confirm: safeStageCounts?.pending_confirm ?? 0,
      legacy_in_progress: safeStageCounts?.legacy_in_progress ?? 0,
      returned_for_revision: safeStageCounts?.returned_for_revision ?? 0
    };
    effectiveCrossCount.value = {
      canReadLedger: safeCross?.canReadLedger === true && canViewSettlementLedger.value,
      effectiveTotal: safeCross?.effectiveTotal ?? 0,
      effectiveByCategory: {
        inside: safeCross?.effectiveByCategory?.inside ?? 0,
        outside: safeCross?.effectiveByCategory?.outside ?? 0,
        upward: safeCross?.effectiveByCategory?.upward ?? 0,
        owner: safeCross?.effectiveByCategory?.owner ?? 0
      },
      unclassifiedCount: safeCross?.unclassifiedCount ?? 0
    };
    hasLoadedWorkbench.value = true;
  } catch (error) {
    if (requestId !== workbenchRequestId) return;
    const reason = formatUnknownApiError(error, "未知错误");
    noticeMessage.value = `结算工作台记录读取失败：${reason}。这不代表当前没有结算记录，请检查网络与权限后重试。`;
  } finally {
    if (requestId === workbenchRequestId) ledgerLoading.value = false;
  }
}

function applyServerFilters() {
  const normalizedSort = serverFilters.sort.trim();
  const mappedSort = parseServerSortToSettlementWorkbenchSort(normalizedSort);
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
    direction: serverFilters.direction,
    dateFrom: serverFilters.dateFrom.trim(),
    dateTo: serverFilters.dateTo.trim(),
    keyword: serverFilters.keyword.trim(),
    sort: normalizedSort
  };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function handleUnifiedTableSortChange() {
  const previousSort = parseServerSortToSettlementWorkbenchSort(appliedServerFilters.value.sort);
  const resolvedSort = resolveNextSettlementTableSort(
    unifiedTablePrefs.sort.value,
    previousSort,
    SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT
  );
  if (
    unifiedTablePrefs.sort.value?.key !== resolvedSort.key ||
    unifiedTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    unifiedTablePrefs.setSort(resolvedSort);
  }
  const nextServerSort = mapSettlementWorkbenchSortToServerParam(resolvedSort);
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
  else if (key === "direction") serverFilters.direction = "";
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
      serverFilters.direction = "";
      serverFilters.dateFrom = "";
      serverFilters.dateTo = "";
      serverFilters.keyword = "";
      serverFilters.sort = "";
      unifiedTablePrefs.setSort({ ...SETTLEMENT_WORKBENCH_UNIFIED_DEFAULT_SORT });
    },
    { preserveKeys: ["view"], afterReset: () => applyServerFilters() }
  );
}

function handleStagePillClick(stageKey: SettlementWorkbenchUnifiedStageFilter) {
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

function isSettlementDatePresetActive(preset: DateRangePresetKey) {
  return isDateRangePresetActive(preset, serverFilters.dateFrom, serverFilters.dateTo);
}

function applySettlementDatePreset(preset: DateRangePresetKey) {
  const active = isSettlementDatePresetActive(preset);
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
    await exportSettlementWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.direction ? { direction: appliedServerFilters.value.direction } : {}),
      ...(appliedServerFilters.value.projectId ? { projectId: appliedServerFilters.value.projectId } : {}),
      ...(appliedServerFilters.value.keyword ? { keyword: appliedServerFilters.value.keyword } : {}),
      ...(appliedServerFilters.value.dateFrom ? { dateFrom: appliedServerFilters.value.dateFrom } : {}),
      ...(appliedServerFilters.value.dateTo ? { dateTo: appliedServerFilters.value.dateTo } : {}),
      ...(appliedServerFilters.value.sort ? { sort: appliedServerFilters.value.sort } : {}),
      columns: expandSettlementWorkbenchExportColumnKeys(visibleWorkbenchColumnKeys.value)
    });
    toastSuccess("结算工作台记录已按当前页签与筛选条件导出。");
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出结算工作台失败，请检查网络与权限后重试。"));
  } finally {
    exportLoading.value = false;
  }
}

async function loadProjects() {
  try {
    const projects = await fetchProjects();
    projectOptionsRaw.value = projects.map((project) => ({
      id: project.id,
      name: project.name,
      label: project.code ? `${project.code} · ${project.name}` : project.name,
      value: project.id
    }));
    const legacyValue =
      pendingLegacyProjectAlias.value ||
      (typeof route.query.project === "string" ? route.query.project.trim() : "");
    if (legacyValue) {
      pendingLegacyProjectAlias.value = "";
      const matched = projectOptionsRaw.value.find(
        (project) => project.id === legacyValue || project.name === legacyValue
      );
      if (matched) {
        const changed = serverFilters.projectId !== matched.id;
        serverFilters.projectId = matched.id;
        appliedServerFilters.value = { ...appliedServerFilters.value, projectId: matched.id };
        const nextQuery = { ...route.query } as Record<string, unknown>;
        delete nextQuery.project;
        nextQuery.projectId = matched.id;
        void router.replace({ path: route.path, query: nextQuery as Record<string, string>, hash: route.hash });
        if (changed) {
          workbenchMeta.value.page = 1;
          void loadUnifiedWorkbench();
        }
      }
    }
  } catch {
    projectOptionsRaw.value = [];
  }
}

function syncPersistedSort() {
  const rawRouteSort = Array.isArray(route.query.sort) ? route.query.sort[0] : route.query.sort;
  const urlSort = typeof rawRouteSort === "string" ? rawRouteSort.trim() : "";
  if (urlSort) {
    const mappedSort = parseServerSortToSettlementWorkbenchSort(urlSort);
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
  const persistedSort = mapSettlementWorkbenchSortToServerParam(unifiedTablePrefs.sort.value);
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
      if (selfOperated && (serverFilters.relationship === "outside" || serverFilters.relationship === "upward")) {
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
watch(canRegisterSignedSettlement, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "in_progress";
});

onMounted(() => {
  if (route.query.view !== activeTab.value) {
    workbenchUrlSync.flush();
  }
  void loadUnifiedWorkbench();
  void loadProjects();
});
</script>
