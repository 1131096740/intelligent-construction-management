<template>
  <section class="approval-center-page jg-responsive-ledger">
    <JgPageHeader title="审批中心" />

    <BusinessFeedback
      v-if="activeErrorMessage"
      state="error"
      title="审批中心读取失败"
      :description="activeErrorMessage"
      action-label="重新加载"
      @action="reloadActiveView"
    />

    <ApprovalProgressPanel
      v-if="reviewId"
      :instance-id="reviewId"
      :viewer="route.query.reviewScope === 'viewable'"
    />

    <JgLedgerCard
      v-if="!focusedReview"
      :active-tab="activeView"
      class="approval-workbench-card"
      :tabs="approvalLedgerTabs"
      title="审批事项"
      table-width-mode="wide"
      aria-label="审批中心台账"
      @update:active-tab="(value) => { activeView = value as ApprovalCenterTabKey; }"
    >
      <template
        v-if="showContinuousApprovalControls || hasAnyFilter"
        #tabs-extra
      >
        <div
          v-if="showContinuousApprovalControls"
          class="continuous-approval-controls"
        >
          <label class="continuous-approval-toggle">
            <span>连续审批</span>
            <t-switch
              v-model="continuousApprovalMode"
              size="small"
            />
          </label>
          <t-button
            v-if="actionablePendingRows.length"
            theme="primary"
            size="medium"
            @click="startContinuousApproval"
          >
            开始连续审批（{{ actionablePendingRows.length }}）
          </t-button>
        </div>
        <span
          v-if="hasAnyFilter"
          class="filter-count"
        >已筛选 {{ filteredRows.length }} 项</span>
      </template>

      <template #toolbar>
        <JgFilterBar
          v-model:keyword="filters.keyword"
          v-model:expanded="filtersOpen"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索事由、单号、项目、经办人或收款人"
          keyword-aria-label="搜索审批事由、单号、项目、经办人或收款人"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasAnyFilter"
          :show-reset="true"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div
              v-if="!compactRecords"
              class="approval-filter-select"
            >
              <t-select
                v-model="filters.projectName"
                :options="filterOptions.projects.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部项目"
                aria-label="按项目筛选"
              />
            </div>
            <div
              v-if="!compactRecords"
              class="approval-filter-select"
            >
              <t-select
                v-model="filters.businessType"
                :options="filterOptions.businessTypes.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部业务类型"
                aria-label="按业务类型筛选"
              />
            </div>
            <div class="approval-filter-select">
              <t-select
                v-model="filters.status"
                :options="filterOptions.statuses"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按状态筛选"
              />
            </div>
            <t-space
              v-if="!compactRecords && showAnyQuickChips"
              size="small"
              class="approval-quick-chips"
              role="group"
              aria-label="审批快捷筛选"
            >
              <t-button
                v-if="showOverdueQuickChip"
                size="small"
                :variant="filters.overdueOnly ? 'base' : 'outline'"
                :theme="filters.overdueOnly ? 'danger' : 'default'"
                @click="toggleOverduePreset"
              >
                只看逾期
              </t-button>
              <t-button
                v-if="showApprovalGroupQuickChip"
                size="small"
                :variant="filters.actionGroup === 'approval' ? 'base' : 'outline'"
                :theme="filters.actionGroup === 'approval' ? 'primary' : 'default'"
                @click="applyApprovalActionPreset('approval')"
              >
                待审批（{{ pendingActionGroupCounts.approval }}）
              </t-button>
              <t-button
                v-if="showReviewGroupQuickChip"
                size="small"
                :variant="filters.actionGroup === 'review' ? 'base' : 'outline'"
                :theme="filters.actionGroup === 'review' ? 'primary' : 'default'"
                @click="applyApprovalActionPreset('review')"
              >
                待复核/归档（{{ pendingActionGroupCounts.review }}）
              </t-button>
            </t-space>
          </template>
          <template #advanced>
            <div
              v-if="compactRecords"
              class="approval-advanced-field"
            >
              <span class="approval-advanced-field__label">项目</span>
              <t-select
                v-model="filters.projectName"
                :options="filterOptions.projects.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部项目"
                aria-label="按项目筛选"
              />
            </div>
            <div
              v-if="compactRecords"
              class="approval-advanced-field"
            >
              <span class="approval-advanced-field__label">业务类型</span>
              <t-select
                v-model="filters.businessType"
                :options="filterOptions.businessTypes.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部业务类型"
                aria-label="按业务类型筛选"
              />
            </div>
            <div class="approval-advanced-field">
              <span class="approval-advanced-field__label">经办人 / 申请人</span>
              <t-select
                v-model="filters.applicantName"
                :options="filterOptions.applicants.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部经办人 / 申请人"
                aria-label="按经办人或申请人筛选"
              />
            </div>
            <t-space
              v-if="compactRecords && showAnyQuickChips"
              size="small"
              class="approval-quick-chips"
              role="group"
              aria-label="审批快捷筛选"
            >
              <t-button
                v-if="showOverdueQuickChip"
                size="small"
                :variant="filters.overdueOnly ? 'base' : 'outline'"
                :theme="filters.overdueOnly ? 'danger' : 'default'"
                @click="toggleOverduePreset"
              >
                只看逾期
              </t-button>
              <t-button
                v-if="showApprovalGroupQuickChip"
                size="small"
                :variant="filters.actionGroup === 'approval' ? 'base' : 'outline'"
                :theme="filters.actionGroup === 'approval' ? 'primary' : 'default'"
                @click="applyApprovalActionPreset('approval')"
              >
                待审批（{{ pendingActionGroupCounts.approval }}）
              </t-button>
              <t-button
                v-if="showReviewGroupQuickChip"
                size="small"
                :variant="filters.actionGroup === 'review' ? 'base' : 'outline'"
                :theme="filters.actionGroup === 'review' ? 'primary' : 'default'"
                @click="applyApprovalActionPreset('review')"
              >
                待复核/归档（{{ pendingActionGroupCounts.review }}）
              </t-button>
            </t-space>
          </template>
        </JgFilterBar>
      </template>

      <div :aria-busy="activeLoading">
        <div
          v-if="activeLoading && !activeRawRows.length"
          class="message"
          role="status"
        >
          正在读取审批事项...
        </div>

        <div
          v-else-if="!filteredRows.length"
          class="empty-panel"
        >
          <h2>{{ hasAnyFilter ? "没有匹配的审批事项" : "暂无审批事项" }}</h2>
          <p>{{ hasAnyFilter ? "可清空筛选条件查看全部记录。" : activeTab.emptyText }}</p>
          <div class="empty-panel__actions">
            <t-button
              v-if="hasAnyFilter"
              variant="outline"
              size="small"
              @click="resetFilters"
            >
              清空筛选
            </t-button>
            <template v-else-if="activeView === 'pendingApproval'">
              <JgBusinessRecordLink
                v-if="canStartExpenseClaimFromEmpty"
                to="/费用与报销工作台/新建"
                appearance="button-primary"
                size="small"
                label="发起报销"
              />
              <JgBusinessRecordLink
                v-if="canViewApprovalDocuments"
                to="/审批单留存"
                appearance="button-outline"
                size="small"
                label="查看审批单留存"
              />
            </template>
          </div>
        </div>

        <template v-else>
          <div
            v-if="!compactRecords"
            class="approval-table-desktop"
          >
            <JgLedgerTable
              scroll-mode="viewport"
              :data="pagedRows"
              row-key="id"
              size="small"
              table-width-mode="wide"
              :preferences="activeTablePreferences"
              :loading="activeLoading"
            >
              <template #toolbar-left>
                <span class="approval-table-summary">
                  {{ activeTab.label }} · 共 {{ filteredRows.length }} 条
                  <template v-if="activeProgressCursor">（当前已加载 {{ activeRawRows.length }} 条，可点击底部继续加载）</template>
                </span>
              </template>

              <template #status="{ row }">
                <div class="approval-status-cell">
                  <t-tag
                    size="small"
                    :theme="row.statusTheme"
                    variant="light"
                  >
                    {{ row.statusLabel }}
                  </t-tag>
                  <t-tag
                    v-if="activeView === 'pendingApproval' && filters.actionGroup === 'all' && row.workItem"
                    size="small"
                    :theme="approvalActionGroupTag(row.workItem).theme"
                    variant="light-outline"
                  >
                    {{ approvalActionGroupTag(row.workItem).label }}
                  </t-tag>
                  <t-tag
                    v-if="row.overdue"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    {{ row.overdueText }}
                  </t-tag>
                  <t-tooltip
                    v-if="activeView === 'pendingApproval' && row.latestInAppReminder"
                    :content="inAppReminderSummaryText(row.latestInAppReminder)"
                    placement="top"
                  >
                    <t-tag
                      size="small"
                      theme="warning"
                      variant="light"
                      class="approval-reminded-tag"
                      :aria-label="inAppReminderSummaryText(row.latestInAppReminder)"
                    >
                      已催办
                    </t-tag>
                  </t-tooltip>
                </div>
              </template>

              <template #businessTypeLabel="{ row }">
                <span class="approval-type-text">{{ row.businessTypeLabel }}</span>
              </template>

              <template #summary="{ row }">
                <JgLedgerSummaryCell :text="row.summary" />
              </template>

              <template #projectName="{ row }">
                <span>{{ row.projectName }}</span>
              </template>

              <template #payeeName="{ row }">
                <span>{{ row.payeeName }}</span>
              </template>

              <template #handlerName="{ row }">
                <div class="approval-person-cell">
                  <span>{{ row.handlerName }}</span>
                  <span
                    v-if="row.proxyApplicantSubtitle"
                    class="approval-cell-sub"
                  >{{ row.proxyApplicantSubtitle }}</span>
                </div>
              </template>

              <template #amountText="{ row }">
                <span class="approval-amount-text">{{ row.amountText }}</span>
              </template>

              <template #businessCode="{ row }">
                <JgBusinessRecordLink
                  v-if="row.targetPath"
                  class="jg-mono-code approval-code-link"
                  :to="resolveRowTarget(row)"
                  :new-tab="resolveRowNewTab(row)"
                  size="small"
                  :label="row.businessCode"
                  @click="handleRowLinkClick(row)"
                />
                <span
                  v-else
                  class="jg-mono-code"
                >{{ row.businessCode }}</span>
              </template>

              <template #submittedAt="{ row }">
                <div class="approval-time-cell">
                  <time
                    v-if="row.submittedAt"
                    :datetime="row.submittedAt"
                  >{{ row.submittedAtText }}</time>
                  <span v-else>{{ row.submittedAtText }}</span>
                  <span
                    v-if="row.submittedAt && row.stayedText"
                    class="approval-cell-sub"
                  >{{ row.stayedText }}</span>
                </div>
              </template>

              <template #currentNode="{ row }">
                <div class="approval-node-cell">
                  <JgPendingHandlerCell
                    :names="row.currentHandlerNames"
                    :mode="row.currentHandlerMode"
                    :subtitle="row.currentHandlerSubtitle"
                    :fallback="row.currentNode"
                  />
                  <t-tag
                    v-if="row.parallelCompletionText"
                    size="small"
                    theme="primary"
                    variant="light"
                  >
                    {{ row.parallelCompletionText }}
                  </t-tag>
                  <span
                    v-if="row.isRejected && row.nextAction"
                    class="approval-cell-sub"
                  >{{ row.nextAction }}</span>
                </div>
              </template>

              <template #applicantName="{ row }">
                <span>{{ row.applicantName }}</span>
              </template>

              <template #updatedAt="{ row }">
                <time
                  v-if="row.updatedAt"
                  :datetime="row.updatedAt"
                >{{ row.updatedAtText }}</time>
                <span v-else>{{ row.updatedAtText }}</span>
              </template>

              <template #operation="{ row }">
                <div class="approval-row-actions">
                  <JgBusinessRecordLink
                    v-if="row.targetPath"
                    :to="resolveRowTarget(row)"
                    :new-tab="resolveRowNewTab(row)"
                    :theme="row.canHandle ? 'primary' : 'default'"
                    size="small"
                    label="查看原单"
                    @click="handleRowLinkClick(row)"
                  />
                  <t-button
                    variant="text"
                    theme="primary"
                    size="small"
                    @click="openProgressDialog(row)"
                  >
                    查看进度
                  </t-button>
                  <t-button
                    v-if="canWithdrawRow(row)"
                    variant="text"
                    theme="warning"
                    size="small"
                    @click="openWithdrawDialog(row)"
                  >
                    撤回审批
                  </t-button>
                </div>
              </template>
            </JgLedgerTable>
          </div>

          <ul
            class="approval-mobile-cards"
            aria-label="审批事项移动端卡片列表"
          >
            <li
              v-for="row in pagedRows"
              :key="row.id"
              class="approval-mobile-card-item"
            >
              <JgMobileRecordCard
                :title="row.summary"
                :code="row.businessCode"
                :status-label="row.statusLabel"
                :status-tone="row.statusTheme"
                :amount="row.amountText && row.amountText !== '—' ? row.amountText : undefined"
                :amount-label="row.amountText && row.amountText !== '—' ? '涉及金额' : ''"
                :facts="mobileApprovalFacts(row)"
              >
                <template #tags>
                  <t-tag
                    size="small"
                    theme="default"
                    variant="light-outline"
                  >
                    {{ row.businessTypeLabel }}
                  </t-tag>
                  <t-tag
                    v-if="row.overdue"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    {{ row.overdueText }}
                  </t-tag>
                  <t-tag
                    v-if="activeView === 'pendingApproval' && row.latestInAppReminder"
                    size="small"
                    theme="warning"
                    variant="light"
                    class="approval-reminded-tag"
                    :aria-label="inAppReminderSummaryText(row.latestInAppReminder)"
                  >
                    已催办
                  </t-tag>
                </template>
                <template #extra>
                  <div
                    v-if="activeView === 'pendingApproval' && row.latestInAppReminder"
                    class="approval-mobile-reminder"
                    role="note"
                  >
                    {{ inAppReminderSummaryText(row.latestInAppReminder) }}
                  </div>
                  <div class="approval-mobile-handler">
                    <span class="approval-mobile-handler__label">当前待办人</span>
                    <JgPendingHandlerCell
                      :names="row.currentHandlerNames"
                      :mode="row.currentHandlerMode"
                      :subtitle="row.currentHandlerSubtitle"
                      :fallback="row.currentNode"
                    />
                    <span
                      v-if="row.parallelCompletionText"
                      class="approval-cell-sub"
                    > · {{ row.parallelCompletionText }}</span>
                  </div>
                </template>
                <template #actions>
                  <JgBusinessRecordLink
                    v-if="row.targetPath"
                    :to="resolveRowTarget(row)"
                    :new-tab="resolveRowNewTab(row)"
                    appearance="mobile-primary"
                    :theme="row.canHandle ? 'primary' : 'default'"
                    size="small"
                    label="查看原单"
                    @click="handleRowLinkClick(row)"
                  />
                  <t-button
                    variant="outline"
                    theme="primary"
                    size="small"
                    @click="openProgressDialog(row)"
                  >
                    查看进度
                  </t-button>
                  <t-button
                    v-if="canWithdrawRow(row)"
                    variant="outline"
                    theme="warning"
                    size="small"
                    @click="openWithdrawDialog(row)"
                  >
                    撤回审批
                  </t-button>
                </template>
              </JgMobileRecordCard>
            </li>
          </ul>
        </template>
      </div>

      <template
        v-if="filteredRows.length || activeProgressCursor"
        #footer
      >
        <div class="approval-pagination">
          <div class="approval-pagination__meta">
            <span>共 {{ filteredRows.length }} 条审批事项</span>
            <t-button
              v-if="activeProgressCursor"
              size="small"
              variant="outline"
              :loading="activeLoading"
              @click="loadMoreProgress"
            >
              加载更多流程
            </t-button>
          </div>
          <t-pagination
            v-if="filteredRows.length"
            v-model:current="currentPage"
            v-model:page-size="pageSize"
            size="small"
            :total="filteredRows.length"
            :page-size-options="APPROVAL_CENTER_PAGE_SIZE_OPTIONS"
            show-page-size
          />
        </div>
      </template>
    </JgLedgerCard>

    <t-dialog
      :visible="Boolean(progressDialogRow)"
      :header="progressDialogTitle"
      width="min(800px, 94vw)"
      placement="center"
      attach="body"
      :footer="false"
      destroy-on-close
      @close="closeProgressDialog"
    >
      <div
        v-if="progressDialogRow"
        class="approval-progress-dialog"
      >
        <div class="approval-progress-dialog__summary">
          <div class="approval-progress-dialog__head">
            <div class="approval-progress-dialog__badges">
              <t-tag
                size="small"
                :theme="progressDialogRow.statusTheme"
                variant="light"
              >
                {{ progressDialogRow.statusLabel }}
              </t-tag>
              <t-tag
                size="small"
                theme="default"
                variant="light-outline"
              >
                {{ progressDialogRow.businessTypeLabel }}
              </t-tag>
              <span class="jg-mono-code">{{ progressDialogRow.businessCode }}</span>
            </div>
            <JgBusinessRecordLink
              v-if="progressDialogRow.targetPath"
              :to="resolveRowTarget(progressDialogRow)"
              :new-tab="true"
              appearance="button-outline"
              size="small"
              label="查看原单"
            />
          </div>
          <p class="approval-progress-dialog__matter">
            {{ progressDialogRow.summary }}
          </p>
          <dl class="approval-progress-dialog__facts">
            <div>
              <dt>项目</dt>
              <dd>{{ progressDialogRow.projectName }}</dd>
            </div>
            <div>
              <dt>收款人/相对方</dt>
              <dd>{{ progressDialogRow.payeeName }}</dd>
            </div>
            <div>
              <dt>经办人</dt>
              <dd>
                {{ progressDialogRow.handlerName }}
                <span
                  v-if="progressDialogRow.proxyApplicantSubtitle"
                  class="approval-cell-sub"
                >（{{ progressDialogRow.proxyApplicantSubtitle }}）</span>
              </dd>
            </div>
            <div>
              <dt>金额</dt>
              <dd>{{ progressDialogRow.amountText }}</dd>
            </div>
            <div>
              <dt>提交时间</dt>
              <dd>{{ progressDialogRow.submittedAtText }}</dd>
            </div>
            <div>
              <dt>当前待办人</dt>
              <dd>
                <JgPendingHandlerCell
                  :names="progressDialogRow.currentHandlerNames"
                  :mode="progressDialogRow.currentHandlerMode"
                  :subtitle="progressDialogRow.currentHandlerSubtitle"
                  :fallback="progressDialogRow.currentNode"
                />
              </dd>
            </div>
          </dl>
        </div>

        <ApprovalProgressPanel
          v-if="progressDialogTarget.hasTarget"
          :instance-id="progressDialogTarget.instanceId"
          :business-type="progressDialogTarget.businessType"
          :business-id="progressDialogTarget.businessId"
          :viewer="activeView === 'viewable'"
        />
        <p
          v-else
          class="approval-progress-dialog__empty"
        >
          当前事项无独立审批进度流，请点击上方「查看原单」进入业务单据核对与办理。
        </p>
      </div>
    </t-dialog>

    <ApprovalWithdrawDialog
      :visible="Boolean(withdrawDialogRow)"
      :facts="withdrawDialogFacts"
      :extra-hint="withdrawDialogRow?.withdrawHint ?? null"
      :loading="withdrawSubmitting"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdrawDialog(); }"
      @confirm="confirmWithdrawApproval"
      @cancel="closeWithdrawDialog"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import type { TableSort } from "tdesign-vue-next";
import { resolveRolePersona } from "../../routes/navigation-menu";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchApprovalProgress,
  fetchRelatedApprovals,
  withdrawApprovalInstance,
  type ApprovalProgress
} from "../../api/approval-progress.api";
import {
  fetchWorkItems,
  type WorkItemsReadModel
} from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastSuccess } from "../../lib/feedback-toast";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import {
  JgLedgerSummaryCell,
  type JgLedgerTablePreferencesBinding
} from "../../components/jg-ledger-table.config";
import JgPageHeader from "../../components/JgPageHeader.vue";
import {
  appendApprovalQueueQuery,
  readContinuousApprovalPreference,
  saveApprovalQueueEntries,
  saveContinuousApprovalPreference
} from "../../lib/approval-queue";
import {
  createReturnFocusRefreshController,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useUrlTableQuery } from "../../lib/use-url-table-query";
import { useWorkItemsStore } from "../../stores/work-items.store";
import { broadcastWorkItemsMutated, installWorkItemsSync } from "../../app/work-item-sync";
import {
  APPROVAL_CENTER_COLUMNS,
  APPROVAL_CENTER_DEFAULT_PAGE_SIZE,
  APPROVAL_CENTER_PAGE_SIZE_OPTIONS,
  approvalActionGroupFilterOptions,
  approvalActionGroupTag,
  approvalCenterRowFilterOptions,
  approvalCenterTabCount,
  approvalCenterTabs,
  approvalProgressToApprovalCenterRow,
  countApprovalActionGroups,
  defaultApprovalCenterSort,
  emptyApprovalCenterFilters,
  enrichStartedByMeRowsWithWithdraw,
  filterAndSortApprovalCenterRows,
  paginateApprovalItems,
  readApprovalCenterQuery,
  resolveApprovalProgressDrawerTarget,
  resolveNextApprovalCenterTabSort,
  workItemToApprovalCenterRow,
  type ApprovalActionGroupFilter,
  type ApprovalCenterFilters,
  type ApprovalCenterRow,
  type ApprovalCenterTabKey
} from "./approval-center-view";

type ProgressScopeKey = "participated" | "viewable";

interface ProgressFeedState {
  items: ApprovalProgress[];
  nextCursor: string | null;
  loading: boolean;
  loaded: boolean;
  error: string;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const workItemsStore = useWorkItemsStore();

const continuousApprovalMode = ref(readContinuousApprovalPreference());
watch(continuousApprovalMode, (enabled) => {
  saveContinuousApprovalPreference(enabled);
});

const reviewId = computed(() =>
  typeof route.query.review === "string" && route.query.review ? route.query.review : undefined
);
const focusedReview = computed(
  () => Boolean(reviewId.value) && !reviewId.value?.startsWith("independent:")
);

const workItemsLoading = ref(false);
const workItemsError = ref("");
const workItems = ref<WorkItemsReadModel | null>(null);

const progressFeeds = ref<Record<ProgressScopeKey, ProgressFeedState>>({
  participated: { items: [], nextCursor: null, loading: false, loaded: false, error: "" },
  viewable: { items: [], nextCursor: null, loading: false, loaded: false, error: "" }
});

const progressGenerations: Record<ProgressScopeKey, number> = {
  participated: 0,
  viewable: 0
};
const progressControllers: Record<ProgressScopeKey, AbortController | null> = {
  participated: null,
  viewable: null
};

const initialQuery = readApprovalCenterQuery(route.query as Record<string, unknown>);
const activeView = ref<ApprovalCenterTabKey>(initialQuery.view);
const filters = ref<ApprovalCenterFilters>({ ...initialQuery.filters });
const filtersOpen = ref(false);
const compactRecords = useCompactViewport();

const syncedApprovalKeyword = computed({
  get: () => filters.value.keyword,
  set: (value: string) => {
    filters.value = { ...filters.value, keyword: value };
  }
});
const syncedApprovalStatus = computed({
  get: () => filters.value.status,
  set: (value: string) => {
    filters.value = { ...filters.value, status: value };
  }
});
const syncedApprovalProject = computed({
  get: () => filters.value.projectName,
  set: (value: string) => {
    filters.value = { ...filters.value, projectName: value };
  }
});
const syncedApprovalBusinessType = computed({
  get: () => filters.value.businessType,
  set: (value: string) => {
    filters.value = { ...filters.value, businessType: value };
  }
});
const syncedApprovalActionGroup = computed<ApprovalActionGroupFilter>({
  get: () => filters.value.actionGroup,
  set: (value: ApprovalActionGroupFilter) => {
    filters.value = { ...filters.value, actionGroup: value };
  }
});

const syncedApprovalApplicant = computed({
  get: () => filters.value.applicantName,
  set: (value: string) => {
    filters.value = { ...filters.value, applicantName: value };
  }
});
const syncedApprovalOverdue = computed<"0" | "1">({
  get: () => (filters.value.overdueOnly ? "1" : "0"),
  set: (value: "0" | "1") => {
    filters.value = { ...filters.value, overdueOnly: value === "1" };
  }
});
const syncedApprovalProjectId = ref(readSingleRouteQuery(route.query, "projectId"));

const approvalUrlQuery = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: syncedApprovalKeyword,
  keywordQueryKey: "keyword",
  projectId: syncedApprovalProjectId,
  stripLegacyProjectAlias: false,
  normalizeLegacyProject: () => "",
  fields: {
    view: {
      type: "enum",
      state: activeView,
      allowed: approvalCenterTabs.map((tab) => tab.key),
      defaultValue: "pendingApproval",
      debounceMs: 0
    },
    status: { type: "string", state: syncedApprovalStatus, debounceMs: 0 },
    project: { type: "string", state: syncedApprovalProject, debounceMs: 0 },
    businessType: { type: "string", state: syncedApprovalBusinessType, debounceMs: 0 },
    applicant: { type: "string", state: syncedApprovalApplicant, debounceMs: 0 },
    overdue: {
      type: "enum",
      state: syncedApprovalOverdue,
      allowed: ["0", "1"],
      defaultValue: "0",
      debounceMs: 0
    },
    actionGroup: {
      type: "enum",
      state: syncedApprovalActionGroup,
      allowed: approvalActionGroupFilterOptions.map((option) => option.value),
      defaultValue: "all",
      debounceMs: 0
    }
  }
});

// 1440px 首屏优先列重排：单号、状态/进度、金额、当前待办人、事由、业务类型、提交时间与操作首屏直显（合计 ≤1140px）
const APPROVAL_CENTER_FIRST_SCREEN_OVERRIDES: Partial<
  Record<
    string,
    {
      label?: string;
      defaultWidth?: number;
      minWidth?: number;
      defaultVisible?: boolean;
    }
  >
> = {
  businessCode: { label: "单号", defaultWidth: 148, minWidth: 124 },
  status: { label: "状态 / 进度", defaultWidth: 108, minWidth: 92 },
  amountText: { defaultWidth: 128, minWidth: 108 },
  currentNode: { label: "当前待办人", defaultWidth: 132, minWidth: 112 },
  summary: { defaultWidth: 204, minWidth: 160 },
  businessTypeLabel: { defaultWidth: 104, minWidth: 92 },
  submittedAt: { defaultWidth: 138, minWidth: 124 },
  projectName: { defaultVisible: true, defaultWidth: 180, minWidth: 140 },
  payeeName: { defaultVisible: true, defaultWidth: 164, minWidth: 132 },
  handlerName: { defaultVisible: true, defaultWidth: 116, minWidth: 96 },
  operation: { defaultWidth: 148, minWidth: 136 }
};
const APPROVAL_CENTER_FIRST_SCREEN_ORDER = [
  "businessCode",
  "status",
  "amountText",
  "currentNode",
  "summary",
  "businessTypeLabel",
  "submittedAt",
  "projectName",
  "payeeName",
  "handlerName",
  "applicantName",
  "updatedAt",
  "operation"
];
const approvalCenterDesktopColumns = computed(() => {
  const rank = new Map(APPROVAL_CENTER_FIRST_SCREEN_ORDER.map((key, idx) => [key, idx]));
  return [...APPROVAL_CENTER_COLUMNS]
    .map((column) => {
      const override = APPROVAL_CENTER_FIRST_SCREEN_OVERRIDES[column.key];
      return override ? { ...column, ...override } : column;
    })
    .sort((left, right) => (rank.get(left.key) ?? 99) - (rank.get(right.key) ?? 99));
});

const tablePrefs = useTablePreferences<ApprovalCenterRow>({
  pageId: "approval-center",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: approvalCenterDesktopColumns.value
});

const tabSortOverrides = ref<Partial<Record<ApprovalCenterTabKey, PersonalTableSort>>>({});

const activeSort = computed<PersonalTableSort>(() =>
  tabSortOverrides.value[activeView.value] ?? defaultApprovalCenterSort(activeView.value)
);

const activeTDesignSort = computed<TableSort>(() => ({
  sortBy: activeSort.value.key,
  descending: activeSort.value.direction === "desc"
}));

function handleTabSortChange(sortValue: TableSort | PersonalTableSort | null | undefined) {
  const resolved = resolveNextApprovalCenterTabSort(sortValue, activeView.value, activeSort.value);
  const next = { ...tabSortOverrides.value };
  if (resolved) {
    next[activeView.value] = resolved;
  } else {
    delete next[activeView.value];
  }
  tabSortOverrides.value = next;
}

function handleResetTablePreferences() {
  tablePrefs.resetPreferences();
  const next = { ...tabSortOverrides.value };
  delete next[activeView.value];
  tabSortOverrides.value = next;
}

const activeTablePreferences: JgLedgerTablePreferencesBinding<ApprovalCenterRow> = {
  resolvedColumns: tablePrefs.resolvedColumns,
  columnSettingsOptions: tablePrefs.columnSettingsOptions,
  visibleColumnKeys: tablePrefs.visibleColumnKeys,
  columnOrder: tablePrefs.columnOrder,
  columnWidths: tablePrefs.columnWidths,
  density: tablePrefs.density,
  sort: computed(() => activeSort.value),
  tDesignSort: activeTDesignSort,
  setVisibleColumnKeys: tablePrefs.setVisibleColumnKeys,
  setColumnOrder: tablePrefs.setColumnOrder,
  setColumnWidths: tablePrefs.setColumnWidths,
  setDensity: tablePrefs.setDensity,
  onColumnResize: tablePrefs.onColumnResize,
  onSortChange: handleTabSortChange,
  resetPreferences: handleResetTablePreferences
};

const isWorkItemView = computed(
  () => activeView.value === "pendingApproval" || activeView.value === "startedByMe"
);
const activeProgressScope = computed<ProgressScopeKey | null>(() =>
  activeView.value === "participated" || activeView.value === "viewable" ? activeView.value : null
);
const activeTab = computed(
  () => approvalCenterTabs.find((tab) => tab.key === activeView.value) ?? approvalCenterTabs[0]
);

const activeRawRows = computed<ApprovalCenterRow[]>(() => {
  if (activeView.value === "pendingApproval") {
    return (workItems.value?.approvalCenter?.pendingApproval ?? []).map(workItemToApprovalCenterRow);
  }
  if (activeView.value === "startedByMe") {
    const startedRows = (workItems.value?.approvalCenter?.startedByMe ?? []).map(
      workItemToApprovalCenterRow
    );
    return enrichStartedByMeRowsWithWithdraw(
      startedRows,
      progressFeeds.value.participated.items
    );
  }
  const scope = activeProgressScope.value;
  if (!scope) return [];
  return progressFeeds.value[scope].items.map(approvalProgressToApprovalCenterRow);
});

const activeLoading = computed(() => {
  if (isWorkItemView.value) return workItemsLoading.value;
  const scope = activeProgressScope.value;
  return scope ? progressFeeds.value[scope].loading : false;
});

const activeErrorMessage = computed(() => {
  if (isWorkItemView.value) return workItemsError.value;
  const scope = activeProgressScope.value;
  return scope ? progressFeeds.value[scope].error : "";
});

const activeProgressCursor = computed(() => {
  const scope = activeProgressScope.value;
  return scope ? progressFeeds.value[scope].nextCursor : null;
});

const pendingActionGroupCounts = computed(() =>
  countApprovalActionGroups(workItems.value?.approvalCenter?.pendingApproval ?? [])
);

const pendingApprovalTotal = computed(
  () => approvalCenterTabCount(workItems.value, "pendingApproval") ?? 0
);
const showContinuousApprovalControls = computed(
  () => activeView.value === "pendingApproval" && pendingApprovalTotal.value > 0
);
const activeOverdueCount = computed(
  () => activeRawRows.value.filter((row) => row.overdue).length
);
const showOverdueQuickChip = computed(
  () => isWorkItemView.value && (activeOverdueCount.value > 0 || filters.value.overdueOnly)
);
const showApprovalGroupQuickChip = computed(
  () =>
    activeView.value === "pendingApproval" &&
    pendingApprovalTotal.value > 0 &&
    (pendingActionGroupCounts.value.approval > 0 || filters.value.actionGroup === "approval")
);
const showReviewGroupQuickChip = computed(
  () =>
    activeView.value === "pendingApproval" &&
    pendingApprovalTotal.value > 0 &&
    (pendingActionGroupCounts.value.review > 0 || filters.value.actionGroup === "review")
);
const showAnyQuickChips = computed(
  () =>
    showOverdueQuickChip.value ||
    showApprovalGroupQuickChip.value ||
    showReviewGroupQuickChip.value
);
const canViewApprovalDocuments = computed(() =>
  hasNavigationEntryAccess("approval_archive", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canStartExpenseClaimFromEmpty = computed(() => {
  const persona = resolveRolePersona(auth.user?.roleKeys, auth.user?.globalRoleKeys);
  if (persona === "executive" || persona === "system_admin") return false;
  const allRoles = new Set([...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])]);
  if (
    persona === "finance" &&
    allRoles.has("finance_accountant") &&
    !allRoles.has("finance_director") &&
    !allRoles.has("finance_staff")
  ) {
    return false;
  }
  return hasNavigationEntryAccess("expense_claim_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys);
});

const effectiveFilters = computed<ApprovalCenterFilters>(() => ({
  ...filters.value,
  actionGroup: activeView.value === "pendingApproval" ? filters.value.actionGroup : "all",
  overdueOnly: isWorkItemView.value ? filters.value.overdueOnly : false
}));

const filteredRows = computed(() =>
  filterAndSortApprovalCenterRows(
    activeRawRows.value,
    effectiveFilters.value,
    activeSort.value,
    activeView.value
  )
);

const currentPage = ref(1);
const pageSize = ref(APPROVAL_CENTER_DEFAULT_PAGE_SIZE);
const paginationState = computed(() =>
  paginateApprovalItems(filteredRows.value, currentPage.value, pageSize.value)
);
const pagedRows = computed(() => paginationState.value.items);

watch([activeView, effectiveFilters, activeSort, pageSize], () => {
  currentPage.value = 1;
});
watch(
  () => paginationState.value.page,
  (safePage) => {
    if (currentPage.value !== safePage) {
      currentPage.value = safePage;
    }
  }
);

const actionablePendingRows = computed(() =>
  activeView.value === "pendingApproval"
    ? filteredRows.value.filter((row) => row.canHandle && Boolean(row.targetPath))
    : []
);

function rememberApprovalQueue() {
  if (!actionablePendingRows.value.length) return;
  saveApprovalQueueEntries(
    actionablePendingRows.value.map((row) => ({
      id: row.id,
      title: row.summary || row.title,
      targetPath: row.targetPath ?? "",
      amountText: row.amountText === "—" ? "" : row.amountText
    })),
    auth.user?.id
  );
}

function resolveRowTarget(row: ApprovalCenterRow) {
  const target = row.targetPath ?? "";
  if (activeView.value === "pendingApproval" && continuousApprovalMode.value && row.canHandle && target) {
    return appendApprovalQueueQuery(target);
  }
  return target;
}

function resolveRowNewTab(row: ApprovalCenterRow): boolean {
  if (activeView.value === "pendingApproval" && continuousApprovalMode.value && row.canHandle) {
    return false;
  }
  return true;
}

function handleRowLinkClick(row: ApprovalCenterRow) {
  if (activeView.value === "pendingApproval" && row.canHandle) {
    rememberApprovalQueue();
  }
}

function startContinuousApproval() {
  const first = actionablePendingRows.value[0];
  if (!first?.targetPath) return;
  continuousApprovalMode.value = true;
  rememberApprovalQueue();
  void router.push(appendApprovalQueueQuery(first.targetPath));
}

const filterOptions = computed(() => approvalCenterRowFilterOptions(activeRawRows.value));

const approvalLedgerTabs = computed<JgLedgerCardTab[]>(() =>
  approvalCenterTabs.map((tab) => ({
    value: tab.key,
    label: tab.label,
    count: approvalCenterTabCount(workItems.value, tab.key)
  }))
);

const activeAdvancedFilterCount = computed(() => {
  const fields = compactRecords.value
    ? [
        filters.value.projectName,
        filters.value.businessType,
        filters.value.applicantName,
        isWorkItemView.value && filters.value.overdueOnly,
        activeView.value === "pendingApproval" && filters.value.actionGroup !== "all"
      ]
    : [filters.value.applicantName];
  return fields.filter(Boolean).length;
});

const activeFilterCount = computed(() => [
  filters.value.projectName,
  filters.value.businessType,
  filters.value.status,
  filters.value.applicantName,
  isWorkItemView.value && filters.value.overdueOnly,
  activeView.value === "pendingApproval" && filters.value.actionGroup !== "all"
].filter(Boolean).length);

const hasAnyFilter = computed(() => Boolean(filters.value.keyword.trim() || activeFilterCount.value));

function inAppReminderSummaryText(
  reminder: NonNullable<ApprovalCenterRow["latestInAppReminder"]>
): string {
  const timeText = formatBeijingDateTime(reminder.remindedAt);
  const head = `${reminder.actorName}于 ${timeText} 催办`;
  return reminder.note ? `${head}：${reminder.note}` : head;
}

function mobileApprovalFacts(row: ApprovalCenterRow): JgMobileRecordFact[] {
  const handlerDisplay = row.proxyApplicantSubtitle
    ? `${row.handlerName}（${row.proxyApplicantSubtitle}）`
    : row.handlerName;
  return [
    { key: "projectName", label: "项目", value: row.projectName, fullWidth: true },
    { key: "payeeName", label: "收款人/相对方", value: row.payeeName },
    { key: "handlerName", label: "经办人", value: handlerDisplay },
    { key: "submittedAt", label: "提交时间", value: row.submittedAtText, mono: true, fullWidth: true }
  ];
}

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (activeView.value === "pendingApproval" && filters.value.actionGroup !== "all") {
    const label =
      approvalActionGroupFilterOptions.find((item) => item.value === filters.value.actionGroup)?.label ??
      sanitizeLedgerDisplayText(filters.value.actionGroup, "已选类型");
    chips.push({ key: "actionGroup", label: "类型", valueLabel: label });
  }
  if (filters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: filters.value.keyword.trim() });
  }
  if (filters.value.projectName) {
    chips.push({ key: "projectName", label: "项目", valueLabel: filters.value.projectName });
  }
  if (filters.value.businessType) {
    chips.push({ key: "businessType", label: "业务类型", valueLabel: filters.value.businessType });
  }
  if (filters.value.status) {
    const label =
      filterOptions.value.statuses.find((item) => item.value === filters.value.status)?.label ??
      sanitizeLedgerDisplayText(filters.value.status, "已选状态");
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  if (filters.value.applicantName) {
    chips.push({ key: "applicantName", label: "经办人/申请人", valueLabel: filters.value.applicantName });
  }
  if (isWorkItemView.value && filters.value.overdueOnly) {
    chips.push({ key: "overdueOnly", label: "时效", valueLabel: "只看逾期" });
  }
  return chips;
});

function removeFilterChip(key: string) {
  if (key === "actionGroup") filters.value = { ...filters.value, actionGroup: "all" };
  else if (key === "keyword") filters.value = { ...filters.value, keyword: "" };
  else if (key === "projectName") filters.value = { ...filters.value, projectName: "" };
  else if (key === "businessType") filters.value = { ...filters.value, businessType: "" };
  else if (key === "status") filters.value = { ...filters.value, status: "" };
  else if (key === "applicantName") filters.value = { ...filters.value, applicantName: "" };
  else if (key === "overdueOnly") filters.value = { ...filters.value, overdueOnly: false };
}

function toggleOverduePreset() {
  approvalUrlQuery.applyPreset(() => {
    filters.value = { ...filters.value, overdueOnly: !filters.value.overdueOnly };
  });
}

function applyApprovalActionPreset(actionGroup: ApprovalActionGroupFilter) {
  const nextGroup: ApprovalActionGroupFilter =
    filters.value.actionGroup === actionGroup ? "all" : actionGroup;
  approvalUrlQuery.applyPreset(() => {
    filters.value = { ...filters.value, actionGroup: nextGroup };
  });
}

function resetFilters() {
  approvalUrlQuery.resetFilters(
    () => {
      filters.value = { ...emptyApprovalCenterFilters };
      syncedApprovalProjectId.value = "";
    },
    { preserveKeys: ["view"] }
  );
}

const progressDialogRow = ref<ApprovalCenterRow | null>(null);
const progressDialogTarget = computed(() =>
  resolveApprovalProgressDrawerTarget(progressDialogRow.value)
);
const progressDialogTitle = computed(() => {
  const row = progressDialogRow.value;
  if (!row) return "审批进度";
  return `${row.businessTypeLabel} · 审批进度`;
});

function openProgressDialog(row: ApprovalCenterRow) {
  progressDialogRow.value = row;
}

function closeProgressDialog() {
  progressDialogRow.value = null;
}

const withdrawDialogRow = ref<ApprovalCenterRow | null>(null);
const withdrawSubmitting = ref(false);
const withdrawError = ref("");

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawDialogRow.value;
  if (!row) return [];
  const facts: ApprovalWithdrawFact[] = [
    { label: "业务类型", value: row.businessTypeLabel },
    { label: "单号", value: row.businessCode },
    { label: "事由", value: row.summary }
  ];
  if (row.amountText && row.amountText !== "—") {
    facts.push({ label: "金额", value: row.amountText, emphasis: true });
  }
  return facts;
});

function canWithdrawRow(row: ApprovalCenterRow): boolean {
  return (
    (activeView.value === "startedByMe" || activeView.value === "participated") &&
    row.canWithdraw === true &&
    Boolean(row.progressInstanceId)
  );
}

function openWithdrawDialog(row: ApprovalCenterRow) {
  if (!canWithdrawRow(row) || withdrawSubmitting.value) return;
  withdrawError.value = "";
  withdrawDialogRow.value = row;
}

function closeWithdrawDialog() {
  if (withdrawSubmitting.value) return;
  withdrawDialogRow.value = null;
  withdrawError.value = "";
}

async function withdrawApprovalInstanceWithCapability(
  instanceId: string,
  reason: string
) {
  const capability = await fetchApprovalProgress(instanceId);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前审批已不可撤回，请刷新列表");
  return withdrawApprovalInstance(instanceId, reason);
}

async function confirmWithdrawApproval(reason: string) {
  const target = withdrawDialogRow.value;
  if (!target?.progressInstanceId || withdrawSubmitting.value) return;
  withdrawSubmitting.value = true;
  withdrawError.value = "";
  try {
    await withdrawApprovalInstanceWithCapability(target.progressInstanceId, reason);
    withdrawDialogRow.value = null;
    if (progressDialogRow.value?.progressInstanceId === target.progressInstanceId) {
      progressDialogRow.value = null;
    }
    toastSuccess("审批已撤回，单据已回到草稿状态，可修改后重新提交或放弃");
    workItemsStore.invalidate();
    broadcastWorkItemsMutated(auth.user?.id, "/approval-progress/withdraw");
    await Promise.all([
      loadWorkItems(true),
      loadProgressFeed("participated", false)
    ]);
  } catch (error) {
    withdrawError.value = formatUnknownApiError(error, "撤回审批失败");
  } finally {
    withdrawSubmitting.value = false;
  }
}

async function loadWorkItems(force?: unknown) {
  workItemsLoading.value = true;
  workItemsError.value = "";
  try {
    workItems.value = await workItemsStore.load(auth.user?.id ?? "", fetchWorkItems, {
      force: Boolean(force)
    });
  } catch (error) {
    workItemsError.value = formatUnknownApiError(error, "读取审批中心失败");
  } finally {
    workItemsLoading.value = false;
  }
}

async function loadProgressFeed(scope: ProgressScopeKey, more = false) {
  const current = progressFeeds.value[scope];
  if (current.loading && more) return;
  const own = ++progressGenerations[scope];
  progressControllers[scope]?.abort();
  const request = new AbortController();
  progressControllers[scope] = request;

  progressFeeds.value = {
    ...progressFeeds.value,
    [scope]: { ...current, loading: true, error: "" }
  };

  try {
    const viewParam = scope === "viewable" ? ("viewable" as const) : ("participant" as const);
    let scanCursor = more ? current.nextCursor ?? undefined : undefined;
    const visited = new Set<string>();
    for (;;) {
      if (scanCursor) visited.add(scanCursor);
      const result = await fetchRelatedApprovals(
        scanCursor ? { cursor: scanCursor, view: viewParam } : { view: viewParam },
        request.signal
      );
      if (own !== progressGenerations[scope]) return;
      if (result.nextCursor && visited.has(result.nextCursor)) {
        throw new Error("审批列表翻页异常，请刷新后重试");
      }
      if (result.items.length || !result.nextCursor) {
        const prevItems = more ? progressFeeds.value[scope].items : [];
        let mergedItems: ApprovalProgress[];
        if (more) {
          const existingIds = new Set(prevItems.map((entry) => entry.id));
          const uniqueNew = result.items.filter((entry) => !existingIds.has(entry.id));
          if (!uniqueNew.length && result.nextCursor) {
            scanCursor = result.nextCursor;
            continue;
          }
          mergedItems = [...prevItems, ...uniqueNew];
        } else {
          mergedItems = result.items;
        }
        progressFeeds.value = {
          ...progressFeeds.value,
          [scope]: {
            items: mergedItems,
            nextCursor: result.nextCursor,
            loading: false,
            loaded: true,
            error: ""
          }
        };
        return;
      }
      scanCursor = result.nextCursor;
    }
  } catch (cause) {
    if (own === progressGenerations[scope] && !request.signal.aborted) {
      progressFeeds.value = {
        ...progressFeeds.value,
        [scope]: {
          ...progressFeeds.value[scope],
          loading: false,
          error: formatUnknownApiError(cause, "读取相关审批失败")
        }
      };
    }
  } finally {
    if (own === progressGenerations[scope]) {
      progressControllers[scope] = null;
      if (progressFeeds.value[scope].loading) {
        progressFeeds.value = {
          ...progressFeeds.value,
          [scope]: { ...progressFeeds.value[scope], loading: false }
        };
      }
    }
  }
}

function loadMoreProgress() {
  const scope = activeProgressScope.value;
  if (!scope) return;
  void loadProgressFeed(scope, true);
}

function reloadActiveView() {
  if (isWorkItemView.value) {
    void loadWorkItems(true);
    if (activeView.value === "startedByMe") {
      void loadProgressFeed("participated", false);
    }
    return;
  }
  const scope = activeProgressScope.value;
  if (scope) {
    void loadProgressFeed(scope, false);
  }
}

let returnFocusRefresh: ReturnType<typeof createReturnFocusRefreshController> | null = null;
let stopWorkItemsSync: (() => void) | null = null;

watch(
  [focusedReview, activeView],
  ([focused, view]) => {
    if (focused) return;
    if (!workItems.value) {
      void loadWorkItems();
    }
    if (
      (view === "startedByMe" || view === "participated") &&
      !progressFeeds.value.participated.loaded &&
      !progressFeeds.value.participated.loading
    ) {
      void loadProgressFeed("participated", false);
    }
    if (
      view === "viewable" &&
      !progressFeeds.value.viewable.loaded &&
      !progressFeeds.value.viewable.loading
    ) {
      void loadProgressFeed("viewable", false);
    }
  },
  { immediate: true }
);

onMounted(() => {
  returnFocusRefresh = createReturnFocusRefreshController(
    () => {
      reloadActiveView();
    },
    {
      shouldRefresh: () => !focusedReview.value && !activeLoading.value
    }
  );
  stopWorkItemsSync = installWorkItemsSync({
    getUserId: () => auth.user?.id,
    listenLocalMutations: false,
    listenBroadcast: true,
    onRefresh: () => {
      if (focusedReview.value) return;
      workItemsStore.invalidate();
      reloadActiveView();
    }
  });
});

onBeforeUnmount(() => {
  returnFocusRefresh?.dispose();
  returnFocusRefresh = null;
  stopWorkItemsSync?.();
  stopWorkItemsSync = null;
  progressGenerations.participated += 1;
  progressGenerations.viewable += 1;
  progressControllers.participated?.abort();
  progressControllers.viewable?.abort();
  progressControllers.participated = null;
  progressControllers.viewable = null;
});
</script>

<style scoped>
.approval-center-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.approval-filter-select {
  flex: 0 1 176px;
  min-width: 148px;
}

.approval-advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 168px;
}

.approval-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

h2,
h3,
p {
  margin: 0;
}

.continuous-approval-controls {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.continuous-approval-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.filter-count,
.approval-table-summary {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.approval-quick-chips {
  flex-wrap: wrap;
}

.message,
.empty-panel {
  padding: var(--jg-space-xl) var(--jg-space-lg);
  text-align: center;
  color: var(--jg-color-text-tertiary);
}

.empty-panel {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: center;
}

.empty-panel h2 {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.empty-panel p {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.empty-panel__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
}

.approval-table-desktop {
  display: none;
  min-width: 0;
}

.approval-status-cell,
.approval-person-cell,
.approval-time-cell,
.approval-node-cell {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: start;
  min-width: 0;
}

.approval-type-text {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.approval-cell-sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.approval-amount-text {
  font-variant-numeric: tabular-nums;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}

.approval-code-link {
  word-break: break-all;
}

.approval-row-actions {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.approval-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  list-style: none;
  margin: 0;
  padding: var(--jg-space-md);
}

.approval-mobile-card-item {
  min-width: 0;
}

.approval-mobile-reminder {
  margin-bottom: var(--jg-space-xs);
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.approval-mobile-handler {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.approval-mobile-handler__label {
  color: var(--jg-color-text-tertiary);
}

.approval-pagination {
  display: flex;
  width: 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.approval-pagination__meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.approval-progress-dialog {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  max-height: min(76vh, 680px);
  overflow-y: auto;
}

.approval-progress-dialog__summary {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.approval-progress-dialog__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.approval-progress-dialog__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.approval-progress-dialog__matter {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  overflow-wrap: anywhere;
}

.approval-progress-dialog__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
  font-size: var(--jg-font-size-meta);
}

.approval-progress-dialog__facts > div {
  display: grid;
  gap: 2px;
}

.approval-progress-dialog__facts dt {
  color: var(--jg-color-text-tertiary);
}

.approval-progress-dialog__facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.approval-progress-dialog__empty {
  padding: var(--jg-space-lg);
  text-align: center;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (width >= 680px) {
  .approval-mobile-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (width >= 1080px) {
  .approval-table-desktop {
    display: block;
  }

  .approval-mobile-cards {
    display: none;
  }
}

@container jg-page (max-width: 620px) {
  .approval-filter-select {
    flex: 1 1 100%;
    min-width: 0;
  }

  .approval-mobile-cards {
    padding: var(--jg-space-sm);
  }

  .continuous-approval-toggle,
  .continuous-approval-controls :deep(.t-button),
  .approval-mobile-card__actions :deep(.t-button),
  .approval-mobile-card__actions :deep(.jg-business-link) {
    min-height: 44px;
  }
}

@media (max-width: 767px) {
  .approval-filter-select {
    flex: 1 1 100%;
    min-width: 0;
  }

  .approval-mobile-cards {
    padding: var(--jg-space-sm);
  }

  .continuous-approval-toggle,
  .continuous-approval-controls :deep(.t-button),
  .approval-mobile-card__actions :deep(.t-button),
  .approval-mobile-card__actions :deep(.jg-business-link) {
    min-height: 44px;
  }
}
</style>
