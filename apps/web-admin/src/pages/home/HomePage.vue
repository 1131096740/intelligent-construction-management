<template>
  <section ref="pageRef" class="home-page jg-responsive-workspace">
    <JgPageHeader title="首页" />

    <HomeRoleOverview
      :class="{ 'home-desktop-overview': !roleHomeProfile.isOpsOnly }"
      :profile="roleHomeProfile"
      :user-name="auth.user?.name ?? ''"
      :queue-pills="roleQueuePills"
      :active-queue="activeQueue"
      @select-queue="selectQueueFromOverview"
    />

    <section
      v-if="workItems && !roleHomeProfile.isOpsOnly"
      class="home-mobile-hero"
      aria-label="移动端首页工作台"
      data-testid="home-mobile-hero"
    >
      <div class="home-mobile-greeting">
        <span class="home-mobile-greeting__badge">{{ roleHomeProfile.badge }}</span>
        <span
          v-if="auth.user?.name"
          class="home-mobile-greeting__name"
        >你好，{{ auth.user.name }}</span>
      </div>

      <article
        class="home-mobile-approval-card jg-surface-panel"
        :class="{ 'home-mobile-approval-card--handling-focus': mobileHeroSummary.mode === 'handling_only' }"
        data-testid="home-mobile-approval-card"
      >
        <div class="home-mobile-approval-card__head">
          <div
            class="home-mobile-approval-card__metrics"
            data-testid="home-mobile-hero-metrics"
          >
            <template v-if="mobileHeroSummary.mode === 'handling_only'">
              <div class="home-mobile-approval-card__metric">
                <span class="home-mobile-approval-card__label">待我办理</span>
                <div class="home-mobile-approval-card__count-row">
                  <strong
                    class="home-mobile-approval-card__count"
                    data-testid="home-mobile-handling-count"
                  >{{ mobileHeroSummary.handlingCount }}</strong>
                  <JgStatusTag
                    v-if="mobileHeroSummary.signedUploadCount > 0"
                    :label="`待上传双签件 ${mobileHeroSummary.signedUploadCount} 份`"
                    tone="warning"
                    size="small"
                    :dot="false"
                    data-testid="home-mobile-upload-badge"
                  />
                </div>
              </div>
              <div class="home-mobile-approval-card__metric home-mobile-approval-card__metric--secondary">
                <span class="home-mobile-approval-card__label">待我审批</span>
                <div class="home-mobile-approval-card__count-row">
                  <strong
                    class="home-mobile-approval-card__subcount"
                    data-testid="home-mobile-pending-count"
                  >{{ mobileHeroSummary.approvalCount }}</strong>
                </div>
              </div>
            </template>
            <template v-else>
              <div class="home-mobile-approval-card__metric">
                <span class="home-mobile-approval-card__label">待我审批</span>
                <div class="home-mobile-approval-card__count-row">
                  <strong
                    class="home-mobile-approval-card__count"
                    data-testid="home-mobile-pending-count"
                  >{{ mobileHeroSummary.approvalCount }}</strong>
                  <span
                    v-if="mobileOverdueCount > 0"
                    class="home-mobile-approval-card__overdue"
                    data-testid="home-mobile-overdue-badge"
                  >逾期 {{ mobileOverdueCount }} 项</span>
                </div>
              </div>
              <div
                class="home-mobile-approval-card__metric"
                :class="{ 'home-mobile-approval-card__metric--secondary': mobileHeroSummary.handlingCount === 0 }"
              >
                <span class="home-mobile-approval-card__label">待我办理</span>
                <div class="home-mobile-approval-card__count-row">
                  <strong
                    class="home-mobile-approval-card__subcount"
                    data-testid="home-mobile-handling-count"
                  >{{ mobileHeroSummary.handlingCount }}</strong>
                  <JgStatusTag
                    v-if="mobileHeroSummary.signedUploadCount > 0"
                    :label="`含 ${mobileHeroSummary.signedUploadCount} 份待传双签件`"
                    tone="warning"
                    size="small"
                    :dot="false"
                    data-testid="home-mobile-upload-badge"
                  />
                </div>
              </div>
            </template>
          </div>
          <div class="home-mobile-approval-card__actions">
            <t-button
              v-if="mobileHeroSummary.mode === 'handling_only'"
              theme="primary"
              size="small"
              class="home-mobile-approval-card__cta"
              data-testid="home-mobile-handling-btn"
              @click="handleMobileHandlingAction"
            >
              {{ mobileHeroSummary.handlingCtaLabel }}
            </t-button>
            <template v-else>
              <t-button
                theme="primary"
                size="small"
                class="home-mobile-approval-card__cta"
                data-testid="home-mobile-continuous-btn"
                @click="enterContinuousApprovalFromHome"
              >
                进入连续审批 ›
              </t-button>
              <t-button
                v-if="mobileHeroSummary.handlingCount > 0"
                variant="outline"
                size="small"
                class="home-mobile-approval-card__cta"
                data-testid="home-mobile-handling-btn"
                @click="handleMobileHandlingAction"
              >
                {{ mobileHeroSummary.handlingCtaLabel }}
              </t-button>
            </template>
          </div>
        </div>

        <ul
          v-if="mobileHeroPreviewRows.length"
          class="home-mobile-preview-list"
          aria-label="待办速览前三条"
          data-testid="home-mobile-top3-list"
        >
          <li
            v-for="row in mobileHeroPreviewRows"
            :key="row.id"
            class="home-mobile-preview-item"
          >
            <JgBusinessRecordLink
              :new-tab="false"
              :to="row.targetPath"
              appearance="block"
              class="home-mobile-preview-link"
            >
              <span class="home-mobile-preview-row">
                <span class="home-mobile-preview-main">
                  <strong class="home-mobile-preview-title">{{ row.title }}</strong>
                  <span class="home-mobile-preview-meta">
                    {{ row.businessTypeLabel }} · {{ row.projectName || row.currentNode || "待办理" }}
                  </span>
                </span>
                <span class="home-mobile-preview-side">
                  <span
                    v-if="row.amountText && row.amountText !== '—'"
                    class="home-mobile-preview-amount jg-money"
                  >{{ row.amountText }}</span>
                  <JgNavIcon
                    name="chevron-right"
                    :size="14"
                    class="home-mobile-preview-arrow"
                  />
                </span>
              </span>
            </JgBusinessRecordLink>
          </li>
        </ul>
        <p
          v-else
          class="home-mobile-preview-empty"
        >
          当前暂无待你处理的事项
        </p>
      </article>

      <div
        class="home-mobile-stats-3"
        role="group"
        aria-label="其他队列速览"
        data-testid="home-mobile-stats-3"
      >
        <t-button
          v-for="stat in mobileSecondaryStats"
          :key="stat.id"
          variant="outline"
          class="home-mobile-stat"
          :class="{
            'is-active': activeQueue === stat.id,
            'is-danger': stat.id === 'blocked' && stat.count > 0,
            'is-warning': stat.id === 'drafts' && stat.count > 0
          }"
          @click="selectQueueFromOverview(stat.id)"
        >
          <span class="home-mobile-stat__inner">
            <strong class="home-mobile-stat__value">{{ stat.count }}</strong>
            <span class="home-mobile-stat__label">{{ stat.label }}</span>
          </span>
        </t-button>
      </div>

      <nav
        v-if="mobileShortcuts.length"
        class="home-mobile-finance-grid jg-surface-panel"
        aria-label="高频业务入口"
        data-testid="home-mobile-finance-grid"
      >
        <router-link
          v-for="entry in mobileShortcuts"
          :key="entry.path"
          :to="entry.path"
          class="home-mobile-shortcut"
        >
          <span
            class="home-mobile-shortcut__icon"
            aria-hidden="true"
          >
            <JgNavIcon
              :name="entry.icon"
              :size="18"
            />
          </span>
          <span class="home-mobile-shortcut__label">{{ entry.label }}</span>
        </router-link>
      </nav>
    </section>

    <BusinessFeedback
      v-if="errorMessage && !roleHomeProfile.isOpsOnly"
      state="error"
      title="工作台读取失败"
      :description="errorMessage"
      action-label="重新加载"
      @action="loadSummary"
    />

    <BusinessFeedback
      v-if="loading && !workItems && !roleHomeProfile.isOpsOnly"
      state="loading"
      title="正在读取待办事项"
      description="系统正在按当前账号的岗位与项目权限汇总事项，请稍候。"
    />

    <JgResultState
      v-else-if="!errorMessage && !hasPermissionData && !roleHomeProfile.isOpsOnly"
      empty-title="暂无可见待办事项"
      empty-description="当前账号没有可汇总的项目业务权限，或暂未分配可见项目。"
    />

    <template v-else-if="workItems && !roleHomeProfile.isOpsOnly">
      <JgLedgerCard
        id="work-items-panel"
        :active-tab="activeQueue"
        class="work-items-panel"
        :tabs="workItemTabs"
        title="我的待办"
        :count-text="!loading && hasActiveFilters ? `筛选命中 ${filteredRows.length} 项` : ''"
        aria-label="我的待办"
        @update:active-tab="(value) => { activeQueue = value as typeof activeQueue; }"
      >
        <template #toolbar>
          <JgFilterBar
            v-model:keyword="filters.keyword"
            v-model:expanded="showAllFilters"
            filter-mode="client-all"
            embedded
            keyword-placeholder="搜索事由、项目、收款人、经办人或单号"
            keyword-aria-label="搜索待办事项"
            :active-filter-count="activeAdvancedFilterCount"
            :active-chips="activeFilterChips"
            :has-active-filters="hasActiveFilters"
            :show-reset="true"
            @reset="resetFilters"
            @remove-chip="removeFilterChip"
          >
            <template #primary>
              <div class="home-filter-select">
                <t-select
                  v-model="filters.project"
                  size="medium"
                  filterable
                  aria-label="项目"
                  :options="filterOptions.project"
                />
              </div>
              <div class="home-filter-select">
                <t-select
                  v-model="filters.businessType"
                  size="medium"
                  aria-label="业务类型"
                  :options="filterOptions.businessType"
                />
              </div>
              <div
                v-if="hasPayableItemsInActiveQueue"
                class="home-filter-select"
              >
                <t-select
                  v-model="filters.paymentPriority"
                  size="medium"
                  aria-label="按付款优先级筛选"
                  :options="paymentPriorityFilterOptions"
                />
              </div>
            </template>
            <template #advanced>
              <label class="home-advanced-field">
                <span class="jg-field-label">分组</span>
                <t-select
                  v-model="filters.group"
                  size="medium"
                  aria-label="按分组筛选"
                  :options="filterOptions.group"
                />
              </label>
              <label class="home-advanced-field">
                <span class="jg-field-label">状态</span>
                <t-select
                  v-model="filters.status"
                  size="medium"
                  aria-label="按状态筛选"
                  :options="filterOptions.status"
                />
              </label>
              <label class="home-advanced-field">
                <span class="jg-field-label">排序</span>
                <t-select
                  v-model="filters.sort"
                  size="medium"
                  aria-label="按排序方式筛选"
                  :options="sortOptions"
                />
              </label>
            </template>
          </JgFilterBar>
        </template>

        <template
          v-if="showPendingHandlingStrip || queueTruncationNotice || activeQueue === 'drafts'"
          #banners
        >
          <HomeHandlingFocusStrip
            v-if="showPendingHandlingStrip"
            :handling-count="mobileHeroSummary.handlingCount"
            :signed-upload-count="pendingSignedUploadRows.length"
            :single-signed-upload-target-path="pendingSignedUploadRows[0]?.targetPath ?? ''"
            :is-mobile="isMobile"
            :active-status-filter="filters.status"
            :active-group-filter="filters.group"
            :chips="nonApprovalHandlingChips"
            @toggle-signed-upload="toggleSignedUploadFilter"
            @toggle-group="toggleHandlingGroupFilter"
          />
          <t-alert
            v-if="queueTruncationNotice"
            class="work-items-panel__banner"
            theme="info"
            :title="queueTruncationNotice.title"
            :message="queueTruncationNotice.message"
          />
          <div
            v-if="activeQueue === 'drafts'"
            class="draft-aging-filter"
          >
            <t-checkbox v-model="showStaleDrafts">
              显示 90 天以上草稿
            </t-checkbox>
            <span>长期草稿只提示和折叠，系统不会自动删除。</span>
          </div>
        </template>

        <div
          v-if="!visibleRows.length && !loading"
          class="work-items-panel__empty"
        >
          <JgResultState
            :empty-title="emptyStateCopy.title"
            :empty-description="emptyStateCopy.description"
            :empty-actions="emptyStateCopy.actions"
          />
          <div
            v-if="hasActiveFilters"
            class="work-items-panel__empty-reset"
          >
            <t-button
              size="small"
              variant="outline"
              @click="resetFilters"
            >
              清空筛选
            </t-button>
          </div>
        </div>

        <div
          v-else-if="isCompact"
          class="home-item-cards"
          :class="{ 'home-item-cards--single': visibleRows.length === 1 }"
          :aria-busy="loading"
        >
          <JgMobileRecordCard
            v-for="row in visibleRows"
            :key="row.id"
            class="home-item-card"
            :title="row.title"
            :status-label="row.statusLabel"
            :status-tone="row.statusTone"
            :amount="row.amountText && row.amountText !== '—' ? row.amountText : undefined"
          >
            <template
              v-if="row.businessCode"
              #code
            >
              <span
                class="jg-mono-code home-item-code"
                :title="row.businessCode"
              >{{ row.businessCode }}</span>
            </template>
            <template #tags>
              <t-tag
                size="small"
                theme="default"
                variant="light-outline"
              >
                {{ row.businessTypeLabel }}
              </t-tag>
              <JgPaymentPriorityControl
                v-if="row.paymentPriorityBusinessType && row.businessId"
                :business-type="row.paymentPriorityBusinessType"
                :business-id="row.businessId"
                :priority="row.paymentPriority"
                :note="row.paymentPriorityNote"
                :updated-by-name="row.paymentPriorityUpdatedByName"
                :updated-at="row.paymentPriorityUpdatedAt"
                :can-edit="Boolean(row.canSetPaymentPriority)"
                @updated="handlePaymentPriorityUpdated"
              />
            </template>
            <template #facts>
              <div
                v-if="row.mobileSummaryText"
                class="jg-mobile-record-card__fact jg-mobile-record-card__fact--full"
              >
                <dt>事由</dt>
                <dd>{{ row.mobileSummaryText }}</dd>
              </div>
              <div class="jg-mobile-record-card__fact">
                <dt>项目</dt>
                <dd>{{ row.projectName || "—" }}</dd>
              </div>
              <div class="jg-mobile-record-card__fact">
                <dt>收款人/相对方</dt>
                <dd>{{ row.payeeName || "—" }}</dd>
              </div>
              <div class="jg-mobile-record-card__fact">
                <dt>经办人</dt>
                <dd class="home-item-fact-stack">
                  <span>{{ row.displayHandlerName }}</span>
                  <span v-if="row.proxyApplicantNote" class="home-item-subtext">{{ row.proxyApplicantNote }}</span>
                </dd>
              </div>
              <div
                v-if="row.contractRelationshipLabel && row.contractRelationshipLabel.trim()"
                class="jg-mobile-record-card__fact"
              >
                <dt>合同分类</dt>
                <dd>{{ row.contractRelationshipLabel }}</dd>
              </div>
              <div class="jg-mobile-record-card__fact">
                <dt>提交时间</dt>
                <dd class="home-item-fact-stack">
                  <template v-if="row.submittedAtText">
                    <span>{{ row.submittedAtText }}</span>
                    <span v-if="row.stayedText" class="home-item-subtext">{{ row.stayedText }}</span>
                  </template>
                  <span v-else>{{ row.stayedText || "—" }}</span>
                </dd>
              </div>
            </template>
            <template #footer-lead>
              <p class="card-current-label">当前待办人</p>
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :fallback="row.currentNode"
              />
            </template>
            <template #actions>
              <div class="home-item-card__actions">
                <t-button
                  v-if="deletableDraftIdOf(row)"
                  size="small"
                  variant="text"
                  theme="danger"
                  @click="requestDeleteDraft(row)"
                >
                  删除
                </t-button>
                <JgBusinessRecordLink
                  :new-tab="!isMobile"
                  :to="row.targetPath"
                  appearance="mobile-primary"
                  :theme="row.canHandle === false ? 'default' : 'primary'"
                  :label="row.actionLabel"
                />
              </div>
            </template>
          </JgMobileRecordCard>
        </div>

        <JgLedgerTable
          v-else
          class="jg-desktop-record-list jg-ledger-card__table home-work-items-table"
          row-key="id"
          size="small"
          :data="visibleRows"
          :preferences="tablePrefs"
          :loading="loading"
          empty-cell-text="—"
          @sort-change="handleTableSortChange"
          @reset-preferences="handleResetTablePreferences"
        >
          <template #toolbar-left>
            <span class="work-items-toolbar-meta">
              {{
                hasMoreRows
                  ? `当前展示前 ${visibleRows.length} 条，共 ${filteredRows.length} 条事项`
                  : `共 ${filteredRows.length} 条事项`
              }}
            </span>
          </template>
          <template #statusLabel="{ row }">
            <div class="home-table-person">
              <t-tag size="small" variant="light" :theme="row.statusTone">{{ row.statusLabel }}</t-tag>
              <JgPaymentPriorityControl
                v-if="row.paymentPriorityBusinessType && row.businessId"
                :business-type="row.paymentPriorityBusinessType"
                :business-id="row.businessId"
                :priority="row.paymentPriority"
                :note="row.paymentPriorityNote"
                :updated-by-name="row.paymentPriorityUpdatedByName"
                :updated-at="row.paymentPriorityUpdatedAt"
                :can-edit="Boolean(row.canSetPaymentPriority)"
                @updated="handlePaymentPriorityUpdated"
              />
            </div>
          </template>
          <template #summary="{ row }">
            <JgLedgerSummaryCell :text="row.summaryText" />
          </template>
          <template #projectName="{ row }">{{ row.projectName || "—" }}</template>
          <template #payeeName="{ row }">{{ row.payeeName || "—" }}</template>
          <template #handlerName="{ row }">
            <div class="home-table-person">
              <span>{{ row.displayHandlerName }}</span>
              <span v-if="row.proxyApplicantNote" class="home-table-subtext">{{ row.proxyApplicantNote }}</span>
            </div>
          </template>
          <template #contractRelationshipLabel="{ row }">{{ row.contractRelationshipLabel || "—" }}</template>
          <template #amountText="{ row }">
            <strong class="home-table-amount">{{ row.amountText || "—" }}</strong>
          </template>
          <template #businessCode="{ row }">
            <JgBusinessRecordLink
              class="home-table-code"
              :to="row.targetPath"
              :label="row.businessCode"
              mono
              :new-tab="true"
            />
          </template>
          <template #submittedAt="{ row }">
            <div class="home-table-time">
              <template v-if="row.submittedAtText">
                <span class="home-table-time__primary">{{ row.submittedAtText }}</span>
                <span v-if="row.stayedText" class="home-table-subtext">{{ row.stayedText }}</span>
              </template>
              <span v-else>{{ row.stayedText || "—" }}</span>
            </div>
          </template>
          <template #currentNode="{ row }">
            <JgPendingHandlerCell
              :names="row.currentHandlerNames"
              :mode="row.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle"
              :fallback="row.currentNode"
            />
          </template>
          <template #applicantName="{ row }">{{ row.applicantName || "—" }}</template>
          <template #title="{ row }">
            <strong class="home-table-title">{{ row.title }}</strong>
          </template>
          <template #stayedText="{ row }">{{ row.stayedText || "—" }}</template>
          <template #operation="{ row }">
            <div class="home-table-actions">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.targetPath"
                size="small"
                :label="row.actionLabel"
              />
              <t-button
                v-if="deletableDraftIdOf(row)"
                size="small"
                variant="text"
                theme="danger"
                @click="requestDeleteDraft(row)"
              >
                删除
              </t-button>
            </div>
          </template>
        </JgLedgerTable>

        <template
          v-if="filteredRows.length"
          #footer
        >
          <div class="work-items-footer">
            <span>
              {{
                hasMoreRows
                  ? `当前展示前 ${visibleRows.length} 条，共 ${filteredRows.length} 条事项`
                  : `共 ${filteredRows.length} 条事项`
              }}
            </span>
            <t-button
              v-if="hasMoreRows"
              size="small"
              variant="outline"
              theme="primary"
              @click="showAllRows = true"
            >
              展开全部 {{ filteredRows.length }} 条
            </t-button>
            <t-button
              v-else-if="canCollapseRows"
              size="small"
              variant="text"
              @click="showAllRows = false"
            >
              收起至前 {{ HOME_DEFAULT_VISIBLE_LIMIT }} 条
            </t-button>
          </div>
        </template>
      </JgLedgerCard>

      <HomeActionGroups
        v-if="actionGroups.length"
        class="home-action-groups"
        :groups="actionGroups"
        @open="go"
        @view-all="viewGroup"
      />

      <HomeProjectSection
        :projects="projects"
        :loading="projectsLoading"
        :error-message="projectsError"
        :can-open="canOpenProjectOverview"
        @open="openProject"
      />

      <div id="new-business">
        <HomeBusinessLauncher :exclude-paths="topQuickActionPaths" />
      </div>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="deleteDraftDialogVisible"
      header="确认删除草稿？"
      :close-btn="!deletingDraft"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!deletingDraft"
      width="min(480px, 94vw)"
      placement="center"
      @close="cancelDeleteDraft"
    >
      <div class="home-draft-delete-body">
        <p class="home-draft-delete-title">
          草稿摘要：<strong>{{ pendingDeleteDraft?.title || "未命名草稿" }}</strong>
        </p>
        <t-alert
          theme="warning"
          title="删除后无法恢复"
          message="删除仅移除这份未提交草稿，不会影响已正式提交的业务单据。"
        />
        <t-alert
          v-if="deleteDraftError"
          theme="error"
          title="删除草稿失败"
          :message="deleteDraftError"
        />
      </div>
      <template #footer>
        <div class="home-draft-delete-footer">
          <t-button variant="outline" :disabled="deletingDraft" @click="cancelDeleteDraft">
            取消
          </t-button>
          <t-button theme="danger" :loading="deletingDraft" :disabled="deletingDraft" @click="confirmDeleteDraft">
            确认删除
          </t-button>
        </div>
      </template>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import type { TableSort } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { useWorkItemsStore } from "../../stores/work-items.store";
import { installWorkItemsSync } from "../../app/work-item-sync";
import { useCompactContainer, useMobileViewport } from "../../composables/useCompactViewport";
import { isEligibleForContinuousApproval } from "../../lib/approval-queue";
import { visibleAdminNavigationItems } from "../../routes/navigation-menu";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchProjects,
  fetchWorkItems,
  type ProjectOptionReadModel,
  type WorkItemsReadModel
} from "../../api/core-flow-read.api";
import {
  USER_FORM_DRAFT_SYNC_CHANNEL,
  broadcastUserFormDraftSync,
  deleteUserFormDraft,
  listUserFormDrafts,
  type UserFormDraftSyncMessage
} from "../../api/user-form-draft.api";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPaymentPriorityControl from "../../components/JgPaymentPriorityControl.vue";
import type { PaymentQueuePriorityResponse } from "../../api/payment-queue-priority.api";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard from "../../components/JgMobileRecordCard.vue";
import JgNavIcon, { type JgNavIconName } from "../../components/JgNavIcon.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import {
  createReturnFocusRefreshController,
  openRouteInNewTab
} from "../../lib/new-tab-navigation";
import HomeActionGroups from "./HomeActionGroups.vue";
import HomeBusinessLauncher from "./HomeBusinessLauncher.vue";
import HomeHandlingFocusStrip from "./HomeHandlingFocusStrip.vue";
import HomeProjectSection from "./HomeProjectSection.vue";
import HomeRoleOverview from "./HomeRoleOverview.vue";
import { buildHomePendingEmptyState, buildRoleHomeProfile } from "./home-role-profile";
import {
  HOME_DEFAULT_VISIBLE_LIMIT,
  HOME_WORK_ITEM_COLUMNS,
  HOME_WORK_ITEM_SORT_OPTIONS,
  buildMobileHomeHeroSummary,
  defaultHomeWorkItemSortForQueue,
  emptyHomeWorkItemFilters,
  filterAndSortHomeWorkItemRows,
  hasOpenWorkItems,
  hasWorkItemPermissionData,
  homeQueueTruncationNotice,
  homeWorkItemFilterOptions,
  homeWorkItemQuery,
  homeWorkItemSortToTableSort,
  inferUserFormDraftFormKeyFromWorkItem,
  isNonApprovalHandlingWorkItem,
  readHomeWorkItemQuery,
  resolveDeletableUserFormDraftId,
  resolveEffectiveHomeWorkItemSort,
  sliceHomeVisibleRows,
  tableSortToHomeWorkItemSort,
  toHomeActionGroups,
  toHomeWorkItemRows,
  toWorkItemQueues,
  type HomeWorkItemRow
} from "./home.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const workItemsStore = useWorkItemsStore();
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 1080, { inclusive: false, fallbackViewportPx: 1079 });
const isMobile = useMobileViewport();
const initialState = readHomeWorkItemQuery(route.query as Record<string, unknown>);
const loading = ref(false);
const errorMessage = ref("");
const workItems = ref<WorkItemsReadModel | null>(null);
const activeQueue = ref(initialState.queue);
const showStaleDrafts = ref(initialState.showStaleDrafts);
const filters = reactive({ ...initialState.filters });
const showAllFilters = ref(false);
const showAllRows = ref(false);
const projects = ref<ProjectOptionReadModel[]>([]);
const projectsLoading = ref(false);
const projectsError = ref("");
const pendingDeleteDraft = ref<HomeWorkItemRow | null>(null);
const deletingDraft = ref(false);
const deleteDraftError = ref("");
const deleteDraftDialogVisible = computed({
  get: () => pendingDeleteDraft.value !== null,
  set: (value: boolean) => {
    if (!value && !deletingDraft.value) {
      pendingDeleteDraft.value = null;
      deleteDraftError.value = "";
    }
  }
});
const homeSyncSenderId = `home-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const sortOptions = HOME_WORK_ITEM_SORT_OPTIONS.map((option) => ({ ...option }));

const tablePrefs = useTablePreferences<HomeWorkItemRow>({
  pageId: "home-work-items",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: HOME_WORK_ITEM_COLUMNS
});

const effectiveSort = computed(() =>
  resolveEffectiveHomeWorkItemSort(filters.sort, activeQueue.value)
);

const isCustomSort = computed(
  () =>
    filters.sort !== "default" &&
    filters.sort !== defaultHomeWorkItemSortForQueue(activeQueue.value)
);

function syncTableSortIndicator() {
  const desired = homeWorkItemSortToTableSort(effectiveSort.value);
  const current = tablePrefs.sort.value;
  if (
    (current?.key ?? null) === (desired?.key ?? null) &&
    (current?.direction ?? null) === (desired?.direction ?? null)
  ) {
    return;
  }
  tablePrefs.setSort(desired);
}

watch([effectiveSort, tablePrefs.storageKey], syncTableSortIndicator, { immediate: true });

function handleTableSortChange(nextSort: TableSort) {
  filters.sort = tableSortToHomeWorkItemSort(
    nextSort,
    activeQueue.value,
    effectiveSort.value
  );
  syncTableSortIndicator();
}

function handleResetTablePreferences() {
  filters.sort = "default";
  syncTableSortIndicator();
}

const queues = computed(() => toWorkItemQueues(workItems.value));
const roleHomeProfile = computed(() =>
  buildRoleHomeProfile(auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const topQuickActionPaths = computed(() =>
  roleHomeProfile.value.quickActions.map((action) => action.path)
);
const pendingEmptyState = computed(() =>
  buildHomePendingEmptyState(roleHomeProfile.value, auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const emptyStateCopy = computed(() => {
  if (hasActiveFilters.value) {
    return {
      title: "当前筛选条件下暂无待办事项",
      description: "试试调整筛选条件或清空筛选查看全部事项。",
      actions: []
    };
  }
  if (activeQueue.value === "pending") {
    return pendingEmptyState.value;
  }
  return {
    title: "当前队列暂无事项",
    description: hasOpenItems.value ? "可切换上方标签查看其他队列事项。" : "暂无待展示记录。",
    actions: []
  };
});
const canOpenProjectOverview = computed(() =>
  hasNavigationEntryAccess("project_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const roleQueuePills = computed(() => {
  if (!workItems.value) return [];
  const labelMap: Record<typeof activeQueue.value, string> = {
    pending: "待我处理",
    blocked: "阻塞事项",
    started: "我发起的",
    drafts: "我的草稿"
  };
  return queues.value.map((queue) => ({
    id: queue.id,
    label: labelMap[queue.id],
    count: queue.total,
    tone: queue.id === "blocked" ? ("danger" as const) : queue.id === "drafts" ? ("warning" as const) : ("default" as const)
  }));
});
function selectQueueFromOverview(queueId: typeof activeQueue.value) {
  activeQueue.value = queueId;
  document.getElementById("work-items-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}
const MOBILE_FINANCE_SHORTCUTS: ReadonlyArray<{ path: string; label: string; icon: JgNavIconName }> = [
  { path: "/财务报表中心", label: "财务报表", icon: "flow" },
  { path: "/资金账户/内部银行总表", label: "内部银行", icon: "fund" },
  { path: "/资金流水", label: "资金流水", icon: "transfer" },
  { path: "/付款管理", label: "付款台账", icon: "payment" }
];
const MOBILE_QUEUE_SHORT_LABELS: Record<"pending" | "blocked" | "started" | "drafts", string> = {
  pending: "待处理",
  blocked: "阻塞",
  started: "我发起",
  drafts: "草稿"
};
const mobilePendingApprovalItems = computed(
  () => workItems.value?.approvalCenter?.pendingApproval ?? []
);
const pendingRows = computed(() =>
  allRows.value.filter((row) => row.queueId === "pending")
);
const pendingNonApprovalRows = computed(() =>
  pendingRows.value.filter((row) => isNonApprovalHandlingWorkItem(row))
);
const pendingSignedUploadRows = computed(() =>
  pendingNonApprovalRows.value.filter((row) => row.isSignedUpload)
);
const mobileHeroSummary = computed(() =>
  buildMobileHomeHeroSummary(workItems.value, pendingRows.value)
);
const mobileOverdueCount = computed(() => mobileHeroSummary.value.overdueCount);
const nonApprovalHandlingChips = computed(() =>
  actionGroups.value.filter(
    (group) => group.key !== "approval" && group.key !== "review" && group.count > 0
  )
);
const showPendingHandlingStrip = computed(
  () => activeQueue.value === "pending" && mobileHeroSummary.value.handlingCount > 0
);
const mobileSecondaryStats = computed(() =>
  (["blocked", "started", "drafts"] as const).map((id) => ({
    id,
    label: MOBILE_QUEUE_SHORT_LABELS[id],
    count: queues.value.find((queue) => queue.id === id)?.total ?? 0
  }))
);
const mobileHeroPreviewRows = computed(() =>
  filterAndSortHomeWorkItemRows(
    mobileHeroSummary.value.mode === "handling_only" && pendingNonApprovalRows.value.length
      ? pendingNonApprovalRows.value
      : allRows.value.filter((row) => row.queueId === "pending"),
    emptyHomeWorkItemFilters(),
    "pending"
  )
    .sort((left, right) => {
      if (mobileHeroSummary.value.mode !== "handling_only") return 0;
      if (left.paymentPriority === "urgent" || right.paymentPriority === "urgent") return 0;
      return (left.isSignedUpload ? 0 : 1) - (right.isSignedUpload ? 0 : 1);
    })
    .slice(0, 3)
);
const mobileShortcuts = computed(() => {
  const visiblePaths = new Set(
    visibleAdminNavigationItems(auth.user?.roleKeys, auth.user?.globalRoleKeys).map((item) => item.path)
  );
  const picked: Array<{ path: string; label: string; icon: JgNavIconName }> = [];
  for (const item of MOBILE_FINANCE_SHORTCUTS) {
    if (visiblePaths.has(item.path)) picked.push(item);
  }
  for (const action of roleHomeProfile.value.quickActions) {
    if (picked.length >= 4) break;
    if (picked.some((item) => item.path === action.path)) continue;
    picked.push({
      path: action.path,
      label: action.label.length > 5 ? action.label.slice(0, 4) : action.label,
      icon: action.icon
    });
  }
  return picked.slice(0, 4);
});
async function enterContinuousApprovalFromHome() {
  const eligible = mobilePendingApprovalItems.value.filter(isEligibleForContinuousApproval);
  const userId = auth.user?.id;
  if (eligible.length && userId && getActiveStoreRegistry()) {
    const started = await useContinuousApprovalStore().startBatch({
      items: eligible,
      userId,
      filterSummary: "首页待我审批",
      router
    });
    if (started) return;
  }
  await router.push("/审批中心");
}
async function handleMobileHandlingAction() {
  const summary = mobileHeroSummary.value;
  if (summary.handlingTargetPath) {
    await router.push(summary.handlingTargetPath);
    return;
  }
  activeQueue.value = "pending";
  Object.assign(filters, emptyHomeWorkItemFilters());
  if (summary.signedUploadCount > 0 && summary.signedUploadCount === pendingNonApprovalRows.value.length) {
    filters.status = "待上传双签件";
  } else if (summary.handlingFilterGroup) {
    filters.group = summary.handlingFilterGroup;
  }
  showAllRows.value = false;
  document.getElementById("work-items-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}
function toggleSignedUploadFilter() {
  activeQueue.value = "pending";
  if (filters.status === "待上传双签件") {
    filters.status = "";
    return;
  }
  Object.assign(filters, emptyHomeWorkItemFilters());
  filters.status = "待上传双签件";
  showAllRows.value = false;
}
function toggleHandlingGroupFilter(groupKey: string) {
  activeQueue.value = "pending";
  if (filters.group === groupKey) {
    filters.group = "";
    return;
  }
  Object.assign(filters, emptyHomeWorkItemFilters());
  filters.group = groupKey;
  showAllRows.value = false;
}
const desktopWorkItemTabs = computed<JgLedgerCardTab[]>(() =>
  queues.value.map((queue) => ({
    value: queue.id,
    label: queue.tabLabel
  }))
);
const workItemTabs = computed<JgLedgerCardTab[]>(() =>
  isMobile.value
    ? queues.value.map((queue) => ({
        value: queue.id,
        label: MOBILE_QUEUE_SHORT_LABELS[queue.id],
        count: queue.total
      }))
    : desktopWorkItemTabs.value
);
const activeAdvancedFilterCount = computed(() => {
  let count = 0;
  if (filters.group) count += 1;
  if (filters.status) count += 1;
  if (isCustomSort.value) count += 1;
  return count;
});
const paymentPriorityFilterOptions = [
  { label: "全部付款优先级", value: "" },
  { label: "只看优先付", value: "urgent" },
  { label: "隐藏可暂缓", value: "hide_deferred" }
];

const hasPayableItemsInActiveQueue = computed(() =>
  activeQueue.value === "pending" &&
  allRows.value.some((row) => row.queueId === "pending" && Boolean(row.paymentPriorityBusinessType))
);

function handlePaymentPriorityUpdated(payload: PaymentQueuePriorityResponse) {
  const current = workItems.value;
  if (!current) return;
  const updatedPending = current.queues.pending.map((item) => {
    if (
      item.paymentPriorityBusinessType === payload.businessType &&
      item.businessId === payload.businessId
    ) {
      return {
        ...item,
        paymentPriority: payload.priority,
        paymentPriorityNote: payload.note,
        paymentPriorityUpdatedByName: payload.updatedByName,
        paymentPriorityUpdatedAt: payload.updatedAt
      };
    }
    return item;
  });
  workItems.value = {
    ...current,
    queues: {
      ...current.queues,
      pending: updatedPending
    }
  };
}

const hasActiveFilters = computed(() =>
  Boolean(
    filters.keyword.trim() ||
    filters.project ||
    filters.businessType ||
    (activeQueue.value === "pending" && filters.paymentPriority) ||
    activeAdvancedFilterCount.value > 0
  )
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (filters.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: filters.keyword.trim() });
  }
  if (filters.project) {
    chips.push({ key: "project", label: "项目", valueLabel: filters.project });
  }
  if (filters.businessType) {
    const label =
      filterOptions.value.businessType.find((o) => o.value === filters.businessType)?.label ??
      sanitizeLedgerDisplayText(filters.businessType, "已选类型");
    chips.push({ key: "businessType", label: "业务类型", valueLabel: label });
  }
  if (filters.group) {
    const label =
      filterOptions.value.group.find((o) => o.value === filters.group)?.label ??
      sanitizeLedgerDisplayText(filters.group, "已选分组");
    chips.push({ key: "group", label: "分组", valueLabel: label });
  }
  if (filters.status) {
    const label =
      filterOptions.value.status.find((o) => o.value === filters.status)?.label ??
      sanitizeLedgerDisplayText(filters.status, "已选状态");
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  if (isCustomSort.value) {
    const label = sortOptions.find((o) => o.value === filters.sort)?.label ?? "自定义排序";
    chips.push({ key: "sort", label: "排序", valueLabel: label });
  }
  if (activeQueue.value === "pending" && filters.paymentPriority) {
    const label =
      paymentPriorityFilterOptions.find((o) => o.value === filters.paymentPriority)?.label ?? "已选优先级";
    chips.push({ key: "paymentPriority", label: "付款优先级", valueLabel: label });
  }
  return chips;
});

function removeFilterChip(key: string) {
  if (key === "keyword") filters.keyword = "";
  else if (key === "project") filters.project = "";
  else if (key === "businessType") filters.businessType = "";
  else if (key === "group") filters.group = "";
  else if (key === "status") filters.status = "";
  else if (key === "sort") filters.sort = "default";
  else if (key === "paymentPriority") filters.paymentPriority = "";
}
const activeQueueModel = computed(() =>
  queues.value.find((queue) => queue.id === activeQueue.value) ?? null
);
const queueTruncationNotice = computed(() => homeQueueTruncationNotice(activeQueueModel.value));
const allRows = computed(() => toHomeWorkItemRows(queues.value));
const filterOptions = computed(() => homeWorkItemFilterOptions(allRows.value));
const actionGroups = computed(() => toHomeActionGroups(workItems.value));
const hasPermissionData = computed(() => hasWorkItemPermissionData(workItems.value));
const hasOpenItems = computed(() => hasOpenWorkItems(queues.value));
const filteredRows = computed(() =>
  filterAndSortHomeWorkItemRows(
    allRows.value.filter((row) =>
      row.queueId === activeQueue.value &&
      (row.queueId !== "drafts" || showStaleDrafts.value || row.agingStatus !== "stale")
    ),
    filters,
    activeQueue.value
  )
);
const visibleRows = computed(() => sliceHomeVisibleRows(filteredRows.value, showAllRows.value));
const hasMoreRows = computed(
  () => !showAllRows.value && filteredRows.value.length > HOME_DEFAULT_VISIBLE_LIMIT
);
const canCollapseRows = computed(
  () => showAllRows.value && filteredRows.value.length > HOME_DEFAULT_VISIBLE_LIMIT
);

watch(activeQueue, () => {
  showAllRows.value = false;
});

// 队列、筛选与分组写入 query：办理后浏览器后退回到首页仍保持原筛选（G7）。
let keywordQuerySyncTimer: number | undefined;
function syncWorkItemRouteQuery() {
  const query = homeWorkItemQuery({
    queue: activeQueue.value,
    filters: { ...filters },
    showStaleDrafts: showStaleDrafts.value
  });
  if (JSON.stringify(route.query) === JSON.stringify(query)) return;
  void router.replace({ path: route.path, query });
}
watch(
  [
    activeQueue,
    () => filters.project,
    () => filters.businessType,
    () => filters.status,
    () => filters.sort,
    () => filters.group,
    () => filters.paymentPriority,
    showStaleDrafts
  ],
  () => {
    window.clearTimeout(keywordQuerySyncTimer);
    syncWorkItemRouteQuery();
  }
);
watch(
  () => filters.keyword,
  () => {
    window.clearTimeout(keywordQuerySyncTimer);
    keywordQuerySyncTimer = window.setTimeout(syncWorkItemRouteQuery, 250);
  }
);
let returnFocusRefresh: ReturnType<typeof createReturnFocusRefreshController> | null = null;
let draftSyncChannel: BroadcastChannel | null = null;
let stopWorkItemsSync: (() => void) | null = null;
onBeforeUnmount(() => {
  window.clearTimeout(keywordQuerySyncTimer);
  returnFocusRefresh?.dispose();
  returnFocusRefresh = null;
  stopWorkItemsSync?.();
  stopWorkItemsSync = null;
  if (draftSyncChannel) {
    try {
      draftSyncChannel.close();
    } catch {
      // Ignore close errors.
    }
    draftSyncChannel = null;
  }
});

async function loadSummary(force?: unknown) {
  loading.value = true;
  errorMessage.value = "";
  try {
    workItems.value = await workItemsStore.load(auth.user?.id ?? "", fetchWorkItems, {
      force: Boolean(force)
    });
  } catch (error) {
    const reason = formatUnknownApiError(error, "待办事项读取失败");
    errorMessage.value = `未能刷新待办事项：${reason}。当前无法判断是否有新的待办；已加载内容不会被清空，请检查网络与账号权限后重试。`;
  } finally {
    loading.value = false;
  }
}

async function loadProjects() {
  projectsLoading.value = true;
  projectsError.value = "";
  try {
    projects.value = await fetchProjects();
  } catch (error) {
    projectsError.value = `未能读取项目：${formatUnknownApiError(error, "项目读取失败")}。`;
  } finally {
    projectsLoading.value = false;
  }
}

function resetFilters() {
  Object.assign(filters, emptyHomeWorkItemFilters());
}

function viewGroup(groupKey: string) {
  activeQueue.value = "pending";
  Object.assign(filters, emptyHomeWorkItemFilters());
  filters.group = groupKey;
  showAllRows.value = false;
  document.getElementById("work-items-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function openProject(projectId: string) {
  if (!canOpenProjectOverview.value) return;
  if (isMobile.value) {
    void router.push({ path: "/项目经营", query: { projectId } });
    return;
  }
  openRouteInNewTab(router, { path: "/项目经营", query: { projectId } });
}

function go(path: string) {
  if (isMobile.value) {
    void router.push(path);
    return;
  }
  openRouteInNewTab(router, path);
}

function deletableDraftIdOf(row: HomeWorkItemRow): string | null {
  if (row.queueId !== "drafts") return null;
  return resolveDeletableUserFormDraftId(row);
}

function requestDeleteDraft(row: HomeWorkItemRow) {
  if (!deletableDraftIdOf(row)) return;
  deleteDraftError.value = "";
  pendingDeleteDraft.value = row;
}

function cancelDeleteDraft() {
  if (deletingDraft.value) return;
  pendingDeleteDraft.value = null;
  deleteDraftError.value = "";
}

async function deleteHomeUserFormDraftWithCapability(draftId: string) {
  const capability = await listUserFormDrafts();
  const operationAllowed = capability.availableActions.includes("delete_draft");
  if (!operationAllowed) throw new Error("当前账号无权删除草稿");
  return deleteUserFormDraft(draftId);
}

async function confirmDeleteDraft() {
  const row = pendingDeleteDraft.value;
  if (!row || deletingDraft.value) return;
  const draftId = deletableDraftIdOf(row);
  if (!draftId) return;
  deletingDraft.value = true;
  deleteDraftError.value = "";
  try {
    await deleteHomeUserFormDraftWithCapability(draftId);
    const formKey = inferUserFormDraftFormKeyFromWorkItem(row);
    broadcastUserFormDraftSync({
      type: "deleted",
      draftId,
      ...(formKey ? { formKey } : {}),
      revision: 0,
      senderId: homeSyncSenderId
    });
    pendingDeleteDraft.value = null;
    workItemsStore.invalidate();
    await loadSummary(true);
  } catch (error) {
    deleteDraftError.value = formatUnknownApiError(error, "删除草稿失败，请稍后重试。");
  } finally {
    deletingDraft.value = false;
  }
}

onMounted(() => {
  if (!roleHomeProfile.value.isOpsOnly) {
    void loadSummary();
    void loadProjects();
  }
  if (typeof BroadcastChannel === "function") {
    try {
      draftSyncChannel = new BroadcastChannel(USER_FORM_DRAFT_SYNC_CHANNEL);
      draftSyncChannel.onmessage = (event: MessageEvent) => {
        const msg = event.data as Partial<UserFormDraftSyncMessage> | null;
        if (!msg || typeof msg !== "object" || msg.senderId === homeSyncSenderId) return;
        if (msg.type === "updated" || msg.type === "deleted") {
          workItemsStore.invalidate();
          if (typeof document === "undefined" || document.visibilityState !== "hidden") {
            void loadSummary(true);
          }
        }
      };
    } catch {
      draftSyncChannel = null;
    }
  }
  returnFocusRefresh = createReturnFocusRefreshController(
    () => {
      void loadSummary(true);
    },
    {
      shouldRefresh: () => !loading.value
    }
  );
  stopWorkItemsSync = installWorkItemsSync({
    getUserId: () => auth.user?.id,
    listenLocalMutations: false,
    listenBroadcast: true,
    onRefresh: () => {
      if (roleHomeProfile.value.isOpsOnly) return;
      workItemsStore.invalidate();
      void loadSummary(true);
    }
  });
});
</script>

<style scoped>
.home-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-lg-plus);
}
.home-page :deep(.jg-page-header__actions:empty) { display: none; }
.home-mobile-hero { display: none; }
.home-filter-select {
  flex: 0 1 176px;
  min-width: 148px;
}
.home-advanced-field { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); min-width: 164px; }
.work-items-toolbar-meta { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); font-variant-numeric: tabular-nums; }
.home-action-groups { grid-column: 1 / -1; }
.work-items-panel__banner { margin: var(--jg-space-md) var(--jg-space-lg) 0; }
.work-items-panel__empty { padding: var(--jg-space-xl) var(--jg-space-lg); }
.work-items-panel__empty-reset { display: flex; justify-content: center; margin-top: var(--jg-space-sm); }
.home-table-title { font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.home-table-code { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.home-table-amount { font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; }
.home-table-person, .home-table-time { display: flex; flex-direction: column; gap: var(--jg-space-xs); min-width: 0; }
.home-table-time__primary { color: var(--jg-color-text-primary); font-variant-numeric: tabular-nums; }
.home-table-subtext,
.home-item-subtext { font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-tight); color: var(--jg-color-text-tertiary); }
.home-item-cards {
  display: grid;
  align-items: start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
}
.home-item-code {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: var(--jg-line-height-compact);
  vertical-align: bottom;
}
.home-item-fact-stack { display: flex; flex-direction: column; gap: var(--jg-space-xs); }
.card-current-label { margin: 0; font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-compact); color: var(--jg-color-text-tertiary); }
.draft-aging-filter { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); align-items: center; padding: var(--jg-space-sm) var(--jg-space-lg); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.work-items-panel :deep(.t-table th),
.work-items-panel :deep(.t-table td) { padding: var(--jg-space-sm-plus) var(--jg-space-md); font-size: var(--jg-font-size-table-secondary); }
:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within) { outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline); outline-offset: 2px; }
@container jg-content (width < 680px) {
  .home-page { gap: var(--jg-space-md); }
  .home-filter-select,
  .home-advanced-field { flex: 1 1 100%; width: 100%; min-width: 0; }
  .home-item-cards { padding: var(--jg-space-sm-plus); }
}
@media (max-width: 767px) {
  .home-page { gap: var(--jg-space-md); }
  .home-desktop-overview { display: none; }
  .home-mobile-hero { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm-plus); min-width: 0; }
  .home-mobile-greeting { display: flex; align-items: center; gap: var(--jg-space-sm); min-width: 0; }
  .home-mobile-greeting__badge {
    padding: var(--jg-space-xs) var(--jg-space-sm);
    border-radius: var(--jg-radius-tag);
    background: var(--jg-color-bg-brand-soft);
    color: var(--jg-color-info);
    font-size: var(--jg-font-size-mini);
    font-weight: var(--jg-font-weight-medium);
    line-height: var(--jg-line-height-none);
    white-space: nowrap;
  }
  .home-mobile-greeting__name {
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-compact);
    line-height: var(--jg-line-height-compact);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .home-mobile-approval-card { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm); padding: var(--jg-space-md); }
  .home-mobile-approval-card__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--jg-space-sm); }
  .home-mobile-approval-card__metrics { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--jg-space-md) var(--jg-space-lg); min-width: 0; flex: 1 1 auto; }
  .home-mobile-approval-card__metric { display: grid; gap: var(--jg-space-xs); min-width: 0; }
  .home-mobile-approval-card__metric--secondary { opacity: 0.78; }
  .home-mobile-approval-card__label { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-none); }
  .home-mobile-approval-card__count-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--jg-space-sm); }
  .home-mobile-approval-card__count { color: var(--jg-color-text-primary); font-size: var(--jg-metric-hero-size); font-weight: var(--jg-font-weight-bold); line-height: var(--jg-line-height-none); font-variant-numeric: tabular-nums lining-nums; }
  .home-mobile-approval-card__subcount {
    color: var(--jg-color-text-primary); font-size: var(--jg-font-size-page-title); font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-none); font-variant-numeric: tabular-nums lining-nums;
  }
  .home-mobile-approval-card__overdue {
    padding: var(--jg-space-xs) var(--jg-space-sm);
    border-radius: var(--jg-radius-pill);
    background: var(--jg-color-bg-danger-soft);
    color: var(--jg-color-danger);
    font-size: var(--jg-font-size-mini);
    font-weight: var(--jg-font-weight-medium);
    line-height: var(--jg-line-height-none);
  }
  .home-mobile-approval-card__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); flex: 0 0 auto; }
  .home-mobile-approval-card__cta { flex: 0 0 auto; white-space: nowrap; }
  .home-mobile-preview-list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    margin: 0;
    padding: var(--jg-space-xs) 0 0;
    list-style: none;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }
  .home-mobile-preview-item + .home-mobile-preview-item { border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
  .home-mobile-preview-link { padding: var(--jg-space-sm) 0; }
  .home-mobile-preview-row { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); min-width: 0; }
  .home-mobile-preview-main { display: grid; gap: var(--jg-space-xs); flex: 1 1 auto; min-width: 0; }
  .home-mobile-preview-title { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-tight); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .home-mobile-preview-meta { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-tight); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .home-mobile-preview-side { display: inline-flex; align-items: center; gap: var(--jg-space-xs); flex: 0 0 auto; }
  .home-mobile-preview-amount { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-compact); font-weight: var(--jg-font-weight-semibold); }
  .home-mobile-preview-arrow { color: var(--jg-color-text-tertiary); }
  .home-mobile-preview-empty { margin: 0; padding-top: var(--jg-space-sm); border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
  .home-mobile-stats-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--jg-space-sm); }
  .home-mobile-stat { width: 100%; height: auto; padding: var(--jg-space-sm) var(--jg-space-xs); border-color: var(--jg-color-border); background: var(--jg-color-bg-surface); border-radius: var(--jg-radius-panel); }
  .home-mobile-stat.is-active { border-color: var(--jg-color-info); background: var(--jg-color-bg-brand-soft); }
  .home-mobile-stat.is-danger .home-mobile-stat__value { color: var(--jg-color-danger); }
  .home-mobile-stat.is-warning .home-mobile-stat__value { color: var(--jg-color-warning); }
  .home-mobile-stat__inner { display: grid; justify-items: center; gap: var(--jg-space-xs); }
  .home-mobile-stat__value { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-summary-value); font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-none); font-variant-numeric: tabular-nums lining-nums; }
  .home-mobile-stat__label { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-tight); }
  .home-mobile-finance-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--jg-space-xs); padding: var(--jg-space-sm); }
  .home-mobile-shortcut { display: grid; justify-items: center; gap: var(--jg-space-xs); padding: var(--jg-space-xs); border-radius: var(--jg-radius-control); text-decoration: none; color: var(--jg-color-text-primary); min-width: 0; }
  .home-mobile-shortcut__icon { display: grid; place-items: center; inline-size: 36px; block-size: 36px; border-radius: var(--jg-radius-control); background: var(--jg-color-bg-brand-soft); color: var(--jg-color-info); }
  .home-mobile-shortcut__label { font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-tight); color: var(--jg-color-text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .work-items-panel :deep(.jg-ledger-card__tabs) { padding: 0 var(--jg-space-xs); }
  .work-items-panel :deep(.t-tabs__btn) { display: none; }
  .work-items-panel :deep(.t-tabs__nav-scroll) { overflow: hidden; }
  .work-items-panel :deep(.t-tabs__nav-wrap) { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); width: 100%; transform: none !important; }
  .work-items-panel :deep(.t-tabs__nav-item) { justify-content: center; padding: 0 var(--jg-space-xs); margin: 0; min-width: 0; font-size: var(--jg-font-size-meta); }
  .work-items-panel :deep(.t-tabs__nav-item-text-wrapper) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .home-filter-select,
  .home-advanced-field { flex: 1 1 100%; width: 100%; min-width: 0; }
  .home-item-cards { padding: var(--jg-space-sm-plus); }
}
@container jg-content (width >= 680px) {
  .home-item-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .home-item-cards--single { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 1023px), (pointer: coarse) {
  .home-page :deep(.t-button),
  .home-page :deep(.t-link) { min-height: 44px; }
}
.work-items-footer {
  display: flex;
  width: 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.home-table-actions,
.home-item-card__actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
}
.home-draft-delete-body { display: grid; gap: var(--jg-space-sm); }
.home-draft-delete-title { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); }
.home-draft-delete-footer { display: flex; justify-content: flex-end; gap: var(--jg-space-sm); }
</style>
