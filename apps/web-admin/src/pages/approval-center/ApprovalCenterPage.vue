<template>
  <section class="approval-center-page jg-responsive-ledger">
    <JgPageHeader title="审批中心">
      <template
        v-if="canViewApprovalDocuments"
        #actions
      >
        <JgBusinessRecordLink
          to="/审批单留存"
          appearance="button-outline"
          size="medium"
          data-testid="approval-archive-header-link"
          label="审批归档 →"
        />
      </template>
    </JgPageHeader>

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

    <div
      v-if="!focusedReview"
      class="approval-workbench-split"
      :class="{ 'approval-workbench-split--open': Boolean(activePeekRow) }"
    >
      <JgLedgerCard
        :active-tab="activeView"
        class="approval-workbench-card"
        :tabs="approvalLedgerTabs"
        title="审批事项"
        table-width-mode="auto"
        aria-label="审批中心台账"
        @update:active-tab="handleActiveTabChange"
      >
      <template
        v-if="showContinuousApprovalControls || hasAnyFilter"
        #tabs-extra
      >
        <div
          v-if="showContinuousApprovalControls"
          class="continuous-approval-controls"
        >
          <t-button
            theme="primary"
            size="medium"
            data-testid="start-continuous-approval-btn"
            @click="startContinuousApproval"
          >
            {{ continuousApprovalButtonLabel }}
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
          mobile-drawer
          mobile-drawer-title="筛选审批事项"
          :mobile-result-count="filteredRows.length"
          :mobile-active-filter-count="activeFilterCount"
          keyword-placeholder="搜索事由、单号、项目、付款方、收款方、经办人或采购人"
          keyword-aria-label="搜索审批事由、单号、项目、付款方、收款方、经办人或采购人"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasAnyFilter"
          :show-reset="true"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template
            v-if="compactRecords && showAnyQuickChips"
            #mobile-quick
          >
            <t-space
              size="small"
              class="approval-quick-chips"
              role="group"
              aria-label="审批快捷筛选"
            >
              <t-button
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'all' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'all' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('all')"
              >
                全部
              </t-button>
              <t-button
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'approved_by_me' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'approved_by_me' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('approved_by_me')"
              >
                我已批·等下游
              </t-button>
              <t-button
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'viewer' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'viewer' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('viewer')"
              >
                仅查看
              </t-button>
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
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'all' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'all' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('all')"
              >
                全部
              </t-button>
              <t-button
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'approved_by_me' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'approved_by_me' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('approved_by_me')"
              >
                我已批·等下游
              </t-button>
              <t-button
                v-if="showAllActiveStageChips"
                size="small"
                :variant="filters.allActiveStage === 'viewer' ? 'base' : 'outline'"
                :theme="filters.allActiveStage === 'viewer' ? 'primary' : 'default'"
                @click="applyAllActiveStagePreset('viewer')"
              >
                仅查看
              </t-button>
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
              <span class="approval-advanced-field__label">经办人 / 采购人 / 报销人</span>
              <t-select
                v-model="filters.applicantName"
                :options="filterOptions.applicants.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部经办人 / 采购人 / 报销人"
                aria-label="按经办人、采购人或报销人筛选"
              />
            </div>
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
                label="查看审批归档"
              />
            </template>
          </div>
        </div>

        <template v-else>
          <div
            v-if="!compactRecords"
            class="approval-table-desktop"
          >
            <div class="approval-table-desktop__main">
              <JgLedgerTable
                scroll-mode="viewport"
                :data="pagedRows"
                row-key="id"
                size="small"
                table-width-mode="auto"
                :preferences="activeTablePreferences"
                :loading="activeLoading"
                :row-class-name="resolveTableRowClassName"
                @row-click="handleTableRowClick"
              >
                <template #toolbar-left>
                  <span class="approval-table-summary">
                    <template v-if="activeProgressCursor">已加载 {{ activeRawRows.length }} 条，底部可加载更多</template>
                    <template v-else>点击行可在右侧快览 · ↑↓ 切换</template>
                  </span>
                </template>

                <template #summary="{ row }">
                  <div class="approval-summary-cell">
                    <JgLedgerSummaryCell :text="row.summary" />
                    <div class="approval-summary-cell__tags">
                      <span>{{ row.businessTypeLabel }}</span>
                      <template
                        v-for="(tag, idx) in rowVisibleSummaryTags(row)"
                        :key="`${idx}-${tag}`"
                      >
                        <span
                          class="approval-summary-cell__sep"
                          aria-hidden="true"
                        >·</span>
                        <span :class="{ 'approval-summary-cell__tag--risk': isSummaryRiskTag(tag) }">{{ tag }}</span>
                      </template>
                    </div>
                    <div class="approval-summary-cell__meta">
                      <span v-if="shouldShowScopeInMeta(row)">{{ row.scopeDisplayText }}</span>
                      <span
                        v-if="row.businessCode && row.businessCode !== '—'"
                        class="jg-mono-code"
                        :title="row.businessCode"
                      >{{ row.businessCode }}</span>
                    </div>
                  </div>
                </template>

                <template #parties="{ row }">
                  <JgPartyPair
                    :payer-name="row.payerName"
                    :payee-name="row.payeeName"
                    :payer-label="row.payerLabel"
                    :payee-label="row.payeeLabel"
                    :allow-single-side="isSingleSideApprovalBusinessType(row.businessType)"
                    layout="stack"
                  />
                </template>

                <template #amountText="{ row }">
                  <JgAmount
                    :value="normalizeApprovalAmount(row.amountText)"
                    hide-symbol
                  />
                </template>

                <template #currentNode="{ row }">
                  <div class="approval-cell-stack">
                    <JgPendingHandlerCell
                      :names="row.currentHandlerNames"
                      :mode="row.currentHandlerMode"
                      :subtitle="row.currentHandlerSubtitle"
                      :fallback="row.currentNode"
                      :current-user-name="currentUserNameForRow(row)"
                    />
                    <span
                      v-if="shouldShowParallelCompletionText(row)"
                      class="approval-cell-sub"
                    >{{ row.parallelCompletionText }}</span>
                    <span
                      v-if="row.isRejected && row.nextAction"
                      class="approval-cell-danger"
                    >{{ row.nextAction }}</span>
                  </div>
                </template>

                <template #status="{ row }">
                  <div class="approval-cell-stack">
                    <template v-if="isUpcomingRow(row)">
                      <JgStatusTag
                        variant="dot"
                        :label="upcomingQueueBadgeText(row)"
                        tone="primary"
                      />
                      <span
                        v-if="upcomingTurnSubtitle(row)"
                        class="approval-cell-sub"
                      >{{ upcomingTurnSubtitle(row) }}</span>
                    </template>
                    <template v-else>
                      <JgStatusTag
                        variant="dot"
                        :label="row.statusLabel"
                        :tone="row.statusTheme"
                      />
                      <span
                        v-if="activeView === 'allActive' && allActiveStageLabel(row)"
                        class="approval-cell-sub"
                      >{{ allActiveStageLabel(row) }}</span>
                      <span
                        v-if="activeView === 'pendingApproval' && filters.actionGroup === 'all' && row.actionGroup === 'review'"
                        class="approval-cell-sub"
                      >待复核确认</span>
                    </template>
                    <span
                      v-if="row.overdue"
                      class="approval-overdue-text"
                    >{{ row.overdueText }}</span>
                    <t-tooltip
                      v-if="activeView === 'pendingApproval' && row.latestInAppReminder"
                      :content="inAppReminderSummaryText(row.latestInAppReminder)"
                      placement="top"
                    >
                      <span
                        class="approval-reminded-text"
                        :aria-label="inAppReminderSummaryText(row.latestInAppReminder)"
                      >已催办</span>
                    </t-tooltip>
                  </div>
                </template>

                <template #businessTypeLabel="{ row }">
                  <span>{{ row.businessTypeLabel }}</span>
                </template>

                <template #projectName="{ row }">
                  <span>{{ row.projectName }}</span>
                </template>

                <template #payerName="{ row }">
                  <span>{{ row.payerName }}</span>
                </template>

                <template #payeeName="{ row }">
                  <span>{{ row.payeeName }}</span>
                </template>

                <template #handlerName="{ row }">
                  <div class="approval-cell-stack">
                    <span>{{ row.handlerName }}</span>
                    <span
                      v-if="row.proxyApplicantSubtitle"
                      class="approval-cell-sub"
                    >{{ row.proxyApplicantSubtitle }}</span>
                  </div>
                </template>

                <template #purchaserName="{ row }">
                  <span>{{ row.purchaserName || "—" }}</span>
                </template>

                <template #businessCode="{ row }">
                  <JgBusinessRecordLink
                    v-if="row.targetPath"
                    :to="resolveRowTarget(row)"
                    :new-tab="true"
                    :stop-propagation="true"
                    mono
                    size="small"
                    :label="row.businessCode"
                  />
                  <span
                    v-else
                    class="jg-mono-code"
                    :title="row.businessCode"
                  >{{ row.businessCode }}</span>
                </template>

                <template #submittedAt="{ row }">
                  <div class="approval-cell-stack">
                    <span class="approval-people-primary">{{ row.peoplePrimaryText }}</span>
                    <span
                      v-if="row.peopleSubText"
                      class="approval-cell-sub"
                    >{{ row.peopleSubText }}</span>
                    <time
                      v-if="row.submittedAt"
                      class="approval-submitted-time"
                      :datetime="row.submittedAt"
                    >{{ row.submittedAtText }}</time>
                    <span
                      v-else
                      class="approval-submitted-time"
                    >{{ row.submittedAtText }}</span>
                    <span
                      v-if="row.submittedAt && row.stayedText"
                      class="approval-cell-sub"
                    >{{ row.stayedText }}</span>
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
                      :new-tab="true"
                      :stop-propagation="true"
                      :theme="row.canHandle ? 'primary' : 'default'"
                      size="small"
                      label="查看原单"
                    />
                    <t-button
                      variant="text"
                      theme="default"
                      size="small"
                      @click.stop="openProgressDialog(row, false)"
                    >
                      查看进度
                    </t-button>
                    <t-button
                      v-if="canRemindRow(row)"
                      variant="text"
                      theme="primary"
                      size="small"
                      data-testid="approval-row-remind-btn"
                      @click.stop="openProgressDialog(row, true)"
                    >
                      催办
                    </t-button>
                    <t-button
                      v-if="canWithdrawRow(row)"
                      variant="text"
                      theme="default"
                      size="small"
                      @click.stop="openWithdrawDialog(row)"
                    >
                      撤回审批
                    </t-button>
                  </div>
                </template>
              </JgLedgerTable>
            </div>
          </div>

          <ul
            v-if="compactRecords"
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
                :code="row.businessCode && row.businessCode !== '—' ? row.businessCode : undefined"
                :subtitle="mobileApprovalSubtitle(row)"
                :status-label="isUpcomingRow(row) ? upcomingQueueBadgeText(row) : row.statusLabel"
                :status-tone="isUpcomingRow(row) ? 'primary' : row.statusTheme"
                status-variant="dot"
                :risk="row.overdue || row.isRejected"
                :amount="row.amountText && row.amountText !== '—' ? row.amountText : undefined"
                :parties="mobileApprovalParties(row)"
                :facts="mobileApprovalInlineFacts(row)"
                facts-layout="inline"
                :footer-meta="mobileApprovalFooterMeta(row)"
              >
                <template
                  v-if="row.overdue || (activeView === 'pendingApproval' && filters.actionGroup === 'all' && row.actionGroup === 'review')"
                  #tags
                >
                  <JgStatusTag
                    v-if="row.overdue"
                    variant="dot"
                    :label="row.overdueText"
                    tone="danger"
                  />
                  <JgStatusTag
                    v-else-if="activeView === 'pendingApproval' && filters.actionGroup === 'all' && row.actionGroup === 'review'"
                    variant="dot"
                    label="待复核确认"
                    tone="warning"
                  />
                </template>
                <template
                  v-if="(row.isRejected && row.nextAction) || (activeView === 'pendingApproval' && row.latestInAppReminder)"
                  #extra
                >
                  <div
                    v-if="row.isRejected && row.nextAction"
                    class="approval-mobile-rejected"
                    role="alert"
                  >
                    单据已被退回 · 下一步：{{ row.nextAction }}
                  </div>
                  <div
                    v-if="activeView === 'pendingApproval' && row.latestInAppReminder"
                    class="approval-mobile-reminder"
                    role="note"
                  >
                    {{ inAppReminderSummaryText(row.latestInAppReminder) }}
                  </div>
                </template>
                <template #actions>
                  <t-dropdown
                    v-if="row.targetPath && mobileSecondaryActionOptions(row).length > 1"
                    :options="mobileSecondaryActionOptions(row)"
                    trigger="click"
                    @click="handleMobileCardSecondaryAction(row, $event)"
                  >
                    <t-button
                      variant="text"
                      theme="default"
                      size="small"
                    >
                      更多
                    </t-button>
                  </t-dropdown>
                  <t-button
                    v-else-if="row.targetPath"
                    variant="text"
                    theme="default"
                    size="small"
                    @click="openProgressDialog(row, false)"
                  >
                    进度
                  </t-button>
                  <JgBusinessRecordLink
                    v-if="row.targetPath"
                    :to="resolveRowTarget(row)"
                    :new-tab="false"
                    appearance="mobile-primary"
                    :theme="row.canHandle ? 'primary' : 'default'"
                    size="small"
                    label="查看原单"
                  />
                  <t-button
                    v-else
                    variant="outline"
                    theme="primary"
                    size="small"
                    @click="openProgressDialog(row, canRemindRow(row))"
                  >
                    {{ canRemindRow(row) ? "催办 / 查看进度" : "查看进度" }}
                  </t-button>
                </template>
              </JgMobileRecordCard>
            </li>
          </ul>
        </template>
      </div>

      <template
        v-if="showPaginationFooter"
        #footer
      >
        <div class="approval-pagination">
          <div class="approval-pagination__meta">
            <span>共 {{ filteredRows.length }} 条</span>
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
            v-if="filteredRows.length > APPROVAL_CENTER_DEFAULT_PAGE_SIZE || paginationState.totalPages > 1"
            v-model:current="currentPage"
            v-model:page-size="pageSize"
            size="small"
            :total="filteredRows.length"
            :total-content="false"
            :page-size-options="APPROVAL_CENTER_PAGE_SIZE_OPTIONS"
            show-page-size
            @current-change="handlePaginationChange"
            @page-size-change="handlePaginationChange"
          />
        </div>
      </template>
      </JgLedgerCard>

      <JgApprovalPeekPane
        v-if="activePeekRow"
        :row="activePeekRow"
        :active-view="activeView"
        :current-user-name="currentUserNameForRow(activePeekRow)"
        :can-withdraw="canWithdrawRow(activePeekRow)"
        :resolve-target="resolveRowTarget"
        @close="closePeekPane"
        @open-progress="handlePeekOpenProgress"
        @withdraw="openWithdrawDialog"
      />
    </div>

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
              <JgStatusTag
                variant="dot"
                :label="progressDialogRow.statusLabel"
                :tone="progressDialogRow.statusTheme"
              />
              <span class="approval-progress-dialog__type">{{ progressDialogRow.businessTypeLabel }}</span>
              <span class="jg-mono-code">{{ progressDialogRow.businessCode }}</span>
            </div>
            <JgBusinessRecordLink
              v-if="progressDialogRow.targetPath"
              :to="resolveRowTarget(progressDialogRow)"
              :new-tab="!compactRecords"
              appearance="button-outline"
              size="small"
              label="查看原单"
            />
          </div>
          <p class="approval-progress-dialog__matter">
            {{ progressDialogRow.summary }}
          </p>
          <div
            v-if="rowVisibleSummaryTags(progressDialogRow).length"
            class="approval-summary-cell__tags"
          >
            <template
              v-for="(tag, idx) in rowVisibleSummaryTags(progressDialogRow)"
              :key="`${idx}-${tag}`"
            >
              <span
                v-if="idx > 0"
                class="approval-summary-cell__sep"
                aria-hidden="true"
              >·</span>
              <span :class="{ 'approval-summary-cell__tag--risk': isSummaryRiskTag(tag) }">{{ tag }}</span>
            </template>
          </div>
          <dl class="approval-progress-dialog__facts">
            <div>
              <dt>{{ progressDialogRow.projectName !== "—" ? "项目" : "业务归属" }}</dt>
              <dd>{{ progressDialogRow.scopeDisplayText }}</dd>
            </div>
            <div>
              <dt>{{ progressDialogRow.payerLabel }}</dt>
              <dd>{{ progressDialogRow.payerName }}</dd>
            </div>
            <div>
              <dt>{{ progressDialogRow.payeeLabel }}</dt>
              <dd>{{ progressDialogRow.payeeName }}</dd>
            </div>
            <div>
              <dt>经办人</dt>
              <dd>
                {{ progressDialogRow.peoplePrimaryText }}
                <span
                  v-if="progressDialogRow.peopleSubText"
                  class="approval-cell-sub"
                >（{{ progressDialogRow.peopleSubText }}）</span>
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
                  :current-user-name="auth.user?.name"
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
          :viewer="Boolean(progressDialogRow.viewerOnly)"
          :auto-open-remind="progressDialogFocusRemind"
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import type { DropdownOption, TableSort } from "tdesign-vue-next";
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
  type WorkItemReadModel,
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
import JgAmount from "../../components/JgAmount.vue";
import JgApprovalPeekPane from "../../components/JgApprovalPeekPane.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { isSingleSideApprovalBusinessType } from "../../lib/approval-party-labels";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastSuccess } from "../../lib/feedback-toast";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import {
  JgLedgerSummaryCell,
  type JgLedgerTablePreferencesBinding
} from "../../components/jg-ledger-table.config";
import JgPageHeader from "../../components/JgPageHeader.vue";
import {
  isEligibleForContinuousApproval
} from "../../lib/approval-queue";
import {
  createReturnFocusRefreshController,
  openRouteInNewTab,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import { shouldIgnoreListKeyboardEvent } from "../../lib/use-list-keyboard-nav";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useUrlTableQuery } from "../../lib/use-url-table-query";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { useWorkItemsStore } from "../../stores/work-items.store";
import { broadcastWorkItemsMutated, installWorkItemsSync } from "../../app/work-item-sync";
import {
  APPROVAL_CENTER_COLUMNS,
  APPROVAL_CENTER_DEFAULT_PAGE_SIZE,
  APPROVAL_CENTER_PAGE_SIZE_OPTIONS,
  allActiveStageLabel,
  approvalActionGroupFilterOptions,
  approvalAllActiveStageFilterOptions,
  approvalCenterRowFilterOptions,
  approvalCenterTabCount,
  approvalCenterTabs,
  approvalProgressToApprovalCenterRow,
  countApprovalActionGroups,
  defaultApprovalCenterSort,
  emptyApprovalCenterFilters,
  enrichStartedByMeRowsWithWithdraw,
  filterAndSortApprovalCenterRows,
  hasUnresolvedStartedByMeWithdrawRows,
  isSummaryRiskTag,
  normalizeApprovalAmount,
  normalizeApprovalCenterTabKey,
  paginateApprovalItems,
  readApprovalCenterQuery,
  resolveApprovalProgressDrawerTarget,
  resolveNextApprovalCenterTabSort,
  resolveVisibleSummaryTags,
  shouldShowParallelCompletionText,
  upcomingQueueBadgeText,
  upcomingTurnSubtitle,
  workItemToApprovalCenterRow,
  type ApprovalActionGroupFilter,
  type ApprovalAllActiveStageFilter,
  type ApprovalCenterFilters,
  type ApprovalCenterRow,
  type ApprovalCenterTabKey
} from "./approval-center-view";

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
const continuousApproval = useContinuousApprovalStore();

const reviewId = computed(() =>
  typeof route.query.review === "string" && route.query.review ? route.query.review : undefined
);
const focusedReview = computed(
  () => Boolean(reviewId.value) && !reviewId.value?.startsWith("independent:")
);

const workItemsLoading = ref(false);
const workItemsError = ref("");
const workItems = ref<WorkItemsReadModel | null>(null);

const allActiveFeed = ref<ProgressFeedState>({
  items: [],
  nextCursor: null,
  loading: false,
  loaded: false,
  error: ""
});

const MAX_STARTED_ENRICH_PAGES = 20;
let allActiveGeneration = 0;
let allActiveController: AbortController | null = null;
let startedEnrichPagesFetched = 0;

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
    if (value && syncedApprovalProjectId.value) {
      syncedApprovalProjectId.value = "";
    }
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
const syncedAllActiveStage = computed<ApprovalAllActiveStageFilter>({
  get: () => filters.value.allActiveStage ?? "all",
  set: (value: ApprovalAllActiveStageFilter) => {
    filters.value = { ...filters.value, allActiveStage: value };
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
const peekRowId = ref(readSingleRouteQuery(route.query, "peek"));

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
      parse: normalizeApprovalCenterTabKey,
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
    },
    stage: {
      type: "enum",
      state: syncedAllActiveStage,
      allowed: approvalAllActiveStageFilterOptions.map((option) => option.value),
      defaultValue: "all",
      parse: (raw: string): ApprovalAllActiveStageFilter =>
        raw === "approved_by_me"
          ? "approved_by_me"
          : raw === "viewer" || raw === "viewer_only"
            ? "viewer"
            : "all",
      debounceMs: 0
    },
    peek: { type: "string", state: peekRowId, debounceMs: 0 }
  }
});

// 桌面首屏 7 列回归业务标的：事由与归属(252) → 交易双方(224) → 金额（元）(114) → 经办与提交(148) → 当前待办人(122) → 状态 / 进度(144) → 操作(164)（总宽 1168px <= 1183px/1198px，1440/1280 均 0px 横向滚动）；其余原子列（含采购人）保留在列设置供按需勾选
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
  summary: { label: "事由与归属", defaultWidth: 252, minWidth: 204, defaultVisible: true },
  parties: { label: "交易双方", defaultWidth: 224, minWidth: 188, defaultVisible: true },
  amountText: { label: "金额（元）", defaultWidth: 114, minWidth: 100, defaultVisible: true },
  submittedAt: { label: "经办与提交", defaultWidth: 148, minWidth: 140, defaultVisible: true },
  currentNode: { label: "当前待办人", defaultWidth: 122, minWidth: 108, defaultVisible: true },
  status: { label: "状态 / 进度", defaultWidth: 144, minWidth: 136, defaultVisible: true },
  projectName: { defaultVisible: false, defaultWidth: 180, minWidth: 140 },
  payerName: { defaultVisible: false, defaultWidth: 164, minWidth: 132 },
  payeeName: { defaultVisible: false, defaultWidth: 164, minWidth: 132 },
  handlerName: { defaultVisible: false, defaultWidth: 116, minWidth: 96 },
  purchaserName: { defaultVisible: false, defaultWidth: 120, minWidth: 96 },
  businessCode: { label: "单号", defaultVisible: false, defaultWidth: 156, minWidth: 132 },
  businessTypeLabel: { defaultVisible: false, defaultWidth: 112, minWidth: 96 },
  applicantName: { defaultVisible: false },
  updatedAt: { defaultVisible: false },
  operation: { defaultWidth: 164, minWidth: 156 }
};
const APPROVAL_CENTER_FIRST_SCREEN_ORDER = [
  "summary",
  "parties",
  "amountText",
  "submittedAt",
  "currentNode",
  "status",
  "projectName",
  "payerName",
  "payeeName",
  "handlerName",
  "purchaserName",
  "businessCode",
  "businessTypeLabel",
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
  schemaVersion: 6,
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

const SPLIT_PEEK_PRIMARY_COLUMN_KEYS = new Set(["summary", "amountText", "status"]);

const splitAwareResolvedColumns = computed(() => {
  const cols = tablePrefs.resolvedColumns.value;
  if (!activePeekRow.value) {
    return cols;
  }
  const compactCols = cols
    .filter((col) => SPLIT_PEEK_PRIMARY_COLUMN_KEYS.has(String(col.colKey)))
    .map((col) => {
      const key = String(col.colKey);
      const next = { ...col };
      delete next.fixed;
      if (key === "summary") {
        next.width = undefined;
        next.minWidth = 220;
      } else if (key === "amountText") {
        next.width = 118;
      } else if (key === "status") {
        next.width = 156;
      }
      return next;
    });
  return compactCols.length > 0 ? compactCols : cols;
});

const activeTablePreferences: JgLedgerTablePreferencesBinding<ApprovalCenterRow> = {
  resolvedColumns: splitAwareResolvedColumns,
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
  () =>
    activeView.value === "pendingApproval" ||
    activeView.value === "upcomingApproval" ||
    activeView.value === "startedByMe"
);
const activeTab = computed(
  () => approvalCenterTabs.find((tab) => tab.key === activeView.value) ?? approvalCenterTabs[0]
);

const rawStartedByMeRows = computed<ApprovalCenterRow[]>(() =>
  (workItems.value?.approvalCenter?.startedByMe ?? []).map(workItemToApprovalCenterRow)
);

const activeRawRows = computed<ApprovalCenterRow[]>(() => {
  if (activeView.value === "pendingApproval") {
    return (workItems.value?.approvalCenter?.pendingApproval ?? []).map(workItemToApprovalCenterRow);
  }
  if (activeView.value === "upcomingApproval") {
    return (workItems.value?.approvalCenter?.upcomingApproval ?? []).map((entry) => ({
      ...workItemToApprovalCenterRow(entry),
      myQueueStage: "upcoming_me",
      canHandle: false
    }));
  }
  if (activeView.value === "startedByMe") {
    return enrichStartedByMeRowsWithWithdraw(
      rawStartedByMeRows.value,
      allActiveFeed.value.items
    );
  }
  return allActiveFeed.value.items.map(approvalProgressToApprovalCenterRow);
});

const activeLoading = computed(() =>
  isWorkItemView.value ? workItemsLoading.value : allActiveFeed.value.loading
);

const activeErrorMessage = computed(() =>
  isWorkItemView.value ? workItemsError.value : allActiveFeed.value.error
);

const activeProgressCursor = computed(() =>
  activeView.value === "allActive" ? allActiveFeed.value.nextCursor : null
);

const pendingActionGroupCounts = computed(() =>
  countApprovalActionGroups(workItems.value?.approvalCenter?.pendingApproval ?? [])
);

const pendingApprovalTotal = computed(
  () => approvalCenterTabCount(workItems.value, "pendingApproval") ?? 0
);
const showContinuousApprovalControls = computed(
  () => activeView.value === "pendingApproval" && actionablePendingRows.value.length > 0
);
const activeOverdueCount = computed(
  () => activeRawRows.value.filter((row) => row.overdue).length
);
const showAllActiveStageChips = computed(() => activeView.value === "allActive");
const showOverdueQuickChip = computed(
  () => activeView.value === "allActive" || activeOverdueCount.value > 0 || filters.value.overdueOnly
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
    showAllActiveStageChips.value ||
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
  projectId: syncedApprovalProjectId.value.trim(),
  actionGroup: activeView.value === "pendingApproval" ? filters.value.actionGroup : "all",
  allActiveStage: activeView.value === "allActive" ? (filters.value.allActiveStage ?? "all") : "all",
  overdueOnly: filters.value.overdueOnly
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
const showPaginationFooter = computed(
  () =>
    paginationState.value.totalPages > 1 ||
    filteredRows.value.length > APPROVAL_CENTER_DEFAULT_PAGE_SIZE ||
    Boolean(activeProgressCursor.value)
);

const activeDataLoaded = computed(() => {
  if (isWorkItemView.value) {
    return Boolean(workItems.value) && !workItemsLoading.value;
  }
  return allActiveFeed.value.loaded && !allActiveFeed.value.loading;
});

function isUpcomingRow(row: ApprovalCenterRow): boolean {
  return activeView.value === "upcomingApproval" || row.myQueueStage === "upcoming_me";
}

const activePeekRow = computed<ApprovalCenterRow | null>(() => {
  if (compactRecords.value || !peekRowId.value) return null;
  return pagedRows.value.find((row) => row.id === peekRowId.value) ?? null;
});

function handleActiveTabChange(value: string) {
  activeView.value = value as ApprovalCenterTabKey;
  peekRowId.value = "";
}

function handlePaginationChange() {
  peekRowId.value = "";
}

function currentUserNameForRow(row: ApprovalCenterRow): string | undefined {
  return row.canHandle || activeView.value === "pendingApproval" ? auth.user?.name : undefined;
}

watch([filteredRows, activeDataLoaded, peekRowId], ([rows, loaded, targetPeekId]) => {
  if (!loaded || !targetPeekId) return;
  const matchIdx = rows.findIndex((row) => row.id === targetPeekId);
  if (matchIdx < 0) {
    peekRowId.value = "";
    return;
  }
  const targetPage = Math.floor(matchIdx / pageSize.value) + 1;
  if (currentPage.value !== targetPage) {
    currentPage.value = targetPage;
  }
});

const INTERACTIVE_ROW_CLICK_SELECTOR =
  "a, button, input, select, textarea, label, [role='button'], [role='link'], .t-button, .t-link, .t-checkbox, .t-table__expand-box, .jg-copy-text__trigger, .jg-ledger-summary-cell__toggle";

function handleTableRowClick(context: unknown) {
  if (!context || typeof context !== "object") return;
  const { row, e } = context as { row?: ApprovalCenterRow; e?: MouseEvent };
  if (!row) return;
  if (e?.defaultPrevented || e?.metaKey || e?.ctrlKey || e?.shiftKey || e?.altKey) return;
  const selectedText = typeof window !== "undefined" ? window.getSelection?.()?.toString().trim() : "";
  if (selectedText) return;
  const target = e?.target;
  if (target && typeof (target as HTMLElement).closest === "function") {
    if ((target as HTMLElement).closest(INTERACTIVE_ROW_CLICK_SELECTOR)) {
      return;
    }
  }
  peekRowId.value = row.id;
}

function resolveTableRowClassName(context: { row: ApprovalCenterRow }) {
  return activePeekRow.value?.id === context.row.id ? "approval-row--peek-active" : "";
}

function closePeekPane() {
  peekRowId.value = "";
}

function hasVisibleModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  const dialogs = document.querySelectorAll<HTMLElement>(".t-dialog__ctx .t-dialog");
  for (const dialog of dialogs) {
    if (dialog.offsetParent !== null || window.getComputedStyle(dialog).display !== "none") {
      return true;
    }
  }
  return false;
}

function scrollActivePeekRowIntoView() {
  void nextTick(() => {
    if (typeof document === "undefined") return;
    document
      .querySelector<HTMLElement>(".approval-table-desktop tbody tr.approval-row--peek-active")
      ?.scrollIntoView?.({ block: "nearest" });
  });
}

function handlePeekKeydown(event: KeyboardEvent) {
  if (
    compactRecords.value ||
    focusedReview.value ||
    progressDialogRow.value ||
    withdrawDialogRow.value ||
    hasVisibleModalDialog() ||
    !pagedRows.value.length
  ) {
    return;
  }
  if (shouldIgnoreListKeyboardEvent(event)) return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const currentIndex = pagedRows.value.findIndex((row) => row.id === activePeekRow.value?.id);
    const nextIndex =
      event.key === "ArrowDown"
        ? currentIndex < 0
          ? 0
          : Math.min(pagedRows.value.length - 1, currentIndex + 1)
        : currentIndex < 0
          ? pagedRows.value.length - 1
          : Math.max(0, currentIndex - 1);
    const nextRow = pagedRows.value[nextIndex];
    if (nextRow) {
      event.preventDefault();
      peekRowId.value = nextRow.id;
      scrollActivePeekRowIntoView();
    }
    return;
  }

  if ((event.key === "o" || event.key === "O") && !event.repeat && activePeekRow.value) {
    const target = resolveRowTarget(activePeekRow.value);
    if (target) {
      event.preventDefault();
      openRouteInNewTab(router, target);
    }
    return;
  }

  if (event.key === "Escape" && activePeekRow.value) {
    event.preventDefault();
    closePeekPane();
  }
}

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
    ? filteredRows.value.filter(
        (row) => Boolean(row.workItem) && isEligibleForContinuousApproval(row.workItem)
      )
    : []
);

const continuousApprovalButtonLabel = computed(() =>
  hasAnyFilter.value
    ? `开始连续审批（当前筛选 ${actionablePendingRows.value.length} 条）`
    : `开始连续审批（${actionablePendingRows.value.length}）`
);

const continuousApprovalFilterSummary = computed(() => {
  if (!hasAnyFilter.value) return "";
  const parts = activeFilterChips.value.map((chip) => `${chip.label}：${chip.valueLabel}`);
  return parts.length ? `当前筛选（${parts.join(" · ")}）` : "当前筛选";
});

function resolveRowTarget(row: ApprovalCenterRow) {
  return row.targetPath ?? "";
}

function startContinuousApproval() {
  const items = actionablePendingRows.value
    .map((row) => row.workItem)
    .filter((item): item is WorkItemReadModel => Boolean(item));
  const userId = auth.user?.id;
  if (!items.length || !userId) return;
  void continuousApproval.startBatch({
    items,
    userId,
    filterSummary: continuousApprovalFilterSummary.value,
    router
  });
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
        filters.value.overdueOnly,
        activeView.value === "pendingApproval" && filters.value.actionGroup !== "all",
        activeView.value === "allActive" && (filters.value.allActiveStage ?? "all") !== "all"
      ]
    : [filters.value.applicantName];
  return fields.filter(Boolean).length;
});

const activeFilterCount = computed(() => [
  syncedApprovalProjectId.value.trim(),
  filters.value.projectName,
  filters.value.businessType,
  filters.value.status,
  filters.value.applicantName,
  filters.value.overdueOnly,
  activeView.value === "pendingApproval" && filters.value.actionGroup !== "all",
  activeView.value === "allActive" && (filters.value.allActiveStage ?? "all") !== "all"
].filter(Boolean).length);

const hasAnyFilter = computed(() => Boolean(filters.value.keyword.trim() || activeFilterCount.value));

function inAppReminderSummaryText(
  reminder: NonNullable<ApprovalCenterRow["latestInAppReminder"]>
): string {
  const timeText = formatBeijingDateTime(reminder.remindedAt);
  const head = `${reminder.actorName}于 ${timeText} 催办`;
  return reminder.note ? `${head}：${reminder.note}` : head;
}

function rowVisibleSummaryTags(row: ApprovalCenterRow): string[] {
  return resolveVisibleSummaryTags(row.summaryTags, row.businessTypeLabel, 4);
}

function shouldShowScopeInMeta(row: ApprovalCenterRow): boolean {
  if (row.projectName && row.projectName !== "—") return true;
  if (!row.scopeDisplayText) return false;
  return !rowVisibleSummaryTags(row).includes(row.scopeDisplayText);
}

function mobileApprovalSubtitle(row: ApprovalCenterRow): string {
  return [
    row.scopeDisplayText && row.scopeDisplayText !== "—" ? row.scopeDisplayText : "",
    row.businessTypeLabel
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileApprovalParties(row: ApprovalCenterRow): JgMobileRecordParties | null {
  const hasAnyParty =
    (Boolean(row.payerName) && row.payerName !== "—") ||
    (Boolean(row.payeeName) && row.payeeName !== "—");
  if (!hasAnyParty) return null;
  return {
    payerName: row.payerName,
    payeeName: row.payeeName,
    payerLabel: row.payerLabel,
    payeeLabel: row.payeeLabel,
    allowSingleSide: isSingleSideApprovalBusinessType(row.businessType)
  };
}

function mobileApprovalInlineFacts(row: ApprovalCenterRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  const handlerNames = (row.currentHandlerNames ?? []).map((n) => n.trim()).filter(Boolean);
  const handlerSummary = handlerNames.length > 0 ? handlerNames.join("、") : row.currentNode;
  if (activeView.value !== "pendingApproval" && handlerSummary && handlerSummary !== "—") {
    facts.push({ key: "handler", label: "当前待办", value: handlerSummary });
  }
  if (isUpcomingRow(row) && row.myUpcomingNodeName) {
    facts.push({ key: "upcomingTurn", label: "轮到你", value: row.myUpcomingNodeName });
  }
  if (activeView.value === "allActive" && allActiveStageLabel(row)) {
    facts.push({ key: "stage", label: "状态归属", value: allActiveStageLabel(row) });
  }
  if (shouldShowParallelCompletionText(row) && row.parallelCompletionText) {
    facts.push({ key: "parallel", label: "", value: row.parallelCompletionText });
  }
  return facts;
}

function mobileApprovalFooterMeta(row: ApprovalCenterRow): string {
  return [
    row.peoplePrimaryText && row.peoplePrimaryText !== "—" ? row.peoplePrimaryText : "",
    row.submittedAtText && row.submittedAtText !== "—" ? row.submittedAtText : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileSecondaryActionOptions(row: ApprovalCenterRow): Array<{ content: string; value: string }> {
  const options: Array<{ content: string; value: string }> = [{ content: "查看进度", value: "progress" }];
  if (canRemindRow(row)) {
    options.push({ content: "催办", value: "remind" });
  }
  if (canWithdrawRow(row)) {
    options.push({ content: "撤回审批", value: "withdraw" });
  }
  return options;
}

function handleMobileCardSecondaryAction(row: ApprovalCenterRow, option: DropdownOption) {
  const action = String(option.value ?? "");
  if (action === "progress") {
    openProgressDialog(row, false);
  } else if (action === "remind") {
    openProgressDialog(row, true);
  } else if (action === "withdraw") {
    openWithdrawDialog(row);
  }
}

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (activeView.value === "pendingApproval" && filters.value.actionGroup !== "all") {
    const label =
      approvalActionGroupFilterOptions.find((item) => item.value === filters.value.actionGroup)?.label ??
      sanitizeLedgerDisplayText(filters.value.actionGroup, "已选类型");
    chips.push({ key: "actionGroup", label: "类型", valueLabel: label });
  }
  if (activeView.value === "allActive" && (filters.value.allActiveStage ?? "all") !== "all") {
    const stageVal = filters.value.allActiveStage ?? "all";
    const label =
      approvalAllActiveStageFilterOptions.find((item) => item.value === stageVal)?.label ??
      sanitizeLedgerDisplayText(stageVal, "已选阶段");
    chips.push({ key: "allActiveStage", label: "流程范围", valueLabel: label });
  }
  if (filters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: filters.value.keyword.trim() });
  }
  if (syncedApprovalProjectId.value.trim() && !filters.value.projectName) {
    const matchedRow = activeRawRows.value.find(
      (row) => row.projectId === syncedApprovalProjectId.value.trim()
    );
    chips.push({
      key: "projectId",
      label: "项目",
      valueLabel:
        matchedRow?.projectName && matchedRow.projectName !== "—"
          ? matchedRow.projectName
          : "已选项目"
    });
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
  if (filters.value.overdueOnly) {
    chips.push({ key: "overdueOnly", label: "时效", valueLabel: "只看逾期" });
  }
  return chips;
});

function removeFilterChip(key: string) {
  if (key === "actionGroup") filters.value = { ...filters.value, actionGroup: "all" };
  else if (key === "allActiveStage") filters.value = { ...filters.value, allActiveStage: "all" };
  else if (key === "keyword") filters.value = { ...filters.value, keyword: "" };
  else if (key === "projectId") syncedApprovalProjectId.value = "";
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

function applyAllActiveStagePreset(stage: ApprovalAllActiveStageFilter) {
  const nextStage: ApprovalAllActiveStageFilter =
    stage !== "all" && filters.value.allActiveStage === stage ? "all" : stage;
  approvalUrlQuery.applyPreset(() => {
    filters.value = { ...filters.value, allActiveStage: nextStage };
  });
}

function resetFilters() {
  approvalUrlQuery.resetFilters(
    () => {
      filters.value = { ...emptyApprovalCenterFilters };
      syncedApprovalProjectId.value = "";
      peekRowId.value = "";
    },
    { preserveKeys: ["view"] }
  );
}

const progressDialogRow = ref<ApprovalCenterRow | null>(null);
const progressDialogFocusRemind = ref(false);
const progressDialogTarget = computed(() =>
  resolveApprovalProgressDrawerTarget(progressDialogRow.value)
);
const progressDialogTitle = computed(() => {
  const row = progressDialogRow.value;
  if (!row) return "审批进度";
  return progressDialogFocusRemind.value
    ? `${row.businessTypeLabel} · 审批进度与催办`
    : `${row.businessTypeLabel} · 审批进度`;
});

function openProgressDialog(row: ApprovalCenterRow, focusRemind = false) {
  progressDialogFocusRemind.value = focusRemind;
  progressDialogRow.value = row;
}

function handlePeekOpenProgress(row: ApprovalCenterRow) {
  openProgressDialog(row, isUpcomingRow(row) && canRemindRow(row));
}

function closeProgressDialog() {
  progressDialogRow.value = null;
  progressDialogFocusRemind.value = false;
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

function canRemindRow(row: ApprovalCenterRow): boolean {
  if (!resolveApprovalProgressDrawerTarget(row).hasTarget) return false;
  if (activeView.value === "upcomingApproval") {
    return row.canRemind !== false;
  }
  if (activeView.value === "allActive") {
    return row.canRemind === true;
  }
  return false;
}

function canWithdrawRow(row: ApprovalCenterRow): boolean {
  return (
    (activeView.value === "startedByMe" || activeView.value === "allActive") &&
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
      loadAllActiveFeed(false)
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

async function loadAllActiveFeed(more = false) {
  const current = allActiveFeed.value;
  if (current.loading && more) return;
  const own = ++allActiveGeneration;
  allActiveController?.abort();
  const request = new AbortController();
  allActiveController = request;
  startedEnrichPagesFetched = more ? startedEnrichPagesFetched + 1 : 1;

  allActiveFeed.value = { ...current, loading: true, error: "" };

  try {
    let scanCursor = more ? current.nextCursor ?? undefined : undefined;
    const visited = new Set<string>();
    for (;;) {
      if (scanCursor) visited.add(scanCursor);
      const result = await fetchRelatedApprovals(
        scanCursor ? { cursor: scanCursor, view: "all_active" } : { view: "all_active" },
        request.signal
      );
      if (own !== allActiveGeneration) return;
      if (result.nextCursor && visited.has(result.nextCursor)) {
        throw new Error("审批列表翻页异常，请刷新后重试");
      }
      if (result.items.length || !result.nextCursor) {
        const prevItems = more ? allActiveFeed.value.items : [];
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
        allActiveFeed.value = {
          items: mergedItems,
          nextCursor: result.nextCursor,
          loading: false,
          loaded: true,
          error: ""
        };
        return;
      }
      scanCursor = result.nextCursor;
    }
  } catch (cause) {
    if (own === allActiveGeneration && !request.signal.aborted) {
      allActiveFeed.value = {
        ...allActiveFeed.value,
        loading: false,
        error: formatUnknownApiError(cause, "读取全部在途审批失败")
      };
    }
  } finally {
    if (own === allActiveGeneration) {
      allActiveController = null;
      if (allActiveFeed.value.loading) {
        allActiveFeed.value = { ...allActiveFeed.value, loading: false };
      }
    }
  }
}

function loadMoreProgress() {
  if (activeView.value !== "allActive") return;
  void loadAllActiveFeed(true);
}

function reloadActiveView() {
  if (isWorkItemView.value) {
    void loadWorkItems(true);
    if (activeView.value === "startedByMe") {
      void loadAllActiveFeed(false);
    }
    return;
  }
  void loadAllActiveFeed(false);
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
      (view === "startedByMe" || view === "allActive") &&
      !allActiveFeed.value.loaded &&
      !allActiveFeed.value.loading
    ) {
      void loadAllActiveFeed(false);
    }
  },
  { immediate: true }
);

watch(
  [
    focusedReview,
    activeView,
    rawStartedByMeRows,
    () => allActiveFeed.value.loaded,
    () => allActiveFeed.value.loading,
    () => allActiveFeed.value.error,
    () => allActiveFeed.value.nextCursor,
    () => allActiveFeed.value.items.length
  ],
  ([focused, view, startedRows, loaded, loading, feedError, nextCursor]) => {
    if (focused || view !== "startedByMe") return;
    if (!loaded || loading || Boolean(feedError) || !nextCursor) return;
    if (startedEnrichPagesFetched >= MAX_STARTED_ENRICH_PAGES) return;
    if (!hasUnresolvedStartedByMeWithdrawRows(startedRows, allActiveFeed.value.items)) {
      return;
    }
    void loadAllActiveFeed(true);
  }
);

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", handlePeekKeydown);
  }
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
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", handlePeekKeydown);
  }
  returnFocusRefresh?.dispose();
  returnFocusRefresh = null;
  stopWorkItemsSync?.();
  stopWorkItemsSync = null;
  allActiveGeneration += 1;
  allActiveController?.abort();
  allActiveController = null;
});
</script>

<style scoped>
.approval-center-page,
.approval-progress-dialog {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.approval-filter-select {
  flex: 0 1 176px;
  min-width: 148px;
}

.approval-advanced-field,
.empty-panel,
.approval-summary-cell,
.approval-cell-stack,
.approval-progress-dialog__facts > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.approval-advanced-field {
  grid-template-columns: minmax(0, 1fr);
  min-width: 168px;
}

.approval-cell-stack {
  justify-items: start;
}

.approval-advanced-field__label,
.empty-panel h2 {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-medium);
}

.approval-advanced-field__label,
.filter-count,
.approval-table-summary,
.approval-progress-dialog__type,
.approval-pagination__meta,
.approval-progress-dialog__empty,
.approval-mobile-handler,
.approval-progress-dialog__facts {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.empty-panel h2,
.empty-panel p,
.approval-progress-dialog__matter,
.approval-progress-dialog__facts,
.approval-progress-dialog__facts dd {
  margin: 0;
}

.continuous-approval-controls,
.approval-pagination__meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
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
  justify-items: center;
}

.empty-panel h2 {
  font-size: var(--jg-font-size-body);
}

.empty-panel p,
.approval-cell-sub,
.approval-mobile-handler__label,
.approval-progress-dialog__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.approval-cell-sub {
  line-height: var(--jg-line-height-body);
}

.empty-panel__actions,
.approval-progress-dialog__head,
.approval-progress-dialog__badges,
.approval-pagination,
.approval-mobile-handler {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.empty-panel__actions {
  justify-content: center;
  margin-top: var(--jg-space-xs);
}

.approval-workbench-split,
.approval-table-desktop {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.approval-workbench-split--open {
  gap: var(--jg-space-lg);
}

.approval-table-desktop__main,
.approval-mobile-card-item {
  min-width: 0;
}

.approval-table-desktop :deep(.t-table tbody > tr) { cursor: pointer; }
.approval-table-desktop :deep(.t-table tbody > tr.approval-row--peek-active > td) { background: var(--jg-color-bg-brand-soft); }
.approval-table-desktop :deep(.t-table tbody > tr.approval-row--peek-active > td:first-child) { border-left: var(--jg-border-width-accent) solid var(--jg-color-focus-outline); }

.approval-summary-cell__tags,
.approval-summary-cell__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-xs);
  row-gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.approval-summary-cell__tags { color: var(--jg-color-text-secondary); }
.approval-summary-cell__meta { column-gap: var(--jg-space-sm); color: var(--jg-color-text-tertiary); }
.approval-summary-cell__sep { color: var(--jg-color-text-tertiary); }
.approval-summary-cell__tag--risk { color: var(--jg-status-warning-ink); font-weight: var(--jg-font-weight-medium); }
.approval-people-primary { color: var(--jg-color-text-primary); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-compact); }
.approval-submitted-time { white-space: nowrap; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); font-variant-numeric: tabular-nums; line-height: var(--jg-line-height-compact); }

.approval-cell-danger,
.approval-overdue-text,
.approval-reminded-text {
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.approval-cell-danger,
.approval-overdue-text {
  color: var(--jg-color-danger);
}

.approval-overdue-text {
  font-weight: var(--jg-font-weight-medium);
  white-space: nowrap;
}

.approval-reminded-text {
  color: var(--jg-status-warning-ink);
  white-space: nowrap;
  cursor: help;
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

.approval-mobile-rejected,
.approval-mobile-reminder {
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.approval-mobile-rejected {
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
}

.approval-mobile-reminder {
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
}

.approval-mobile-handler {
  gap: var(--jg-space-xs);
}

.approval-pagination {
  width: 100%;
  justify-content: space-between;
}

.approval-progress-dialog {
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
  justify-content: space-between;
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
}

.approval-progress-dialog__facts dd {
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.approval-progress-dialog__empty {
  padding: var(--jg-space-lg);
  text-align: center;
}

@container jg-page (width >= 1120px) {
  .approval-workbench-split--open {
    grid-template-columns: minmax(0, 1fr) clamp(var(--jg-layout-review-pane-min), 32vw, var(--jg-layout-review-pane-max));
    align-items: start;
  }
}

@container jg-page (width >= 680px) {
  .approval-mobile-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .approval-filter-select { flex: 1 1 100%; min-width: 0; }
  .approval-mobile-cards { padding: var(--jg-space-sm); }
  .continuous-approval-controls :deep(.t-button) { min-height: 44px; }
}

@media (max-width: 767px) {
  .approval-filter-select { flex: 1 1 100%; min-width: 0; }
  .approval-mobile-cards { padding: var(--jg-space-sm); }
  .continuous-approval-controls :deep(.t-button) { min-height: 44px; }
}
</style>
